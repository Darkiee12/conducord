import { Data } from "effect";
import type {
  ApplicationCommandInteraction,
  MessageComponentInteraction,
  ModalSubmitInteraction,
} from "effecord/model/interaction";
import type { MessageId } from "effecord/model/message";
import type { UserId } from "effecord/model/user";

export type SlashOptionValue = string | number | boolean | bigint | undefined;

export type SlashOptionRecord = Readonly<Record<string, SlashOptionValue>>;

export type Invocation = Data.TaggedEnum<{
  readonly SlashInvocation: {
    readonly interaction: ApplicationCommandInteraction;
    readonly commandName: string;
    readonly options: SlashOptionRecord;
  };
  readonly UserMenuInvocation: {
    readonly interaction: ApplicationCommandInteraction;
    readonly commandName: string;
    readonly targetId: UserId;
  };
  readonly MessageMenuInvocation: {
    readonly interaction: ApplicationCommandInteraction;
    readonly commandName: string;
    readonly targetId: MessageId;
  };
  readonly ComponentInvocation: {
    readonly interaction: MessageComponentInteraction;
    readonly routeKey: string;
    readonly customId: string;
    readonly rawParams: ReadonlyArray<string>;
  };
  readonly ModalInvocation: {
    readonly interaction: ModalSubmitInteraction;
    readonly routeKey: string;
    readonly customId: string;
    readonly rawParams: ReadonlyArray<string>;
  };
}>;

export const Invocation = Data.taggedEnum<Invocation>();
