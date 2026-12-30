import { describe, expect, it } from "bun:test";
import { Data, Effect, Exit, Option, Schema } from "effect";
import {
  Action,
  Command,
  CommandOption,
  DeferredResponder,
  FollowupResponder,
  InitialResponder,
  ModalField,
  type ButtonCustomId,
  type MenuItemCustomId,
  type ModalCustomId,
  type SelectCustomId,
} from "../src/index.ts";
import { TestAction, TestCommand } from "../src/testing/index.ts";

class TestBoomError extends Data.TaggedError("TestBoomError")<{
  readonly reason: string;
}> {}

const pingCommand = Command.slash({
  name: "ping",
  description: "Ping command",
  options: {
    note: CommandOption.string({ description: "Note", required: false }),
  },
  handler: ({ options }) =>
    Effect.gen(function* () {
      const responder = yield* InitialResponder;
      yield* responder.reply(Option.getOrElse(options.note, () => "pong"));
    }),
});

const deferredCommand = Command.slash({
  name: "defer-test",
  description: "Deferred command",
  ackPolicy: "DeferEphemeral",
  handler: () =>
    Effect.gen(function* () {
      const deferred = yield* DeferredResponder;
      const followups = yield* FollowupResponder;
      yield* deferred.editReply("edited");
      yield* followups.followup("second");
      yield* deferred.deleteReply;
    }),
});

const failingCommand = Command.slash({
  name: "boom",
  description: "Fails with typed error",
  handler: () => Effect.fail(new TestBoomError({ reason: "kaboom" })),
});

const searchCommand = Command.slash({
  name: "search",
  description: "Search with autocomplete",
  options: {
    query: CommandOption.string({ description: "Query", autocomplete: true }),
  },
  autocomplete: {
    query: ({ focused }) => Effect.succeed([{ name: `Match: ${focused}`, value: focused }]),
  },
  handler: () =>
    Effect.gen(function* () {
      const responder = yield* InitialResponder;
      yield* responder.reply("done");
    }),
});

const confirmButton = Action.button({
  id: "confirm-btn",
  params: [Schema.String] as const,
  ackPolicy: "DeferUpdate",
  handler: ({ params: [itemId] }) =>
    Effect.gen(function* () {
      const deferred = yield* DeferredResponder;
      yield* deferred.editReply(`confirmed:${itemId}`);
    }),
});

const settingsModal = Action.modal({
  id: "settings-modal",
  fields: {
    title: ModalField.text(),
  },
  handler: ({ fields }) =>
    Effect.gen(function* () {
      const deferred = yield* DeferredResponder;
      yield* deferred.editReply(`saved:${fields.title}`);
    }),
});

const userMenu = Command.userMenu({
  name: "Inspect User",
  handler: ({ invocation }) =>
    Effect.gen(function* () {
      const responder = yield* InitialResponder;
      yield* responder.reply(`user:${String(invocation.targetUser.id)}`);
    }),
});

