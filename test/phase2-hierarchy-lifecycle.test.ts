import { MOCK_MESSAGE } from "./helpers/mock-message";
import { describe, expect, it } from "bun:test";
import { Cause, Context, Effect, Exit, Layer, Match, Option, Predicate, Schema } from "effect";
import { ApplicationIntegrationType } from "effecord/model/application";
import {
  ApplicationCommandOptionType,
  ApplicationCommandType,
  Interaction,
  InteractionCallbackType,
  InteractionContextType,
  InteractionType,
} from "effecord/model/interaction";
import {
  AckPolicyViolationError,
  Action,
  Command,
  CommandGroup,
  SubcommandGroup,
  CommandHierarchyError,
  CommandOption,
  Conducord,
  DeferredResponder,
  FollowupResponder,
  InitialResponder,
  InteractionDispatcher,
  Middleware,
  Plugin,
  GuardError,
  RouteCollisionError,
  RouteRegistry,
  type FollowupAdapter,
} from "../src/index";

const decodeInteraction = Schema.decodeSync(Interaction);

const makeSubcommandInteraction = (
  rootName: string,
  subcommandName: string,
  options: ReadonlyArray<{ readonly name: string; readonly type: 3; readonly value: string }> = [],
): Interaction =>
  decodeInteraction({
    id: "100000000000000101",
    application_id: "200000000000000002",
    type: InteractionType.enums.ApplicationCommand,
    token: "test-sub-token",
    version: 1,
    data: {
      id: "300000000000000003",
      name: rootName,
      type: ApplicationCommandType.enums.ChatInput,
      options: [
        {
          name: subcommandName,
          type: ApplicationCommandOptionType.enums.SubCommand,
          options: [...options],
        },
      ],
    },
  });

const makeSubcommandGroupInteraction = (
  rootName: string,
  groupName: string,
  subcommandName: string,
  options: ReadonlyArray<{ readonly name: string; readonly type: 3; readonly value: string }> = [],
): Interaction =>
  decodeInteraction({
    id: "100000000000000102",
    application_id: "200000000000000002",
    type: InteractionType.enums.ApplicationCommand,
    token: "test-group-token",
    version: 1,
    data: {
      id: "300000000000000003",
      name: rootName,
      type: ApplicationCommandType.enums.ChatInput,
      options: [
        {
          name: groupName,
          type: ApplicationCommandOptionType.enums.SubCommandGroup,
          options: [
            {
              name: subcommandName,
              type: ApplicationCommandOptionType.enums.SubCommand,
              options: [...options],
            },
          ],
        },
      ],
    },
  });

