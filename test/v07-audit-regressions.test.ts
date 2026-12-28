import { describe, expect, it } from "bun:test";
import { Cause, Context, Effect, Exit, Fiber, Layer, Option, Schema } from "effect";
import {
  ApplicationCommandOptionType,
  ApplicationCommandType,
  Interaction,
  InteractionCallbackType,
  InteractionType,
} from "effecord/model/interaction";
import { UserId } from "effecord/model/user";
import { CommandSync, Conducord, InitialResponder, InteractionDispatcher } from "../src/index.ts";
import { CacheDriver } from "../src/cache/index.ts";
import {
  CommandTree,
  CommandTreeDraftStore,
  CommandTreeDraftStoreFromCacheLayer,
  CommandTreePlugin,
  TreeParam,
  TreeParamError,
  decodeInlineParamValue,
} from "../src/command-tree/index.ts";
import {
  WizardButtonOp,
  encodeWizardButtonCustomId,
  encodeWizardModalCustomId,
} from "../src/command-tree/modal-wire.ts";
import { Task, TaskJobId } from "../src/tasks/index.ts";
import { TestInvocation, TestInvocationBaseSchema } from "../src/testing/index.ts";

const USER_ID = "123456789012345678";
const GUILD_ID = "987654321098765432";
const decodeUserId = Schema.decodeSync(UserId);
const decodeInteraction = Schema.decodeSync(Interaction);

const makeSubcommandSlash = (root: string, sub: string): Interaction =>
  decodeInteraction({
    id: "100000000000000201",
    application_id: "200000000000000002",
    type: InteractionType.enums.ApplicationCommand,
    token: "test-slash-token",
    version: 1,
    guild_id: GUILD_ID,
    member: {
      user: {
        id: USER_ID,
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
      name: root,
      type: ApplicationCommandType.enums.ChatInput,
      options: [
        {
          name: sub,
          type: ApplicationCommandOptionType.enums.SubCommand,
          options: [],
        },
      ],
    },
  });

const makeSelectIx = (customId: string, values: ReadonlyArray<string>) =>
  TestInvocation.component({
    customId,
    componentType: 3,
    values,
    userId: USER_ID,
    guildId: GUILD_ID,
  }).interaction;

const makeButtonIx = (customId: string) =>
  TestInvocation.component({
    customId,
    componentType: 2,
    userId: USER_ID,
    guildId: GUILD_ID,
  }).interaction;

const makeModalIx = (customId: string, fields: Readonly<Record<string, string>>) =>
  TestInvocation.modal({
    customId,
    fields,
    userId: USER_ID,
    guildId: GUILD_ID,
  }).interaction;

const findCustomIds = (components: ReadonlyArray<object> | undefined): Array<string> => {
  if (components === undefined) {
    return [];
  }

  const serialized = JSON.stringify(components);
  const matches = serialized.matchAll(/"(?:customId|custom_id)":"([^"]+)"/g);
  const out: Array<string> = [];

  for (const match of matches) {
    const id = match[1];

    if (id !== undefined) {
      out.push(id);
    }
  }

  return out;
};

