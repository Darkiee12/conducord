import { describe, expect, it } from "bun:test";
import { Cause, Effect, Layer, Logger, Option, References, Schema } from "effect";
import {
  ApplicationCommandType,
  Interaction,
  InteractionCallbackType,
  InteractionType,
} from "effecord/model/interaction";
import { Permission } from "effecord/model/permission";
import { UserId } from "effecord/model/user";
import {
  Command,
  Conducord,
  GuardError,
  Guards,
  InitialResponder,
  InteractionDispatcher,
} from "../src/index";

const decodeUserId = Schema.decodeUnknownSync(UserId);
const decodeInteraction = Schema.decodeUnknownSync(Interaction);

const makeSlashInteraction = (options?: {
  readonly guildId?: string;
  readonly userId?: string;
  readonly permissions?: string;
}): Interaction => {
  const userId = options?.userId ?? "100000000000000001";

  const baseUser = {
    id: userId,
    username: "tester",
    discriminator: "0",
    avatar: null,
    global_name: null,
  };

  if (options?.guildId !== undefined) {
    return decodeInteraction({
      id: "200000000000000001",
      application_id: "300000000000000001",
      type: InteractionType.enums.ApplicationCommand,
      token: "tok",
      version: 1,
      guild_id: options.guildId,
      member: {
        user: baseUser,
        roles: [],
        joined_at: "2026-01-01T00:00:00.000Z",
        deaf: false,
        mute: false,
        flags: 0,
        permissions: options.permissions ?? "0",
      },
      data: {
        id: "400000000000000001",
        name: "guarded",
        type: ApplicationCommandType.enums.ChatInput,
      },
    });
  }

  return decodeInteraction({
    id: "200000000000000001",
    application_id: "300000000000000001",
    type: InteractionType.enums.ApplicationCommand,
    token: "tok",
    version: 1,
    user: baseUser,
    data: {
      id: "400000000000000001",
      name: "guarded",
      type: ApplicationCommandType.enums.ChatInput,
    },
  });
};

