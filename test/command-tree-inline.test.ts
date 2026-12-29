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
import { Conducord, InitialResponder, InteractionDispatcher } from "../src/index";
import {
  CommandTree,
  CommandTreePlugin,
  TreeParam,
  TreeShared,
  type DraftFieldValue,
} from "../src/command-tree/index";
import {
  SENTINEL_HINT,
  SENTINEL_UNUSED,
  truncateSurrogateSafe,
} from "../src/command-tree/compile/shared";

const decodeInteraction = Schema.decodeSync(Interaction);

const makeSubcommandSlash = (
  rootName: string,
  subcommandName: string,
  options: ReadonlyArray<ApplicationCommandInteractionDataOptionEncoded>,
  userId = "500000000000000001",
): Interaction =>
  decodeInteraction({
    id: "100000000000000101",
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
      roles: [],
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
): Interaction =>
  decodeInteraction({
    id: "100000000000000102",
    application_id: "200000000000000002",
    type: InteractionType.enums.ApplicationCommandAutocomplete,
    token: "test-auto-token",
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

describe("command-tree inline modes (positional & autocomplete)", () => {
  it("decodes positional params, mention stripping, sharedOptions, defaults, and Option.none", async () => {
    interface CapturedAssign {
      readonly member: string;
      readonly channel: string;
      readonly role: string;
      readonly priority: number;
      readonly note: Option.Option<string>;
      readonly dry: DraftFieldValue | undefined;
    }

    let captured: CapturedAssign | undefined;

    const tree = CommandTree.root("ops", {
      description: "Ops commands",
      children: [
        CommandTree.branch("run", {
          description: "Run operations",
          paramMode: "positional",
          sharedOptions: [
            TreeShared.boolean("dry", { description: "Dry run", defaultValue: false }),
          ],
          children: [
            CommandTree.leaf("assign", {
              description: "Assign a user to a channel",
              params: [
                TreeParam.user("member", { description: "Target user", required: true }),
                TreeParam.channel("channel", { description: "Target channel", required: true }),
                TreeParam.role("role", { description: "Target role", required: true }),
                TreeParam.integer("priority", {
                  description: "Priority 1-5",
                  minValue: 1,
                  maxValue: 5,
                  defaultValue: 3,
                }),
                TreeParam.string("note", {
                  description: "Optional note",
                  minLength: 2,
                  maxLength: 20,
                }),
              ],
              handler: ({ params, parent }) =>
                Effect.gen(function* () {
                  captured = {
                    member: String(params.member),
                    channel: String(params.channel),
                    role: String(params.role),
                    priority: params.priority,
                    note: params.note,
                    dry: parent.dry,
                  };
                  const responder = yield* InitialResponder;

                  yield* responder.reply("assigned");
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

    const response = await Effect.runPromise(
      dispatcher.dispatch(
        makeSubcommandSlash("ops", "run", [
          { name: "action", type: 3, value: "assign" },
          { name: "dry", type: 5, value: true },
          { name: "param1", type: 3, value: "<@!123456789012345678>" },
          { name: "param2", type: 3, value: "<#223456789012345678>" },
          { name: "param3", type: 3, value: "<@&323456789012345678>" },
        ]),
      ),
    );

    expect(response.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
    expect(captured).toBeDefined();

    if (captured === undefined) {
      throw new Error("Expected handler to be called");
    }

    expect(captured.member).toBe("123456789012345678");
    expect(captured.channel).toBe("223456789012345678");
    expect(captured.role).toBe("323456789012345678");
    expect(captured.priority).toBe(3);
    expect(Option.isNone(captured.note)).toBe(true);
    expect(captured.dry).toBe(true);
  });

  it("handles autocomplete pre-action focus, unused slots, choice hints, and surrogate-safe 100-char truncation", async () => {
    const tree = CommandTree.root("cfg", {
      description: "Config commands",
      children: [
        CommandTree.branch("set", {
          description: "Set config",
          paramMode: "autocomplete",
          children: [
            CommandTree.leaf("env", {
              description: "Set environment",
              params: [
                TreeParam.choices("target", {
                  description: "Environment",
                  required: true,
                  choices: [
                    { name: "Production", value: "prod" },
                    { name: "Staging", value: "stage" },
                  ],
                }),
              ],
              handler: () => Effect.void,
            }),
            CommandTree.leaf("flag", {
              description: "Toggle flag",
              params: [
                TreeParam.string("key", { description: "Flag key", required: true }),
                TreeParam.boolean("enabled", { description: "Enabled", required: true }),
              ],
              handler: () => Effect.void,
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

    const preAction = await Effect.runPromise(
      dispatcher.dispatch(
        makeSubcommandAutocomplete("cfg", "set", [
          { name: "param1", type: 3, value: "", focused: true },
        ]),
      ),
    );

    expect(preAction.type).toBe(InteractionCallbackType.enums.ApplicationCommandAutocompleteResult);

    if (preAction.type === InteractionCallbackType.enums.ApplicationCommandAutocompleteResult) {
      expect(preAction.data.choices[0]?.value).toBe(SENTINEL_HINT);
    }

    const choiceParam = await Effect.runPromise(
      dispatcher.dispatch(
        makeSubcommandAutocomplete("cfg", "set", [
          { name: "action", type: 3, value: "env" },
          { name: "param1", type: 3, value: "pro", focused: true },
        ]),
      ),
    );

    if (choiceParam.type === InteractionCallbackType.enums.ApplicationCommandAutocompleteResult) {
      expect(choiceParam.data.choices).toEqual([{ name: "Production", value: "prod" }]);
    }

    const unusedSlot = await Effect.runPromise(
      dispatcher.dispatch(
        makeSubcommandAutocomplete("cfg", "set", [
          { name: "action", type: 3, value: "env" },
          { name: "param2", type: 3, value: "", focused: true },
        ]),
      ),
    );

    if (unusedSlot.type === InteractionCallbackType.enums.ApplicationCommandAutocompleteResult) {
      expect(unusedSlot.data.choices[0]?.value).toBe(SENTINEL_UNUSED);
    }

    const emojiBoundary = `${"a".repeat(99)}😀tail`;
    const truncated = truncateSurrogateSafe(emojiBoundary, 100);

    expect(truncated.length).toBe(99);
    expect(truncated).toBe("a".repeat(99));
  });

  it("dispatches typed TreeParamError variants and respects custom onParamError", async () => {
    const errors: Array<string> = [];

    const tree = CommandTree.root("val", {
      description: "Validation test",
      children: [
        CommandTree.branch("check", {
          description: "Check values",
          paramMode: "positional",
          onParamError: (err) => {
            errors.push(err._tag);

            return Effect.succeed({ content: `ERR:${err._tag}`, ephemeral: true });
          },
          children: [
            CommandTree.leaf("bounds", {
              description: "Bounds test",
              params: [
                TreeParam.integer("num", {
                  description: "1-10",
                  required: true,
                  minValue: 1,
                  maxValue: 10,
                }),
                TreeParam.string("code", {
                  description: "3-5 chars",
                  required: true,
                  minLength: 3,
                  maxLength: 5,
                }),
                TreeParam.choices("mode", {
                  description: "Mode",
                  required: true,
                  choices: [
                    { name: "Fast", value: "fast" },
                    { name: "Safe", value: "safe" },
                  ],
                }),
              ],
              handler: () => Effect.void,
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

    await Effect.runPromise(
      dispatcher.dispatch(
        makeSubcommandSlash("val", "check", [{ name: "action", type: 3, value: "nope" }]),
      ),
    );

    await Effect.runPromise(
      dispatcher.dispatch(
        makeSubcommandSlash("val", "check", [{ name: "action", type: 3, value: "bounds" }]),
      ),
    );

    await Effect.runPromise(
      dispatcher.dispatch(
        makeSubcommandSlash("val", "check", [
          { name: "action", type: 3, value: "bounds" },
          { name: "param1", type: 3, value: "99" },
          { name: "param2", type: 3, value: "abc" },
          { name: "param3", type: 3, value: "fast" },
        ]),
      ),
    );

    await Effect.runPromise(
      dispatcher.dispatch(
        makeSubcommandSlash("val", "check", [
          { name: "action", type: 3, value: "bounds" },
          { name: "param1", type: 3, value: "5" },
          { name: "param2", type: 3, value: "a" },
          { name: "param3", type: 3, value: "fast" },
        ]),
      ),
    );

    await Effect.runPromise(
      dispatcher.dispatch(
        makeSubcommandSlash("val", "check", [
          { name: "action", type: 3, value: "bounds" },
          { name: "param1", type: 3, value: "5" },
          { name: "param2", type: 3, value: "abc" },
          { name: "param3", type: 3, value: "invalid" },
        ]),
      ),
    );

    expect(errors).toEqual([
      "UnknownAction",
      "MissingRequired",
      "OutOfRange",
      "InvalidLength",
      "InvalidChoice",
    ]);
  });
});