describe("v0.7.0 audit regressions", () => {
  it("rejects forged wizard Submit when required fields are missing and blocks cross-leaf modal writes", async () => {
    const cacheLayer = CacheDriver.memory();
    const draftStoreLayer = CommandTreeDraftStoreFromCacheLayer.pipe(Layer.provide(cacheLayer));
    let leafACalls = 0;
    let leafBCalls = 0;
    const errors: Array<TreeParamError["_tag"]> = [];

    const tree = CommandTree.root("sec", {
      description: "Security wizard test",
      children: [
        CommandTree.branch("ops", {
          description: "Wizard ops",
          paramMode: "modal",
          onParamError: (error) => {
            errors.push(error._tag);

            return Effect.succeed({ content: `ERR:${error._tag}`, ephemeral: true });
          },
          children: [
            CommandTree.leaf("first", {
              description: "First 6-param leaf",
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
                  leafACalls += 1;
                  const responder = yield* InitialResponder;

                  yield* responder.reply("first-ok");
                }),
            }),
            CommandTree.leaf("second", {
              description: "Second 6-param leaf",
              params: [
                TreeParam.string("q1", { description: "Q1", required: true }),
                TreeParam.string("q2", { description: "Q2" }),
                TreeParam.string("q3", { description: "Q3" }),
                TreeParam.string("q4", { description: "Q4" }),
                TreeParam.string("q5", { description: "Q5" }),
                TreeParam.string("q6", { description: "Q6", required: true }),
              ],
              handler: () =>
                Effect.gen(function* () {
                  leafBCalls += 1;
                  const responder = yield* InitialResponder;

                  yield* responder.reply("second-ok");
                }),
            }),
          ],
        }),
      ],
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        appLayer: Layer.empty,
        plugins: [CommandTreePlugin.make({ trees: [tree] })],
      }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry);

    const program = Effect.gen(function* () {
      const menuResp = yield* dispatcher.dispatch(makeSubcommandSlash("sec", "ops"));

      const selectId =
        menuResp.type === InteractionCallbackType.enums.ChannelMessageWithSource
          ? findCustomIds(menuResp.data.components)[0]
          : undefined;

      expect(selectId).toBeDefined();

      if (selectId === undefined) {
        return;
      }

      const emptySelect = yield* dispatcher.dispatch(makeSelectIx(selectId, [""]));

      expect(emptySelect.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
      expect(errors[errors.length - 1]).toBe("UnknownAction");

      const wsSelect = yield* dispatcher.dispatch(makeSelectIx(selectId, ["   "]));

      expect(wsSelect.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
      expect(errors[errors.length - 1]).toBe("UnknownAction");

      const wizResp = yield* dispatcher.dispatch(makeSelectIx(selectId, ["0"]));

      expect(wizResp.type).toBe(InteractionCallbackType.enums.UpdateMessage);

      const wizIds =
        wizResp.type === InteractionCallbackType.enums.UpdateMessage && wizResp.data !== undefined
          ? findCustomIds(wizResp.data.components)
          : [];

      const submitId = wizIds.find((id) => id.endsWith(":submit"));

      expect(submitId).toBeDefined();

      if (submitId === undefined) {
        return;
      }

      const submitResp = yield* dispatcher.dispatch(makeButtonIx(submitId));

      expect(submitResp.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
      expect(errors[errors.length - 1]).toBe("MissingRequired");
      expect(leafACalls).toBe(0);

      const parts = submitId.split(":");
      const btnRouteKey = parts[1] ?? "";
      const ownerB62 = parts[3] ?? "";
      const wizardId = parts[4] ?? "";

      const crossLeafSubmit = encodeWizardButtonCustomId(
        btnRouteKey,
        1,
        ownerB62,
        wizardId,
        WizardButtonOp.Submit(),
      );

      const crossSubmitResp = yield* dispatcher.dispatch(makeButtonIx(crossLeafSubmit));

      expect(crossSubmitResp.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
      expect(errors[errors.length - 1]).toBe("DraftExpired");
      expect(leafBCalls).toBe(0);

      const modalAction = Array.from(app.registry.actions.values()).find(
        (action) => Option.isSome(action.id) && action.id.value.endsWith("/wiz-modal"),
      );

      expect(modalAction).toBeDefined();

      if (modalAction !== undefined) {
        const modalRouteKey = yield* modalAction.routeKey;
        const crossLeafModal = encodeWizardModalCustomId(modalRouteKey, 1, ownerB62, wizardId, 0);

        const crossModalResp = yield* dispatcher.dispatch(
          makeModalIx(crossLeafModal, { q1: "injected" }),
        );

        expect(
          crossModalResp.type === InteractionCallbackType.enums.UpdateMessage ||
            crossModalResp.type === InteractionCallbackType.enums.ChannelMessageWithSource,
        ).toBe(true);
        expect(errors[errors.length - 1]).toBe("DraftExpired");
      }
    }).pipe(Effect.provide(draftStoreLayer));

    await Effect.runPromise(program);
  });

  it("round-trips bigint draft values through CacheStore and serializes concurrent claims", async () => {
    const draftStoreLayer = CommandTreeDraftStoreFromCacheLayer.pipe(
      Layer.provide(CacheDriver.memory()),
    );

    const ownerId = decodeUserId(USER_ID);

    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* CommandTreeDraftStore;
        const key = "ct:draft:test-bigint";

        yield* store.set(key, {
          wizardId: "wiz1",
          ownerId,
          status: "editing",
          leafPath: "ops/run",
          sharedValues: { member: ownerId },
          fields: { target: ownerId, note: "hello" },
          attachments: {},
        });

        const loaded = yield* store.get(key);

        expect(Option.isSome(loaded)).toBe(true);

        if (Option.isSome(loaded)) {
          expect(loaded.value.fields["target"]).toBe(ownerId);
          expect(loaded.value.sharedValues["member"]).toBe(ownerId);
        }

        const claimFn = store.claim;

        expect(claimFn).toBeDefined();

        if (claimFn !== undefined) {
          const [first, second] = yield* Effect.all([claimFn(key), claimFn(key)], {
            concurrency: "unbounded",
          });

          const wins = [first, second].filter(Option.isSome);

          expect(wins.length).toBe(1);
        }
      }).pipe(Effect.provide(draftStoreLayer)),
    );
  });

  it("trims inline param inputs and enforces 0..0xffffff range on color", async () => {
    const intParam = TreeParam.integer("count", { description: "Count", required: true });
    const userParam = TreeParam.user("member", { description: "Member", required: true });
    const colorParam = TreeParam.color("accent", { description: "Color", required: true });

    const trimmedInt = await Effect.runPromise(decodeInlineParamValue("act", intParam, " 42 "));

    expect(trimmedInt).toBe(42);

    const trimmedUser = await Effect.runPromise(
      decodeInlineParamValue("act", userParam, ` <@${USER_ID}> `),
    );

    expect(trimmedUser).toBe(decodeUserId(USER_ID));

    const validColor = await Effect.runPromise(
      decodeInlineParamValue("act", colorParam, "16777215"),
    );

    expect(validColor).toBe(0xffffff);

    const negExit = await Effect.runPromiseExit(decodeInlineParamValue("act", colorParam, "-1"));

    expect(Exit.isFailure(negExit)).toBe(true);

    const overExit = await Effect.runPromiseExit(
      decodeInlineParamValue("act", colorParam, "16777216"),
    );

    expect(Exit.isFailure(overExit)).toBe(true);
  });

  it("preserves cooperative fiber interruption in Task executeRaw", async () => {
    const spec = Task.spec({
      name: "interrupt-test",
      schema: Schema.Struct({ id: Schema.String }),
    });

    const task = Task.handler(spec, {
      execute: () => Effect.never,
    });

    const exit = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          task.executeRaw(Option.some(JSON.stringify({ id: "1" })), {
            jobId: TaskJobId.make("interrupt-test", "job-1"),
            attempt: 1,
            attemptId: "att-1",
            scheduledAt: Date.now(),
            startedAt: Date.now(),
          }),
        );

        yield* Effect.yieldNow;
        yield* Fiber.interrupt(fiber);

        return yield* Fiber.await(fiber);
      }),
    );

    expect(Exit.isFailure(exit)).toBe(true);

    if (Exit.isFailure(exit)) {
      expect(Cause.hasInterruptsOnly(exit.cause)).toBe(true);
    }
  });

  it("rejects unknown permission flags in TestFixtures", () => {
    expect(() =>
      Schema.decodeUnknownSync(TestInvocationBaseSchema)({
        userId: USER_ID,
        permissions: ["NotARealDiscordPermission"],
      }),
    ).toThrow();
  });

  it("enforces ExactConfig excess-property checks and CommandSync RuntimeOut compatibility at compile time", () => {
    TreeParam.string("ok", {
      description: "Valid",
      // @ts-expect-error excess config key must be rejected by ExactConfig
      min: 1,
    });

    class CustomRuntimeService extends Context.Service<
      CustomRuntimeService,
      { readonly id: string }
    >()("test/CustomRuntimeService") {}

    const appWithRuntime = Effect.runSync(
      Conducord.make({
        routes: [],
        appLayer: Layer.empty,
        runtimeLayer: Layer.succeed(CustomRuntimeService, { id: "rt" }),
      }),
    );

    const syncEffect = CommandSync.syncGlobal(appWithRuntime, { allowEmpty: true });

    expect(syncEffect).toBeDefined();
  });
});
