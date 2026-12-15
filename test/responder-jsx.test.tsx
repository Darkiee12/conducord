import { makeMockMessage, MOCK_MESSAGE } from "./helpers/mock-message";
import { describe, expect, it } from "bun:test";
import { Cause, Effect, Exit, Layer, Option, Predicate } from "effect";
import {
  CustomId,
  DeferredResponder,
  FollowupResponder,
  InitialResponder,
  UpdateResponder,
} from "../src/index";
import {
  ActionRow,
  Button,
  Format,
  Label,
  Message,
  Modal,
  Poll,
  PollAnswer,
  PollQuestion,
  ShortInput,
  TextDisplay,
} from "../src/ui/index";

describe("*Responder.*Ui helpers (symbol-decoupled JSX)", () => {
  it("supports InitialResponder.replyUi and InitialResponder.modalUi with unchanged v0.4.0 mock layers", async () => {
    const capturedReplies: Array<unknown> = [];
    const capturedModals: Array<unknown> = [];

    const mockLayer = Layer.succeed(InitialResponder, {
      reply: (input) =>
        Effect.sync(() => {
          capturedReplies.push(input);
        }),
      modal: (input) =>
        Effect.sync(() => {
          capturedModals.push(input);
        }),
    });

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* InitialResponder.replyUi(
          <Message ephemeral>
            <TextDisplay>
              Hello <Format bold>world</Format>
            </TextDisplay>
          </Message>,
        );

        yield* InitialResponder.modalUi(
          <Modal customId={CustomId.unsafeModal("c1:m1")} title="Edit">
            <Label label="Name">
              <ShortInput field="name" />
            </Label>
          </Modal>,
        );
      }).pipe(Effect.provide(mockLayer)),
    );

    expect(capturedReplies).toHaveLength(1);
    expect(capturedModals).toHaveLength(1);
  });

  it("supports DeferredResponder.editReplyUi, UpdateResponder.updateUi, and FollowupResponder.followupUi", async () => {
    const edits: Array<unknown> = [];
    const updates: Array<unknown> = [];
    const followups: Array<unknown> = [];

    const layers = Layer.mergeAll(
      Layer.succeed(DeferredResponder, {
        editReply: (input) =>
          Effect.sync(() => {
            edits.push(input);

            return MOCK_MESSAGE;
          }),
        deleteReply: Effect.void,
        getOriginal: () => Effect.succeed(MOCK_MESSAGE),
      }),
      Layer.succeed(UpdateResponder, {
        update: (input) =>
          Effect.sync(() => {
            updates.push(input);
          }),
      }),
      Layer.succeed(FollowupResponder, {
        followup: (input) =>
          Effect.sync(() => {
            followups.push(input);

            return MOCK_MESSAGE;
          }),
        editFollowup: () => Effect.succeed(MOCK_MESSAGE),
        deleteFollowup: () => Effect.void,
        getFollowup: () => Effect.succeed(MOCK_MESSAGE),
      }),
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const editedMsg = yield* DeferredResponder.editReplyUi(<Message content="Edited" />);
        expect(editedMsg.id).toBe(MOCK_MESSAGE.id);

        yield* UpdateResponder.updateUi(
          <ActionRow>
            <Button customId={CustomId.unsafeButton("c1:ok")} label="OK" />
          </ActionRow>,
        );

        const followupMsg = yield* FollowupResponder.followupUi(<Message content="Followup" />);
        expect(followupMsg.id).toBe(MOCK_MESSAGE.id);

        const editedFollowupMsg = yield* FollowupResponder.editFollowupUi(
          MOCK_MESSAGE.id,
          <Message content="Edited followup" />,
        );

        expect(editedFollowupMsg.id).toBe(makeMockMessage().id);
      }).pipe(Effect.provide(layers)),
    );

    expect(edits).toHaveLength(1);
    expect(updates).toHaveLength(1);
    expect(followups).toHaveLength(1);

    const pollEditExit = await Effect.runPromiseExit(
      DeferredResponder.editReplyUi(
        <Message>
          <Poll>
            <PollQuestion text="Nope?" />
            <PollAnswer text="No" />
          </Poll>
        </Message>,
      ).pipe(Effect.provide(layers)),
    );

    expect(Exit.isFailure(pollEditExit)).toBe(true);

    if (Exit.isFailure(pollEditExit)) {
      const err = Cause.findErrorOption(pollEditExit.cause);
      expect(Option.isSome(err)).toBe(true);

      if (Option.isSome(err) && Predicate.isTagged(err.value, "UiValidationError")) {
        expect(err.value.code).toBe("POLL_NOT_ALLOWED_ON_EDIT");
      }
    }
  });
});
