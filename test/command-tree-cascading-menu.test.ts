import { CacheDriver } from "../src/cache/index.ts";
import { describe, expect, it } from "bun:test";
import { Data, Deferred, Effect, Fiber, Layer, Option, Predicate, Redacted, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import {
  ApplicationCommandOptionType,
  InteractionCallbackType,
  InteractionType,
  Interaction,
} from "effecord/model/interaction";
import { GuildId } from "effecord/model/guild";
import { UserId } from "effecord/model/user";
import { type CreateInteractionResponseBody, DiscordRest } from "effecord/rest";
import {
  CommandGroup,
  Conducord,
  DeferredResponder,
  InitialResponder,
  InteractionDispatcher,
  UpdateResponder,
} from "../src/index.ts";
import {
  CommandTree,
  CommandTreeDraftStore,
  CommandTreeDraftStoreFromCacheLayer,
  TreeParam,
  TreeShared,
  compileCommandTreeBranch,
} from "../src/command-tree/index.ts";
import { buildDraftKey } from "../src/command-tree/draft/index.ts";
import {
  LeafIndex,
  MENU_DRAFT_LEAF_PATH,
  MenuNodeIndex,
  MenuPage,
  ModalWireFrame,
  WizardButtonOp,
  WizardId,
  decodeMenuNavFrame,
  encodeModalWireFrame,
} from "../src/command-tree/wire/index.ts";
import { encodeBase62, hashRoutePathSync } from "../src/custom-id/codec.ts";

const GUILD_ID = "300000000000000001";
const USER_ID = "500000000000000001";
const decodeGuildId = Schema.decodeUnknownSync(GuildId);
const decodeUserId = Schema.decodeUnknownSync(UserId);

const makeSubcommandSlash = (
  rootName: string,
  subName: string,
  options: ReadonlyArray<{
    readonly name: string;
    readonly type: number;
    readonly value: unknown;
  }> = [],
  userId = USER_ID,
): Interaction =>
  Schema.decodeUnknownSync(Interaction)({
    id: "100000000000000001",
    application_id: "200000000000000001",
    type: InteractionType.enums.ApplicationCommand,
    token: "mock-token",
    version: 1,
    guild_id: GUILD_ID,
    channel_id: "400000000000000001",
    member: {
      user: {
        id: userId,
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
      options: [
        {
          name: subName,
          type: ApplicationCommandOptionType.enums.SubCommand,
          options,
        },
      ],
    },
  });

const makeComponentIx = (
  customId: string,
  componentType: number,
  values?: ReadonlyArray<string>,
  userId = USER_ID,
): Interaction =>
  Schema.decodeSync(Interaction)({
    id: "100000000000000002",
    application_id: "200000000000000001",
    type: InteractionType.enums.MessageComponent,
    token: "mock-token",
    version: 1,
    guild_id: GUILD_ID,
    channel_id: "400000000000000001",
    member: {
      user: {
        id: userId,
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
    data:
      values !== undefined
        ? {
            custom_id: customId,
            component_type: componentType,
            values,
          }
        : {
            custom_id: customId,
            component_type: componentType,
          },
  });

const makeModalSubmitIx = (
  customId: string,
  fields: Record<string, string>,
  userId = USER_ID,
): Interaction =>
  Schema.decodeSync(Interaction)({
    id: "100000000000000003",
    application_id: "200000000000000001",
    type: InteractionType.enums.ModalSubmit,
    token: "mock-token",
    version: 1,
    guild_id: GUILD_ID,
    channel_id: "400000000000000001",
    member: {
      user: {
        id: userId,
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
      custom_id: customId,
      components: Object.entries(fields).map(([fieldId, value]) => ({
        type: 1,
        components: [
          {
            type: 4,
            custom_id: fieldId,
            value,
          },
        ],
      })),
    },
  });

const makeMockRestLayer = (): Layer.Layer<DiscordRest> => {
  const mockHttp = HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }))),
  );

  return DiscordRest.layer(Redacted.make("cascading-menu-test-token")).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, mockHttp)),
    Layer.orDie,
  );
};

const collectResponseNodes = (resp: CreateInteractionResponseBody): ReadonlyArray<unknown> => {
  const nodes: Array<unknown> = [];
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

    nodes.push(current);

    for (const val of Object.values(current)) {
      if (Array.isArray(val) || Predicate.isObject(val)) {
        queue.push(val);
      }
    }
  }

  return nodes;
};

const findAllCustomIds = (resp: CreateInteractionResponseBody): Array<string> => {
  const found: Array<string> = [];

  for (const current of collectResponseNodes(resp)) {
    if (!Predicate.isObject(current)) {
      continue;
    }

    if (Predicate.hasProperty(current, "custom_id") && Predicate.isString(current.custom_id)) {
      found.push(current.custom_id);
    }

    if (Predicate.hasProperty(current, "customId") && Predicate.isString(current.customId)) {
      found.push(current.customId);
    }
  }

  return found;
};