describe("Pillar C: TestCommand and TestAction end-to-end harness", () => {
  it("executes immediate slash command with options and captures outcome", async () => {
    const res = await Effect.runPromise(
      TestCommand.execute(pingCommand, {
        options: { note: "hello" },
      }),
    );

    expect(res.ackPolicy).toBe("Immediate");
    expect(res.outcome).toBe("succeeded");
  });

  it("awaits deferred followups, captures edits/followups/deleteReply, and reports DeferEphemeral", async () => {
    const res = await Effect.runPromise(TestCommand.execute(deferredCommand));

    expect(res.ackPolicy).toBe("DeferEphemeral");
    expect(res.edits.length).toBe(1);
    expect(res.followups.length).toBe(1);
    expect(res.deletedReply).toBe(true);
    expect(res.outcome).toBe("succeeded");
  });

  it("catches errors by default and propagates raw Cause with propagateErrors: true", async () => {
    const handled = await Effect.runPromise(TestCommand.execute(failingCommand));
    expect(handled.outcome).toBe("failed");

    const propagated = await Effect.runPromiseExit(
      TestCommand.execute(failingCommand, { propagateErrors: true }),
    );

    expect(Exit.isFailure(propagated)).toBe(true);
  });

  it("executes autocomplete and returns choices", async () => {
    const choices = await Effect.runPromise(
      TestCommand.autocomplete(searchCommand, {
        focusedOptionName: "query",
        focusedOptionValue: "effect",
      }),
    );

    expect(choices.length).toBe(1);
    expect(choices[0]?.value).toBe("effect");
  });

  it("executes Action.button and Action.modal end-to-end via action.customId", async () => {
    const btnRes = await Effect.runPromise(
      TestAction.execute(confirmButton, { params: ["abc123"] }),
    );

    expect(btnRes.outcome).toBe("succeeded");
    expect(btnRes.ackPolicy).toBe("DeferUpdate");

    const modalRes = await Effect.runPromise(
      TestAction.execute(settingsModal, { fields: { title: "Dark Mode" } }),
    );

    expect(modalRes.outcome).toBe("succeeded");
    expect(modalRes.edits.length).toBe(1);
  });

  it("executes user context menu with populated data.resolved.users", async () => {
    const res = await Effect.runPromise(
      TestCommand.execute(userMenu, { targetId: "700000000000000099" }),
    );

    expect(res.outcome).toBe("succeeded");
  });

  it("exposes typed self customId on button, select, menuItem, and modal handler contexts", async () => {
    const captured: Array<string> = [];

    const explicitPageButton = Action.button({
      id: "policy-page",
      params: [Schema.FiniteFromString] as const,
      handler: ({ params: [page], customId }) =>
        Effect.gen(function* () {
          const nextId: ButtonCustomId = yield* customId([page + 1]);
          captured.push(String(nextId));

          const deferred = yield* DeferredResponder;
          yield* deferred.editReply(`page:${String(page)}`);
        }),
    });

    const hashedPageButton = Action.bindPath(
      Action.button({
        params: [Schema.FiniteFromString] as const,
        handler: ({ params: [page], customId }) =>
          Effect.gen(function* () {
            const nextId: ButtonCustomId = yield* customId([page + 1]);
            captured.push(String(nextId));

            const deferred = yield* DeferredResponder;
            yield* deferred.editReply(`hashed:${String(page)}`);
          }),
      }),
      "bot/actions/server-policy-get-page.tsx",
    );

    const filterSelect = Action.select({
      id: "policy-filter",
      kind: "string",
      params: [Schema.FiniteFromString] as const,
      handler: ({ params: [page], values, customId }) =>
        Effect.gen(function* () {
          const nextId: SelectCustomId<"string"> = yield* customId([page + 1]);
          captured.push(String(nextId));

          const deferred = yield* DeferredResponder;
          yield* deferred.editReply(`select:${values.join(",")}`);
        }),
    });

    const menuAction = Action.menuItem({
      id: "policy-menu",
      params: [Schema.String] as const,
      handler: ({ params: [scope], customId }) =>
        Effect.gen(function* () {
          const nextId: MenuItemCustomId = yield* customId([`${scope}:next`]);
          captured.push(String(nextId));

          const deferred = yield* DeferredResponder;
          yield* deferred.editReply(`menu:${scope}`);
        }),
    });

    const selfModal = Action.modal({
      id: "policy-modal",
      params: [Schema.FiniteFromString] as const,
      fields: ["note"] as const,
      handler: ({ params: [step], fields, customId }) =>
        Effect.gen(function* () {
          const nextId: ModalCustomId = yield* customId([step + 1]);
          captured.push(String(nextId));

          const deferred = yield* DeferredResponder;
          yield* deferred.editReply(`modal:${fields.note}`);
        }),
    });

    const explicitRes = await Effect.runPromise(
      TestAction.execute(explicitPageButton, { params: [2] }),
    );

    const hashedRes = await Effect.runPromise(
      TestAction.execute(hashedPageButton, { params: [4] }),
    );

    const selectRes = await Effect.runPromise(
      TestAction.execute(filterSelect, { params: [1], values: ["strict"] }),
    );

    const menuRes = await Effect.runPromise(TestAction.execute(menuAction, { params: ["guild"] }));

    const modalRes = await Effect.runPromise(
      TestAction.execute(selfModal, { params: [3], fields: { note: "ok" } }),
    );

    expect(explicitRes.outcome).toBe("succeeded");
    expect(hashedRes.outcome).toBe("succeeded");
    expect(selectRes.outcome).toBe("succeeded");
    expect(menuRes.outcome).toBe("succeeded");
    expect(modalRes.outcome).toBe("succeeded");

    const expectedExplicit = await Effect.runPromise(explicitPageButton.customId([3]));
    const expectedHashed = await Effect.runPromise(hashedPageButton.customId([5]));
    const expectedSelect = await Effect.runPromise(filterSelect.customId([2]));
    const expectedMenu = await Effect.runPromise(menuAction.customId(["guild:next"]));
    const expectedModal = await Effect.runPromise(selfModal.customId([4]));

    expect(captured).toEqual([
      String(expectedExplicit),
      String(expectedHashed),
      String(expectedSelect),
      String(expectedMenu),
      String(expectedModal),
    ]);
  });
});
