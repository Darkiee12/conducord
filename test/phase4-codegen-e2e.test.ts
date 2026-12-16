import { MOCK_MESSAGE } from "./helpers/mock-message";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "bun:test";
import { Cause, Context, Effect, Exit, Layer, Logger, Match, Option, Schema } from "effect";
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
  Action,
  BotRunner,
  Command,
  CommandGroup,
  CommandHierarchyError,
  CommandOption,
  Conducord,
  DeferredResponder,
  Event,
  InitialResponder,
  InteractionDispatcher,
  Middleware,
  RouteRegistry,
  GuardError,
  SnowflakeBase62,
  UpdateResponder,
  type FollowupAdapter,
} from "../src/index";
import { RouteCodegen } from "../src/cli/generate";
import { CommandSyncCli } from "../src/cli/sync";

const decodeInteraction = Schema.decodeSync(Interaction);

const withTempProject = <A, E>(fn: (rootDir: string) => Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(
    Effect.acquireUseRelease(
      Effect.promise(() => mkdtemp(join(process.cwd(), ".tmp-phase4-"))),
      fn,
      (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
    ),
  );

const expectHierarchyError = async <A, E>(
  effect: Effect.Effect<A, E>,
  expectedSubstring: string,
): Promise<void> => {
  const exit = await Effect.runPromiseExit(effect);

  expect(Exit.isFailure(exit)).toBe(true);

  if (Exit.isFailure(exit)) {
    const failure = Cause.squash(exit.cause);

    expect(failure).toBeInstanceOf(CommandHierarchyError);

    if (failure instanceof CommandHierarchyError) {
      expect(failure.reason.toLowerCase()).toContain(expectedSubstring.toLowerCase());
    }
  }
};

interface GuildConfigService {
  readonly ephemeralByDefault: boolean;
  readonly modRoleId: string;
}

class GuildConfig extends Context.Service<GuildConfig, GuildConfigService>()("GuildConfig") {}

describe("Phase 4: Tree-Walking Codegen, CLI Sync & E2E Integration", () => {
  it("emits CommandGroup.make, SubcommandGroup.make, and Command.bindName for nested commands and skips empty folders", async () => {
    await withTempProject((rootDir) =>
      Effect.gen(function* () {
        const routesDir = join(rootDir, "src", "routes");
        const outDir = join(rootDir, "src");

        yield* Effect.promise(async () => {
          await mkdir(join(routesDir, "bot", "commands", "gist"), { recursive: true });
          await mkdir(join(routesDir, "bot", "commands", "util"), { recursive: true });
          await mkdir(join(routesDir, "bot", "commands", "admin", "roles"), { recursive: true });
          await mkdir(join(routesDir, "bot", "commands", "empty-folder"), { recursive: true });
          await mkdir(join(routesDir, "bot", "actions"), { recursive: true });
          await mkdir(join(routesDir, "bot", "events"), { recursive: true });

          await writeFile(join(routesDir, "bot", "commands", "ping.ts"), "export default {};\n");
          await writeFile(
            join(routesDir, "bot", "commands", "gist", "_group.ts"),
            "export default {};\n",
          );
          await writeFile(
            join(routesDir, "bot", "commands", "gist", "new.tsx"),
            "export default {};\n",
          );
          await writeFile(
            join(routesDir, "bot", "commands", "util", "info.ts"),
            "export default {};\n",
          );
          await writeFile(
            join(routesDir, "bot", "commands", "admin", "_group.ts"),
            "export default {};\n",
          );
          await writeFile(
            join(routesDir, "bot", "commands", "admin", "ban.ts"),
            "export default {};\n",
          );
          await writeFile(
            join(routesDir, "bot", "commands", "admin", "roles", "_group.tsx"),
            "export default {};\n",
          );
          await writeFile(
            join(routesDir, "bot", "commands", "admin", "roles", "add.ts"),
            "export default {};\n",
          );
          await writeFile(join(routesDir, "bot", "actions", "confirm.tsx"), "export default {};\n");
          await writeFile(join(routesDir, "bot", "events", "ready.ts"), "export default {};\n");
        });

        const result = yield* RouteCodegen.emit({ routesDir, outDir });

        expect(result.botManifestContent).toContain(
          'import { Action, Command, CommandGroup, SubcommandGroup } from "conducord";',
        );
        expect(result.botManifestContent).toContain(
          'Action.bindPath(botRoute0, "actions/confirm"),',
        );
        expect(result.actionsManifestContent).toContain(
          'import { Action, type ActionLinkFn } from "conducord";',
        );
        expect(result.actionsManifestContent).toContain(
          'import type botRoute0 from "./routes/bot/actions/confirm";',
        );
        expect(result.actionsManifestContent).toContain(
          'confirm: Action.link<typeof botRoute0>("actions/confirm",',
        );
        expect(result.botManifestContent).toContain(
          'import botGroupMeta0 from "./routes/bot/commands/admin/_group";',
        );
        expect(result.botManifestContent).toContain(
          'import botGroupMeta1 from "./routes/bot/commands/admin/roles/_group";',
        );
        expect(result.botManifestContent).toContain(
          'import botGroupMeta2 from "./routes/bot/commands/gist/_group";',
        );
        expect(result.botManifestContent).toContain(', "ping")');
        expect(result.botManifestContent).toContain('name: "gist",');
        expect(result.botManifestContent).toContain("meta: botGroupMeta2,");
        expect(result.botManifestContent).toContain('name: "util",');
        expect(result.botManifestContent).toContain('description: "util commands",');
        expect(result.botManifestContent).toContain("SubcommandGroup.make({");
        expect(result.botManifestContent).toContain('name: "roles",');
        expect(result.botManifestContent).toContain("meta: botGroupMeta1,");
        expect(result.botManifestContent).not.toContain("empty-folder");
      }),
    );
  });

  it("validates command hierarchy errors in RouteCodegen", async () => {
    await withTempProject((rootDir) =>
      Effect.gen(function* () {
        const makeCase = async (name: string, files: ReadonlyArray<string>) => {
          const caseRoot = join(rootDir, name);
          const routesDir = join(caseRoot, "routes");
          const outDir = caseRoot;

          await Promise.all(
            files.map(async (file) => {
              const fullPath = join(routesDir, file);

              await mkdir(join(fullPath, ".."), { recursive: true });
              await writeFile(fullPath, "export default {};\n");
            }),
          );

          return { routesDir, outDir };
        };

        const depth4 = yield* Effect.promise(() => makeCase("depth4", ["bot/commands/a/b/c/d.ts"]));

        yield* Effect.promise(() =>
          expectHierarchyError(RouteCodegen.generate(depth4), "maximum depth of 3"),
        );

        const leafFolderCollision = yield* Effect.promise(() =>
          makeCase("leaf-folder", ["bot/commands/gist.ts", "bot/commands/gist/new.ts"]),
        );

        yield* Effect.promise(() =>
          expectHierarchyError(RouteCodegen.generate(leafFolderCollision), "collides"),
        );

        const depth2Collision = yield* Effect.promise(() =>
          makeCase("depth2-collision", [
            "bot/commands/admin/roles.ts",
            "bot/commands/admin/roles/add.ts",
          ]),
        );

        yield* Effect.promise(() =>
          expectHierarchyError(RouteCodegen.generate(depth2Collision), "collides"),
        );

        const orphanGroup = yield* Effect.promise(() =>
          makeCase("orphan-group", ["bot/commands/orphan/_group.ts"]),
        );

        yield* Effect.promise(() =>
          expectHierarchyError(RouteCodegen.generate(orphanGroup), "no subcommand files"),
        );

        const rootGroupMeta = yield* Effect.promise(() =>
          makeCase("root-group", ["bot/commands/_group.ts", "bot/commands/ping.ts"]),
        );

        yield* Effect.promise(() =>
          expectHierarchyError(RouteCodegen.generate(rootGroupMeta), "not allowed"),
        );

        const stemCollision = yield* Effect.promise(() =>
          makeCase("stem-collision", ["bot/commands/ping.ts", "bot/commands/ping.tsx"]),
        );

        yield* Effect.promise(() =>
          expectHierarchyError(RouteCodegen.generate(stemCollision), "Duplicate command file stem"),
        );

        const invalidSlug = yield* Effect.promise(() =>
          makeCase("invalid-slug", ["bot/commands/BadName.ts"]),
        );

        yield* Effect.promise(() =>
          expectHierarchyError(RouteCodegen.generate(invalidSlug), "slashcommandname"),
        );

        const overflowFiles = Array.from(
          { length: 26 },
          (_, idx) => `bot/commands/huge/cmd_${String(idx)}.ts`,
        );

        const groupOverflow = yield* Effect.promise(() => makeCase("overflow", overflowFiles));

        yield* Effect.promise(() =>
          expectHierarchyError(RouteCodegen.generate(groupOverflow), "exceeding Discord's limit"),
        );
      }),
    );
  });

  it("syncs CommandGroupRoute manifests in CommandSync --dry-run and warns when --app is omitted", async () => {
    await withTempProject((rootDir) =>
      Effect.gen(function* () {
        const manifestPath = join(rootDir, "conducord.bot.gen.ts");
        const conducordEntry = join(process.cwd(), "src", "index.ts");
        const warnings: Array<string> = [];

        const captureLogger = Logger.make(({ logLevel, message }) => {
          if (logLevel === "Warn") {
            warnings.push(String(message));
          }
        });

        yield* Effect.promise(() =>
          writeFile(
            manifestPath,
            `import { Effect } from "effect";
import { Command, CommandGroup, InitialResponder } from ${JSON.stringify(conducordEntry)};

const sub = Command.subcommand({
  description: "Create a gist",
  handler: () =>
    Effect.gen(function* () {
      const responder = yield* InitialResponder;
      yield* responder.reply("created");
    }),
});

export const botRoutes = [
  CommandGroup.make({
    name: "gist",
    description: "Gist commands",
    subcommands: [Command.bindName(sub, "new")],
  }),
] as const;
`,
          ),
        );

        const report = yield* CommandSyncCli.run({
          manifestPath,
          dryRun: true,
          global: true,
          guildId: Option.none(),
          allowEmpty: false,
        }).pipe(Effect.provide(Logger.layer([captureLogger])));

        expect(report.commandCount).toBe(1);
        expect(report.summary).toContain("+ gist");
        expect(warnings.some((msg) => msg.includes("raw --manifest without --app"))).toBe(true);
      }),
    );
  });

  it("runs a yaub-style Worker HTTP workflow end-to-end (hybrid install, autocomplete, multipart reply, dynamic Immediate/DeferUpdate action)", async () => {
    const gistNew = Command.subcommand({
      description: "Create a new code snippet",
      options: {
        lang: CommandOption.string({
          description: "Programming language",
          required: true,
          autocomplete: true,
        }),
      },
      autocomplete: {
        lang: ({ focused }) =>
          Effect.succeed(
            ["typescript", "rust", "gleam"].flatMap((lang) =>
              lang.startsWith(focused.toLowerCase()) ? [{ name: lang, value: lang }] : [],
            ),
          ),
      },
      handler: ({ options }) =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply({
            content: `Created ${options.lang} snippet`,
            files: [{ filename: "snippet.txt", data: new Blob([new Uint8Array([104, 105])]) }],
          });
        }),
    });

    const gistGroup = CommandGroup.make({
      name: "gist",
      description: "Gist utilities",
      subcommands: [Command.bindName(gistNew, "new")],
    });

    const editedPayloads: Array<unknown> = [];

    const paginateAction = Action.button({
      routePath: "actions/gist-page",
      params: [Schema.String] as const,
      ackPolicy: (invocation) =>
        Effect.succeed(
          Match.value(invocation).pipe(
            Match.tag("ComponentInvocation", (comp) =>
              comp.rawParams[0] === "fast" ? ("Immediate" as const) : ("DeferUpdate" as const),
            ),
            Match.orElse(() => "DeferUpdate" as const),
          ),
        ),
      handler: ({ params }) =>
        Effect.gen(function* () {
          if (params[0] === "fast") {
            const updater = yield* UpdateResponder;

            yield* updater.update("Page 1 (instant)");
          } else {
            const deferred = yield* DeferredResponder;

            yield* deferred.editReply("Page 2 (deferred)");
          }
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [gistGroup, paginateAction],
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
        },
      }),
    );

    const bodies = app.registry.toApplicationCommands();

    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.integrationTypes).toEqual([
      ApplicationIntegrationType.enums.GuildInstall,
      ApplicationIntegrationType.enums.UserInstall,
    ]);

    const adapter: FollowupAdapter = {
      editReply: (payload) =>
        Effect.sync(() => {
          editedPayloads.push(payload);

          return MOCK_MESSAGE;
        }),
      followup: () => Effect.succeed(MOCK_MESSAGE),
    };

    const dispatcher = InteractionDispatcher.make(app.registry, {
      followupAdapter: () => adapter,
    });

    const autoRes = await Effect.runPromise(
      dispatcher.dispatch(
        decodeInteraction({
          id: "100000000000000401",
          application_id: "200000000000000002",
          type: InteractionType.enums.ApplicationCommandAutocomplete,
          token: "yaub-auto",
          version: 1,
          data: {
            id: "300000000000000003",
            name: "gist",
            type: ApplicationCommandType.enums.ChatInput,
            options: [
              {
                name: "new",
                type: ApplicationCommandOptionType.enums.SubCommand,
                options: [{ name: "lang", type: 3, value: "ty", focused: true }],
              },
            ],
          },
        }),
      ),
    );

    expect(autoRes.type).toBe(InteractionCallbackType.enums.ApplicationCommandAutocompleteResult);

    if (autoRes.type === InteractionCallbackType.enums.ApplicationCommandAutocompleteResult) {
      expect(autoRes.data.choices).toEqual([{ name: "typescript", value: "typescript" }]);
    }

    const dispatchWithFollowup = Option.getOrThrow(
      Option.fromUndefinedOr(dispatcher.dispatchWithFollowup),
    );

    const cmdRes = await Effect.runPromise(
      dispatchWithFollowup(
        decodeInteraction({
          id: "100000000000000402",
          application_id: "200000000000000002",
          type: InteractionType.enums.ApplicationCommand,
          token: "yaub-cmd",
          version: 1,
          context: InteractionContextType.enums.PrivateChannel,
          data: {
            id: "300000000000000003",
            name: "gist",
            type: ApplicationCommandType.enums.ChatInput,
            options: [
              {
                name: "new",
                type: ApplicationCommandOptionType.enums.SubCommand,
                options: [{ name: "lang", type: 3, value: "typescript" }],
              },
            ],
          },
        }),
      ),
    );

    expect(cmdRes.body.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
    expect(cmdRes.files?.length).toBe(1);
    expect(cmdRes.files?.[0]?.filename).toBe("snippet.txt");

    const fastCustomId = await Effect.runPromise(paginateAction.customId(["fast"]));
    const slowCustomId = await Effect.runPromise(paginateAction.customId(["slow"]));

    const fastRes = await Effect.runPromise(
      dispatchWithFollowup(
        decodeInteraction({
          id: "100000000000000403",
          application_id: "200000000000000002",
          type: InteractionType.enums.MessageComponent,
          token: "yaub-fast",
          version: 1,
          message: {
            id: "800000000000000001",
            channel_id: "800000000000000002",
            author: {
              id: "200000000000000002",
              username: "bot",
              discriminator: "0",
              avatar: null,
              global_name: null,
            },
            content: "msg",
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
          data: { custom_id: fastCustomId, component_type: 2 },
        }),
      ),
    );

    expect(fastRes.body.type).toBe(InteractionCallbackType.enums.UpdateMessage);

    const slowRes = await Effect.runPromise(
      dispatchWithFollowup(
        decodeInteraction({
          id: "100000000000000404",
          application_id: "200000000000000002",
          type: InteractionType.enums.MessageComponent,
          token: "yaub-slow",
          version: 1,
          message: {
            id: "800000000000000001",
            channel_id: "800000000000000002",
            author: {
              id: "200000000000000002",
              username: "bot",
              discriminator: "0",
              avatar: null,
              global_name: null,
            },
            content: "msg",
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
          data: { custom_id: slowCustomId, component_type: 2 },
        }),
      ),
    );

    expect(slowRes.body.type).toBe(InteractionCallbackType.enums.DeferredUpdateMessage);
    expect(Option.isSome(slowRes.followup)).toBe(true);

    if (Option.isSome(slowRes.followup)) {
      await Effect.runPromise(slowRes.followup.value);
    }

    expect(editedPayloads).toEqual(["Page 2 (deferred)"]);
  });

  it("runs a scutilities-style Gateway workflow end-to-end (pre-ack guard, GuildConfig dynamic Defer/DeferEphemeral, post-ack onion, BotRunner events)", async () => {
    const trace: Array<string> = [];
    const edits: Array<unknown> = [];

    const loadGuildConfig = Middleware.make<GuildConfig>({
      name: "load-guild-config",
      phase: "pre-ack",
      scope: "all",
      run: (invocation, next) => {
        const guildId = Match.value(invocation).pipe(
          Match.tag("SlashInvocation", (slash) =>
            Option.fromUndefinedOr(slash.interaction.guildId),
          ),
          Match.orElse(() => Option.none()),
        );

        const isPrivateGuild = Option.match(guildId, {
          onNone: () => false,
          onSome: (id) => String(id) === "900000000000000001",
        });

        trace.push("pre:guild-config");

        return next.pipe(
          Effect.provideService(GuildConfig, {
            ephemeralByDefault: isPrivateGuild,
            modRoleId: "500000000000000001",
          }),
        );
      },
    });

    const requireMod = Middleware.make<never, GuardError, GuildConfig>({
      name: "require-mod",
      phase: "pre-ack",
      scope: "execute",
      run: (invocation, next) =>
        Effect.gen(function* () {
          const config = yield* GuildConfig;

          trace.push("pre:require-mod");

          const hasModRole = Match.value(invocation).pipe(
            Match.tag("SlashInvocation", (slash) =>
              Option.match(Option.fromUndefinedOr(slash.interaction.member), {
                onNone: () => false,
                onSome: (member) => member.roles.some((role) => String(role) === config.modRoleId),
              }),
            ),
            Match.orElse(() => false),
          );

          if (!hasModRole) {
            return yield* new GuardError({
              code: "MOD_REQUIRED",
              message: "Moderator role required.",
              retryAfterMs: Option.none(),
            });
          }

          return yield* next;
        }),
    });

    const postOnion = Middleware.make<never>({
      name: "post-onion",
      phase: "post-ack",
      run: (_invocation, next) =>
        Effect.sync(() => {
          trace.push("post:before");
        }).pipe(
          Effect.andThen(next),
          Effect.andThen(
            Effect.sync(() => {
              trace.push("post:after");
            }),
          ),
        ),
    });

    const wordcount = Command.subcommand({
      description: "Count words in a message",
      middleware: [requireMod, postOnion],
      ackPolicy: () =>
        Effect.gen(function* () {
          const config = yield* GuildConfig;

          return config.ephemeralByDefault ? ("DeferEphemeral" as const) : ("Defer" as const);
        }),
      options: {
        text: CommandOption.string({ description: "Message text", required: true }),
      },
      handler: ({ options }) =>
        Effect.gen(function* () {
          const config = yield* GuildConfig;
          const deferred = yield* DeferredResponder;
          const words = options.text.trim().split(/\s+/).filter(Boolean).length;

          trace.push("handler");
          yield* deferred.editReply(
            `Words: ${String(words)} (ephemeral=${String(config.ephemeralByDefault)})`,
          );
        }),
    });

    const modGroup = CommandGroup.make({
      name: "mod",
      description: "Moderation commands",
      subcommands: [Command.bindName(wordcount, "wordcount")],
    });

    const onMessage = Event.make({
      event: "MessageCreate",
      handler: () => Effect.void,
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [modGroup, onMessage],
        appLayer: Layer.empty,
        middleware: [loadGuildConfig],
        onError: ({ cause }) => {
          const squashed = Cause.squash(cause);

          return squashed instanceof GuardError ? `Denied: ${squashed.message}` : "Error";
        },
      }),
    );

    const runner = BotRunner.make(app);

    expect(runner.requiredGatewayEvents.has("InteractionCreate")).toBe(true);
    expect(runner.requiredGatewayEvents.has("MessageCreate")).toBe(true);

    const adapter: FollowupAdapter = {
      editReply: (payload) =>
        Effect.sync(() => {
          edits.push(payload);

          return MOCK_MESSAGE;
        }),
      followup: () => Effect.succeed(MOCK_MESSAGE),
    };

    const dispatcher = InteractionDispatcher.make(app.registry, {
      onError: Option.getOrThrow(app.onError),
      followupAdapter: () => adapter,
    });

    const dispatchWithFollowup = Option.getOrThrow(
      Option.fromUndefinedOr(dispatcher.dispatchWithFollowup),
    );

    const nonModRes = await Effect.runPromise(
      dispatchWithFollowup(
        decodeInteraction({
          id: "100000000000000501",
          application_id: "200000000000000002",
          guild_id: "900000000000000001",
          type: InteractionType.enums.ApplicationCommand,
          token: "sc-nonmod",
          version: 1,
          member: {
            user: {
              id: "700000000000000001",
              username: "guest",
              discriminator: "0",
              avatar: null,
              global_name: null,
            },
            roles: [],
            joined_at: "2026-01-01T00:00:00.000Z",
            deaf: false,
            mute: false,
            flags: 0,
          },
          data: {
            id: "300000000000000003",
            name: "mod",
            type: ApplicationCommandType.enums.ChatInput,
            options: [
              {
                name: "wordcount",
                type: ApplicationCommandOptionType.enums.SubCommand,
                options: [{ name: "text", type: 3, value: "hello world" }],
              },
            ],
          },
        }),
      ),
    );

    expect(nonModRes.body.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
    expect(Option.isNone(nonModRes.followup)).toBe(true);

    if (nonModRes.body.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
      expect(nonModRes.body.data.content).toBe("Denied: Moderator role required.");
      expect(nonModRes.body.data.flags?.has("Ephemeral")).toBe(true);
    }

    trace.length = 0;

    const modRes = await Effect.runPromise(
      dispatchWithFollowup(
        decodeInteraction({
          id: "100000000000000502",
          application_id: "200000000000000002",
          guild_id: "900000000000000001",
          type: InteractionType.enums.ApplicationCommand,
          token: "sc-mod",
          version: 1,
          member: {
            user: {
              id: "700000000000000002",
              username: "moduser",
              discriminator: "0",
              avatar: null,
              global_name: null,
            },
            roles: ["500000000000000001"],
            joined_at: "2026-01-01T00:00:00.000Z",
            deaf: false,
            mute: false,
            flags: 0,
          },
          data: {
            id: "300000000000000003",
            name: "mod",
            type: ApplicationCommandType.enums.ChatInput,
            options: [
              {
                name: "wordcount",
                type: ApplicationCommandOptionType.enums.SubCommand,
                options: [{ name: "text", type: 3, value: "one two three" }],
              },
            ],
          },
        }),
      ),
    );

    expect(modRes.body.type).toBe(InteractionCallbackType.enums.DeferredChannelMessageWithSource);

    if (modRes.body.type === InteractionCallbackType.enums.DeferredChannelMessageWithSource) {
      expect(modRes.body.data?.flags?.has("Ephemeral")).toBe(true);
    }

    expect(Option.isSome(modRes.followup)).toBe(true);

    if (Option.isSome(modRes.followup)) {
      await Effect.runPromise(modRes.followup.value);
    }

    expect(trace).toEqual([
      "pre:guild-config",
      "pre:require-mod",
      "post:before",
      "handler",
      "post:after",
    ]);
    expect(edits).toEqual(["Words: 3 (ephemeral=true)"]);
  });

  it("binds action file paths via Action.bindPath for auto-hashed routeKeys while preserving explicit ids", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const modalA = Action.modal({
          handler: () => Effect.void,
        });

        const modalB = Action.modal({
          handler: () => Effect.void,
        });

        const explicitButton = Action.button({
          id: "explicit_btn",
          handler: () => Effect.void,
        });

        const snowflakeButton = Action.button({
          params: [SnowflakeBase62, Schema.FiniteFromString] as const,
          handler: () => Effect.void,
        });

        const boundA = Action.bindPath(modalA, "actions/gist/init-setting-modal");
        const boundB = Action.bindPath(modalB, "actions/gist/edit-modal");
        const boundExplicit = Action.bindPath(explicitButton, "actions/gist/explicit");
        const boundSnowflake = Action.bindPath(snowflakeButton, "actions/gist/snowflake-btn");

        const keyA = yield* boundA.routeKey;
        const keyB = yield* boundB.routeKey;
        const keyExplicit = yield* boundExplicit.routeKey;
        const keySnowflake = yield* boundSnowflake.routeKey;

        expect(keyA).not.toBe(keyB);
        expect(keyA).toHaveLength(6);
        expect(keyB).toHaveLength(6);
        expect(keyExplicit).toBe("explicit_btn");

        const originalCustomId = yield* modalA.customId([]);
        const boundCustomId = yield* boundA.customId([]);
        expect(originalCustomId).toBe(boundCustomId);

        const linkA = Action.link<typeof modalA>("actions/gist/init-setting-modal", keyA);
        const linkExplicit = Action.link<typeof explicitButton>("actions/gist/explicit", "unused");

        const linkSnowflake = Action.link<typeof snowflakeButton>(
          "actions/gist/snowflake-btn",
          keySnowflake,
        );

        expect(linkA()).toBe(boundCustomId);
        expect(linkExplicit()).toBe(yield* boundExplicit.customId([]));

        const sampleSnowflake = "123456789012345678";
        const expectedSnowflakeId = yield* boundSnowflake.customId([sampleSnowflake, 42]);
        const linkedSnowflakeId = linkSnowflake(sampleSnowflake, 42);
        expect(linkedSnowflakeId).toBe(expectedSnowflakeId);
        expect(linkedSnowflakeId).not.toContain(sampleSnowflake);

        const registry = yield* RouteRegistry.make([boundA, boundB, boundExplicit, boundSnowflake]);
        expect(registry.actions.size).toBe(4);

        return [boundA, boundB, boundExplicit, boundSnowflake] as const;
      }),
    ).then((routes) => {
      const syncApp = Effect.runSync(Conducord.make({ routes, appLayer: Layer.empty }));
      expect(syncApp.registry.actions.size).toBe(4);
    });
  });
});
