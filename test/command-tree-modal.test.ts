import { describe, expect, it } from "bun:test";
import { Effect, Layer, Option, Predicate, Schema } from "effect";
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
  Conducord,
  GuardError,
  Guards,
  InitialResponder,
  InteractionDispatcher,
  Middleware,
} from "../src/index";
import { Container, TextDisplay } from "../src/ui/index";
import {
  CommandTree,
  CommandTreeDraftStore,
  CommandTreePlugin,
  TreeParam,
  TreeShared,
  type CommandTreeDraftRecord,
  type DraftFieldValue,
} from "../src/command-tree/index";

const decodeInteraction = Schema.decodeSync(Interaction);
const decodeUnknownInteraction = Schema.decodeUnknownSync(Interaction);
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

interface TestModalComponentPayload {
  readonly type: number;
  readonly custom_id: string;
  readonly value?: string | boolean | number;
  readonly values?: ReadonlyArray<string>;
}

interface TestModalLabelPayload {
  readonly type: number;
  readonly component: TestModalComponentPayload;
}

interface TestAttachmentPayload {
  readonly id: string;
  readonly filename: string;
  readonly size: number;
  readonly url: string;
  readonly proxy_url: string;
  readonly content_type: string;
}

const makeModalSubmitInteraction = (
  customId: string,
  components: ReadonlyArray<TestModalLabelPayload>,
  options?: {
    readonly userId?: string;
    readonly withMessage?: boolean;
    readonly attachments?: Readonly<Record<string, TestAttachmentPayload>>;
  },
): Interaction => {
  interface TestModalDataPayload {
    custom_id: string;
    components: ReadonlyArray<TestModalLabelPayload>;
    resolved?: { readonly attachments: Readonly<Record<string, TestAttachmentPayload>> };
  }

  const dataPayload: TestModalDataPayload = {
    custom_id: customId,
    components: [...components],
  };

  if (options?.attachments !== undefined) {
    dataPayload.resolved = { attachments: options.attachments };
  }

  const basePayload = {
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
    data: dataPayload,
  };

  if (options?.withMessage === true) {
    return decodeUnknownInteraction({
      ...basePayload,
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
    });
  }

  return decodeUnknownInteraction(basePayload);
};

interface WalkableComponent {
  readonly type: number;
  readonly customId?: string;
  readonly components?: ReadonlyArray<WalkableComponent>;
  readonly accessory?: WalkableComponent;
}

const findFirstSelectCustomId = (
  components: ReadonlyArray<WalkableComponent> | undefined,
): string | undefined => {
  if (components === undefined) {
    return undefined;
  }

  for (const item of components) {
    if (item.type === ComponentType.enums.StringSelect && Predicate.isString(item.customId)) {
      return item.customId;
    }

    const nested = findFirstSelectCustomId(item.components);

    if (nested !== undefined) {
      return nested;
    }
  }

  return undefined;
};

