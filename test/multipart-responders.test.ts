import { MOCK_MESSAGE } from "./helpers/mock-message";
import { describe, expect, it } from "bun:test";
import { Effect, Option, Schema } from "effect";
import { MessageBuilder } from "effecord/builders";
import type { FollowupEditOptions, FollowupSendOptions } from "effecord/interactions";
import {
  ApplicationCommandType,
  Interaction,
  InteractionCallbackType,
  InteractionType,
} from "effecord/model/interaction";
import type { UploadFile } from "effecord/rest";
import {
  Action,
  Command,
  DeferredResponder,
  FollowupResponder,
  InitialResponder,
  InteractionDispatcher,
  RouteRegistry,
  UpdateResponder,
  type FollowupAdapter,
} from "../src/index";

const decodeInteraction = Schema.decodeSync(Interaction);

const makeSlashInteraction = (name: string): Interaction =>
  decodeInteraction({
    id: "100000000000000001",
    application_id: "200000000000000002",
    type: InteractionType.enums.ApplicationCommand,
    token: "test-interaction-token",
    version: 1,
    data: {
      id: "300000000000000003",
      name,
      type: ApplicationCommandType.enums.ChatInput,
      options: [],
    },
  });

const makeSampleMessage = () => ({
  id: "400000000000000004",
  channel_id: "500000000000000005",
  author: {
    id: "600000000000000006",
    username: "conducord-bot",
    discriminator: "0",
    global_name: null,
    avatar: null,
  },
  content: "original message",
  timestamp: "2026-12-08T00:00:00.000Z",
  edited_timestamp: null,
  tts: false,
  mention_everyone: false,
  mentions: [],
  mention_roles: [],
  attachments: [],
  embeds: [],
  pinned: false,
  type: 0,
});

const makeComponentInteraction = (customId: string): Interaction =>
  decodeInteraction({
    id: "100000000000000002",
    application_id: "200000000000000002",
    type: InteractionType.enums.MessageComponent,
    token: "test-component-token",
    version: 1,
    message: makeSampleMessage(),
    data: {
      custom_id: customId,
      component_type: 2,
    },
  });

const makeModalInteraction = (customId: string, includeMessage: boolean): Interaction => {
  const base = {
    id: "100000000000000003",
    application_id: "200000000000000002",
    type: InteractionType.enums.ModalSubmit,
    token: "test-modal-token",
    version: 1 as const,
    data: {
      custom_id: customId,
      components: [],
    },
  };

  if (includeMessage) {
    return decodeInteraction({
      ...base,
      message: makeSampleMessage(),
    });
  }

  return decodeInteraction(base);
};

const sampleUpload: UploadFile = {
  filename: "history.gistcord",
  data: new Blob([new Uint8Array([31, 139, 8, 0, 1, 2, 3, 4])], { type: "application/gzip" }),
};