describe("Stateless Guards & GuardError telemetry", () => {
  it("enforces guildOnly and dmOnly with default ephemeral replies", async () => {
    const guildCmd = Command.slash({
      name: "guarded",
      description: "Guild-only command",
      middleware: [Guards.guildOnly("Servers only!")],
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("allowed");
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [guildCmd],
        appLayer: Layer.empty,
      }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry);
    const dispatch = Option.getOrThrow(Option.fromUndefinedOr(dispatcher.dispatchWithFollowup));

    const dmRes = await Effect.runPromise(dispatch(makeSlashInteraction()));

    expect(dmRes.body.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);

    if (dmRes.body.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
      expect(dmRes.body.data.content).toBe("Servers only!");
      expect(dmRes.body.data.flags?.has("Ephemeral")).toBe(true);
    }

    const guildRes = await Effect.runPromise(
      dispatch(makeSlashInteraction({ guildId: "500000000000000001" })),
    );

    if (guildRes.body.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
      expect(guildRes.body.data.content).toBe("allowed");
    }

    const dmCmd = Command.slash({
      name: "guarded",
      description: "DM-only command",
      middleware: [Guards.dmOnly("DMs only!")],
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("dm-ok");
        }),
    });

    const dmApp = await Effect.runPromise(
      Conducord.make({
        routes: [dmCmd],
        appLayer: Layer.empty,
      }),
    );

    const dmDispatcher = InteractionDispatcher.make(dmApp.registry);
    const dmDispatch = Option.getOrThrow(Option.fromUndefinedOr(dmDispatcher.dispatchWithFollowup));

    const blockedGuild = await Effect.runPromise(
      dmDispatch(makeSlashInteraction({ guildId: "500000000000000001" })),
    );

    if (blockedGuild.body.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
      expect(blockedGuild.body.data.content).toBe("DMs only!");
    }

    const allowedDm = await Effect.runPromise(dmDispatch(makeSlashInteraction()));

    if (allowedDm.body.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
      expect(allowedDm.body.data.content).toBe("dm-ok");
    }
  });

  it("enforces requirePermissions via effecord hasEffectivePermissions (including Administrator)", async () => {
    const modCmd = Command.slash({
      name: "guarded",
      description: "Mod command",
      middleware: [Guards.requirePermissions(["ManageMessages"], "Need ManageMessages")],
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("mod-ok");
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [modCmd],
        appLayer: Layer.empty,
      }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry);
    const dispatch = Option.getOrThrow(Option.fromUndefinedOr(dispatcher.dispatchWithFollowup));

    const denied = await Effect.runPromise(
      dispatch(
        makeSlashInteraction({
          guildId: "500000000000000001",
          permissions: String(Permission.of("SendMessages").bits),
        }),
      ),
    );

    if (denied.body.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
      expect(denied.body.data.content).toBe("Need ManageMessages");
    }

    const adminAllowed = await Effect.runPromise(
      dispatch(
        makeSlashInteraction({
          guildId: "500000000000000001",
          permissions: String(Permission.of("Administrator").bits),
        }),
      ),
    );

    if (adminAllowed.body.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
      expect(adminAllowed.body.data.content).toBe("mod-ok");
    }
  });

  it("enforces ownersOnly with static array and Effect-backed owner lists", async () => {
    const ownerId = decodeUserId("999000000000000001");

    const ownerCmd = Command.slash({
      name: "guarded",
      description: "Owner command",
      middleware: [Guards.ownersOnly(Effect.succeed([ownerId]), "Owners only")],
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("owner-ok");
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [ownerCmd],
        appLayer: Layer.empty,
      }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry);
    const dispatch = Option.getOrThrow(Option.fromUndefinedOr(dispatcher.dispatchWithFollowup));

    const denied = await Effect.runPromise(
      dispatch(makeSlashInteraction({ userId: "100000000000000001" })),
    );

    if (denied.body.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
      expect(denied.body.data.content).toBe("Owners only");
    }

    const allowed = await Effect.runPromise(
      dispatch(makeSlashInteraction({ userId: "999000000000000001" })),
    );

    if (allowed.body.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
      expect(allowed.body.data.content).toBe("owner-ok");
    }
  });

  it("logs GuardError at Debug with rate_limited vs guard_denied outcomes and routes through onError", async () => {
    const rateLimitedCmd = Command.slash({
      name: "guarded",
      description: "Rate limited",
      handler: () => Guards.deny("RATE_LIMITED", "Slow down", { retryAfterMs: 2500 }),
    });

    const seenErrors: Array<GuardError> = [];

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [rateLimitedCmd],
        appLayer: Layer.empty,
        onError: ({ cause }) => {
          const err = Cause.squash(cause);

          if (err instanceof GuardError) {
            seenErrors.push(err);
          }

          return { content: "custom-rate-limit" };
        },
      }),
    );

    const dispatcher = InteractionDispatcher.make(
      app.registry,
      Option.isSome(app.onError) ? { onError: app.onError.value } : {},
    );

    const dispatch = Option.getOrThrow(Option.fromUndefinedOr(dispatcher.dispatchWithFollowup));

    const logs: Array<{ readonly level: string; readonly message: string }> = [];

    const testLogger = Logger.make(({ logLevel, message }) => {
      logs.push({ level: logLevel, message: String(message) });
    });

    const result = await Effect.runPromise(
      dispatch(makeSlashInteraction()).pipe(
        Effect.provide(Logger.layer([testLogger], { mergeWithExisting: false })),
        Effect.provideService(References.MinimumLogLevel, "Debug"),
      ),
    );

    if (result.body.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
      expect(result.body.data.content).toBe("custom-rate-limit");
    }

    expect(seenErrors.length).toBe(1);
    expect(seenErrors[0]?.code).toBe("RATE_LIMITED");
    expect(seenErrors[0]?.retryAfterMs).toEqual(Option.some(2500));

    const guardLog = logs.find((entry) => entry.message.includes("Interaction guard denied"));

    expect(guardLog).toBeDefined();
    expect(guardLog?.level).toBe("Debug");
  });
});