const findSelectOptions = (
  resp: CreateInteractionResponseBody,
): Array<{ readonly label: string; readonly value: string }> => {
  const found: Array<{ readonly label: string; readonly value: string }> = [];

  for (const current of collectResponseNodes(resp)) {
    if (
      !Predicate.isObject(current) ||
      !Predicate.hasProperty(current, "options") ||
      !Array.isArray(current.options)
    ) {
      continue;
    }

    const opts: ReadonlyArray<unknown> = current.options;

    for (const opt of opts) {
      if (
        Predicate.isObject(opt) &&
        Predicate.hasProperty(opt, "label") &&
        Predicate.isString(opt.label) &&
        Predicate.hasProperty(opt, "value") &&
        Predicate.isString(opt.value)
      ) {
        found.push({ label: opt.label, value: opt.value });
      }
    }
  }

  return found;
};

const findButtons = (
  resp: CreateInteractionResponseBody,
): Array<{ readonly label: string; readonly customId: string; readonly disabled?: boolean }> => {
  const found: Array<{
    readonly label: string;
    readonly customId: string;
    readonly disabled?: boolean;
  }> = [];

  for (const current of collectResponseNodes(resp)) {
    if (!Predicate.isObject(current)) {
      continue;
    }

    const btnId =
      Predicate.hasProperty(current, "custom_id") && Predicate.isString(current.custom_id)
        ? current.custom_id
        : Predicate.hasProperty(current, "customId") && Predicate.isString(current.customId)
          ? current.customId
          : undefined;

    if (
      Predicate.hasProperty(current, "type") &&
      current.type === 2 &&
      Predicate.hasProperty(current, "label") &&
      Predicate.isString(current.label) &&
      btnId !== undefined
    ) {
      if (Predicate.hasProperty(current, "disabled") && Predicate.isBoolean(current.disabled)) {
        found.push({
          label: current.label,
          customId: btnId,
          disabled: current.disabled,
        });
      } else {
        found.push({
          label: current.label,
          customId: btnId,
        });
      }
    }
  }

  return found;
};

const findTexts = (resp: CreateInteractionResponseBody): Array<string> => {
  const found: Array<string> = [];

  for (const current of collectResponseNodes(resp)) {
    if (
      Predicate.isObject(current) &&
      Predicate.hasProperty(current, "content") &&
      Predicate.isString(current.content)
    ) {
      found.push(current.content);
    }
  }

  return found;
};

