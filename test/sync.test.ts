import { describe, expect, it } from "bun:test";
import { Cause, Effect, Exit, Layer, Predicate, Redacted, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ApplicationIntegrationType } from "effecord/model/application";
import { GuildId } from "effecord/model/guild";
import { DiscordRest } from "effecord/rest";
import {
  Command,
  CommandHierarchyError,
  CommandSync,
  CommandSyncEmptyError,
  Conducord,
  InitialResponder,
} from "../src/index";

const decodeGuildId = Schema.decodeUnknownSync(GuildId);

const RawCommandSchema = Schema.Array(
  Schema.Struct({
    name: Schema.String,
    description: Schema.optional(Schema.String),
    type: Schema.optional(Schema.Finite),
  }),
);

const decodeRawCommands = Schema.decodeUnknownSync(Schema.fromJsonString(RawCommandSchema));

const makeFakeRest = () => {
  const globalCalls: Array<ReadonlyArray<string>> = [];

  const guildCalls: Array<{
    readonly guildId: string;
    readonly commands: ReadonlyArray<string>;
  }> = [];

  const mockHttp = HttpClient.make((request) =>
    Effect.sync(() => {
      const url = new URL(request.url);

      if (request.method === "GET" && url.pathname.endsWith("/oauth2/applications/@me")) {
        return HttpClientResponse.fromWeb(
          request,
          Response.json({
            id: "111000000000000001",
            name: "test-app",
            icon: null,
            description: "test",
            bot_public: true,
            bot_require_code_grant: false,
            verify_key: "00".repeat(32),
            team: null,
          }),
        );
      }

      if (request.method === "GET" && url.pathname.endsWith("/commands")) {
        return HttpClientResponse.fromWeb(request, Response.json([]));
      }

      if (request.method === "PUT" && url.pathname.endsWith("/commands")) {
        const bodyText = Predicate.isTagged(request.body, "Uint8Array")
          ? new TextDecoder().decode(request.body.body)
          : "[]";

        const parsed = decodeRawCommands(bodyText);
        const names = parsed.map((cmd) => cmd.name);
        const guildMatch = /\/guilds\/([^/]+)\/commands$/.exec(url.pathname);

        if (guildMatch !== null && guildMatch[1] !== undefined) {
          guildCalls.push({ guildId: guildMatch[1], commands: names });
        } else {
          globalCalls.push(names);
        }

        const responsePayload = parsed.map((cmd, idx) => ({
          id: String(9000 + idx),
          application_id: "111000000000000001",
          name: cmd.name,
          description: cmd.description ?? "",
          type: cmd.type ?? 1,
          version: "1",
        }));

        return HttpClientResponse.fromWeb(request, Response.json(responsePayload));
      }

      return HttpClientResponse.fromWeb(request, new Response(null, { status: 404 }));
    }),
  );

  const layer = DiscordRest.layer(Redacted.make("sync-test-token")).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, mockHttp)),
    Layer.orDie,
  );

  return {
    layer,
    globalCalls,
    guildCalls,
  };
};

describe("Programmatic CommandSync", () => {
  it("syncGlobal syncs only global commands, syncGuild syncs only guild commands unless includeGlobal is true", async () => {
    const globalCmd = Command.slash({
      name: "ping",
      description: "Global ping",
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("pong");
        }),
    });

    const guildCmd = Command.slash({
      name: "admin",
      description: "Guild admin",
      registration: "guild",
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("admin");
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [globalCmd, guildCmd],
        appLayer: Layer.empty,
      }),
    );

    const fake = makeFakeRest();
    const guildId = decodeGuildId("555000000000000001");

    const globalResult = await Effect.runPromise(
      CommandSync.syncGlobal(app).pipe(Effect.provide(fake.layer)),
    );

    expect(globalResult.updated).toBe(true);
    expect(fake.globalCalls.length).toBe(1);
    expect(fake.globalCalls[0]).toEqual(["ping"]);

    const guildOnlyResult = await Effect.runPromise(
      CommandSync.syncGuild(app, guildId).pipe(Effect.provide(fake.layer)),
    );

    expect(guildOnlyResult.updated).toBe(true);
    expect(fake.guildCalls[0]?.commands).toEqual(["admin"]);

    const guildAllResult = await Effect.runPromise(
      CommandSync.syncGuild(app, guildId, { includeGlobal: true }).pipe(Effect.provide(fake.layer)),
    );

    expect(guildAllResult.updated).toBe(true);
    expect(fake.guildCalls[1]?.commands).toEqual(["ping", "admin"]);

    const filteredResult = await Effect.runPromise(
      CommandSync.syncGuild(app, guildId, {
        includeGlobal: true,
        filter: (cmd) => cmd.name === "ping",
      }).pipe(Effect.provide(fake.layer)),
    );

    expect(filteredResult.commands.map((c) => c.name)).toEqual(["ping"]);
  });

  it("fails with CommandSyncEmptyError when 0 commands match unless allowEmpty is true", async () => {
    const guildOnlyCmd = Command.slash({
      name: "guildonly",
      description: "Guild only",
      registration: "guild",
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("ok");
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [guildOnlyCmd],
        appLayer: Layer.empty,
      }),
    );

    const fake = makeFakeRest();

    const exit = await Effect.runPromiseExit(
      CommandSync.syncGlobal(app).pipe(Effect.provide(fake.layer)),
    );

    expect(Exit.isFailure(exit)).toBe(true);

    if (Exit.isFailure(exit)) {
      expect(Cause.squash(exit.cause)).toBeInstanceOf(CommandSyncEmptyError);
    }

    const allowed = await Effect.runPromise(
      CommandSync.syncGlobal(app, { allowEmpty: true }).pipe(Effect.provide(fake.layer)),
    );

    expect(allowed.commands.length).toBe(0);
  });

  it("rejects UserInstall combined with registration: guild via CommandHierarchyError", async () => {
    const invalidGuildCmd = Command.slash({
      name: "badguild",
      description: "Invalid guild + user install",
      registration: "guild",
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("bad");
        }),
    });

    const exit = await Effect.runPromiseExit(
      Conducord.make({
        routes: [invalidGuildCmd],
        commandDefaults: {
          integrationTypes: [ApplicationIntegrationType.enums.UserInstall],
        },
        appLayer: Layer.empty,
      }),
    );

    expect(Exit.isFailure(exit)).toBe(true);

    if (Exit.isFailure(exit)) {
      expect(Cause.squash(exit.cause)).toBeInstanceOf(CommandHierarchyError);
    }
  });
});
