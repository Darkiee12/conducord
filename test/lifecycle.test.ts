import { describe, expect, it } from "bun:test";
import {
  Cause,
  Context,
  Data,
  Effect,
  Exit,
  Layer,
  Logger,
  Match,
  Option,
  Predicate,
  Schema,
} from "effect";
import {
  ApplicationCommandOptionType,
  ApplicationCommandType,
  Interaction,
  InteractionCallbackType,
  InteractionType,
} from "effecord/model/interaction";
import {
  Action,
  Command,
  CommandOption,
  Conducord,
  DeferredResponder,
  Event,
  FollowupResponder,
  InitialResponder,
  Middleware,
  RouteRegistry,
  InteractionDispatcher,
  type FollowupAdapter,
} from "../src/index";
import { StructuredJsonLogger } from "../src/observability/index";

const decodeInteraction = Schema.decodeSync(Interaction);

const makeSlashInteraction = (
  name: string,
  options: ReadonlyArray<{
    readonly name: string;
    readonly type: typeof ApplicationCommandOptionType.enums.String;
    readonly value: string;
  }> = [],
): Interaction =>
  decodeInteraction({
    id: "100000000000000001",
    application_id: "200000000000000002",
    type: InteractionType.enums.ApplicationCommand,
    token: "test-interaction-token",
    version: 1,
    data: {
      id: "300000000000000003",
      name,
      type: ApplicationCommandType.enums.ChatInput,
      options,
    },
  });

const makeComponentInteraction = (customId: string): Interaction =>
  decodeInteraction({
    id: "100000000000000002",
    application_id: "200000000000000002",
    type: InteractionType.enums.MessageComponent,
    token: "test-component-token",
    version: 1,
    message: {
      id: "400000000000000004",
      channel_id: "500000000000000005",
      author: {
        id: "600000000000000006",
        username: "conducord-bot",
        discriminator: "0",
        global_name: null,
        avatar: null,
      },
      content: "button message",
      timestamp: "2026-12-08T00:00:00.000Z",
      edited_timestamp: null,
      tts: false,
      mention_everyone: false,
      mentions: [],
      mention_roles: [],
      attachments: [],
      embeds: [],
      pinned: false,
      type: 0,
    },
    data: {
      custom_id: customId,
      component_type: 2,
    },
  });

class CurrentActor extends Context.Service<CurrentActor, { readonly role: string }>()(
  "test/CurrentActor",
) {}

class UnauthorizedError extends Data.TaggedError("UnauthorizedError")<{
  readonly reason: string;
}> {}

const formatCapturedPayload = (payload: Parameters<FollowupAdapter["editReply"]>[0]): string =>
  Predicate.isString(payload) ? payload : JSON.stringify(payload);

