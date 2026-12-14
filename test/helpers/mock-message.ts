import { Schema } from "effect";
import { Message } from "effecord/model/message";

const decodeMessage = Schema.decodeSync(Message);

export const makeMockMessage = (overrides?: {
  readonly id?: string;
  readonly content?: string;
}): Message =>
  decodeMessage({
    id: overrides?.id ?? "123456789012345678",
    channel_id: "234567890123456789",
    author: {
      id: "345678901234567890",
      username: "conducord",
      discriminator: "0",
      global_name: null,
      avatar: null,
    },
    content: overrides?.content ?? "",
    timestamp: "2026-01-01T00:00:00.000Z",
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

export const MOCK_MESSAGE: Message = makeMockMessage();