describe("Phase 0 multipart responders, followup options, and modal allowUpdate", () => {
  it("preserves files on InitialResponder.reply with plain options and MessageBuilder", async () => {
    const plainCommand = Command.slash({
      name: "upload",
      description: "Send a binary attachment immediately",
      ackPolicy: "Immediate",
      handler: () =>
        Effect.gen(function* () {
          const initial = yield* InitialResponder;

          yield* initial.reply({
            content: "Attached gist archive",
            files: [sampleUpload],
          });
        }),
    });

    const builderCommand = Command.slash({
      name: "builder",
      description: "Send a MessageBuilder attachment immediately",
      ackPolicy: "Immediate",
      handler: () =>
        Effect.gen(function* () {
          const initial = yield* InitialResponder;
          const builder = MessageBuilder.make().content("Built with files").file(sampleUpload);

          yield* initial.reply(builder);
        }),
    });

    const registry = await Effect.runPromise(RouteRegistry.make([plainCommand, builderCommand]));
    const dispatcher = InteractionDispatcher.make(registry);

    const dispatchWithFollowup = Option.getOrThrow(
      Option.fromUndefinedOr(dispatcher.dispatchWithFollowup),
    );

    const plainResult = await Effect.runPromise(
      dispatchWithFollowup(makeSlashInteraction("upload")),
    );

    expect(plainResult.body.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
    expect(plainResult.files).toEqual([sampleUpload]);

    const builderResult = await Effect.runPromise(
      dispatchWithFollowup(makeSlashInteraction("builder")),
    );

    expect(builderResult.body.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
    expect(builderResult.files?.length).toBe(1);
    expect(builderResult.files?.[0]?.filename).toBe("history.gistcord");
  });

  it("preserves files on UpdateResponder.update for component actions", async () => {
    const action = Action.button({
      routePath: "actions/gist/commit",
      ackPolicy: "Immediate",
      handler: () =>
        Effect.gen(function* () {
          const updater = yield* UpdateResponder;

          yield* updater.update({
            content: "Updated archive",
            files: [sampleUpload],
          });
        }),
    });

    const customId = await Effect.runPromise(action.customId([]));
    const registry = await Effect.runPromise(RouteRegistry.make([action]));
    const dispatcher = InteractionDispatcher.make(registry);

    const dispatchWithFollowup = Option.getOrThrow(
      Option.fromUndefinedOr(dispatcher.dispatchWithFollowup),
    );

    const result = await Effect.runPromise(
      dispatchWithFollowup(makeComponentInteraction(customId)),
    );

    expect(result.body.type).toBe(InteractionCallbackType.enums.UpdateMessage);
    expect(result.files).toEqual([sampleUpload]);
  });

  it("forwards FollowupEditOptions and FollowupSendOptions to DeferredResponder and FollowupResponder", async () => {
    const receivedEditOptions: Array<
      Option.Option<ReadonlyArray<UploadFile> | FollowupEditOptions>
    > = [];

    const receivedSendOptions: Array<Option.Option<FollowupSendOptions>> = [];

    const deferredCommand = Command.slash({
      name: "replace",
      description: "Replace attachments in deferred edit and send followup",
      ackPolicy: "DeferEphemeral",
      handler: () =>
        Effect.gen(function* () {
          const deferred = yield* DeferredResponder;
          const followup = yield* FollowupResponder;

          yield* deferred.editReply(
            { content: "Replaced", attachments: [] },
            { files: [sampleUpload], componentsV2: true },
          );

          yield* followup.followup("Followup note", {
            ephemeral: true,
            files: [sampleUpload],
          });
        }),
    });

    const adapter: FollowupAdapter = {
      editReply: (_payload, options) =>
        Effect.sync(() => {
          receivedEditOptions.push(Option.fromUndefinedOr(options));

          return MOCK_MESSAGE;
        }),
      followup: (_payload, options) =>
        Effect.sync(() => {
          receivedSendOptions.push(Option.fromUndefinedOr(options));

          return MOCK_MESSAGE;
        }),
    };

    const registry = await Effect.runPromise(RouteRegistry.make([deferredCommand]));

    const dispatcher = InteractionDispatcher.make(registry, {
      followupAdapter: () => adapter,
    });

    const dispatchWithFollowup = Option.getOrThrow(
      Option.fromUndefinedOr(dispatcher.dispatchWithFollowup),
    );

    const result = await Effect.runPromise(dispatchWithFollowup(makeSlashInteraction("replace")));

    expect(result.body.type).toBe(InteractionCallbackType.enums.DeferredChannelMessageWithSource);

    const phase2 = Option.getOrThrow(result.followup);

    await Effect.runPromise(phase2);

    expect(receivedEditOptions.length).toBe(1);
    expect(receivedEditOptions[0]).toEqual(
      Option.some({ files: [sampleUpload], componentsV2: true }),
    );

    expect(receivedSendOptions.length).toBe(1);
    expect(receivedSendOptions[0]).toEqual(Option.some({ ephemeral: true, files: [sampleUpload] }));
  });

  it("allows UpdateResponder on component-triggered ModalSubmit and blocks it on slash-triggered ModalSubmit", async () => {
    const modalAction = Action.modal({
      routePath: "actions/gist/edit-modal",
      ackPolicy: "Immediate",
      handler: () =>
        Effect.gen(function* () {
          const updater = yield* UpdateResponder;

          yield* updater.update("Modal updated message");
        }),
    });

    const customId = await Effect.runPromise(modalAction.customId([]));
    const registry = await Effect.runPromise(RouteRegistry.make([modalAction]));
    const dispatcher = InteractionDispatcher.make(registry);

    const dispatchWithFollowup = Option.getOrThrow(
      Option.fromUndefinedOr(dispatcher.dispatchWithFollowup),
    );

    const componentModalResult = await Effect.runPromise(
      dispatchWithFollowup(makeModalInteraction(customId, true)),
    );

    expect(componentModalResult.body.type).toBe(InteractionCallbackType.enums.UpdateMessage);

    const slashModalResult = await Effect.runPromise(
      dispatchWithFollowup(makeModalInteraction(customId, false)),
    );

    expect(slashModalResult.body.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);
  });
});