describe("Phase 2 bot lifecycle", () => {
  it("compiles CommandOption descriptors and handles Immediate reply and modal responses", async () => {
    const ping = Command.slash({
      name: "ping",
      description: "Check latency",
      options: {
        target: CommandOption.string({
          description: "Target region",
          required: true,
        }),
      },
      ackPolicy: "Immediate",
      handler: ({ options }) =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;
          const rawTarget = options["target"];
          const target = Predicate.isString(rawTarget) ? rawTarget : "default";

          yield* responder.reply(`pong:${target}`);
        }),
    });

    const openModal = Command.slash({
      name: "feedback",
      description: "Open feedback modal",
      ackPolicy: "Immediate",
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.modal({
            customId: "c1:feedback",
            title: "Feedback",
            components: [],
          });
        }),
    });

    const bodies = ping.toCreateApplicationCommandBodies();
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.name).toBe("ping");
    expect(bodies[0]?.type).toBe(ApplicationCommandType.enums.ChatInput);

    const registry = await Effect.runPromise(RouteRegistry.make([ping, openModal]));
    const dispatcher = InteractionDispatcher.make(registry);

    const replyResult = await Effect.runPromise(
      dispatcher.dispatch(
        makeSlashInteraction("ping", [
          {
            name: "target",
            type: ApplicationCommandOptionType.enums.String,
            value: "sgp",
          },
        ]),
      ),
    );

    expect(replyResult.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);

    const modalResult = await Effect.runPromise(
      dispatcher.dispatch(makeSlashInteraction("feedback")),
    );

    expect(modalResult.type).toBe(InteractionCallbackType.enums.Modal);
  });

  it("returns immediate ACK for Defer and runs Phase 2 followup with DeferredResponder and FollowupResponder", async () => {
    const edits: Array<string> = [];
    const followups: Array<string> = [];

    const adapter: FollowupAdapter = {
      editReply: (payload) =>
        Effect.sync(() => {
          edits.push(formatCapturedPayload(payload));
        }),
      followup: (payload) =>
        Effect.sync(() => {
          followups.push(Predicate.isString(payload) ? payload : JSON.stringify(payload));
        }),
    };

    const report = Command.slash({
      name: "report",
      description: "Generate deferred report",
      ackPolicy: "DeferEphemeral",
      handler: () =>
        Effect.gen(function* () {
          const deferred = yield* DeferredResponder;
          const followup = yield* FollowupResponder;

          yield* deferred.editReply("Report ready");
          yield* followup.followup("Extra details");
        }),
    });

    const registry = await Effect.runPromise(RouteRegistry.make([report]));

    const dispatcher = InteractionDispatcher.make(registry, {
      followupAdapter: () => adapter,
    });

    const dispatchWithFollowup = dispatcher.dispatchWithFollowup;
    expect(dispatchWithFollowup).toBeDefined();

    if (dispatchWithFollowup !== undefined) {
      const result = await Effect.runPromise(dispatchWithFollowup(makeSlashInteraction("report")));

      expect(result.body.type).toBe(InteractionCallbackType.enums.DeferredChannelMessageWithSource);
      expect(Option.isSome(result.followup)).toBe(true);

      if (Option.isSome(result.followup)) {
        await Effect.runPromise(result.followup.value);
      }
    }

    expect(edits).toEqual(["Report ready"]);
    expect(followups).toEqual(["Extra details"]);
  });

  it("sends single-shot fallback error edit with Reference ID when deferred handler defects", async () => {
    const edits: Array<string> = [];
    const logLines: Array<string> = [];

    const jsonLogger = StructuredJsonLogger.make({ service: "conducord-test" });

    const collector = Logger.make((options) => {
      logLines.push(jsonLogger.log(options));
    });

    const adapter: FollowupAdapter = {
      editReply: (payload) =>
        Effect.sync(() => {
          edits.push(formatCapturedPayload(payload));
        }),
      followup: () => Effect.void,
    };

    const crash = Command.slash({
      name: "crash",
      description: "Simulate defect",
      ackPolicy: "Defer",
      handler: () => Effect.die(new Error("boom")),
    });

    const registry = await Effect.runPromise(RouteRegistry.make([crash]));

    const dispatcher = InteractionDispatcher.make(registry, {
      followupAdapter: () => adapter,
    });

    const dispatchWithFollowup = dispatcher.dispatchWithFollowup;

    if (dispatchWithFollowup !== undefined) {
      const result = await Effect.runPromise(dispatchWithFollowup(makeSlashInteraction("crash")));

      if (Option.isSome(result.followup)) {
        await Effect.runPromise(
          result.followup.value.pipe(Effect.provide(Logger.layer([collector]))),
        );
      }
    }

    expect(edits).toHaveLength(1);
    expect(edits[0]).toContain("Something went wrong while handling this interaction.");
    expect(edits[0]).toContain("Reference ID: `");
    expect(logLines.some((line) => line.includes('"trace_id":'))).toBe(true);
  });

  it("enforces AckPolicyViolationError on DeferUpdate slash command and silent Immediate handler", async () => {
    const invalidPolicy = Command.slash({
      name: "bad-policy",
      description: "Invalid DeferUpdate on slash",
      ackPolicy: "DeferUpdate",
      handler: () => Effect.void,
    });

    const silentImmediate = Command.slash({
      name: "silent",
      description: "Immediate without reply",
      ackPolicy: "Immediate",
      handler: () => Effect.void,
    });

    const registry = await Effect.runPromise(RouteRegistry.make([invalidPolicy, silentImmediate]));
    const dispatcher = InteractionDispatcher.make(registry);

    const policyExit = await Effect.runPromiseExit(
      dispatcher.dispatch(makeSlashInteraction("bad-policy")),
    );

    expect(Exit.isFailure(policyExit)).toBe(true);

    const silentExit = await Effect.runPromiseExit(
      dispatcher.dispatch(makeSlashInteraction("silent")),
    );

    expect(Exit.isFailure(silentExit)).toBe(true);
  });

  it("supports Middleware.make ordering, R enrichment, and typed short-circuiting", async () => {
    const trace: Array<string> = [];

    const enrichActor = Middleware.make<CurrentActor>({
      name: "enrich-actor",
      run: (_ctx, next) => {
        trace.push("before:enrich");

        return next.pipe(
          Effect.provideService(CurrentActor, { role: "admin" }),
          Effect.tap(() =>
            Effect.sync(() => {
              trace.push("after:enrich");
            }),
          ),
        );
      },
    });

    const denyAll = Middleware.make<never, UnauthorizedError>({
      name: "deny-all",
      run: () => Effect.fail(new UnauthorizedError({ reason: "forbidden" })),
    });

    const allowed = Command.slash({
      name: "whoami",
      description: "Read enriched service",
      ackPolicy: "Immediate",
      middleware: [enrichActor],
      handler: () =>
        Effect.gen(function* () {
          const actor = yield* CurrentActor;
          const responder = yield* InitialResponder;

          trace.push(`handler:${actor.role}`);
          yield* responder.reply(`role:${actor.role}`);
        }),
    });

    const blocked = Command.slash({
      name: "secret",
      description: "Blocked by middleware",
      ackPolicy: "Immediate",
      middleware: [denyAll],
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;
          trace.push("handler:secret");
          yield* responder.reply("never");
        }),
    });

    const deniedReasons: Array<string> = [];
    const registry = await Effect.runPromise(RouteRegistry.make([allowed, blocked]));

    const dispatcher = InteractionDispatcher.make(registry, {
      onError: ({ cause }) => {
        const failure = Cause.findErrorOption(cause);

        Option.match(failure, {
          onNone: () => {},
          onSome: (err) => {
            Match.value(err).pipe(
              Match.tag("UnauthorizedError", (unauthorized) => {
                deniedReasons.push(unauthorized.reason);
              }),
              Match.orElse(() => {}),
            );
          },
        });

        return "Access denied";
      },
    });

    await Effect.runPromise(dispatcher.dispatch(makeSlashInteraction("whoami")));
    expect(trace).toEqual(["before:enrich", "handler:admin", "after:enrich"]);

    const deniedBody = await Effect.runPromise(dispatcher.dispatch(makeSlashInteraction("secret")));

    expect(trace).toEqual(["before:enrich", "handler:admin", "after:enrich"]);
    expect(deniedReasons).toEqual(["forbidden"]);
    expect(deniedBody.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);

    if (deniedBody.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
      expect(deniedBody.data.content).toBe("Access denied");
      expect(
        Option.exists(Option.fromUndefinedOr(deniedBody.data.flags), (flags) =>
          flags.has("Ephemeral"),
        ),
      ).toBe(true);
    }
  });

  it("round-trips Action.make link -> custom_id dispatch and merges GatewayEventBitSet", async () => {
    const edits: Array<string> = [];

    const adapter: FollowupAdapter = {
      editReply: (payload) =>
        Effect.sync(() => {
          edits.push(formatCapturedPayload(payload));
        }),
      followup: () => Effect.void,
    };

    const approve = Action.button({
      id: "approve",
      params: [Schema.String],
      ackPolicy: "DeferUpdate",
      handler: ({ params }) =>
        Effect.gen(function* () {
          const deferred = yield* DeferredResponder;
          const ticketId = params[0];

          yield* deferred.editReply(`approved:${ticketId}`);
        }),
    });

    const onMessage = Event.make({
      event: "MessageCreate",
      handler: () => Effect.void,
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [approve, onMessage],
        appLayer: Layer.empty,
      }),
    );

    const eventsBitSet = app.registry.requiredGatewayEvents();
    expect(eventsBitSet.has("InteractionCreate")).toBe(true);
    expect(eventsBitSet.has("MessageCreate")).toBe(true);

    const customId = await Effect.runPromise(approve.customId(["ticket:42"]));
    expect(String(customId)).toBe("c1:approve:ticket\\:42");

    const dispatcher = InteractionDispatcher.make(app.registry, {
      followupAdapter: () => adapter,
    });

    const dispatchWithFollowup = dispatcher.dispatchWithFollowup;

    if (dispatchWithFollowup !== undefined) {
      const result = await Effect.runPromise(
        dispatchWithFollowup(makeComponentInteraction(customId)),
      );

      expect(result.body.type).toBe(InteractionCallbackType.enums.DeferredUpdateMessage);

      if (Option.isSome(result.followup)) {
        await Effect.runPromise(result.followup.value);
      }
    }

    expect(edits).toEqual(["approved:ticket:42"]);
  });

  it("returns ephemeral ChannelMessageWithSource formatted by onError when Immediate handler fails with typed error", async () => {
    const logLines: Array<string> = [];
    const jsonLogger = StructuredJsonLogger.make({ service: "conducord-test" });

    const collector = Logger.make((options) => {
      logLines.push(jsonLogger.log(options));
    });

    const failImmediate = Command.slash({
      name: "forbidden-action",
      description: "Fails with typed error in Immediate mode",
      ackPolicy: "Immediate",
      handler: () => Effect.fail(new UnauthorizedError({ reason: "missing-role" })),
    });

    const registry = await Effect.runPromise(RouteRegistry.make([failImmediate]));

    const dispatcher = InteractionDispatcher.make(registry, {
      onError: ({ cause, traceId }) => {
        const reason = Option.match(Cause.findErrorOption(cause), {
          onNone: () => "unknown",
          onSome: (err) =>
            Match.value(err).pipe(
              Match.tag("UnauthorizedError", (unauthorized) => unauthorized.reason),
              Match.orElse((other) => other._tag),
            ),
        });

        const suffix = Option.match(traceId, {
          onNone: () => "",
          onSome: (id) => ` (${id})`,
        });

        return {
          content: `Denied: ${reason}${suffix}`,
        };
      },
    });

    const dispatchWithFollowup = Option.fromUndefinedOr(dispatcher.dispatchWithFollowup);
    expect(Option.isSome(dispatchWithFollowup)).toBe(true);

    if (Option.isSome(dispatchWithFollowup)) {
      const result = await Effect.runPromise(
        dispatchWithFollowup
          .value(makeSlashInteraction("forbidden-action"))
          .pipe(Effect.provide(Logger.layer([collector]))),
      );

      expect(Option.isNone(result.followup)).toBe(true);
      expect(result.body.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);

      if (result.body.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
        expect(result.body.data.content).toContain("Denied: missing-role (");
        expect(
          Option.exists(Option.fromUndefinedOr(result.body.data.flags), (flags) =>
            flags.has("Ephemeral"),
          ),
        ).toBe(true);
      }
    }

    expect(logLines.some((line) => line.includes('"trace_id":'))).toBe(true);
    expect(logLines.some((line) => line.includes("Immediate interaction handler failed"))).toBe(
      true,
    );
  });

  it("returns default ephemeral fallback with Reference ID when Immediate handler defects", async () => {
    const logLines: Array<string> = [];
    const jsonLogger = StructuredJsonLogger.make({ service: "conducord-test" });

    const collector = Logger.make((options) => {
      logLines.push(jsonLogger.log(options));
    });

    const crashImmediate = Command.slash({
      name: "crash-immediate",
      description: "Defects in Immediate mode",
      ackPolicy: "Immediate",
      handler: () => Effect.die(new Error("immediate boom")),
    });

    const registry = await Effect.runPromise(RouteRegistry.make([crashImmediate]));
    const dispatcher = InteractionDispatcher.make(registry);

    const dispatchWithFollowup = Option.fromUndefinedOr(dispatcher.dispatchWithFollowup);
    expect(Option.isSome(dispatchWithFollowup)).toBe(true);

    if (Option.isSome(dispatchWithFollowup)) {
      const result = await Effect.runPromise(
        dispatchWithFollowup
          .value(makeSlashInteraction("crash-immediate"))
          .pipe(Effect.provide(Logger.layer([collector]))),
      );

      expect(Option.isNone(result.followup)).toBe(true);
      expect(result.body.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);

      if (result.body.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
        expect(result.body.data.content).toContain(
          "Something went wrong while handling this interaction.",
        );
        expect(result.body.data.content).toContain("Reference ID: `");
        expect(
          Option.exists(Option.fromUndefinedOr(result.body.data.flags), (flags) =>
            flags.has("Ephemeral"),
          ),
        ).toBe(true);
      }
    }

    expect(logLines.some((line) => line.includes('"trace_id":'))).toBe(true);
    expect(logLines.some((line) => line.includes("Immediate interaction handler failed"))).toBe(
      true,
    );
  });
});
