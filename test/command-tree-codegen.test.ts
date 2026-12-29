import { CacheDriver } from "../src/cache/index.ts";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "bun:test";
import { Cause, Effect, Exit, Layer, Option, Predicate, Redacted, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import {
  ApplicationCommandOptionType,
  InteractionCallbackType,
  InteractionType,
  Interaction,
} from "effecord/model/interaction";
import { type CreateInteractionResponseBody, DiscordRest } from "effecord/rest";
import {
  CommandGroup,
  Conducord,
  InitialResponder,
  InteractionDispatcher,
  Middleware,
} from "../src/index.ts";
import {
  CodegenPluginError,
  defineCodegenPlugin,
  type CodegenPlugin,
} from "../src/cli/codegen-plugin.ts";
import { RouteCodegen } from "../src/cli/generate.ts";
import { CliEvent, renderAiEvent, renderHumanEvent, AnsiStyle } from "../src/cli/output/index.ts";
import { formatRouteTree } from "../src/cli/tree.ts";
import {
  CommandTree,
  CommandTreeDraftStoreFromCacheLayer,
  TreeParam,
  TreeShared,
  commandTreeCodegen,
  compileCommandTreeBranch,
  extractGroupMetaMiddleware,
} from "../src/command-tree/index.ts";

const writeFiles = async (root: string, files: Record<string, string>): Promise<void> => {
  await Promise.all(
    Object.entries(files).map(async ([rel, content]) => {
      const full = join(root, rel);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, content, "utf8");
    }),
  );
};

const makeSlashSubcommand = (
  rootName: string,
  subcommandName: string,
  options: ReadonlyArray<{
    readonly name: string;
    readonly type: number;
    readonly value: unknown;
  }> = [],
  groupName?: string,
): Interaction =>
  Schema.decodeUnknownSync(Interaction)({
    id: "100000000000000001",
    application_id: "200000000000000001",
    type: InteractionType.enums.ApplicationCommand,
    token: "mock-token",
    version: 1,
    guild_id: "300000000000000001",
    channel_id: "400000000000000001",
    member: {
      user: {
        id: "500000000000000001",
        username: "tester",
        discriminator: "0",
        avatar: null,
        global_name: null,
      },
      roles: [],
      permissions: "8",
      joined_at: "2024-01-01T00:00:00.000Z",
      deaf: false,
      mute: false,
      flags: 0,
    },
    data: {
      id: "600000000000000001",
      name: rootName,
      type: 1,
      options:
        groupName !== undefined
          ? [
              {
                name: groupName,
                type: ApplicationCommandOptionType.enums.SubCommandGroup,
                options: [
                  {
                    name: subcommandName,
                    type: ApplicationCommandOptionType.enums.SubCommand,
                    options,
                  },
                ],
              },
            ]
          : [
              {
                name: subcommandName,
                type: ApplicationCommandOptionType.enums.SubCommand,
                options,
              },
            ],
    },
  });

const makeSelectIx = (customId: string, values: ReadonlyArray<string>): Interaction =>
  Schema.decodeSync(Interaction)({
    id: "100000000000000002",
    application_id: "200000000000000001",
    type: InteractionType.enums.MessageComponent,
    token: "mock-token",
    version: 1,
    guild_id: "300000000000000001",
    channel_id: "400000000000000001",
    member: {
      user: {
        id: "500000000000000001",
        username: "tester",
        discriminator: "0",
        avatar: null,
        global_name: null,
      },
      roles: [],
      permissions: "8",
      joined_at: "2024-01-01T00:00:00.000Z",
      deaf: false,
      mute: false,
      flags: 0,
    },
    message: {
      id: "700000000000000001",
      channel_id: "400000000000000001",
      author: {
        id: "200000000000000001",
        username: "bot",
        discriminator: "0",
        avatar: null,
        global_name: null,
        bot: true,
      },
      content: "",
      timestamp: "2024-01-01T00:00:00.000Z",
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
      component_type: 3,
      values,
    },
  });

const extractFailureReason = (cause: Cause.Cause<unknown>): string => {
  const err = Cause.squash(cause);

  return Predicate.isObject(err) &&
    Predicate.hasProperty(err, "reason") &&
    Predicate.isString(err.reason)
    ? err.reason
    : Cause.pretty(cause);
};

