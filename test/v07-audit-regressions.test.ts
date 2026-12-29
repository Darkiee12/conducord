import { hashRoutePathSync } from "../src/custom-id/codec.ts";
import { describe, expect, it } from "bun:test";
import { Cause, Context, Effect, Exit, Fiber, Layer, Option, Schema } from "effect";
import {
  ApplicationCommandOptionType,
  ApplicationCommandType,
  Interaction,
  InteractionCallbackType,
  InteractionType,
} from "effecord/model/interaction";
import { GuildId } from "effecord/model/guild";
import { UserId } from "effecord/model/user";
import {
  Action,
  CommandSync,
  Conducord,
  DeferredResponder,
  InitialResponder,
  InteractionDispatcher,
  ModalField,
  ModalFieldDecodeError,
} from "../src/index.ts";
import { CacheDriver, CacheStore } from "../src/cache/index.ts";
import {
  CommandTree,
  CommandTreeDraftStore,
  CommandTreeDraftStoreFromCacheLayer,
  CommandTreePlugin,
  TreeParam,
  TreeParamError,
  decodeInlineParamValue,
} from "../src/command-tree/index.ts";
import { buildDraftKey } from "../src/command-tree/draft/index.ts";
import {
  LeafIndex,
  ModalWireFrame,
  WizardButtonOp,
  WizardId,
  WizardPage,
  decodeModalFrame,
  decodeSelectFrame,
  decodeWizardButtonFrame,
  decodeWizardModalFrame,
  encodeModalWireFrame,
} from "../src/command-tree/wire/index.ts";
import { Task, TaskJobId } from "../src/tasks/index.ts";
import { TestInvocation, TestInvocationBaseSchema } from "../src/testing/index.ts";

