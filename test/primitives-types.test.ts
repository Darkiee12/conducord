import { describe, expect, it } from "bun:test";
import { Context, Data, Effect, Layer, Option, Schema } from "effect";
import {
  ApplicationCommandType,
  Interaction,
  InteractionCallbackType,
  InteractionType,
} from "effecord/model/interaction";
import {
  Action,
  Command,
  DeferredResponder,
  InitialResponder,
  InteractionDispatcher,
  Middleware,
  RouteRegistry,
  SnowflakeBase62,
  type AckPolicyViolationError,
  type AnyBotRoute,
  type CommandRouteDefinition,
  type FollowupAdapter,
  type ResponderError,
} from "../src/index";

const decodeInteraction = Schema.decodeSync(Interaction);

const makeSlashInteraction = (name: string): Interaction =>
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
      options: [],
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
        username: "conducord",
        discriminator: "0",
        avatar: null,
        global_name: null,
      },
      content: "card",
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
    data: {
      custom_id: customId,
      component_type: 2,
    },
  });

class AuthSession extends Context.Service<AuthSession, { readonly userId: string }>()(
  "test/AuthSession",
) {}

class GuildSettings extends Context.Service<GuildSettings, { readonly locale: string }>()(
  "test/GuildSettings",
) {}

class AuthError extends Data.TaggedError("AuthError")<{
  readonly reason: string;
}> {}

class SettingsError extends Data.TaggedError("SettingsError")<{
  readonly reason: string;
}> {}

describe("primitives type safety", () => {
  it("preserves exact tuple arity and per-position types in Action.make link and handler", async () => {
    const captured: Array<{ readonly snowflake: string; readonly count: number }> = [];

    const adapter: FollowupAdapter = {
      editReply: () => Effect.void,
      followup: () => Effect.void,
    };

    const action = Action.make({
      id: "review",
      params: [SnowflakeBase62, Schema.FiniteFromString],
      ackPolicy: "DeferUpdate",
      handler: ({ params }) =>
        Effect.gen(function* () {
          const [snowflake, count] = params;
          const exactSnowflake: string = snowflake;
          const exactCount: number = count;
          const deferred = yield* DeferredResponder;

          captured.push({ snowflake: exactSnowflake, count: exactCount });
          yield* deferred.editReply(`reviewed:${exactSnowflake}:${String(exactCount + 1)}`);
        }),
    });

    const route: AnyBotRoute<ResponderError> = action;
    const targetSnowflake = "123456789012345678";
    const customId = await Effect.runPromise(action.link([targetSnowflake, 42]));

    const registry = await Effect.runPromise(RouteRegistry.make([route]));

    const dispatcher = InteractionDispatcher.make(registry, {
      followupAdapter: () => adapter,
    });

    const dispatchWithFollowup = Option.fromUndefinedOr(dispatcher.dispatchWithFollowup);

    if (Option.isSome(dispatchWithFollowup)) {
      const result = await Effect.runPromise(
        dispatchWithFollowup.value(makeComponentInteraction(customId)),
      );

      expect(result.body.type).toBe(InteractionCallbackType.enums.DeferredUpdateMessage);

      if (Option.isSome(result.followup)) {
        await Effect.runPromise(result.followup.value);
      }
    }

    expect(captured).toEqual([{ snowflake: targetSnowflake, count: 42 }]);
  });

  it("supports heterogeneous middleware tuples providing distinct services and removes both from outer R", async () => {
    const trace: Array<string> = [];

    const authMiddleware = Middleware.make<AuthSession, AuthError>({
      name: "auth",
      run: (_ctx, next) => next.pipe(Effect.provideService(AuthSession, { userId: "user-99" })),
    });

    const guildSettingsMiddleware = Middleware.make<GuildSettings, SettingsError>({
      name: "guild-settings",
      run: (_ctx, next) => next.pipe(Effect.provideService(GuildSettings, { locale: "en-US" })),
    });

    const command = Command.make({
      name: "profile",
      description: "Read auth session and guild settings",
      ackPolicy: "Immediate",
      middleware: [authMiddleware, guildSettingsMiddleware],
      handler: () =>
        Effect.gen(function* () {
          const auth = yield* AuthSession;
          const settings = yield* GuildSettings;
          const responder = yield* InitialResponder;

          trace.push(`${auth.userId}:${settings.locale}`);
          yield* responder.reply(`ok:${auth.userId}:${settings.locale}`);
        }),
    });

    const zeroReqRoute: CommandRouteDefinition<
      AckPolicyViolationError | AuthError | SettingsError,
      never
    > = command;

    const registry = await Effect.runPromise(RouteRegistry.make([zeroReqRoute]));
    const dispatcher = InteractionDispatcher.make(registry);

    await Effect.runPromise(
      dispatcher.dispatch(makeSlashInteraction("profile")).pipe(Effect.provide(Layer.empty)),
    );

    expect(trace).toEqual(["user-99:en-US"]);
  });
});