const makeMockRestLayer = (): Layer.Layer<DiscordRest> => {
  const mockHttp = HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }))),
  );

  return DiscordRest.layer(Redacted.make("command-tree-codegen-test-token")).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, mockHttp)),
    Layer.orDie,
  );
};

const findCustomIds = (resp: CreateInteractionResponseBody): Array<string> => {
  const found: Array<string> = [];
  const queue: Array<unknown> = [resp];
  let index = 0;

  while (index < queue.length) {
    const current = queue[index];
    index += 1;

    if (Array.isArray(current)) {
      for (const item of current) {
        queue.push(item);
      }

      continue;
    }

    if (!Predicate.isObject(current)) {
      continue;
    }

    if (Predicate.hasProperty(current, "custom_id") && Predicate.isString(current.custom_id)) {
      found.push(current.custom_id);
    }

    if (Predicate.hasProperty(current, "customId") && Predicate.isString(current.customId)) {
      found.push(current.customId);
    }

    for (const val of Object.values(current)) {
      if (Array.isArray(val) || Predicate.isObject(val)) {
        queue.push(val);
      }
    }
  }

  return found;
};

describe("commandTreeCodegen & CodegenPlugin pipeline", () => {
  it("claims depth-2 and depth-3 _branch.ts directories, supports depth 4-6 leaves, emits folded botRoutes, and is deterministic", async () => {
    const dir = await mkdtemp(join(tmpdir(), "conducord-ct-codegen-"));

    try {
      await writeFiles(dir, {
        "src/routes/bot/commands/admin/_group.ts": `export default { description: "Admin commands" };\n`,
        "src/routes/bot/commands/admin/rewards/_branch.ts": `export default { description: "Rewards" };\n`,
        "src/routes/bot/commands/admin/rewards/season/_branch.ts": `export default { description: "Season" };\n`,
        "src/routes/bot/commands/admin/rewards/season/vip/bonus.ts": `export default {};\n`,
        "src/routes/bot/commands/admin/rewards/daily.ts": `export default {};\n`,
        "src/routes/bot/commands/admin/economy/_group.ts": `export default { description: "Economy" };\n`,
        "src/routes/bot/commands/admin/economy/payouts/_branch.ts": `export default { description: "Payouts" };\n`,
        "src/routes/bot/commands/admin/economy/payouts/grant.ts": `export default {};\n`,
      });

      const first = await Effect.runPromise(
        RouteCodegen.emit({
          routesDir: join(dir, "src/routes"),
          outDir: join(dir, "src"),
          plugins: [commandTreeCodegen()],
        }),
      );

      expect(first.botChanged).toBe(true);
      expect(first.pluginNodes?.length).toBe(2);

      const botGen = await readFile(first.botManifestPath, "utf8");
      expect(botGen).toContain("compileCommandTreeBranch");
      expect(botGen).toContain("extractGroupMetaMiddleware");
      expect(botGen).toContain(
        'import { CommandTree, compileCommandTreeBranch, extractGroupMetaErrorFormatters, extractGroupMetaMiddleware } from "conducord/command-tree";',
      );
      expect(botGen).toContain('bind("daily")');
      expect(botGen).toContain('bind("bonus")');
      expect(botGen).toContain('bind("season", [');
      expect(botGen).toContain('CommandTree.branch("vip", {');
      expect(botGen).toContain('bind("grant")');
      expect(botGen).toContain("export const botRoutes = [");

      const treeText = formatRouteTree(first);
      expect(treeText).toContain("/admin");
      expect(treeText).toContain("rewards (command-tree)");
      expect(treeText).toContain("season");
      expect(treeText).toContain("vip");
      expect(treeText).toContain("bonus");
      expect(treeText).toContain("payouts (command-tree)");

      const humanText = renderHumanEvent(
        CliEvent.GenerateCompleted({ result: first, regenerated: false }),
        AnsiStyle.plain,
      );

      expect(humanText).toContain("2 bot routes");

      const aiText = renderAiEvent(
        CliEvent.GenerateCompleted({ result: first, regenerated: false }),
      );

      expect(aiText).toContain("bot=2");
      expect(aiText).toContain("rewards (command-tree)");

      const second = await Effect.runPromise(
        RouteCodegen.emit({
          routesDir: join(dir, "src/routes"),
          outDir: join(dir, "src"),
          plugins: [commandTreeCodegen()],
        }),
      );

      expect(second.botChanged).toBe(false);
      const botGenSecond = await readFile(second.botManifestPath, "utf8");
      expect(botGenSecond).toBe(botGen);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("rejects invalid _branch.ts layouts: depth-1, _group+_branch collision, empty branch, reserved __menu__, >100-char leaf path, duplicate plugin names", async () => {
    const cases: Array<{
      readonly name: string;
      readonly files: Record<string, string>;
      readonly match: RegExp;
    }> = [
      {
        name: "depth-1 _branch.ts",
        files: {
          "src/routes/bot/commands/admin/_branch.ts": "export default {};\n",
          "src/routes/bot/commands/admin/ping.ts": "export default {};\n",
        },
        match: /depth 1/i,
      },
      {
        name: "_group.ts + _branch.ts collision",
        files: {
          "src/routes/bot/commands/admin/rewards/_group.ts": "export default {};\n",
          "src/routes/bot/commands/admin/rewards/_branch.ts": "export default {};\n",
          "src/routes/bot/commands/admin/rewards/daily.ts": "export default {};\n",
        },
        match: /cannot contain both/i,
      },
      {
        name: "empty branch",
        files: {
          "src/routes/bot/commands/admin/rewards/_branch.ts": "export default {};\n",
        },
        match: /at least one leaf/i,
      },
      {
        name: "reserved __menu__ leaf",
        files: {
          "src/routes/bot/commands/admin/rewards/_branch.ts": "export default {};\n",
          "src/routes/bot/commands/admin/rewards/__menu__.ts": "export default {};\n",
        },
        match: /__menu__/,
      },
      {
        name: "leaf path exceeding 100 chars",
        files: {
          "src/routes/bot/commands/admin/rewards/_branch.ts": "export default {};\n",
          [`src/routes/bot/commands/admin/rewards/${"a".repeat(35)}/${"b".repeat(35)}/${"c".repeat(35)}.ts`]:
            "export default {};\n",
        },
        match: /100-character/i,
      },
    ];

    await Promise.all(
      cases.map(async (testCase) => {
        const dir = await mkdtemp(join(tmpdir(), "conducord-ct-err-"));

        try {
          await writeFiles(dir, testCase.files);

          const exit = await Effect.runPromiseExit(
            RouteCodegen.emit({
              routesDir: join(dir, "src/routes"),
              outDir: join(dir, "src"),
              plugins: [commandTreeCodegen()],
            }),
          );

          expect(Exit.isFailure(exit)).toBe(true);

          if (Exit.isFailure(exit)) {
            expect(extractFailureReason(exit.cause)).toMatch(testCase.match);
          }
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      }),
    );

    const dupDir = await mkdtemp(join(tmpdir(), "conducord-ct-dup-"));

    try {
      await writeFiles(dupDir, {
        "src/routes/bot/commands/admin/rewards/_branch.ts": "export default {};\n",
        "src/routes/bot/commands/admin/rewards/daily.ts": "export default {};\n",
      });

      const exit = await Effect.runPromiseExit(
        RouteCodegen.emit({
          routesDir: join(dupDir, "src/routes"),
          outDir: join(dupDir, "src"),
          plugins: [commandTreeCodegen(), commandTreeCodegen()],
        }),
      );

      expect(Exit.isFailure(exit)).toBe(true);

      if (Exit.isFailure(exit)) {
        expect(extractFailureReason(exit.cause)).toMatch(/Duplicate codegen plugin name/i);
      }
    } finally {
      await rm(dupDir, { recursive: true, force: true });
    }

    const overlapDir = await mkdtemp(join(tmpdir(), "conducord-ct-overlap-"));

    try {
      await writeFiles(overlapDir, {
        "src/routes/bot/commands/admin/rewards/_branch.ts": "export default {};\n",
        "src/routes/bot/commands/admin/rewards/daily.ts": "export default {};\n",
      });

      const rivalPlugin: CodegenPlugin = defineCodegenPlugin<unknown>({
        name: "rival/plugin",
        claimDirectory: (ctx) =>
          ctx.depth === 2 && ctx.slug === "rewards"
            ? Effect.succeedSome({
                kind: "CommandSubtree",
                rootSlug: ctx.rootSlug,
                groupSlug: ctx.groupSlug,
                branchSlug: ctx.slug,
                claimedRelPath: ctx.relPath,
                claimedAbsoluteDir: ctx.absoluteDir,
                leafFiles: [],
                metaFiles: [],
                treeNode: { label: "rival", children: [] },
                payload: undefined,
              })
            : Effect.succeedNone,
        emitBotContributions: () =>
          Effect.fail(
            new CodegenPluginError({
              plugin: "rival/plugin",
              path: "",
              reason: "should not run",
            }),
          ),
      });

      const exit = await Effect.runPromiseExit(
        RouteCodegen.emit({
          routesDir: join(overlapDir, "src/routes"),
          outDir: join(overlapDir, "src"),
          plugins: [commandTreeCodegen(), rivalPlugin],
        }),
      );

      expect(Exit.isFailure(exit)).toBe(true);

      if (Exit.isFailure(exit)) {
        expect(extractFailureReason(exit.cause)).toMatch(/Overlapping directory claim/i);
      }
    } finally {
      await rm(overlapDir, { recursive: true, force: true });
    }
  });

  it("runs enclosing _group.ts middleware once-only on slash and runs it on companion actions", async () => {
    let groupMwRuns = 0;

    const groupMw = Middleware.make<never, never, never>({
      name: "admin-group-mw",
      run: (_ctx, next) => {
        groupMwRuns += 1;

        return next;
      },
    });

    const groupMeta = CommandGroup.meta({
      description: "Admin",
      middleware: [groupMw] as const,
    });

    const rewardsBranch = CommandTree.defineBranch({
      description: "Manage rewards",
      paramMode: "modal",
    });

    const dailyLeaf = rewardsBranch.leaf({
      description: "Claim daily",
      handler: () => Effect.flatMap(InitialResponder, (r) => r.reply({ content: "claimed!" })),
    });

    const compiled = compileCommandTreeBranch(
      "admin",
      "rewards",
      rewardsBranch.bind("rewards", [dailyLeaf.bind("daily")]),
      extractGroupMetaMiddleware(groupMeta),
    );

    const adminGroup = CommandGroup.make({
      name: "admin",
      meta: groupMeta,
      subcommands: [compiled.subcommand],
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [adminGroup, ...compiled.actions],
        appLayer: Layer.empty,
      }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry);

    const runtimeLayer = Layer.mergeAll(
      CommandTreeDraftStoreFromCacheLayer.pipe(Layer.provide(CacheDriver.memory())),
      makeMockRestLayer(),
    );

    const slashResp = await Effect.runPromise(
      dispatcher
        .dispatch(makeSlashSubcommand("admin", "rewards"))
        .pipe(Effect.provide(runtimeLayer)),
    );

    expect(slashResp.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
    expect(groupMwRuns).toBe(1);

    const selectId =
      slashResp.type === InteractionCallbackType.enums.ChannelMessageWithSource
        ? findCustomIds(slashResp)[0]
        : undefined;

    expect(selectId).toBeDefined();

    if (selectId !== undefined) {
      const leafResp = await Effect.runPromise(
        dispatcher.dispatch(makeSelectIx(selectId, ["l:0"])).pipe(Effect.provide(runtimeLayer)),
      );

      expect(leafResp.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
      expect(groupMwRuns).toBe(2);
    }
  });

  it("enforces inline 100-char leaf path and 25-option cap guards", () => {
    const longPathBranch = CommandTree.defineBranch({
      description: "Long inline",
      paramMode: "positional",
    });

    const leafA = longPathBranch.leaf({
      description: "A",
      handler: () => Effect.flatMap(InitialResponder, (r) => r.reply({ content: "ok" })),
    });

    expect(() =>
      compileCommandTreeBranch(
        "admin",
        "ops",
        longPathBranch.bind("ops", [
          CommandTree.branch("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", {
            description: "sub",
            children: [leafA.bind("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")],
          }),
        ]),
      ),
    ).toThrow(/100/);

    const bigParams = Array.from({ length: 25 }, (_, i) =>
      TreeParam.string(`p${String(i)}`, { description: "p" }),
    );

    const overCapBranch = CommandTree.defineBranch({
      description: "Over 25 options",
      paramMode: "positional",
    });

    const bigLeaf = overCapBranch.leaf({
      description: "Big",
      params: bigParams,
      handler: () => Effect.flatMap(InitialResponder, (r) => r.reply({ content: "ok" })),
    });

    expect(() =>
      compileCommandTreeBranch("admin", "ops", overCapBranch.bind("ops", [bigLeaf.bind("big")])),
    ).toThrow(/25/);
  });

  it("enforces contravariant Parent typing across defineBranch and defineSubBranch", () => {
    const branchA = CommandTree.defineBranch({
      description: "Branch A",
      paramMode: "modal",
      useDraftStore: true,
      sharedOptions: [TreeShared.string("guild_tag", { description: "Tag" })],
    });

    const branchB = CommandTree.defineBranch({
      description: "Branch B",
      paramMode: "modal",
      sharedOptions: [TreeShared.integer("count", { description: "Count" })],
    });

    const leafForA = branchA.leaf({
      description: "Uses guildTag",
      handler: ({ parent }) =>
        Effect.flatMap(InitialResponder, (r) =>
          r.reply({ content: Option.getOrElse(parent.guild_tag, () => "") }),
        ),
    });

    const subA = CommandTree.defineSubBranch({ description: "Sub A" });
    const boundValid = branchA.bind("a", [subA.bind("sub", [leafForA.bind("ok")])]);
    expect(boundValid.name).toBe("a");

    const checkMismatch = () => {
      // @ts-expect-error leaf bound to branchA cannot be mounted inside branchB
      branchB.bind("b", [leafForA.bind("bad")]);
    };

    expect(Predicate.isFunction(checkMismatch)).toBe(true);
  });

  it("rejects depth-1 plugin claims, missing/duplicate contributions, and cross-specifier import collisions", async () => {
    const baseDir = await mkdtemp(join(tmpdir(), "conducord-ct-plugin-guards-"));

    try {
      await writeFiles(baseDir, {
        "src/routes/bot/commands/admin/rewards/daily.ts": "export default {};\n",
      });

      const depth1ClaimPlugin: CodegenPlugin = defineCodegenPlugin<unknown>({
        name: "bad/depth1",
        claimDirectory: (ctx) =>
          ctx.depth === 1
            ? Effect.succeedSome({
                kind: "CommandSubtree",
                rootSlug: ctx.rootSlug,
                groupSlug: ctx.groupSlug,
                branchSlug: ctx.slug,
                claimedRelPath: ctx.relPath,
                claimedAbsoluteDir: ctx.absoluteDir,
                leafFiles: [],
                metaFiles: [],
                treeNode: { label: "d1", children: [] },
                payload: undefined,
              })
            : Effect.succeedNone,
        emitBotContributions: () => Effect.succeed([]),
      });

      const depth1Exit = await Effect.runPromiseExit(
        RouteCodegen.generate({
          routesDir: join(baseDir, "src/routes"),
          outDir: join(baseDir, "src"),
          plugins: [depth1ClaimPlugin],
        }),
      );

      expect(Exit.isFailure(depth1Exit)).toBe(true);

      if (Exit.isFailure(depth1Exit)) {
        expect(extractFailureReason(depth1Exit.cause)).toMatch(/depth-1/i);
      }

      const missingContribPlugin: CodegenPlugin = defineCodegenPlugin<unknown>({
        name: "bad/missing-contrib",
        claimDirectory: (ctx) =>
          ctx.depth === 2 && ctx.slug === "rewards"
            ? Effect.succeedSome({
                kind: "CommandSubtree",
                rootSlug: ctx.rootSlug,
                groupSlug: ctx.groupSlug,
                branchSlug: ctx.slug,
                claimedRelPath: ctx.relPath,
                claimedAbsoluteDir: ctx.absoluteDir,
                leafFiles: [],
                metaFiles: [],
                treeNode: { label: "missing", children: [] },
                payload: undefined,
              })
            : Effect.succeedNone,
        emitBotContributions: () => Effect.succeed([]),
      });

      const missingExit = await Effect.runPromiseExit(
        RouteCodegen.generate({
          routesDir: join(baseDir, "src/routes"),
          outDir: join(baseDir, "src"),
          plugins: [missingContribPlugin],
        }),
      );

      expect(Exit.isFailure(missingExit)).toBe(true);

      if (Exit.isFailure(missingExit)) {
        expect(extractFailureReason(missingExit.cause)).toMatch(
          /without emitting a matching BotRouteContribution/i,
        );
      }

      const dupContribPlugin: CodegenPlugin = defineCodegenPlugin<unknown>({
        name: "bad/dup-contrib",
        claimDirectory: (ctx) =>
          ctx.depth === 2 && ctx.slug === "rewards"
            ? Effect.succeedSome({
                kind: "CommandSubtree",
                rootSlug: ctx.rootSlug,
                groupSlug: ctx.groupSlug,
                branchSlug: ctx.slug,
                claimedRelPath: ctx.relPath,
                claimedAbsoluteDir: ctx.absoluteDir,
                leafFiles: [],
                metaFiles: [],
                treeNode: { label: "dup", children: [] },
                payload: undefined,
              })
            : Effect.succeedNone,
        emitBotContributions: () =>
          Effect.succeed([
            {
              imports: [],
              declarations: [],
              rootSlug: "admin",
              groupSlug: Option.none(),
              branchSlug: "rewards",
              subcommandExpr: "a",
              spreadActionExprs: [],
              treeNode: { label: "a", children: [] },
            },
            {
              imports: [],
              declarations: [],
              rootSlug: "admin",
              groupSlug: Option.none(),
              branchSlug: "rewards",
              subcommandExpr: "b",
              spreadActionExprs: [],
              treeNode: { label: "b", children: [] },
            },
          ]),
      });

      const dupExit = await Effect.runPromiseExit(
        RouteCodegen.generate({
          routesDir: join(baseDir, "src/routes"),
          outDir: join(baseDir, "src"),
          plugins: [dupContribPlugin],
        }),
      );

      expect(Exit.isFailure(dupExit)).toBe(true);

      if (Exit.isFailure(dupExit)) {
        expect(extractFailureReason(dupExit.cause)).toMatch(/Duplicate BotRouteContribution/i);
      }

      const importCollisionPlugin: CodegenPlugin = defineCodegenPlugin<unknown>({
        name: "bad/import-collision",
        claimDirectory: (ctx) =>
          ctx.depth === 2 && ctx.slug === "rewards"
            ? Effect.succeedSome({
                kind: "CommandSubtree",
                rootSlug: ctx.rootSlug,
                groupSlug: ctx.groupSlug,
                branchSlug: ctx.slug,
                claimedRelPath: ctx.relPath,
                claimedAbsoluteDir: ctx.absoluteDir,
                leafFiles: [],
                metaFiles: [],
                treeNode: { label: "col", children: [] },
                payload: undefined,
              })
            : Effect.succeedNone,
        emitBotContributions: () =>
          Effect.succeed([
            {
              imports: [
                { from: "./alpha.ts", defaultAs: "sharedAlias" },
                { from: "./beta.ts", defaultAs: "sharedAlias" },
              ],
              declarations: [],
              rootSlug: "admin",
              groupSlug: Option.none(),
              branchSlug: "rewards",
              subcommandExpr: "sharedAlias",
              spreadActionExprs: [],
              treeNode: { label: "col", children: [] },
            },
          ]),
      });

      const colExit = await Effect.runPromiseExit(
        RouteCodegen.generate({
          routesDir: join(baseDir, "src/routes"),
          outDir: join(baseDir, "src"),
          plugins: [importCollisionPlugin],
        }),
      );

      expect(Exit.isFailure(colExit)).toBe(true);

      if (Exit.isFailure(colExit)) {
        expect(extractFailureReason(colExit.cause)).toMatch(
          /Conflicting import identifier "sharedAlias"/i,
        );
      }
    } finally {
      await rm(baseDir, { recursive: true, force: true });
    }
  });

  it("excludes empty nested subfolder _branch.ts from emitted manifest imports", async () => {
    const emptySubDir = await mkdtemp(join(tmpdir(), "conducord-ct-empty-sub-"));

    try {
      await writeFiles(emptySubDir, {
        "src/routes/bot/commands/admin/rewards/_branch.ts": "export default {};\n",
        "src/routes/bot/commands/admin/rewards/daily.ts": "export default {};\n",
        "src/routes/bot/commands/admin/rewards/empty_sub/_branch.ts": "export default {};\n",
      });

      const res = await Effect.runPromise(
        RouteCodegen.generate({
          routesDir: join(emptySubDir, "src/routes"),
          outDir: join(emptySubDir, "src"),
          plugins: [commandTreeCodegen()],
        }),
      );

      expect(res.botManifestContent).toContain("./routes/bot/commands/admin/rewards/daily");
      expect(res.botManifestContent).not.toContain("empty_sub");
    } finally {
      await rm(emptySubDir, { recursive: true, force: true });
    }
  });

  it("forwards enclosing _group.ts onError chain to compiled modal action routes", async () => {
    const {
      CommandGroup,
      Conducord,
      ERROR_FORMATTER_FALLBACK,
      InteractionDispatcher,
      isErrorFormatterFallback,
    } = await import("../src/index.ts");

    const {
      CommandTree,
      compileCommandTreeBranch,
      extractGroupMetaErrorFormatters,
      extractGroupMetaMiddleware,
    } = await import("../src/command-tree/index.ts");

    const { Cause, Data, Option } = await import("effect");

    class ModalActionBoom extends Data.TaggedError("ModalActionBoom")<{
      readonly detail: string;
    }> {}

    const groupMeta = CommandGroup.meta({
      description: "Admin tools",
      onError: ({ cause, fallback }) => {
        const failure = Cause.findErrorOption(cause);

        if (Option.isSome(failure) && failure.value instanceof ModalActionBoom) {
          return { content: "handled-by-group-onError" };
        }

        const fb = fallback();
        expect(isErrorFormatterFallback(fb)).toBe(true);
        expect(fb).toBe(ERROR_FORMATTER_FALLBACK);

        return fb;
      },
    });

    const branch = CommandTree.defineBranch({
      description: "Modal branch",
      paramMode: "modal",
    });

    const explodeLeaf = branch.leaf({
      description: "Explodes on select",
      handler: () => Effect.fail(new ModalActionBoom({ detail: "boom" })),
    });

    const compiled = compileCommandTreeBranch(
      "admin",
      "ops",
      branch.bind("ops", [explodeLeaf.bind("explode")]),
      [...extractGroupMetaMiddleware(groupMeta)],
      [...extractGroupMetaErrorFormatters(groupMeta)],
    );

    expect(compiled.actions.length).toBeGreaterThan(0);

    for (const action of compiled.actions) {
      expect(action.onErrorChain.length).toBe(1);
    }

    const selectAction = compiled.actions[0];
    expect(selectAction).toBeDefined();

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [
          CommandGroup.make({
            name: "admin",
            meta: groupMeta,
            subcommands: [compiled.subcommand],
          }),
          ...compiled.actions,
        ],
        appLayer: Layer.empty,
      }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry);

    const runtimeLayer = Layer.mergeAll(
      CommandTreeDraftStoreFromCacheLayer.pipe(Layer.provide(CacheDriver.memory())),
      makeMockRestLayer(),
    );

    const menuReply = await Effect.runPromise(
      dispatcher.dispatch(makeSlashSubcommand("admin", "ops")).pipe(Effect.provide(runtimeLayer)),
    );

    expect(menuReply.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);

    const selectId =
      menuReply.type === InteractionCallbackType.enums.ChannelMessageWithSource
        ? findCustomIds(menuReply)[0]
        : undefined;

    expect(selectId).toBeDefined();

    if (selectId !== undefined) {
      const actionReply = await Effect.runPromise(
        dispatcher.dispatch(makeSelectIx(selectId, ["l:0"])).pipe(Effect.provide(runtimeLayer)),
      );

      expect(actionReply.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);

      if (actionReply.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
        expect(actionReply.data.content).toBe("handled-by-group-onError");
      }
    }
  });

  it("runs branch-scoped domain onError before enclosing _group.ts onError on inline and modal branches", async () => {
    const { CommandGroup, Conducord, InteractionDispatcher } = await import("../src/index.ts");

    const {
      TestCommand,
      ERROR_FORMATTER_FALLBACK,
      isErrorFormatterFallback,
      makeTestErrorFormatterContext,
    } = await import("../src/testing/index.ts");

    const { CommandTree, compileCommandTreeBranch, extractGroupMetaErrorFormatters } =
      await import("../src/command-tree/index.ts");

    const { Cause, Data, Option } = await import("effect");

    class BranchHandled extends Data.TaggedError("BranchHandled")<{}> {}

    class GroupHandled extends Data.TaggedError("GroupHandled")<{}> {}

    class Unhandled extends Data.TaggedError("Unhandled")<{}> {}

    const groupMeta = CommandGroup.meta({
      description: "Outer group",
      onError: ({ cause, fallback }) => {
        const failure = Cause.findErrorOption(cause);

        if (Option.isSome(failure) && failure.value instanceof GroupHandled) {
          return { content: "handled-by-group" };
        }

        return fallback();
      },
    });

    const inlineBranch = CommandTree.defineBranch({
      description: "Inline branch with scoped onError",
      paramMode: "autocomplete",
      onError: ({ cause, fallback }) => {
        const failure = Cause.findErrorOption(cause);

        if (Option.isSome(failure) && failure.value instanceof BranchHandled) {
          return { content: "handled-by-branch" };
        }

        return fallback();
      },
    });

    const branchLeaf = inlineBranch.leaf({
      description: "Fails with BranchHandled",
      handler: () => Effect.fail(new BranchHandled()),
    });

    const compiledInline = compileCommandTreeBranch(
      "root",
      "inline",
      inlineBranch.bind("inline", [branchLeaf.bind("boom")]),
      [],
      [...extractGroupMetaErrorFormatters(groupMeta)],
    );

    const inlineRes = await Effect.runPromise(
      TestCommand.execute(compiledInline.subcommand, { options: { action: "boom" } }),
    );

    expect(inlineRes.outcome).toBe("failed");

    if (
      "type" in inlineRes.ack &&
      inlineRes.ack.type === InteractionCallbackType.enums.ChannelMessageWithSource
    ) {
      expect(inlineRes.ack.data.content).toBe("handled-by-branch");
    }

    const modalBranch = CommandTree.defineBranch({
      description: "Modal branch with scoped onError",
      paramMode: "modal",
      onError: ({ cause, fallback }) => {
        const failure = Cause.findErrorOption(cause);

        if (Option.isSome(failure) && failure.value instanceof BranchHandled) {
          return { content: "handled-by-modal-branch" };
        }

        return fallback();
      },
    });

    const modalBranchLeaf = modalBranch.leaf({
      description: "Branch error",
      handler: () => Effect.fail(new BranchHandled()),
    });

    const modalGroupLeaf = modalBranch.leaf({
      description: "Group error",
      handler: () => Effect.fail(new GroupHandled()),
    });

    const compiledModal = compileCommandTreeBranch(
      "root",
      "modal",
      modalBranch.bind("modal", [modalBranchLeaf.bind("b"), modalGroupLeaf.bind("g")]),
      [],
      [...extractGroupMetaErrorFormatters(groupMeta)],
    );

    for (const action of compiledModal.actions) {
      expect(action.onErrorChain.length).toBe(2);
    }

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [
          CommandGroup.make({
            name: "root",
            meta: groupMeta,
            subcommands: [compiledModal.subcommand],
          }),
          ...compiledModal.actions,
        ],
        appLayer: Layer.empty,
      }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry);

    const runtimeLayer = Layer.mergeAll(
      CommandTreeDraftStoreFromCacheLayer.pipe(Layer.provide(CacheDriver.memory())),
      makeMockRestLayer(),
    );

    const menuReply = await Effect.runPromise(
      dispatcher.dispatch(makeSlashSubcommand("root", "modal")).pipe(Effect.provide(runtimeLayer)),
    );

    expect(menuReply.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);

    const selectId =
      menuReply.type === InteractionCallbackType.enums.ChannelMessageWithSource
        ? findCustomIds(menuReply)[0]
        : undefined;

    expect(selectId).toBeDefined();

    if (selectId !== undefined) {
      const branchReply = await Effect.runPromise(
        dispatcher.dispatch(makeSelectIx(selectId, ["l:0"])).pipe(Effect.provide(runtimeLayer)),
      );

      if (branchReply.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
        expect(branchReply.data.content).toBe("handled-by-modal-branch");
      }

      const groupReply = await Effect.runPromise(
        dispatcher.dispatch(makeSelectIx(selectId, ["l:1"])).pipe(Effect.provide(runtimeLayer)),
      );

      if (groupReply.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
        expect(groupReply.data.content).toBe("handled-by-group");
      }
    }

    const ctx = makeTestErrorFormatterContext({
      cause: Cause.fail(new Unhandled()),
      routeKey: "root.inline",
    });

    expect(Option.getOrUndefined(ctx.routeKey)).toBe("root.inline");
    expect(Option.isNone(ctx.invocation)).toBe(true);
    expect(Option.isNone(ctx.traceId)).toBe(true);

    const fb = ctx.fallback();

    expect(isErrorFormatterFallback(fb)).toBe(true);
    expect(fb).toBe(ERROR_FORMATTER_FALLBACK);
  });
});