const USER_ID = "123456789012345678";
const GUILD_ID = "987654321098765432";
const decodeGuildId = Schema.decodeSync(GuildId);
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
  it("rejects forged wizard Submit before claim and blocks cross-leaf modal writes", async () => {
    const cacheLayer = CacheDriver.memory();
    const baseDraftStoreLayer = CommandTreeDraftStoreFromCacheLayer.pipe(Layer.provide(cacheLayer));
    let claimCalls = 0;

    const spyingDraftStoreLayer = Layer.effect(
      CommandTreeDraftStore,
      Effect.gen(function* () {
        const inner = yield* CommandTreeDraftStore;

        return {
          ...inner,
          claim: (key) => {
            claimCalls += 1;

            return inner.claim !== undefined ? inner.claim(key) : Effect.succeedNone;
          },
        };
      }),
    ).pipe(Layer.provide(baseDraftStoreLayer));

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
      const store = yield* CommandTreeDraftStore;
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

      const wizResp = yield* dispatcher.dispatch(makeSelectIx(selectId, ["l:0"]));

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

      const decodedSubmit = decodeWizardButtonFrame(submitId);

      expect(Option.isSome(decodedSubmit)).toBe(true);

      if (Option.isNone(decodedSubmit)) {
        return;
      }

      const submitResp = yield* dispatcher.dispatch(makeButtonIx(submitId));

      expect(submitResp.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
      expect(errors[errors.length - 1]).toBe("MissingRequired");
      expect(claimCalls).toBe(0);
      expect(leafACalls).toBe(0);

      const btnRouteKey = submitId.split(":")[1] ?? "";
      const { ownerId, wizardId } = decodedSubmit.value;

      const crossLeafSubmit = yield* encodeModalWireFrame(
        btnRouteKey,
        ModalWireFrame.WizardButton({
          leafIdx: LeafIndex.make(1),
          ownerId,
          wizardId,
          op: WizardButtonOp.Submit(),
        }),
      );

      const errorsBeforeCrossSubmit = errors.length;
      const crossSubmitResp = yield* dispatcher.dispatch(makeButtonIx(crossLeafSubmit));

      expect(crossSubmitResp.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
      expect(errors.length).toBe(errorsBeforeCrossSubmit + 1);
      expect(errors[errorsBeforeCrossSubmit]).toBe("DraftExpired");
      expect(leafBCalls).toBe(0);

      const expectedWizModalId = hashRoutePathSync("command-tree/sec/ops/wiz-modal");

      const modalAction = Array.from(app.registry.actions.values()).find(
        (action) => Option.isSome(action.id) && action.id.value === expectedWizModalId,
      );

      expect(modalAction).toBeDefined();

      if (modalAction !== undefined) {
        const modalRouteKey = yield* modalAction.routeKey;

        const crossLeafModal = yield* encodeModalWireFrame(
          modalRouteKey,
          ModalWireFrame.WizardModal({
            leafIdx: LeafIndex.make(1),
            ownerId,
            wizardId,
            page: WizardPage.make(0),
          }),
        );

        const errorsBeforeCrossModal = errors.length;

        const crossModalResp = yield* dispatcher.dispatch(
          makeModalIx(crossLeafModal, { q1: "injected" }),
        );

        expect(
          crossModalResp.type === InteractionCallbackType.enums.UpdateMessage ||
            crossModalResp.type === InteractionCallbackType.enums.ChannelMessageWithSource,
        ).toBe(true);
        expect(errors.length).toBe(errorsBeforeCrossModal + 1);
        expect(errors[errorsBeforeCrossModal]).toBe("DraftExpired");

        const draftKey = buildDraftKey(Option.some(decodeGuildId(GUILD_ID)), ownerId, wizardId);
        const storedAfter = yield* store.get(draftKey);

        expect(Option.isSome(storedAfter)).toBe(true);

        if (Option.isSome(storedAfter)) {
          expect(storedAfter.value.fields["q1"]).toBeUndefined();
        }
      }
    }).pipe(Effect.provide(spyingDraftStoreLayer));

    await Effect.runPromise(program);
  });

  it("round-trips bigint draft values and serializes async concurrent claims", async () => {
    const asyncCacheLayer = Layer.effect(
      CacheStore,
      Effect.gen(function* () {
        const inner = yield* CacheStore;

        return {
          ...inner,
          get: (key) => Effect.yieldNow.pipe(Effect.flatMap(() => inner.get(key))),
          delete: (key) => Effect.yieldNow.pipe(Effect.flatMap(() => inner.delete(key))),
        };
      }),
    ).pipe(Layer.provide(CacheDriver.memory()));

    const draftStoreLayer = CommandTreeDraftStoreFromCacheLayer.pipe(
      Layer.provide(asyncCacheLayer),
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

  it("encodes and decodes ModalWireFrame ADTs with escaping and rejects malformed wire inputs", async () => {
    const ownerId = decodeUserId(USER_ID);
    const leafIdx = LeafIndex.make(2);
    const wizardId = WizardId.make("wiz12345");
    const specialField = "a:b\\c%d";

    const clearId = await Effect.runPromise(
      encodeModalWireFrame(
        "rk1234",
        ModalWireFrame.WizardButton({
          leafIdx,
          ownerId,
          wizardId,
          op: WizardButtonOp.Clear({ fieldName: specialField }),
        }),
      ),
    );

    const decodedClear = decodeWizardButtonFrame(clearId);

    expect(Option.isSome(decodedClear)).toBe(true);

    if (Option.isSome(decodedClear)) {
      expect(decodedClear.value.leafIdx).toBe(leafIdx);
      expect(decodedClear.value.ownerId).toBe(ownerId);
      expect(decodedClear.value.wizardId).toBe(wizardId);
      expect(WizardButtonOp.$is("Clear")(decodedClear.value.op)).toBe(true);

      if (WizardButtonOp.$is("Clear")(decodedClear.value.op)) {
        expect(decodedClear.value.op.fieldName).toBe(specialField);
      }
    }

    expect(Option.isNone(decodeWizardButtonFrame(`${clearId}:trailing`))).toBe(true);
    expect(Option.isNone(decodeWizardButtonFrame(clearId.replace("c1:", "c2:")))).toBe(true);
    expect(Option.isNone(decodeWizardButtonFrame("c1:rk1234:0:!!!:wiz12345:submit"))).toBe(true);
    expect(Option.isNone(decodeWizardModalFrame("c1:rk1234:0:1::0"))).toBe(true);
    expect(Option.isNone(decodeSelectFrame("not-a-valid-custom-id"))).toBe(true);
    expect(Option.isNone(decodeModalFrame("c1:rk1234:0"))).toBe(true);
  });

  it("trims inline string, integer, and user params and enforces 0..0xffffff range on color", async () => {
    const strParam = TreeParam.string("note", { description: "Note", required: true });
    const intParam = TreeParam.integer("count", { description: "Count", required: true });
    const userParam = TreeParam.user("member", { description: "Member", required: true });
    const colorParam = TreeParam.color("accent", { description: "Color", required: true });

    const trimmedStr = await Effect.runPromise(
      decodeInlineParamValue("act", strParam, "  hello  "),
    );

    expect(trimmedStr).toBe("hello");

    const blankStrExit = await Effect.runPromiseExit(
      decodeInlineParamValue("act", strParam, "   "),
    );

    expect(Exit.isFailure(blankStrExit)).toBe(true);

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

  it("enforces ExactConfig, CommandSync RuntimeOut, and Action.modal onError-before-handler typing", () => {
    TreeParam.string("ok", {
      description: "Valid",
      // @ts-expect-error excess config key must be rejected by ExactConfig
      min: 1,
    });

    const modalWithOnErrorFirst = Action.modal({
      id: "order-test-modal",
      fields: {
        age: ModalField.text({ schema: Schema.FiniteFromString, required: false }),
      },
      onError: (ctx) => {
        const err = Cause.findErrorOption(ctx.cause);

        if (Option.isSome(err) && ModalFieldDecodeError.is(err.value)) {
          return { content: `Invalid ${err.value.field}`, ephemeral: true };
        }

        return ctx.fallback();
      },
      handler: ({ fields }) =>
        Effect.gen(function* () {
          const responder = yield* DeferredResponder;

          yield* responder.editReply(`age=${String(Option.getOrUndefined(fields.age))}`);
        }),
    });

    expect(modalWithOnErrorFirst.actionKind._tag).toBe("Modal");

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