describe("command-tree cascading menus, pagination, fallbacks, and useDraftStore", () => {
  it("navigates root -> season -> vip -> bonus and back with live breadcrumbs and <=100-byte customIds", async () => {
    let executedBonus = false;

    const rewardsBranch = CommandTree.defineBranch({
      description: "Rewards manager",
      paramMode: "modal",
    });

    const bonusLeaf = rewardsBranch.leaf({
      description: "Grant VIP bonus",
      handler: () => {
        executedBonus = true;

        return Effect.flatMap(UpdateResponder, (r) => r.update({ content: "bonus granted!" }));
      },
    });

    const dailyLeaf = rewardsBranch.leaf({
      description: "Grant daily",
      handler: () =>
        Effect.flatMap(UpdateResponder, (r) => r.update({ content: "daily granted!" })),
    });

    const compiled = compileCommandTreeBranch(
      "admin",
      "rewards",
      rewardsBranch.bind("rewards", [
        dailyLeaf.bind("daily"),
        CommandTree.branch("season", {
          description: "Season rewards",
          children: [
            CommandTree.branch("vip", {
              description: "VIP tier",
              children: [bonusLeaf.bind("bonus")],
            }),
          ],
        }),
      ]),
    );

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [
          CommandGroup.make({
            name: "admin",
            description: "Admin",
            subcommands: [compiled.subcommand],
          }),
          ...compiled.actions,
        ],
        appLayer: Layer.empty,
      }),
    );

    const rawDispatcher = InteractionDispatcher.make(app.registry);

    const runtimeLayer = Layer.mergeAll(
      CommandTreeDraftStoreFromCacheLayer.pipe(Layer.provide(CacheDriver.memory())),
      makeMockRestLayer(),
    );

    const dispatcher = {
      dispatch: (ix: Interaction) => rawDispatcher.dispatch(ix).pipe(Effect.provide(runtimeLayer)),
    };

    const rootResp = await Effect.runPromise(
      dispatcher.dispatch(makeSubcommandSlash("admin", "rewards")),
    );

    expect(rootResp.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);

    if (rootResp.type !== InteractionCallbackType.enums.ChannelMessageWithSource) {
      return;
    }

    const rootIds = findAllCustomIds(rootResp);
    const rootSelectId = rootIds[0];

    expect(rootIds.length).toBe(1);
    expect(rootSelectId).toBeDefined();

    if (rootSelectId === undefined) {
      return;
    }

    expect(rootSelectId.length).toBeLessThanOrEqual(100);

    const rootOpts = findSelectOptions(rootResp);
    const seasonOpt = rootOpts.find((o) => o.label.includes("season"));

    expect(seasonOpt).toBeDefined();
    expect(seasonOpt?.value.startsWith("f:")).toBe(true);

    if (seasonOpt === undefined) {
      return;
    }

    const seasonResp = await Effect.runPromise(
      dispatcher.dispatch(makeComponentIx(rootSelectId, 3, [seasonOpt.value])),
    );

    expect(seasonResp.type).toBe(InteractionCallbackType.enums.UpdateMessage);

    if (
      seasonResp.type !== InteractionCallbackType.enums.UpdateMessage ||
      seasonResp.data === undefined
    ) {
      return;
    }

    expect(findTexts(seasonResp).join(" ")).toContain("/admin rewards › season");
    const seasonButtons = findButtons(seasonResp);
    expect(seasonButtons.some((b) => b.label.includes("Back"))).toBe(true);
    const seasonSelectId = findAllCustomIds(seasonResp)[0];
    const vipOpt = findSelectOptions(seasonResp).find((o) => o.label.includes("vip"));

    expect(seasonSelectId).toBeDefined();
    expect(vipOpt).toBeDefined();

    if (seasonSelectId === undefined || vipOpt === undefined) {
      return;
    }

    const vipResp = await Effect.runPromise(
      dispatcher.dispatch(makeComponentIx(seasonSelectId, 3, [vipOpt.value])),
    );

    expect(vipResp.type).toBe(InteractionCallbackType.enums.UpdateMessage);

    if (
      vipResp.type !== InteractionCallbackType.enums.UpdateMessage ||
      vipResp.data === undefined
    ) {
      return;
    }

    expect(findTexts(vipResp).join(" ")).toContain("/admin rewards › season › vip");
    const vipBackBtn = findButtons(vipResp).find((b) => b.label.includes("Back"));

    expect(vipBackBtn).toBeDefined();

    if (vipBackBtn === undefined) {
      return;
    }

    const backToSeasonResp = await Effect.runPromise(
      dispatcher.dispatch(makeComponentIx(vipBackBtn.customId, 2)),
    );

    expect(backToSeasonResp.type).toBe(InteractionCallbackType.enums.UpdateMessage);

    if (
      backToSeasonResp.type !== InteractionCallbackType.enums.UpdateMessage ||
      backToSeasonResp.data === undefined
    ) {
      return;
    }

    expect(findTexts(backToSeasonResp).join(" ")).toContain("/admin rewards › season");

    const vipSelectId = findAllCustomIds(vipResp)[0];
    const bonusOpt = findSelectOptions(vipResp).find((o) => o.label === "bonus");

    expect(vipSelectId).toBeDefined();
    expect(bonusOpt?.value.startsWith("l:")).toBe(true);

    if (vipSelectId === undefined || bonusOpt === undefined) {
      return;
    }

    const bonusResp = await Effect.runPromise(
      dispatcher.dispatch(makeComponentIx(vipSelectId, 3, [bonusOpt.value])),
    );

    expect(bonusResp.type).toBe(InteractionCallbackType.enums.UpdateMessage);
    expect(executedBonus).toBe(true);
  });

  it("paginates folders with >25 entries using unique Prev/Next customIds", async () => {
    const branch = CommandTree.defineBranch({
      description: "Large menu",
      paramMode: "modal",
    });

    const leaves = Array.from({ length: 30 }, (_, i) =>
      branch
        .leaf({
          description: `Item ${String(i)}`,
          handler: () =>
            Effect.flatMap(UpdateResponder, (r) => r.update({ content: `ran ${String(i)}` })),
        })
        .bind(`item_${String(i).padStart(2, "0")}`),
    );

    const compiled = compileCommandTreeBranch("big", "menu", branch.bind("menu", leaves));

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [
          CommandGroup.make({
            name: "big",
            description: "Big",
            subcommands: [compiled.subcommand],
          }),
          ...compiled.actions,
        ],
        appLayer: Layer.empty,
      }),
    );

    const rawDispatcher = InteractionDispatcher.make(app.registry);

    const runtimeLayer = Layer.mergeAll(
      CommandTreeDraftStoreFromCacheLayer.pipe(Layer.provide(CacheDriver.memory())),
      makeMockRestLayer(),
    );

    const dispatcher = {
      dispatch: (ix: Interaction) => rawDispatcher.dispatch(ix).pipe(Effect.provide(runtimeLayer)),
    };

    const page0 = await Effect.runPromise(dispatcher.dispatch(makeSubcommandSlash("big", "menu")));
    expect(page0.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);

    if (page0.type !== InteractionCallbackType.enums.ChannelMessageWithSource) {
      return;
    }

    expect(findSelectOptions(page0).length).toBe(25);
    const page0Buttons = findButtons(page0);
    const prevBtn = page0Buttons.find((b) => b.label === "Prev");
    const nextBtn = page0Buttons.find((b) => b.label === "Next");
    expect(prevBtn).toBeDefined();
    expect(nextBtn).toBeDefined();
    expect(prevBtn?.customId).not.toBe(nextBtn?.customId);
    expect(prevBtn?.disabled).toBe(true);
    expect(nextBtn?.disabled).toBe(false);

    if (nextBtn === undefined) {
      return;
    }

    const page1 = await Effect.runPromise(
      dispatcher.dispatch(makeComponentIx(nextBtn.customId, 2)),
    );

    expect(page1.type).toBe(InteractionCallbackType.enums.UpdateMessage);

    if (page1.type !== InteractionCallbackType.enums.UpdateMessage || page1.data === undefined) {
      return;
    }

    expect(findSelectOptions(page1).length).toBe(5);
    const page1Buttons = findButtons(page1);
    expect(page1Buttons.find((b) => b.label === "Prev")?.disabled).toBe(false);
    expect(page1Buttons.find((b) => b.label === "Next")?.disabled).toBe(true);
  });

  it("handles permission-drift empty folder fallback with Back button and OOB expired menu fallback", async () => {
    let allowSecret = true;

    const branch = CommandTree.defineBranch({
      description: "Guarded",
      paramMode: "modal",
    });

    const secretLeaf = branch.leaf({
      description: "Secret",
      visibilityGuard: () => Effect.sync(() => allowSecret),
      handler: () => Effect.flatMap(UpdateResponder, (r) => r.update({ content: "secret" })),
    });

    const publicLeaf = branch.leaf({
      description: "Public",
      handler: () => Effect.flatMap(UpdateResponder, (r) => r.update({ content: "public" })),
    });

    const compiled = compileCommandTreeBranch(
      "guard",
      "ops",
      branch.bind("ops", [
        publicLeaf.bind("pub"),
        CommandTree.branch("restricted", {
          description: "Restricted",
          children: [secretLeaf.bind("secret")],
        }),
      ]),
    );

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [
          CommandGroup.make({
            name: "guard",
            description: "Guard",
            subcommands: [compiled.subcommand],
          }),
          ...compiled.actions,
        ],
        appLayer: Layer.empty,
      }),
    );

    const rawDispatcher = InteractionDispatcher.make(app.registry);

    const runtimeLayer = Layer.mergeAll(
      CommandTreeDraftStoreFromCacheLayer.pipe(Layer.provide(CacheDriver.memory())),
      makeMockRestLayer(),
    );

    const dispatcher = {
      dispatch: (ix: Interaction) => rawDispatcher.dispatch(ix).pipe(Effect.provide(runtimeLayer)),
    };

    const rootResp = await Effect.runPromise(
      dispatcher.dispatch(makeSubcommandSlash("guard", "ops")),
    );

    expect(rootResp.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);

    if (rootResp.type !== InteractionCallbackType.enums.ChannelMessageWithSource) {
      return;
    }

    const selectId = findAllCustomIds(rootResp)[0];

    const restrictedOpt = findSelectOptions(rootResp).find((o) => o.label.includes("restricted"));

    expect(selectId).toBeDefined();
    expect(restrictedOpt).toBeDefined();

    if (selectId === undefined || restrictedOpt === undefined) {
      return;
    }

    allowSecret = false;

    const emptyFolderResp = await Effect.runPromise(
      dispatcher.dispatch(makeComponentIx(selectId, 3, [restrictedOpt.value])),
    );

    expect(emptyFolderResp.type).toBe(InteractionCallbackType.enums.UpdateMessage);

    if (
      emptyFolderResp.type !== InteractionCallbackType.enums.UpdateMessage ||
      emptyFolderResp.data === undefined
    ) {
      return;
    }

    expect(findTexts(emptyFolderResp).join(" ")).toContain("No actions are available");
    expect(findButtons(emptyFolderResp).some((b) => b.label.includes("Back"))).toBe(true);

    const oobFolderResp = await Effect.runPromise(
      dispatcher.dispatch(makeComponentIx(selectId, 3, ["f:999"])),
    );

    expect(oobFolderResp.type).toBe(InteractionCallbackType.enums.UpdateMessage);

    if (
      oobFolderResp.type !== InteractionCallbackType.enums.UpdateMessage ||
      oobFolderResp.data === undefined
    ) {
      return;
    }

    expect(findTexts(oobFolderResp).join(" ")).toContain("expired");

    const oobNavCustomId = await Effect.runPromise(
      encodeModalWireFrame(
        hashRoutePathSync("command-tree/guard/ops/menu-nav"),
        ModalWireFrame.MenuNav({
          role: "b",
          targetNodeIdx: MenuNodeIndex.make(999),
          targetPage: MenuPage.make(0),
          ownerId: decodeUserId(USER_ID),
          sharedRaw: [],
        }),
      ),
    );

    const oobNavResp = await Effect.runPromise(
      dispatcher.dispatch(makeComponentIx(oobNavCustomId, 2)),
    );

    expect(oobNavResp.type).toBe(InteractionCallbackType.enums.UpdateMessage);

    if (
      oobNavResp.type !== InteractionCallbackType.enums.UpdateMessage ||
      oobNavResp.data === undefined
    ) {
      return;
    }

    expect(findTexts(oobNavResp).join(" ")).toContain("expired");
  });

  it("supports useDraftStore: true across menu navigation, 1-5 param modal, fastPath, 6+ param wizard handoff, and rejects forged __menu__ replay", async () => {
    const receivedModals: Array<{ readonly tag: string; readonly note: string }> = [];
    const receivedWizards: Array<{ readonly tag: string; readonly f1: string }> = [];
    const receivedFast: Array<string> = [];

    const branch = CommandTree.defineBranch({
      description: "Draft-backed menu",
      paramMode: "modal",
      useDraftStore: true,
      fastPath: true,
      sharedOptions: [TreeShared.string("tag", { description: "Tag" })],
    });

    const modalLeaf = branch.leaf({
      description: "Single modal",
      params: [TreeParam.string("note", { description: "Note", required: true })],
      handler: ({ parent, params }) => {
        const tagVal = Option.isOption(parent.tag)
          ? Option.getOrElse(parent.tag, () => "")
          : String(parent.tag);

        receivedModals.push({ tag: tagVal, note: params.note });

        return Effect.flatMap(InitialResponder, (r) =>
          r.reply({ content: `modal:${tagVal}:${params.note}` }),
        );
      },
    });

    const fastLeaf = branch.leaf({
      description: "Instant action",
      handler: ({ parent }) => {
        const tagVal = Option.isOption(parent.tag)
          ? Option.getOrElse(parent.tag, () => "")
          : String(parent.tag);

        receivedFast.push(tagVal);

        return Effect.flatMap(InitialResponder, (r) => r.reply({ content: `fast:${tagVal}` }));
      },
    });

    const wizardLeaf = branch.leaf({
      description: "Wizard action",
      params: [
        TreeParam.string("f1", { description: "F1", required: true }),
        TreeParam.string("f2", { description: "F2", required: false }),
        TreeParam.string("f3", { description: "F3", required: false }),
        TreeParam.string("f4", { description: "F4", required: false }),
        TreeParam.string("f5", { description: "F5", required: false }),
        TreeParam.string("f6", { description: "F6", required: false }),
      ],
      handler: ({ parent, params }) => {
        const tagVal = Option.isOption(parent.tag)
          ? Option.getOrElse(parent.tag, () => "")
          : String(parent.tag);

        receivedWizards.push({ tag: tagVal, f1: params.f1 });

        return Effect.flatMap(InitialResponder, (r) =>
          r.reply({ content: `wiz:${tagVal}:${params.f1}` }),
        );
      },
    });

    const compiled = compileCommandTreeBranch(
      "drafts",
      "ops",
      branch.bind("ops", [
        modalLeaf.bind("modal_act"),
        fastLeaf.bind("fast_act"),
        wizardLeaf.bind("wiz_act"),
      ]),
    );

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [
          CommandGroup.make({
            name: "drafts",
            description: "Drafts",
            subcommands: [compiled.subcommand],
          }),
          ...compiled.actions,
        ],
        appLayer: CommandTreeDraftStoreFromCacheLayer.pipe(Layer.provide(CacheDriver.memory())),
      }),
    );

    const draftLayer = Layer.mergeAll(
      CommandTreeDraftStoreFromCacheLayer.pipe(Layer.provide(CacheDriver.memory())),
      makeMockRestLayer(),
    );

    const dispatcher = InteractionDispatcher.make(app.registry);

    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* CommandTreeDraftStore;

        const fastResp = yield* dispatcher.dispatch(
          makeSubcommandSlash("drafts", "ops", [
            { name: "tag", type: ApplicationCommandOptionType.enums.String, value: "alpha" },
            { name: "action", type: ApplicationCommandOptionType.enums.String, value: "fast_act" },
          ]),
        );

        expect(fastResp.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
        expect(receivedFast).toEqual(["alpha"]);

        const menuResp = yield* dispatcher.dispatch(
          makeSubcommandSlash("drafts", "ops", [
            {
              name: "tag",
              type: ApplicationCommandOptionType.enums.String,
              value: "beta-long-shared-value",
            },
          ]),
        );

        expect(menuResp.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);

        if (menuResp.type !== InteractionCallbackType.enums.ChannelMessageWithSource) {
          return;
        }

        const selectId = findAllCustomIds(menuResp)[0];

        expect(selectId).toBeDefined();

        if (selectId === undefined) {
          return;
        }

        expect(selectId.length).toBeLessThanOrEqual(100);
        expect(selectId).not.toContain("beta-long-shared-value");

        const modalOpenResp = yield* dispatcher.dispatch(makeComponentIx(selectId, 3, ["l:0"]));
        expect(modalOpenResp.type).toBe(InteractionCallbackType.enums.Modal);

        if (modalOpenResp.type !== InteractionCallbackType.enums.Modal) {
          return;
        }

        const modalSubmitResp = yield* dispatcher.dispatch(
          makeModalSubmitIx(modalOpenResp.data.customId, { note: "hello-world" }),
        );

        expect(modalSubmitResp.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
        expect(receivedModals).toEqual([{ tag: "beta-long-shared-value", note: "hello-world" }]);

        const menuResp2 = yield* dispatcher.dispatch(
          makeSubcommandSlash("drafts", "ops", [
            { name: "tag", type: ApplicationCommandOptionType.enums.String, value: "gamma" },
          ]),
        );

        if (menuResp2.type !== InteractionCallbackType.enums.ChannelMessageWithSource) {
          return;
        }

        const selectId2 = findAllCustomIds(menuResp2)[0];

        expect(selectId2).toBeDefined();

        if (selectId2 === undefined) {
          return;
        }

        const wizStartResp = yield* dispatcher.dispatch(makeComponentIx(selectId2, 3, ["l:2"]));
        expect(wizStartResp.type).toBe(InteractionCallbackType.enums.UpdateMessage);

        if (
          wizStartResp.type !== InteractionCallbackType.enums.UpdateMessage ||
          wizStartResp.data === undefined
        ) {
          return;
        }

        const wizBtns = findButtons(wizStartResp);
        const step1Btn = wizBtns.find((b) => b.label.includes("1"));
        expect(step1Btn).toBeDefined();

        const forgedMenuId = WizardId.make("forged-menu-draft-id");

        const forgedKey = buildDraftKey(
          Option.some(decodeGuildId(GUILD_ID)),
          decodeUserId(USER_ID),
          forgedMenuId,
        );

        yield* store.set(
          forgedKey,
          {
            wizardId: forgedMenuId,
            ownerId: decodeUserId(USER_ID),
            status: "editing",
            leafPath: MENU_DRAFT_LEAF_PATH,
            sharedValues: { tag: "stolen" },
            fields: {},
            attachments: {},
          },
          60_000,
        );

        const forgedWizBtnId = yield* encodeModalWireFrame(
          hashRoutePathSync("command-tree/drafts/ops/wiz-btn"),
          ModalWireFrame.WizardButton({
            leafIdx: LeafIndex.make(2),
            ownerId: decodeUserId(USER_ID),
            wizardId: forgedMenuId,
            op: WizardButtonOp.Submit(),
          }),
        );

        const forgedResp = yield* dispatcher.dispatch(makeComponentIx(forgedWizBtnId, 2));
        expect(forgedResp.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
        expect(receivedWizards.length).toBe(0);
      }).pipe(Effect.provide(draftLayer)),
    );
  });

  it("blocks cross-branch __menu__ draft replay and handles deferred selectAction DraftExpired", async () => {
    const deferredErrorTag = await Effect.runPromise(Deferred.make<string>());
    let branchBExecuted = false;

    const branchA = CommandTree.defineBranch({
      description: "Branch A",
      paramMode: "modal",
      useDraftStore: true,
      sharedOptions: [TreeShared.string("tag", { description: "Tag" })],
    });

    const leafA = branchA.leaf({
      description: "Leaf A",
      handler: () => Effect.flatMap(UpdateResponder, (r) => r.update({ content: "a" })),
    });

    const branchB = CommandTree.defineBranch({
      description: "Branch B",
      paramMode: "modal",
      useDraftStore: true,
      sharedOptions: [TreeShared.string("tag", { description: "Tag" })],
      onParamError: (err) =>
        Deferred.succeed(deferredErrorTag, err._tag).pipe(
          Effect.as({ content: `err:${err._tag}` }),
        ),
    });

    const leafB = branchB.leaf({
      description: "Deferred Leaf B",
      ackPolicy: "DeferEphemeral",
      handler: () =>
        Effect.gen(function* () {
          branchBExecuted = true;
          const responder = yield* DeferredResponder;
          yield* responder.editReply({ content: "b" });
        }),
    });

    const compiledA = compileCommandTreeBranch(
      "multi",
      "branch_a",
      branchA.bind("branch_a", [leafA.bind("run")]),
    );

    const compiledB = compileCommandTreeBranch(
      "multi",
      "branch_b",
      branchB.bind("branch_b", [leafB.bind("run")]),
    );

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [
          CommandGroup.make({
            name: "multi",
            description: "Multi",
            subcommands: [compiledA.subcommand, compiledB.subcommand],
          }),
          ...compiledA.actions,
          ...compiledB.actions,
        ],
        appLayer: Layer.empty,
      }),
    );

    const rawDispatcher = InteractionDispatcher.make(app.registry);

    const runtimeLayer = Layer.mergeAll(
      CommandTreeDraftStoreFromCacheLayer.pipe(Layer.provide(CacheDriver.memory())),
      makeMockRestLayer(),
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const menuA = yield* rawDispatcher.dispatch(
          makeSubcommandSlash("multi", "branch_a", [
            { name: "tag", type: ApplicationCommandOptionType.enums.String, value: "from-a" },
          ]),
        );

        expect(menuA.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);

        if (menuA.type !== InteractionCallbackType.enums.ChannelMessageWithSource) {
          return;
        }

        const selectIdA = findAllCustomIds(menuA)[0];
        expect(selectIdA).toBeDefined();

        if (selectIdA === undefined) {
          return;
        }

        const draftIdFromA = selectIdA.split(":").at(-1);
        expect(draftIdFromA).toBeDefined();

        if (draftIdFromA === undefined) {
          return;
        }

        const replayedSelectIdB = yield* encodeModalWireFrame(
          hashRoutePathSync("command-tree/multi/branch_b/select"),
          ModalWireFrame.Select({
            nodeIdx: MenuNodeIndex.make(0),
            page: MenuPage.make(0),
            ownerId: decodeUserId(USER_ID),
            sharedRaw: [draftIdFromA],
          }),
        );

        expect(rawDispatcher.dispatchWithFollowup).toBeDefined();

        if (rawDispatcher.dispatchWithFollowup === undefined) {
          return;
        }

        const replayResult = yield* rawDispatcher.dispatchWithFollowup(
          makeComponentIx(replayedSelectIdB, 3, ["l:0"]),
        );

        expect(replayResult.body.type).toBe(
          InteractionCallbackType.enums.DeferredChannelMessageWithSource,
        );
        expect(Option.isSome(replayResult.followup)).toBe(true);

        if (Option.isSome(replayResult.followup)) {
          yield* replayResult.followup.value;
        }

        const observedTag = yield* Deferred.await(deferredErrorTag);
        expect(branchBExecuted).toBe(false);
        expect(observedTag).toBe("DraftExpired");
      }).pipe(Effect.provide(runtimeLayer)),
    );
  });

  it("atomically claims 1-5 param modal menu drafts, cleans up on failure, and prioritizes DraftExpired over InvalidValue", async () => {
    class BoomError extends Data.TaggedError("BoomError")<{ readonly msg: string }> {}

    const paramErrors: Array<string> = [];
    let executionCount = 0;
    let shouldFail = false;
    const entered = await Effect.runPromise(Deferred.make<void>());
    const release = await Effect.runPromise(Deferred.make<void>());

    const branch = CommandTree.defineBranch({
      description: "Atomic modal",
      paramMode: "modal",
      useDraftStore: true,
      sharedOptions: [TreeShared.string("tag", { description: "Tag" })],
      onParamError: (err) => {
        paramErrors.push(err._tag);

        return Effect.succeed({ content: `err:${err._tag}` });
      },
    });

    const editLeaf = branch.leaf({
      description: "Edit",
      params: [TreeParam.integer("amount", { description: "Amount" })],
      handler: () =>
        Effect.gen(function* () {
          executionCount += 1;

          if (shouldFail) {
            return yield* new BoomError({ msg: "boom" });
          }

          yield* Deferred.succeed(entered, undefined);
          yield* Deferred.await(release);
          const r = yield* InitialResponder;
          yield* r.reply({ content: "done" });
        }),
    });

    const compiled = compileCommandTreeBranch(
      "atomic",
      "ops",
      branch.bind("ops", [editLeaf.bind("edit")]),
    );

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [
          CommandGroup.make({
            name: "atomic",
            description: "Atomic",
            subcommands: [compiled.subcommand],
          }),
          ...compiled.actions,
        ],
        appLayer: Layer.empty,
      }),
    );

    const rawDispatcher = InteractionDispatcher.make(app.registry);

    const runtimeLayer = Layer.mergeAll(
      CommandTreeDraftStoreFromCacheLayer.pipe(Layer.provide(CacheDriver.memory())),
      makeMockRestLayer(),
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* CommandTreeDraftStore;

        const expiredModalId = yield* encodeModalWireFrame(
          hashRoutePathSync("command-tree/atomic/ops/modal"),
          ModalWireFrame.Modal({
            leafIdx: LeafIndex.make(0),
            ownerId: decodeUserId(USER_ID),
            sharedRaw: ["missing-draft-id"],
          }),
        );

        const expiredResp = yield* rawDispatcher.dispatch(
          makeModalSubmitIx(expiredModalId, { amount: "not-a-number" }),
        );

        expect(expiredResp.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
        expect(paramErrors).toEqual(["DraftExpired"]);

        const menu1 = yield* rawDispatcher.dispatch(
          makeSubcommandSlash("atomic", "ops", [
            { name: "tag", type: ApplicationCommandOptionType.enums.String, value: "t1" },
          ]),
        );

        if (menu1.type !== InteractionCallbackType.enums.ChannelMessageWithSource) {
          return;
        }

        const selectId1 = findAllCustomIds(menu1)[0];

        if (selectId1 === undefined) {
          return;
        }

        const modalResp1 = yield* rawDispatcher.dispatch(makeComponentIx(selectId1, 3, ["l:0"]));

        if (modalResp1.type !== InteractionCallbackType.enums.Modal) {
          return;
        }

        const modalId1 = modalResp1.data.customId;
        const modalIx1 = makeModalSubmitIx(modalId1, { amount: "42" });

        const fiber1 = yield* Effect.forkChild(rawDispatcher.dispatch(modalIx1));
        yield* Deferred.await(entered);

        const secondResp = yield* rawDispatcher.dispatch(modalIx1);
        expect(secondResp.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
        expect(paramErrors).toEqual(["DraftExpired", "DraftExpired"]);

        yield* Deferred.succeed(release, undefined);
        const firstResp = yield* Fiber.join(fiber1);
        expect(firstResp.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
        expect(executionCount).toBe(1);

        shouldFail = true;

        const menu2 = yield* rawDispatcher.dispatch(
          makeSubcommandSlash("atomic", "ops", [
            { name: "tag", type: ApplicationCommandOptionType.enums.String, value: "t2" },
          ]),
        );

        if (menu2.type !== InteractionCallbackType.enums.ChannelMessageWithSource) {
          return;
        }

        const selectId2 = findAllCustomIds(menu2)[0];

        if (selectId2 === undefined) {
          return;
        }

        const draftId2 = selectId2.split(":").at(-1);

        if (draftId2 === undefined) {
          return;
        }

        const modalResp2 = yield* rawDispatcher.dispatch(makeComponentIx(selectId2, 3, ["l:0"]));

        if (modalResp2.type !== InteractionCallbackType.enums.Modal) {
          return;
        }

        yield* rawDispatcher.dispatch(makeModalSubmitIx(modalResp2.data.customId, { amount: "7" }));

        const draftKey2 = buildDraftKey(
          Option.some(decodeGuildId(GUILD_ID)),
          decodeUserId(USER_ID),
          WizardId.make(draftId2),
        );

        const remaining = yield* store.get(draftKey2);
        expect(Option.isNone(remaining)).toBe(true);
      }).pipe(Effect.provide(runtimeLayer)),
    );
  });

  it("fits MenuNav custom_id within 100 bytes with 6 max-uint64 snowflakes and 2-char nodeIdx/page", async () => {
    const maxSnowflakeBase62 = encodeBase62(18446744073709551615n);
    expect(maxSnowflakeBase62.length).toBe(11);

    const encoded = await Effect.runPromise(
      encodeModalWireFrame(
        hashRoutePathSync("command-tree/big/ops/menu-nav"),
        ModalWireFrame.MenuNav({
          role: "n",
          targetNodeIdx: MenuNodeIndex.make(120),
          targetPage: MenuPage.make(99),
          ownerId: decodeUserId("18446744073709551615"),
          sharedRaw: [
            maxSnowflakeBase62,
            maxSnowflakeBase62,
            maxSnowflakeBase62,
            maxSnowflakeBase62,
            maxSnowflakeBase62,
            maxSnowflakeBase62,
          ],
        }),
      ),
    );

    expect(encoded.length).toBeLessThanOrEqual(100);
    const decoded = decodeMenuNavFrame(encoded);
    expect(Option.isSome(decoded)).toBe(true);

    if (Option.isSome(decoded)) {
      expect(decoded.value.role).toBe("n");
      expect(decoded.value.targetNodeIdx).toBe(MenuNodeIndex.make(120));
      expect(decoded.value.targetPage).toBe(MenuPage.make(99));
      expect(decoded.value.ownerId).toBe(decodeUserId("18446744073709551615"));
      expect(decoded.value.sharedRaw.length).toBe(6);
    }
  });
});