const collectButtonCustomIds = (
  components: ReadonlyArray<WalkableComponent> | undefined,
  out: Array<string> = [],
): Array<string> => {
  if (components === undefined) {
    return out;
  }

  for (const item of components) {
    if (item.type === ComponentType.enums.Button && Predicate.isString(item.customId)) {
      out.push(item.customId);
    }

    if (
      item.accessory !== undefined &&
      item.accessory.type === ComponentType.enums.Button &&
      Predicate.isString(item.accessory.customId)
    ) {
      out.push(item.accessory.customId);
    }

    collectButtonCustomIds(item.components, out);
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

    const app = await Effect.runPromise(
      Conducord.make({ routes: [], appLayer: Layer.empty, plugins: [plugin] }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry);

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
      expect(nonAdminAuto.data.choices.map((c) => c.value)).toEqual(["public"]);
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

      if (selectCustomId === undefined) {
        throw new Error("Expected select customId");
      }

      const wrongUserResp = await Effect.runPromise(
        dispatcher.dispatch(makeSelectInteraction(selectCustomId, ["l:0"], OTHER_USER_ID, [])),
      );

      expect(wrongUserResp.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
      expect(executed).toBe(false);
      expect(statefulCalls).toBe(0);

      const okResp = await Effect.runPromise(
        dispatcher.dispatch(makeSelectInteraction(selectCustomId, ["l:0"], OWNER_ID, [])),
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
    interface CapturedBug {
      readonly title: string;
      readonly urgent: Option.Option<boolean>;
      readonly env: string;
      readonly accent: Option.Option<number>;
      readonly screenshotFilename: string | undefined;
      readonly priority: DraftFieldValue | undefined;
    }

    let received: CapturedBug | undefined;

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
                  received = {
                    title: params.title,
                    urgent: params.urgent,
                    env: params.env,
                    accent: params.accent,
                    screenshotFilename: params.screenshot[0]?.filename,
                    priority: parent.priority,
                  };
                  const responder = yield* InitialResponder;

                  yield* responder.reply("bug-filed");
                }),
            }),
          ],
        }),
      ],
    });

    const plugin = CommandTreePlugin.make({ trees: [tree] });

    const app = await Effect.runPromise(
      Conducord.make({ routes: [], appLayer: Layer.empty, plugins: [plugin] }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry);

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

      if (received === undefined) {
        throw new Error("Expected bug handler to be called");
      }

      expect(received.title).toBe("Crash");
      expect(Option.getOrUndefined(received.urgent)).toBe(true);
      expect(received.env).toBe("prod");
      expect(Option.getOrUndefined(received.accent)).toBe(0x5865f2);
      expect(received.screenshotFilename).toBe("crash.png");
      expect(received.priority).toBe(5);
    }
  });

  it("runs 6+ param multi-modal wizard with partial save, attachment preservation, Clear file, double-submit guard, and DraftExpired", async () => {
    const { map, layer } = makeInMemoryDraftStoreLayer();
    let submitCount = 0;

    interface CapturedWizardParams {
      readonly f1: string;
      readonly f6: string;
      readonly resumeFilename: string | undefined;
    }

    let lastParams: CapturedWizardParams | undefined;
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
                  lastParams = {
                    f1: params.f1,
                    f6: params.f6,
                    resumeFilename: params.resume[0]?.filename,
                  };
                  const responder = yield* InitialResponder;

                  yield* responder.reply("wizard-done");
                }),
            }),
          ],
        }),
      ],
    });

    const plugin = CommandTreePlugin.make({ trees: [tree] });

    const app = await Effect.runPromise(
      Conducord.make({ routes: [], appLayer: Layer.empty, plugins: [plugin] }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry);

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

    const openPage0 = buttons.find((id) => id.includes(":open:0"));
    const openPage1 = buttons.find((id) => id.includes(":open:1"));
    const submitBtn = buttons.find((id) => id.endsWith(":submit"));

    expect(openPage0).toBeDefined();
    expect(openPage1).toBeDefined();
    expect(submitBtn).toBeDefined();

    if (openPage0 === undefined || openPage1 === undefined || submitBtn === undefined) {
      throw new Error("Expected wizard buttons");
    }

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
    expect(lastParams?.f1).toBe("Alice Updated");
    expect(lastParams?.f6).toBe("Ready");
    expect(lastParams?.resumeFilename).toBe("alice-cv.pdf");
    expect(map.size).toBe(0);

    await run(makeButtonInteraction(submitBtn));
    expect(submitCount).toBe(1);
    expect(paramErrors).toContain("DraftExpired");
  });

  it("enforces leaf middleware and opens both 1-5 param modals and 6+ param wizards through selectAction", async () => {
    const { map, layer } = makeInMemoryDraftStoreLayer();
    let allow = false;
    let middlewareCalls = 0;

    const gateMiddleware = Middleware.make<never, GuardError, never>({
      name: "select-gate",
      phase: "pre-ack",
      run: (_ctx, next) =>
        Effect.suspend(() => {
          middlewareCalls += 1;

          if (!allow) {
            return Effect.fail(
              new GuardError({
                code: "RATE_LIMITED",
                message: "BLOCKED_BY_MW",
                retryAfterMs: Option.none(),
              }),
            );
          }

          return Effect.void;
        }).pipe(Effect.andThen(next)),
    });

    const tree = CommandTree.root("sel", {
      description: "Select flow",
      children: [
        CommandTree.branch("ops", {
          description: "Operations",
          paramMode: "modal",
          children: [
            CommandTree.leaf("short", {
              description: "One param action",
              middleware: [gateMiddleware],
              params: [TreeParam.string("note", { description: "Note", required: true })],
              handler: () =>
                Effect.gen(function* () {
                  const responder = yield* InitialResponder;

                  yield* responder.reply("short-ok");
                }),
            }),
            CommandTree.leaf("long", {
              description: "Six param wizard",
              params: [
                TreeParam.string("p1", { description: "P1", required: true }),
                TreeParam.string("p2", { description: "P2" }),
                TreeParam.string("p3", { description: "P3" }),
                TreeParam.string("p4", { description: "P4" }),
                TreeParam.string("p5", { description: "P5" }),
                TreeParam.string("p6", { description: "P6", required: true }),
              ],
              handler: () =>
                Effect.gen(function* () {
                  const responder = yield* InitialResponder;

                  yield* responder.reply("long-ok");
                }),
            }),
          ],
        }),
      ],
    });

    const plugin = CommandTreePlugin.make({ trees: [tree] });

    const app = await Effect.runPromise(
      Conducord.make({ routes: [], appLayer: Layer.empty, plugins: [plugin] }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry);

    const run = (ix: Interaction) =>
      Effect.runPromise(dispatcher.dispatch(ix).pipe(Effect.provide(layer)));

    const menuResp = await run(makeSubcommandSlash("sel", "ops"));
    expect(menuResp.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);

    const selectId =
      menuResp.type === InteractionCallbackType.enums.ChannelMessageWithSource
        ? findFirstSelectCustomId(menuResp.data.components)
        : undefined;

    expect(selectId).toBeDefined();

    if (selectId === undefined) {
      throw new Error("Expected select customId");
    }

    const blockedResp = await run(makeSelectInteraction(selectId, ["l:0"]));
    expect(middlewareCalls).toBe(1);
    expect(blockedResp.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);

    allow = true;

    const modalResp = await run(makeSelectInteraction(selectId, ["l:0"]));
    expect(middlewareCalls).toBe(2);
    expect(modalResp.type).toBe(InteractionCallbackType.enums.Modal);

    const wizardResp = await run(makeSelectInteraction(selectId, ["l:1"]));
    expect(wizardResp.type).toBe(InteractionCallbackType.enums.UpdateMessage);
    expect(map.size).toBe(1);
  });

  it("clears attachments via Clear file and deletes draft via Cancel wizard buttons", async () => {
    const { map, layer } = makeInMemoryDraftStoreLayer();

    const tree = CommandTree.root("wizc", {
      description: "Wizard clear and cancel",
      children: [
        CommandTree.branch("form", {
          description: "Form",
          paramMode: "modal",
          children: [
            CommandTree.leaf("apply", {
              description: "Apply",
              params: [
                TreeParam.string("f1", { description: "F1", required: true }),
                TreeParam.attachment("resume", { description: "Resume", required: true }),
                TreeParam.string("f3", { description: "F3" }),
                TreeParam.string("f4", { description: "F4" }),
                TreeParam.string("f5", { description: "F5" }),
                TreeParam.string("f6", { description: "F6", required: true }),
              ],
              handler: () =>
                Effect.gen(function* () {
                  const responder = yield* InitialResponder;

                  yield* responder.reply("done");
                }),
            }),
          ],
        }),
      ],
    });

    const plugin = CommandTreePlugin.make({ trees: [tree] });

    const app = await Effect.runPromise(
      Conducord.make({ routes: [], appLayer: Layer.empty, plugins: [plugin] }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry);

    const run = (ix: Interaction) =>
      Effect.runPromise(dispatcher.dispatch(ix).pipe(Effect.provide(layer)));

    const cardResp = await run(
      makeSubcommandSlash("wizc", "form", [{ name: "action", type: 3, value: "apply" }]),
    );

    const buttons =
      cardResp.type === InteractionCallbackType.enums.ChannelMessageWithSource
        ? collectButtonCustomIds(cardResp.data.components)
        : [];

    const openPage0 = buttons.find((id) => id.includes(":open:0"));
    const cancelBtn = buttons.find((id) => id.endsWith(":cancel"));

    if (openPage0 === undefined || cancelBtn === undefined) {
      throw new Error("Expected open:0 and cancel buttons");
    }

    const modal0 = await run(makeButtonInteraction(openPage0));

    const modal0Id =
      modal0.type === InteractionCallbackType.enums.Modal ? modal0.data.customId : "";

    const afterUpload = await run(
      makeModalSubmitInteraction(
        modal0Id,
        [
          {
            type: ComponentType.enums.Label,
            component: { type: ComponentType.enums.TextInput, custom_id: "f1", value: "Bob" },
          },
          {
            type: ComponentType.enums.Label,
            component: {
              type: ComponentType.enums.FileUpload,
              custom_id: "resume",
              values: ["700000000000000101"],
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
            "700000000000000101": {
              id: "700000000000000101",
              filename: "bob-cv.pdf",
              size: 2048,
              url: "https://cdn.discordapp.com/attachments/1/2/bob-cv.pdf",
              proxy_url: "https://media.discordapp.net/attachments/1/2/bob-cv.pdf",
              content_type: "application/pdf",
            },
          },
        },
      ),
    );

    const buttonsAfterUpload =
      afterUpload.type === InteractionCallbackType.enums.UpdateMessage
        ? collectButtonCustomIds(afterUpload.data?.components)
        : [];

    const clearBtn = buttonsAfterUpload.find((id) => id.includes(":clear:resume"));
    expect(clearBtn).toBeDefined();

    if (clearBtn === undefined) {
      throw new Error("Expected clear:resume button");
    }

    const afterClear = await run(makeButtonInteraction(clearBtn));
    expect(afterClear.type).toBe(InteractionCallbackType.enums.UpdateMessage);

    const draftAfterClear = Array.from(map.values())[0];
    expect(draftAfterClear?.attachments["resume"]).toBeUndefined();
    expect(draftAfterClear?.fields["resume"]).toBeUndefined();

    const buttonsAfterClear =
      afterClear.type === InteractionCallbackType.enums.UpdateMessage
        ? collectButtonCustomIds(afterClear.data?.components)
        : [];

    expect(buttonsAfterClear.some((id) => id.includes(":clear:resume"))).toBe(false);

    const afterCancel = await run(makeButtonInteraction(cancelBtn));
    expect(afterCancel.type).toBe(InteractionCallbackType.enums.UpdateMessage);
    expect(map.size).toBe(0);
  });

  it("dispatches UnknownAction for malformed, unknown-leaf, and out-of-bounds wizard custom IDs", async () => {
    const { layer } = makeInMemoryDraftStoreLayer();
    const errorTags: Array<string> = [];

    const tree = CommandTree.root("wize", {
      description: "Wizard boundary errors",
      children: [
        CommandTree.branch("form", {
          description: "Form",
          paramMode: "modal",
          onParamError: (err) => {
            errorTags.push(err._tag);

            return Effect.succeed({ content: `ERR:${err._tag}`, ephemeral: true });
          },
          children: [
            CommandTree.leaf("apply", {
              description: "Apply",
              params: [
                TreeParam.string("f1", { description: "F1", required: true }),
                TreeParam.string("f2", { description: "F2" }),
                TreeParam.string("f3", { description: "F3" }),
                TreeParam.string("f4", { description: "F4" }),
                TreeParam.string("f5", { description: "F5" }),
                TreeParam.string("f6", { description: "F6", required: true }),
              ],
              handler: () =>
                Effect.gen(function* () {
                  const responder = yield* InitialResponder;

                  yield* responder.reply("ok");
                }),
            }),
          ],
        }),
      ],
    });

    const plugin = CommandTreePlugin.make({ trees: [tree] });

    const app = await Effect.runPromise(
      Conducord.make({ routes: [], appLayer: Layer.empty, plugins: [plugin] }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry);

    const run = (ix: Interaction) =>
      Effect.runPromise(dispatcher.dispatch(ix).pipe(Effect.provide(layer)));

    const cardResp = await run(
      makeSubcommandSlash("wize", "form", [{ name: "action", type: 3, value: "apply" }]),
    );

    const buttons =
      cardResp.type === InteractionCallbackType.enums.ChannelMessageWithSource
        ? collectButtonCustomIds(cardResp.data.components)
        : [];

    const openPage0 = buttons.find((id) => id.includes(":open:0"));

    if (openPage0 === undefined) {
      throw new Error("Expected open:0 button");
    }

    const modal0 = await run(makeButtonInteraction(openPage0));

    const modal0Id =
      modal0.type === InteractionCallbackType.enums.Modal ? modal0.data.customId : "";

    const btnParts = openPage0.split(":");
    const modalParts = modal0Id.split(":");

    const nanPageBtn = [...btnParts.slice(0, 6), "NaN"].join(":");
    const oobPageBtn = [...btnParts.slice(0, 6), "99"].join(":");
    const unknownOpBtn = [...btnParts.slice(0, 5), "bogus"].join(":");
    const unknownLeafBtn = [btnParts[0], btnParts[1], "999", ...btnParts.slice(3)].join(":");

    const unknownLeafModal = [modalParts[0], modalParts[1], "999", ...modalParts.slice(3)].join(
      ":",
    );

    const oobPageModal = [...modalParts.slice(0, 5), "99"].join(":");

    await run(makeButtonInteraction(nanPageBtn));
    await run(makeButtonInteraction(oobPageBtn));
    await run(makeButtonInteraction(unknownOpBtn));
    await run(makeButtonInteraction(unknownLeafBtn));
    await run(makeModalSubmitInteraction(unknownLeafModal, [], { withMessage: true }));
    await run(makeModalSubmitInteraction(oobPageModal, [], { withMessage: true }));

    expect(errorTags).toEqual([
      "UnknownAction",
      "UnknownAction",
      "UnknownAction",
      "UnknownAction",
      "UnknownAction",
      "UnknownAction",
    ]);
  });
});