const makeButtonInteraction = (customId: string): Interaction =>
  decodeInteraction({
    id: "100000000000000103",
    application_id: "200000000000000002",
    type: InteractionType.enums.MessageComponent,
    token: "test-btn-token",
    version: 1,
    data: {
      custom_id: customId,
      component_type: 2,
    },
    message: {
      id: "500000000000000005",
      channel_id: "600000000000000006",
      author: {
        id: "700000000000000007",
        username: "conducord",
        discriminator: "0000",
        global_name: null,
        avatar: null,
      },
      content: "Original",
      timestamp: "2026-01-01T00:00:00.000Z",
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
  });

class GuildConfig extends Context.Service<
  GuildConfig,
  { readonly ephemeral: boolean; readonly modRoleId: string }
>()("test/GuildConfig") {}

class AuditContext extends Context.Service<AuditContext, { readonly tag: string }>()(
  "test/AuditContext",
) {}

describe("Phase 2 command hierarchy, pre-ack/post-ack middleware, and dynamic ackPolicy", () => {
  it("compiles and dispatches mixed depth-2 and depth-3 groups with unbound commands and ordered pre-ack/post-ack middleware", async () => {
    const trace: Array<string> = [];

    const appPre = Middleware.make<GuildConfig>({
      name: "app-pre",
      phase: "pre-ack",
      run: (_invocation, next) =>
        Effect.suspend(() => {
          trace.push("pre:app");

          return next.pipe(
            Effect.provideService(GuildConfig, { ephemeral: true, modRoleId: "role-1" }),
          );
        }),
    });

    const appPost = Middleware.make<never>({
      name: "app-post",
      phase: "post-ack",
      run: (_invocation, next) =>
        Effect.suspend(() => {
          trace.push("post:app");

          return next;
        }),
    });

    const pluginPre = Middleware.make<never>({
      name: "plugin-pre",
      phase: "pre-ack",
      run: (_invocation, next) =>
        Effect.suspend(() => {
          trace.push("pre:plugin");

          return next;
        }),
    });

    const rootMeta = CommandGroup.meta({
      description: "Moderation commands",
      descriptionLocalizations: { vi: "Lenh kiem duyet" },
      middleware: [
        Middleware.make<never>({
          name: "root-pre",
          phase: "pre-ack",
          run: (_invocation, next) =>
            Effect.suspend(() => {
              trace.push("pre:root");

              return next;
            }),
        }),
        Middleware.make<AuditContext>({
          name: "root-post",
          phase: "post-ack",
          run: (_invocation, next) =>
            Effect.suspend(() => {
              trace.push("post:root");

              return next.pipe(Effect.provideService(AuditContext, { tag: "mod-audit" }));
            }),
        }),
      ],
    });

    const roleMeta = SubcommandGroup.meta({
      description: "Role management",
      middleware: [
        Middleware.make<never>({
          name: "subgroup-pre",
          phase: "pre-ack",
          run: (_invocation, next) =>
            Effect.suspend(() => {
              trace.push("pre:subgroup");

              return next;
            }),
        }),
        Middleware.make<never>({
          name: "subgroup-post",
          phase: "post-ack",
          run: (_invocation, next) =>
            Effect.suspend(() => {
              trace.push("post:subgroup");

              return next;
            }),
        }),
      ],
    });

    const unboundKick = Command.subcommand({
      description: "Kick a member",
      ackPolicy: "Immediate",
      options: {
        reason: CommandOption.string({ description: "Kick reason", required: true }),
      },
      handler: ({ invocation, options }) =>
        Effect.gen(function* () {
          trace.push(`kick:${invocation.routeKey}:${options.reason}`);

          const initial = yield* InitialResponder;

          yield* initial.reply(`Kicked: ${options.reason}`);
        }),
    });

    const unboundRoleAdd = Command.subcommand({
      description: "Add a role",
      ackPolicy: () =>
        Effect.gen(function* () {
          const cfg = yield* GuildConfig;

          trace.push(`ackPolicy:${String(cfg.ephemeral)}`);

          return cfg.ephemeral ? "DeferEphemeral" : "Defer";
        }),
      middleware: [
        Middleware.make<never>({
          name: "leaf-pre",
          phase: "pre-ack",
          run: (_invocation, next) =>
            Effect.suspend(() => {
              trace.push("pre:leaf");

              return next;
            }),
        }),
        Middleware.make<never>({
          name: "leaf-post",
          phase: "post-ack",
          run: (_invocation, next) =>
            Effect.suspend(() => {
              trace.push("post:leaf");

              return next;
            }),
        }),
      ],
      options: {
        role: CommandOption.string({ description: "Role name", required: true }),
      },
      handler: ({ invocation, options }) =>
        Effect.gen(function* () {
          const cfg = yield* GuildConfig;
          const audit = yield* AuditContext;
          const deferred = yield* DeferredResponder;

          trace.push(
            `handler:${invocation.routeKey}:${options.role}:${cfg.modRoleId}:${audit.tag}`,
          );
          yield* deferred.editReply(`Added ${options.role}`);
        }),
    });

    const modGroup = CommandGroup.make({
      name: "mod",
      meta: rootMeta,
      subcommands: [
        Command.bindName(unboundKick, "kick"),
        SubcommandGroup.make({
          name: "role",
          meta: roleMeta,
          subcommands: [Command.bindName(unboundRoleAdd, "add")],
        }),
      ],
    });

    const plugin = Plugin.make({
      name: "mod-plugin",
      middleware: [pluginPre],
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [modGroup],
        plugins: [plugin],
        middleware: [appPre, appPost],
        appLayer: Layer.empty,
        commandDefaults: {
          integrationTypes: [ApplicationIntegrationType.enums.GuildInstall],
          contexts: [InteractionContextType.enums.Guild],
        },
      }),
    );

    const bodies = app.registry.toApplicationCommands();

    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.name).toBe("mod");
    expect(bodies[0]?.integrationTypes).toEqual([ApplicationIntegrationType.enums.GuildInstall]);

    if (bodies[0] !== undefined && bodies[0].type === ApplicationCommandType.enums.ChatInput) {
      expect(bodies[0].options).toHaveLength(2);
      expect(bodies[0].options?.[0]?.type).toBe(ApplicationCommandOptionType.enums.SubCommand);
      expect(bodies[0].options?.[0]?.name).toBe("kick");
      expect(bodies[0].options?.[1]?.type).toBe(ApplicationCommandOptionType.enums.SubCommandGroup);
      expect(bodies[0].options?.[1]?.name).toBe("role");
      expect(bodies[0].options?.[1]?.options?.[0]?.name).toBe("add");
    }

    const edits: Array<string> = [];

    const adapter: FollowupAdapter = {
      editReply: (payload) =>
        Effect.sync(() => {
          edits.push(Predicate.isString(payload) ? payload : JSON.stringify(payload));

          return MOCK_MESSAGE;
        }),
      followup: () => Effect.succeed(MOCK_MESSAGE),
    };

    const dispatcher = InteractionDispatcher.make(app.registry, {
      followupAdapter: () => adapter,
    });

    const dispatchWithFollowup = Option.getOrThrow(
      Option.fromUndefinedOr(dispatcher.dispatchWithFollowup),
    );

    const result = await Effect.runPromise(
      dispatchWithFollowup(
        makeSubcommandGroupInteraction("mod", "role", "add", [
          { name: "role", type: 3, value: "Helper" },
        ]),
      ),
    );

    expect(result.body.type).toBe(InteractionCallbackType.enums.DeferredChannelMessageWithSource);
    expect(Option.isSome(result.followup)).toBe(true);

    if (Option.isSome(result.followup)) {
      await Effect.runPromise(result.followup.value);
    }

    expect(trace).toEqual([
      "pre:app",
      "pre:plugin",
      "pre:root",
      "pre:subgroup",
      "pre:leaf",
      "ackPolicy:true",
      "post:app",
      "post:root",
      "post:subgroup",
      "post:leaf",
      "handler:slash:mod role add:Helper:role-1:mod-audit",
    ]);
    expect(edits).toEqual(["Added Helper"]);

    trace.length = 0;

    const kickResult = await Effect.runPromise(
      dispatchWithFollowup(
        makeSubcommandInteraction("mod", "kick", [{ name: "reason", type: 3, value: "spam" }]),
      ),
    );

    expect(kickResult.body.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
    expect(trace).toContain("kick:slash:mod kick:spam");
  });

  it("aborts with immediate ephemeral onError when pre-ack guard fails before any public Defer", async () => {
    let ackPolicyCalled = false;
    let handlerCalled = false;

    const modGuard = Middleware.make<never, GuardError>({
      name: "require-mod",
      phase: "pre-ack",
      run: () =>
        Effect.fail(
          new GuardError({
            code: "missing_mod_role",
            message: "You need the Moderator role.",
            retryAfterMs: Option.none(),
          }),
        ),
    });

    const deferredCmd = Command.slash({
      name: "purge",
      description: "Purge messages",
      middleware: [modGuard],
      ackPolicy: () =>
        Effect.sync(() => {
          ackPolicyCalled = true;

          return "Defer" as const;
        }),
      handler: () =>
        Effect.sync(() => {
          handlerCalled = true;
        }),
    });

    const registry = await Effect.runPromise(RouteRegistry.make([deferredCmd]));

    const dispatcher = InteractionDispatcher.make(registry, {
      onError: ({ cause }) => {
        const err = Cause.squash(cause);

        return err instanceof GuardError ? err.message : "Error";
      },
    });

    const dispatchWithFollowup = Option.getOrThrow(
      Option.fromUndefinedOr(dispatcher.dispatchWithFollowup),
    );

    const interaction = decodeInteraction({
      id: "100000000000000104",
      application_id: "200000000000000002",
      type: InteractionType.enums.ApplicationCommand,
      token: "test-guard-token",
      version: 1,
      data: {
        id: "300000000000000003",
        name: "purge",
        type: ApplicationCommandType.enums.ChatInput,
        options: [],
      },
    });

    const result = await Effect.runPromise(dispatchWithFollowup(interaction));

    expect(ackPolicyCalled).toBe(false);
    expect(handlerCalled).toBe(false);
    expect(Option.isNone(result.followup)).toBe(true);
    expect(result.body.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);

    if (result.body.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
      expect(result.body.data.content).toBe("You need the Moderator role.");
    }
  });

  it("catches dynamic ackPolicy failures via onError instead of throwing unhandled errors", async () => {
    const failingAckCmd = Command.slash({
      name: "flaky-ack",
      description: "Dynamic ackPolicy that fails",
      ackPolicy: () =>
        Effect.fail(
          new GuardError({
            code: "config_unavailable",
            message: "Guild settings unavailable",
            retryAfterMs: Option.none(),
          }),
        ),
      handler: () => Effect.void,
    });

    const registry = await Effect.runPromise(RouteRegistry.make([failingAckCmd]));

    const dispatcher = InteractionDispatcher.make(registry, {
      onError: ({ cause }) => {
        const err = Cause.squash(cause);

        return err instanceof GuardError ? err.message : "Unexpected";
      },
    });

    const interaction = decodeInteraction({
      id: "100000000000000105",
      application_id: "200000000000000002",
      type: InteractionType.enums.ApplicationCommand,
      token: "test-flaky-token",
      version: 1,
      data: {
        id: "300000000000000003",
        name: "flaky-ack",
        type: ApplicationCommandType.enums.ChatInput,
        options: [],
      },
    });

    const body = await Effect.runPromise(dispatcher.dispatch(interaction));

    expect(body.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);

    if (body.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
      expect(body.data.content).toBe("Guild settings unavailable");
    }
  });

  it("supports dynamic Immediate vs DeferUpdate branching on Action.make with live FollowupResponder during Immediate", async () => {
    const followups: Array<string> = [];
    const edits: Array<string> = [];

    const toolAction = Action.button({
      id: "gisttool",
      params: [Schema.String],
      ackPolicy: (invocation) =>
        Effect.succeed(
          Match.value(invocation).pipe(
            Match.tag("ComponentInvocation", (comp) => comp.rawParams[0] === "modal"),
            Match.orElse(() => false),
          )
            ? "Immediate"
            : "DeferUpdate",
        ),
      handler: ({ params }) =>
        Effect.gen(function* () {
          const [mode] = params;

          if (mode === "modal") {
            const initial = yield* InitialResponder;
            const followup = yield* FollowupResponder;

            yield* initial.reply("Opened immediate branch");
            yield* followup.followup("Immediate followup ping");

            return;
          }

          const deferred = yield* DeferredResponder;

          yield* deferred.editReply("Updated deferred branch");
        }),
    });

    const registry = await Effect.runPromise(RouteRegistry.make([toolAction]));

    const adapter: FollowupAdapter = {
      editReply: (payload) =>
        Effect.sync(() => {
          edits.push(Predicate.isString(payload) ? payload : JSON.stringify(payload));

          return MOCK_MESSAGE;
        }),
      followup: (payload) =>
        Effect.sync(() => {
          followups.push(Predicate.isString(payload) ? payload : JSON.stringify(payload));

          return MOCK_MESSAGE;
        }),
    };

    const dispatcher = InteractionDispatcher.make(registry, {
      followupAdapter: () => adapter,
    });

    const dispatchWithFollowup = Option.getOrThrow(
      Option.fromUndefinedOr(dispatcher.dispatchWithFollowup),
    );

    const modalCustomId = await Effect.runPromise(toolAction.customId(["modal"]));

    const immediateRes = await Effect.runPromise(
      dispatchWithFollowup(makeButtonInteraction(modalCustomId)),
    );

    expect(immediateRes.body.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
    expect(followups).toEqual(["Immediate followup ping"]);

    const deferCustomId = await Effect.runPromise(toolAction.customId(["refresh"]));

    const deferredRes = await Effect.runPromise(
      dispatchWithFollowup(makeButtonInteraction(deferCustomId)),
    );

    expect(deferredRes.body.type).toBe(InteractionCallbackType.enums.DeferredUpdateMessage);

    if (Option.isSome(deferredRes.followup)) {
      await Effect.runPromise(deferredRes.followup.value);
    }

    expect(edits).toEqual(["Updated deferred branch"]);
  });

  it("validates hierarchy invariants in RouteRegistry.make and preserves context-menu pass-through on Command.bindName", async () => {
    const contextMenu = Command.messageMenu({
      name: "Report Message",
      handler: () => Effect.void,
    });

    const collectedContextMenu = Command.collectRouteModule(
      { default: contextMenu },
      "report-message",
    );

    expect(collectedContextMenu[0]?.name).toBe("Report Message");

    const dupLeaf1 = Command.subcommand({
      name: "dup",
      description: "First",
      handler: () => Effect.void,
    });

    const dupLeaf2 = Command.subcommand({
      name: "dup",
      description: "Second",
      handler: () => Effect.void,
    });

    const badGroup = CommandGroup.make({
      name: "tools",
      description: "Tools",
      subcommands: [dupLeaf1, dupLeaf2],
    });

    const dupExit = await Effect.runPromiseExit(RouteRegistry.make([badGroup]));

    expect(Exit.isFailure(dupExit)).toBe(true);

    if (Exit.isFailure(dupExit)) {
      expect(Cause.squash(dupExit.cause)).toBeInstanceOf(CommandHierarchyError);
    }

    const rootLeaf = Command.slash({
      name: "tools",
      description: "Root tools",
      handler: () => Effect.void,
    });

    const goodGroup = CommandGroup.make({
      name: "tools",
      description: "Tools group",
      subcommands: [dupLeaf1],
    });

    const collisionExit = await Effect.runPromiseExit(RouteRegistry.make([rootLeaf, goodGroup]));

    expect(Exit.isFailure(collisionExit)).toBe(true);

    if (Exit.isFailure(collisionExit)) {
      expect(Cause.squash(collisionExit.cause)).toBeInstanceOf(RouteCollisionError);
    }
  });

  it("enforces compile-time safety for unbound commands, depth cap, top-level metadata, and pre-ack/post-ack separation", () => {
    const typeChecks = () => {
      const unbound = Command.subcommand({
        description: "Unbound leaf",
        handler: () => Effect.void,
      });

      const topLevelOnly = Command.slash({
        name: "top",
        description: "Has top-level metadata",
        integrationTypes: [ApplicationIntegrationType.enums.GuildInstall],
        handler: () => Effect.void,
      });

      const validLeaf = Command.subcommand({
        name: "leaf",
        description: "Valid leaf",
        handler: () => Effect.void,
      });

      const subGroup = SubcommandGroup.make({
        name: "sub",
        description: "Subgroup",
        subcommands: [validLeaf],
      });

      const _invalidUnboundApp = Conducord.make({
        // @ts-expect-error UnboundCommandRouteDefinition is excluded from Conducord.make
        routes: [unbound],
        appLayer: Layer.empty,
      });

      CommandGroup.make({
        name: "grp",
        description: "Group",
        // @ts-expect-error UnboundCommandRouteDefinition must be bound via Command.bindName
        subcommands: [unbound],
      });

      CommandGroup.make({
        name: "grp2",
        description: "Group",
        // @ts-expect-error TopLevelCommandRouteDefinition cannot be nested in Command.group
        subcommands: [topLevelOnly],
      });

      SubcommandGroup.make({
        name: "nested",
        description: "Cannot nest subgroup inside subgroup",
        // @ts-expect-error depth > 3 is unrepresentable
        subcommands: [subGroup],
      });

      Middleware.make<never, AckPolicyViolationError, InitialResponder>({
        name: "bad-pre-ack-responder",
        // @ts-expect-error pre-ack middleware cannot require responders
        phase: "pre-ack",
        run: (_inv, next) =>
          Effect.gen(function* () {
            const initial = yield* InitialResponder;

            yield* initial.reply("nope");
            yield* next;
          }),
      });

      Middleware.make<never, AckPolicyViolationError, InitialResponder>({
        name: "bad-all-scope-responder",
        // @ts-expect-error scope: "all" middleware cannot require responders
        scope: "all",
        run: (_inv, next) =>
          Effect.gen(function* () {
            const initial = yield* InitialResponder;

            yield* initial.reply("nope");
            yield* next;
          }),
      });

      // @ts-expect-error omitting scope when requiring a responder must fail instead of defaulting runtime scope to "all"
      Middleware.make<never, AckPolicyViolationError, InitialResponder>({
        name: "bad-omitted-scope-responder",
        run: (_inv, next) =>
          Effect.gen(function* () {
            const initial = yield* InitialResponder;

            yield* initial.reply("nope");
            yield* next;
          }),
      });

      const validExecuteResponderMw = Middleware.make<
        never,
        AckPolicyViolationError,
        InitialResponder
      >({
        name: "valid-execute-scope-responder",
        scope: "execute",
        run: (_inv, next) =>
          Effect.gen(function* () {
            const initial = yield* InitialResponder;

            yield* initial.reply("ok");
            yield* next;
          }),
      });

      expect(validExecuteResponderMw.scope).toBe("execute");

      const postAckProvidesConfig = Middleware.make<GuildConfig>({
        name: "post-ack-config",
        phase: "post-ack",
        run: (_inv, next) =>
          next.pipe(Effect.provideService(GuildConfig, { ephemeral: true, modRoleId: "1" })),
      });

      const cmdNeedsConfigInAck = Command.slash({
        name: "needs-pre",
        description: "Requires GuildConfig in ackPolicy",
        middleware: [postAckProvidesConfig],
        ackPolicy: () =>
          Effect.gen(function* () {
            const cfg = yield* GuildConfig;

            return cfg.ephemeral ? "DeferEphemeral" : "Defer";
          }),
        handler: () => Effect.void,
      });

      const app = Conducord.make({
        routes: [cmdNeedsConfigInAck],
        appLayer: Layer.empty,
      });

      const _mustRequireGuildConfig: Effect.Effect<
        { readonly kind: "ConducordApp"; readonly registry: RouteRegistry<never, GuildConfig> },
        RouteCollisionError | CommandHierarchyError
      > = app;

      return [_invalidUnboundApp, _mustRequireGuildConfig] as const;
    };

    expect(Predicate.isFunction(typeChecks)).toBe(true);
  });

  it("preserves Phase 2 conducord.handler span parentage while propagating pre-ack services", async () => {
    const preAckConfig = Middleware.make<GuildConfig>({
      name: "pre-ack-span-test",
      phase: "pre-ack",
      run: (_inv, next) =>
        next.pipe(Effect.provideService(GuildConfig, { ephemeral: false, modRoleId: "42" })),
    });

    let observedModRoleId = "";
    let observedHandlerSpanName = "";
    let observedHandlerSpanStatus = "";
    let observedInteractionSpanName = "";

    const deferredCmd = Command.slash({
      name: "spantest",
      description: "Verifies Phase 2 span nesting",
      ackPolicy: "Defer",
      middleware: [preAckConfig],
      handler: () =>
        Effect.gen(function* () {
          const cfg = yield* GuildConfig;
          const deferred = yield* DeferredResponder;

          observedModRoleId = cfg.modRoleId;

          yield* Effect.gen(function* () {
            const childSpan = yield* Effect.currentSpan;

            if (
              Option.isSome(childSpan.parent) &&
              Predicate.isTagged("Span")(childSpan.parent.value)
            ) {
              observedHandlerSpanName = childSpan.parent.value.name;
              observedHandlerSpanStatus = childSpan.parent.value.status._tag;

              if (
                Option.isSome(childSpan.parent.value.parent) &&
                Predicate.isTagged("Span")(childSpan.parent.value.parent.value)
              ) {
                observedInteractionSpanName = childSpan.parent.value.parent.value.name;
              }
            }
          }).pipe(Effect.withSpan("child.work"));

          yield* deferred.editReply("done");
        }),
    });

    const registry = await Effect.runPromise(RouteRegistry.make([deferredCmd]));

    const adapter: FollowupAdapter = {
      editReply: () => Effect.succeed(MOCK_MESSAGE),
      followup: () => Effect.succeed(MOCK_MESSAGE),
    };

    const dispatcher = InteractionDispatcher.make(registry, {
      followupAdapter: () => adapter,
    });

    const dispatchWithFollowup = Option.getOrThrow(
      Option.fromUndefinedOr(dispatcher.dispatchWithFollowup),
    );

    const res = await Effect.runPromise(
      dispatchWithFollowup(
        decodeInteraction({
          id: "100000000000000199",
          application_id: "200000000000000002",
          type: InteractionType.enums.ApplicationCommand,
          token: "test-span-token",
          version: 1,
          data: {
            id: "300000000000000003",
            name: "spantest",
            type: ApplicationCommandType.enums.ChatInput,
            options: [],
          },
        }),
      ),
    );

    expect(res.body.type).toBe(InteractionCallbackType.enums.DeferredChannelMessageWithSource);
    expect(Option.isSome(res.followup)).toBe(true);

    if (Option.isSome(res.followup)) {
      await Effect.runPromise(res.followup.value);
    }

    expect(observedModRoleId).toBe("42");
    expect(observedHandlerSpanName).toBe("conducord.handler");
    expect(observedHandlerSpanStatus).toBe("Started");
    expect(observedInteractionSpanName).toBe("conducord.interaction");
  });
});
