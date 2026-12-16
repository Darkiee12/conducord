import { describe, expect, it } from "bun:test";
import { Cause, Context, Effect, Layer, Option, Schema } from "effect";
import { ApplicationIntegrationType } from "effecord/model/application";
import {
  ApplicationCommandType,
  Interaction,
  InteractionCallbackType,
  InteractionContextType,
  InteractionType,
} from "effecord/model/interaction";
import { Permission } from "effecord/model/permission";
import {
  Command,
  CommandOption,
  Conducord,
  InitialResponder,
  InteractionDispatcher,
  Middleware,
  Plugin,
  GuardError,
  RouteRegistry,
} from "../src/index";

const decodeInteraction = Schema.decodeSync(Interaction);

const makeHybridSlashInteraction = (name: string): Interaction =>
  decodeInteraction({
    id: "100000000000000001",
    application_id: "200000000000000002",
    type: InteractionType.enums.ApplicationCommand,
    token: "test-token",
    version: 1,
    context: InteractionContextType.enums.Guild,
    authorizing_integration_owners: {
      "0": "900000000000000009",
      "1": "800000000000000008",
    },
    data: {
      id: "300000000000000003",
      name,
      type: ApplicationCommandType.enums.ChatInput,
      options: [],
    },
  });

class RequestTag extends Context.Service<RequestTag, { readonly label: string }>()(
  "test/RequestTag",
) {}

