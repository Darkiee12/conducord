import { describe, expect, it } from "bun:test";
import { Effect, Layer, Option, Schema } from "effect";
import {
  ApplicationCommandOptionType,
  ApplicationCommandType,
  Interaction,
  InteractionCallbackType,
  InteractionType,
  type ApplicationCommandInteractionDataOptionEncoded,
} from "effecord/model/interaction";
import { ComponentType } from "effecord/model/message";
import { RoleId } from "effecord/model/role";
import {
  Guards,
  InitialResponder,
  InteractionDispatcher,
  Middleware,
  RouteRegistry,
} from "../src/index";
import { Container, TextDisplay } from "../src/ui/index";
import {
  CommandTree,
  CommandTreeDraftStore,
  CommandTreePlugin,
  TreeParam,
  TreeShared,
  type CommandTreeDraftRecord,
} from "../src/command-tree/index";

const decodeInteraction = Schema.decodeSync(Interaction);
const decodeRoleId = Schema.decodeSync(RoleId);

const OWNER_ID = "500000000000000001";
const OTHER_USER_ID = "500000000000000002";
const ADMIN_ROLE = "900000000000000001";

const makeSubcommandSlash = (
  rootName: string,
  subcommandName: string,
  options: ReadonlyArray<ApplicationCommandInteractionDataOptionEncoded> = [],
  userId = OWNER_ID,
  roles: ReadonlyArray<string> = [ADMIN_ROLE],
): Interaction =>
  decodeInteraction({
    id: "100000000000000201",
    application_id: "200000000000000002",
    type: InteractionType.enums.ApplicationCommand,
    token: "test-slash-token",
    version: 1,
    guild_id: "300000000000000001",
    member: {
      user: {
        id: userId,
        username: "tester",
        discriminator: "0",
        global_name: null,
        avatar: null,
      },
      roles: [...roles],
      joined_at: "2025-01-01T00:00:00.000Z",
      deaf: false,
      mute: false,
      flags: 0,
      permissions: "0",
    },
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

const makeSubcommandAutocomplete = (
  rootName: string,
  subcommandName: string,
  options: ReadonlyArray<ApplicationCommandInteractionDataOptionEncoded>,
  roles: ReadonlyArray<string> = [ADMIN_ROLE],
): Interaction =>
  decodeInteraction({
    id: "100000000000000202",
    application_id: "200000000000000002",
    type: InteractionType.enums.ApplicationCommandAutocomplete,
    token: "test-auto-token",
    version: 1,
    guild_id: "300000000000000001",
    member: {
      user: {
        id: OWNER_ID,
        username: "tester",
        discriminator: "0",
        global_name: null,
        avatar: null,
      },
      roles: [...roles],
      joined_at: "2025-01-01T00:00:00.000Z",
      deaf: false,
      mute: false,
      flags: 0,
      permissions: "0",
    },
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

const makeSelectInteraction = (
  customId: string,
  values: ReadonlyArray<string>,
  userId = OWNER_ID,
  roles: ReadonlyArray<string> = [ADMIN_ROLE],
): Interaction =>
  decodeInteraction({
    id: "100000000000000203",
    application_id: "200000000000000002",
    type: InteractionType.enums.MessageComponent,
    token: "test-select-token",
    version: 1,
    guild_id: "300000000000000001",
    member: {
      user: {
        id: userId,
        username: "tester",
        discriminator: "0",
        global_name: null,
        avatar: null,
      },
      roles: [...roles],
      joined_at: "2025-01-01T00:00:00.000Z",
      deaf: false,
      mute: false,
      flags: 0,
      permissions: "0",
    },
    message: {
      id: "400000000000000001",
      channel_id: "400000000000000002",
      author: {
        id: "200000000000000002",
        username: "bot",
        discriminator: "0",
        global_name: null,
        avatar: null,
        bot: true,
      },
      content: "",
      timestamp: "2025-01-01T00:00:00.000Z",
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
      component_type: ComponentType.enums.StringSelect,
      values: [...values],
    },
  });

const makeButtonInteraction = (
  customId: string,
  userId = OWNER_ID,
  roles: ReadonlyArray<string> = [ADMIN_ROLE],
): Interaction =>
  decodeInteraction({
    id: "100000000000000204",
    application_id: "200000000000000002",
    type: InteractionType.enums.MessageComponent,
    token: "test-button-token",
    version: 1,
    guild_id: "300000000000000001",
    member: {
      user: {
        id: userId,
        username: "tester",
        discriminator: "0",
        global_name: null,
        avatar: null,
      },
      roles: [...roles],
      joined_at: "2025-01-01T00:00:00.000Z",
      deaf: false,
      mute: false,
      flags: 0,
      permissions: "0",
    },
    message: {
      id: "400000000000000001",
      channel_id: "400000000000000002",
      author: {
        id: "200000000000000002",
        username: "bot",
        discriminator: "0",
        global_name: null,
        avatar: null,
        bot: true,
      },
      content: "",
      timestamp: "2025-01-01T00:00:00.000Z",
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
      component_type: ComponentType.enums.Button,
    },
  });

const makeModalSubmitInteraction = (
  customId: string,
  components: ReadonlyArray<Record<string, unknown>>,
  options?: {
    readonly userId?: string;
    readonly withMessage?: boolean;
    readonly attachments?: Readonly<Record<string, Record<string, unknown>>>;
  },
): Interaction =>
  decodeInteraction({
    id: "100000000000000205",
    application_id: "200000000000000002",
    type: InteractionType.enums.ModalSubmit,
    token: "test-modal-token",
    version: 1,
    guild_id: "300000000000000001",
    member: {
      user: {
        id: options?.userId ?? OWNER_ID,
        username: "tester",
        discriminator: "0",
        global_name: null,
        avatar: null,
      },
      roles: [ADMIN_ROLE],
      joined_at: "2025-01-01T00:00:00.000Z",
      deaf: false,
      mute: false,
      flags: 0,
      permissions: "0",
    },
    ...(options?.withMessage
      ? {
          message: {
            id: "400000000000000001",
            channel_id: "400000000000000002",
            author: {
              id: "200000000000000002",
              username: "bot",
              discriminator: "0",
              global_name: null,
              avatar: null,
              bot: true,
            },
            content: "",
            timestamp: "2025-01-01T00:00:00.000Z",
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
        }
      : {}),
    data: {
      custom_id: customId,
      components: [...components],
      ...(options?.attachments !== undefined
        ? { resolved: { attachments: options.attachments } }
        : {}),
    },
  } as unknown as typeof Interaction.Encoded);

const findFirstSelectCustomId = (components: unknown): string | undefined => {
  if (!Array.isArray(components)) {
    return undefined;
  }

  for (const item of components) {
    if (typeof item !== "object" || item === null) {
      continue;
    }

    const rec = item as Record<string, unknown>;

    const cid = rec["customId"] ?? rec["custom_id"];

    if (rec["type"] === ComponentType.enums.StringSelect && typeof cid === "string") {
      return cid;
    }

    const nested = findFirstSelectCustomId(rec["components"]);

    if (nested !== undefined) {
      return nested;
    }
  }

  return undefined;
};

const collectButtonCustomIds = (components: unknown, out: Array<string> = []): Array<string> => {
  if (!Array.isArray(components)) {
    return out;
  }

  for (const item of components) {
    if (typeof item !== "object" || item === null) {
      continue;
    }

    const rec = item as Record<string, unknown>;

    const cid = rec["customId"] ?? rec["custom_id"];

    if (rec["type"] === ComponentType.enums.Button && typeof cid === "string") {
      out.push(cid);
    }

    if (typeof rec["accessory"] === "object" && rec["accessory"] !== null) {
      const acc = rec["accessory"] as Record<string, unknown>;
      const accCid = acc["customId"] ?? acc["custom_id"];

      if (acc["type"] === ComponentType.enums.Button && typeof accCid === "string") {
        out.push(accCid);
      }
    }

    collectButtonCustomIds(rec["components"], out);
  }

  return out;
};

const makeInMemoryDraftStoreLayer = () => {
  const map = new Map<string, CommandTreeDraftRecord>();

  const layer = Layer.succeed(CommandTreeDraftStore, {
    get: (key) => Effect.succeed(Option.fromUndefinedOr(map.get(key))),
    set: (key, record) =>
      Effect.sync(() => {
        map.set(key, record);
      }),
    delete: (key) =>
      Effect.sync(() => {
        map.delete(key);
      }),
    claim: (key) =>
      Effect.sync(() => {
        const existing = map.get(key);

        if (existing === undefined || existing.status === "submitting") {
          return Option.none();
        }

        const claimed: CommandTreeDraftRecord = { ...existing, status: "submitting" };
        map.set(key, claimed);

        return Option.some(claimed);
      }),
  });

  return { map, layer };
};

describe("command-tree modal mode, guards, fastPath, FileUpload, and multi-modal wizard", () => {
  it("filters menu and fastPath by filterable guards without draining stateful middleware, enforces invokerOnly, and supports renderMenu", async () => {
    let statefulCalls = 0;
    let executed = false;

    const fakeRateLimit = Middleware.make<never, never, never>({
      name: "FakeRateLimit",
      phase: "pre-ack",
      run: (_ctx, next) =>
        Effect.sync(() => {
          statefulCalls += 1;
        }).pipe(Effect.andThen(next)),
    });

    const tree = CommandTree.root("mod", {
      description: "Moderation",
      children: [
        CommandTree.branch("panel", {
          description: "Mod panel",
          paramMode: "modal",
          renderMenu: ({ breadcrumb, select }) =>
            Container({
              children: [TextDisplay({ children: `CUSTOM:${breadcrumb}` }), select],
            }),
          children: [
            CommandTree.leaf("public", {
              description: "Public action",
              middleware: [fakeRateLimit],
              handler: () =>
                Effect.gen(function* () {
                  executed = true;
                  const responder = yield* InitialResponder;

                  yield* responder.reply("public-ok");
                }),
            }),
            CommandTree.leaf("secret", {
              description: "Admin only action",
              middleware: [Guards.requireRoles([decodeRoleId(ADMIN_ROLE)]), fakeRateLimit],
              handler: () =>
                Effect.gen(function* () {
                  const responder = yield* InitialResponder;

                  yield* responder.reply("secret-ok");
                }),
            }),
          ],
        }),
      ],
    });

    const plugin = CommandTreePlugin.make({ trees: [tree] });
    const registry = await Effect.runPromise(RouteRegistry.make(plugin.routes));
    const dispatcher = InteractionDispatcher.make(registry);

    const nonAdminAuto = await Effect.runPromise(
      dispatcher.dispatch(
        makeSubcommandAutocomplete(
          "mod",
          "panel",
          [{ name: "action", type: 3, value: "", focused: true }],
          [],
        ),
      ),
    );

    if (nonAdminAuto.type === InteractionCallbackType.enums.ApplicationCommandAutocompleteResult) {
      expect(nonAdminAuto.data.choices?.map((c) => c.value)).toEqual(["public"]);
    }

    expect(statefulCalls).toBe(0);

    const menuResp = await Effect.runPromise(
      dispatcher.dispatch(makeSubcommandSlash("mod", "panel", [], OWNER_ID, [])),
    );

    expect(menuResp.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
    expect(statefulCalls).toBe(0);

    if (menuResp.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
      expect(menuResp.data.flags?.has("Ephemeral")).toBe(true);
      const selectCustomId = findFirstSelectCustomId(menuResp.data.components);
      expect(selectCustomId).toBeDefined();

      const wrongUserResp = await Effect.runPromise(
        dispatcher.dispatch(makeSelectInteraction(selectCustomId!, ["0"], OTHER_USER_ID, [])),
      );

      expect(wrongUserResp.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
      expect(executed).toBe(false);
      expect(statefulCalls).toBe(0);

      const okResp = await Effect.runPromise(
        dispatcher.dispatch(makeSelectInteraction(selectCustomId!, ["0"], OWNER_ID, [])),
      );

      expect(okResp.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
      expect(executed).toBe(true);
      expect(statefulCalls).toBe(1);
    }

    const bypassedFastPath = await Effect.runPromise(
      dispatcher.dispatch(
        makeSubcommandSlash(
          "mod",
          "panel",
          [{ name: "action", type: 3, value: "secret" }],
          OWNER_ID,
          [],
        ),
      ),
    );

    expect(bypassedFastPath.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
    if (bypassedFastPath.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
      expect(bypassedFastPath.data.content).not.toBe("secret-ok");
    }
  });

  it("opens stateless modal for 1-5 params and resolves FileUpload Attachment + Checkbox + RadioGroup + ColorPicker", async () => {
    let received: Record<string, unknown> | undefined;

    const tree = CommandTree.root("ticket", {
      description: "Tickets",
      children: [
        CommandTree.branch("create", {
          description: "Create ticket",
          paramMode: "modal",
          sharedOptions: [
            TreeShared.integer("priority", { description: "Priority", defaultValue: 2 }),
          ],
          children: [
            CommandTree.leaf("bug", {
              description: "File a bug",
              params: [
                TreeParam.string("title", { description: "Bug title", required: true }),
                TreeParam.boolean("urgent", { description: "Urgent?", checkbox: true }),
                TreeParam.choices("env", {
                  description: "Environment",
                  required: true,
                  choices: [
                    { name: "Prod", value: "prod" },
                    { name: "Dev", value: "dev" },
                  ],
                }),
                TreeParam.color("accent", { description: "Badge color" }),
                TreeParam.attachment("screenshot", {
                  description: "Screenshot",
                  required: true,
                  fileTypes: ["image/png"],
                }),
              ],
              handler: ({ params, parent }) =>
                Effect.gen(function* () {
                  received = { params, parent };
                  const responder = yield* InitialResponder;

                  yield* responder.reply("bug-filed");
                }),
            }),
          ],
        }),
      ],
    });

    const plugin = CommandTreePlugin.make({ trees: [tree] });
    const registry = await Effect.runPromise(RouteRegistry.make(plugin.routes));
    const dispatcher = InteractionDispatcher.make(registry);

    const modalResp = await Effect.runPromise(
      dispatcher.dispatch(
        makeSubcommandSlash("ticket", "create", [
          { name: "action", type: 3, value: "bug" },
          { name: "priority", type: 4, value: 5 },
        ]),
      ),
    );

    expect(modalResp.type).toBe(InteractionCallbackType.enums.Modal);

    if (modalResp.type === InteractionCallbackType.enums.Modal) {
      const modalCustomId = modalResp.data.customId;

      const submitResp = await Effect.runPromise(
        dispatcher.dispatch(
          makeModalSubmitInteraction(
            modalCustomId,
            [
              {
                type: ComponentType.enums.Label,
                component: {
                  type: ComponentType.enums.TextInput,
                  custom_id: "title",
                  value: "Crash",
                },
              },
              {
                type: ComponentType.enums.Label,
                component: { type: ComponentType.enums.Checkbox, custom_id: "urgent", value: true },
              },
              {
                type: ComponentType.enums.Label,
                component: {
                  type: ComponentType.enums.StringSelect,
                  custom_id: "env",
                  values: ["prod"],
                },
              },
              {
                type: ComponentType.enums.Label,
                component: {
                  type: ComponentType.enums.ColorPicker,
                  custom_id: "accent",
                  value: 0x5865f2,
                },
              },
              {
                type: ComponentType.enums.Label,
                component: {
                  type: ComponentType.enums.FileUpload,
                  custom_id: "screenshot",
                  values: ["700000000000000001"],
                },
              },
            ],
            {
              attachments: {
                "700000000000000001": {
                  id: "700000000000000001",
                  filename: "crash.png",
                  size: 1024,
                  url: "https://cdn.discordapp.com/attachments/1/2/crash.png",
                  proxy_url: "https://media.discordapp.net/attachments/1/2/crash.png",
                  content_type: "image/png",
                },
              },
            },
          ),
        ),
      );

      expect(submitResp.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
      expect(received).toBeDefined();

      const params = received?.["params"] as Record<string, unknown>;
      const parent = received?.["parent"] as Record<string, unknown>;

      expect(params["title"]).toBe("Crash");
      expect(Option.getOrUndefined(params["urgent"] as Option.Option<boolean>)).toBe(true);
      expect(params["env"]).toBe("prod");
      expect(Option.getOrUndefined(params["accent"] as Option.Option<number>)).toBe(0x5865f2);
      expect(
        (params["screenshot"] as ReadonlyArray<{ readonly filename: string }>)[0]?.filename,
      ).toBe("crash.png");
      expect(parent["priority"]).toBe(5);
    }
  });

  it("runs 6+ param multi-modal wizard with partial save, attachment preservation, Clear file, double-submit guard, and DraftExpired", async () => {
    const { map, layer } = makeInMemoryDraftStoreLayer();
    let submitCount = 0;
    let lastParams: Record<string, unknown> | undefined;
    const paramErrors: Array<string> = [];

    const tree = CommandTree.root("wiz", {
      description: "Wizard root",
      children: [
        CommandTree.branch("form", {
          description: "Large form",
          paramMode: "modal",
          onParamError: (err) => {
            paramErrors.push(err._tag);

            return Effect.succeed({ content: `WIZ_ERR:${err._tag}`, ephemeral: true });
          },
          children: [
            CommandTree.leaf("apply", {
              description: "Submit application",
              params: [
                TreeParam.string("f1", { description: "Field 1", required: true }),
                TreeParam.attachment("resume", { description: "Resume PDF", required: true }),
                TreeParam.string("f3", { description: "Field 3" }),
                TreeParam.string("f4", { description: "Field 4" }),
                TreeParam.string("f5", { description: "Field 5" }),
                TreeParam.string("f6", { description: "Field 6", required: true }),
              ],
              handler: ({ params }) =>
                Effect.gen(function* () {
                  submitCount += 1;
                  lastParams = params as Record<string, unknown>;
                  const responder = yield* InitialResponder;

                  yield* responder.reply("wizard-done");
                }),
            }),
          ],
        }),
      ],
    });

    const plugin = CommandTreePlugin.make({ trees: [tree] });
    const registry = await Effect.runPromise(RouteRegistry.make(plugin.routes));
    const dispatcher = InteractionDispatcher.make(registry);
    const run = (ix: Interaction) =>
      Effect.runPromise(dispatcher.dispatch(ix).pipe(Effect.provide(layer)));

    const cardResp = await run(
      makeSubcommandSlash("wiz", "form", [{ name: "action", type: 3, value: "apply" }]),
    );

    expect(cardResp.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
    expect(map.size).toBe(1);

    const buttons =
      cardResp.type === InteractionCallbackType.enums.ChannelMessageWithSource
        ? collectButtonCustomIds(cardResp.data.components)
        : [];
    const openPage0 = buttons.find((id) => id.includes(":open:0"))!;
    const openPage1 = buttons.find((id) => id.includes(":open:1"))!;
    const submitBtn = buttons.find((id) => id.endsWith(":submit"))!;

    expect(openPage0).toBeDefined();
    expect(openPage1).toBeDefined();
    expect(submitBtn).toBeDefined();

    const modal0 = await run(makeButtonInteraction(openPage0));
    expect(modal0.type).toBe(InteractionCallbackType.enums.Modal);
    const modal0Id =
      modal0.type === InteractionCallbackType.enums.Modal ? modal0.data.customId : "";

    const afterPage0 = await run(
      makeModalSubmitInteraction(
        modal0Id,
        [
          {
            type: ComponentType.enums.Label,
            component: { type: ComponentType.enums.TextInput, custom_id: "f1", value: "Alice" },
          },
          {
            type: ComponentType.enums.Label,
            component: {
              type: ComponentType.enums.FileUpload,
              custom_id: "resume",
              values: ["700000000000000099"],
            },
          },
          {
            type: ComponentType.enums.Label,
            component: { type: ComponentType.enums.TextInput, custom_id: "f3", value: "" },
          },
          {
            type: ComponentType.enums.Label,
            component: { type: ComponentType.enums.TextInput, custom_id: "f4", value: "" },
          },
          {
            type: ComponentType.enums.Label,
            component: { type: ComponentType.enums.TextInput, custom_id: "f5", value: "" },
          },
        ],
        {
          withMessage: true,
          attachments: {
            "700000000000000099": {
              id: "700000000000000099",
              filename: "alice-cv.pdf",
              size: 4096,
              url: "https://cdn.discordapp.com/attachments/1/2/alice-cv.pdf",
              proxy_url: "https://media.discordapp.net/attachments/1/2/alice-cv.pdf",
              content_type: "application/pdf",
            },
          },
        },
      ),
    );

    expect(afterPage0.type).toBe(InteractionCallbackType.enums.UpdateMessage);

    const buttonsAfterPage0 =
      afterPage0.type === InteractionCallbackType.enums.UpdateMessage
        ? collectButtonCustomIds(afterPage0.data?.components)
        : [];
    const clearFileBtn = buttonsAfterPage0.find((id) => id.includes(":clear:resume"));
    expect(clearFileBtn).toBeDefined();

    await run(
      makeModalSubmitInteraction(
        modal0Id,
        [
          {
            type: ComponentType.enums.Label,
            component: {
              type: ComponentType.enums.TextInput,
              custom_id: "f1",
              value: "Alice Updated",
            },
          },
          {
            type: ComponentType.enums.Label,
            component: { type: ComponentType.enums.FileUpload, custom_id: "resume", values: [] },
          },
          {
            type: ComponentType.enums.Label,
            component: { type: ComponentType.enums.TextInput, custom_id: "f3", value: "" },
          },
          {
            type: ComponentType.enums.Label,
            component: { type: ComponentType.enums.TextInput, custom_id: "f4", value: "" },
          },
          {
            type: ComponentType.enums.Label,
            component: { type: ComponentType.enums.TextInput, custom_id: "f5", value: "" },
          },
        ],
        { withMessage: true },
      ),
    );

    const savedAfterReopen = Array.from(map.values())[0];
    expect(savedAfterReopen?.attachments["resume"]?.[0]?.filename).toBe("alice-cv.pdf");

    const modal1 = await run(makeButtonInteraction(openPage1));
    const modal1Id =
      modal1.type === InteractionCallbackType.enums.Modal ? modal1.data.customId : "";

    await run(
      makeModalSubmitInteraction(
        modal1Id,
        [
          {
            type: ComponentType.enums.Label,
            component: { type: ComponentType.enums.TextInput, custom_id: "f6", value: "Ready" },
          },
        ],
        { withMessage: true },
      ),
    );

    const submitResp = await run(makeButtonInteraction(submitBtn));
    expect(submitResp.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
    expect(submitCount).toBe(1);
    expect(lastParams?.["f1"]).toBe("Alice Updated");
    expect(lastParams?.["f6"]).toBe("Ready");
    expect(
      (lastParams?.["resume"] as ReadonlyArray<{ readonly filename: string }>)[0]?.filename,
    ).toBe("alice-cv.pdf");
    expect(map.size).toBe(0);

    await run(makeButtonInteraction(submitBtn));
    expect(submitCount).toBe(1);
    expect(paramErrors).toContain("DraftExpired");
  });
});