describe("Phase 1 command metadata, commandDefaults, app middleware, and Invocation context", () => {
  it("merges commandDefaults, honors explicit null override on defaultMemberPermissions, and emits localizations", async () => {
    const inheritedCommand = Command.slash({
      name: "convert",
      description: "Convert units",
      nameLocalizations: { vi: "chuyen-doi" },
      descriptionLocalizations: { vi: "Chuyen doi don vi" },
      options: {
        unit: CommandOption.string({
          description: "Target unit",
          required: true,
          nameLocalizations: { vi: "don-vi" },
          descriptionLocalizations: { vi: "Don vi dich" },
        }),
      },
      handler: () => Effect.void,
    });

    const overriddenCommand = Command.slash({
      name: "mod",
      description: "Guild-only moderation command",
      integrationTypes: [ApplicationIntegrationType.enums.GuildInstall],
      contexts: [InteractionContextType.enums.Guild],
      defaultMemberPermissions: null,
      nsfw: true,
      handler: () => Effect.void,
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [inheritedCommand, overriddenCommand],
        appLayer: Layer.empty,
        commandDefaults: {
          integrationTypes: [
            ApplicationIntegrationType.enums.GuildInstall,
            ApplicationIntegrationType.enums.UserInstall,
          ],
          contexts: [
            InteractionContextType.enums.Guild,
            InteractionContextType.enums.BotDm,
            InteractionContextType.enums.PrivateChannel,
          ],
          defaultMemberPermissions: Permission.of("ManageRoles"),
          nsfw: false,
        },
      }),
    );

    const bodies = app.registry.toApplicationCommands();

    expect(bodies.length).toBe(2);

    const convertBody = bodies.find((body) => body.name === "convert");
    const modBody = bodies.find((body) => body.name === "mod");

    expect(convertBody?.integrationTypes).toEqual([
      ApplicationIntegrationType.enums.GuildInstall,
      ApplicationIntegrationType.enums.UserInstall,
    ]);
    expect(convertBody?.contexts).toEqual([
      InteractionContextType.enums.Guild,
      InteractionContextType.enums.BotDm,
      InteractionContextType.enums.PrivateChannel,
    ]);
    expect(convertBody?.defaultMemberPermissions).toEqual(Permission.of("ManageRoles"));
    expect(convertBody?.nsfw).toBe(false);
    expect(convertBody?.nameLocalizations).toEqual({ vi: "chuyen-doi" });

    if (convertBody !== undefined && convertBody.type === ApplicationCommandType.enums.ChatInput) {
      expect(convertBody.descriptionLocalizations).toEqual({ vi: "Chuyen doi don vi" });
      expect(convertBody.options?.[0]?.nameLocalizations).toEqual({ vi: "don-vi" });
      expect(convertBody.options?.[0]?.descriptionLocalizations).toEqual({ vi: "Don vi dich" });
    }

    expect(modBody?.integrationTypes).toEqual([ApplicationIntegrationType.enums.GuildInstall]);
    expect(modBody?.contexts).toEqual([InteractionContextType.enums.Guild]);
    expect(modBody?.defaultMemberPermissions).toBeNull();
    expect(modBody?.nsfw).toBe(true);
  });

  it("exposes typed context, authorizingIntegrationOwners, and routeKey on Invocation", async () => {
    let observedRouteKey = "";
    let observedContext: Option.Option<InteractionContextType> = Option.none();
    let hasGuildOwner = false;

    const inspectCommand = Command.slash({
      name: "inspect",
      description: "Inspect invocation install context",
      ackPolicy: "Immediate",
      handler: ({ invocation }) =>
        Effect.gen(function* () {
          observedRouteKey = invocation.routeKey;
          observedContext = invocation.context;
          hasGuildOwner = Option.match(invocation.authorizingIntegrationOwners, {
            onNone: () => false,
            onSome: (owners) => Option.isSome(Option.fromUndefinedOr(owners["0"])),
          });

          const initial = yield* InitialResponder;

          yield* initial.reply("ok");
        }),
    });

    const registry = await Effect.runPromise(RouteRegistry.make([inspectCommand]));
    const dispatcher = InteractionDispatcher.make(registry);

    const dispatchWithFollowup = Option.getOrThrow(
      Option.fromUndefinedOr(dispatcher.dispatchWithFollowup),
    );

    await Effect.runPromise(dispatchWithFollowup(makeHybridSlashInteraction("inspect")));

    expect(observedRouteKey).toBe("slash:inspect");
    expect(observedContext).toEqual(Option.some(InteractionContextType.enums.Guild));
    expect(hasGuildOwner).toBe(true);
  });

  it("supports app-level middleware on Conducord.make ordered before plugin middleware and enriches ErrorFormatterContext", async () => {
    const trace: Array<string> = [];

    const appMiddleware = Middleware.make<RequestTag>({
      name: "app-global",
      run: (_invocation, next) =>
        Effect.suspend(() => {
          trace.push("app");

          return next.pipe(Effect.provideService(RequestTag, { label: "from-app" }));
        }),
    });

    const pluginMiddleware = Middleware.make<never>({
      name: "plugin-global",
      run: (_invocation, next) =>
        Effect.suspend(() => {
          trace.push("plugin");

          return next;
        }),
    });

    const guardedCommand = Command.slash({
      name: "guarded",
      description: "Command requiring app middleware service and failing precondition",
      ackPolicy: "Immediate",
      handler: () =>
        Effect.gen(function* () {
          const tag = yield* RequestTag;

          trace.push(`handler:${tag.label}`);

          return yield* new GuardError({
            code: "missing_mod_role",
            message: "Moderator role required",
            retryAfterMs: Option.none(),
          });
        }),
    });

    const plugin = Plugin.make({
      name: "audit-plugin",
      middleware: [pluginMiddleware],
    });

    let formattedRouteKey: Option.Option<string> = Option.none();
    let formattedHasInvocation = false;

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [guardedCommand],
        plugins: [plugin],
        middleware: [appMiddleware],
        appLayer: Layer.empty,
        onError: ({ cause, routeKey, invocation }) => {
          formattedRouteKey = routeKey;
          formattedHasInvocation = Option.isSome(invocation);

          const squashed = Cause.squash(cause);

          return squashed instanceof GuardError ? squashed.message : "Unexpected error";
        },
      }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry, {
      onError: Option.getOrThrow(app.onError),
    });

    const dispatchWithFollowup = Option.getOrThrow(
      Option.fromUndefinedOr(dispatcher.dispatchWithFollowup),
    );

    const result = await Effect.runPromise(
      dispatchWithFollowup(makeHybridSlashInteraction("guarded")),
    );

    expect(trace).toEqual(["app", "plugin", "handler:from-app"]);
    expect(formattedRouteKey).toEqual(Option.some("slash:guarded"));
    expect(formattedHasInvocation).toBe(true);
    expect(result.body.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
  });

  it("encodes string-literal integrationTypes and contexts in Command.make and commandDefaults", async () => {
    const cmd = Command.slash({
      name: "hybrid",
      description: "Hybrid string metadata",
      integrationTypes: ["guild", "user"],
      contexts: ["guild", "bot-dm", "private-channel"],
      handler: () => Effect.void,
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [cmd],
        appLayer: Layer.empty,
        commandDefaults: {
          integrationTypes: ["guild"],
          contexts: ["guild"],
        },
      }),
    );

    const body = app.registry.toApplicationCommands().find((entry) => entry.name === "hybrid");

    expect(body?.integrationTypes).toEqual([
      ApplicationIntegrationType.enums.GuildInstall,
      ApplicationIntegrationType.enums.UserInstall,
    ]);
    expect(body?.contexts).toEqual([
      InteractionContextType.enums.Guild,
      InteractionContextType.enums.BotDm,
      InteractionContextType.enums.PrivateChannel,
    ]);
  });
});
