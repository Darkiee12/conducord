import { Data, type HashMap } from "effect";
import type {
  ResolvedAttachmentOption,
  ResolvedChannelOption,
  ResolvedMentionableOption,
  ResolvedRoleOption,
  ResolvedUserOption,
} from "effecord/interactions";
import type {
  ApplicationCommandInteraction,
  MessageComponentInteraction,
  ModalSubmitInteraction,
} from "effecord/model/interaction";
import type { MessageId } from "effecord/model/message";
import type { UserId } from "effecord/model/user";

export type SlashOptionValue = Data.TaggedEnum<{
  readonly String: { readonly value: string };
  readonly Integer: { readonly value: number };
  readonly Number: { readonly value: number };
  readonly Boolean: { readonly value: boolean };
  readonly User: { readonly value: ResolvedUserOption };
  readonly Channel: { readonly value: ResolvedChannelOption };
  readonly Role: { readonly value: ResolvedRoleOption };
  readonly Mentionable: { readonly value: ResolvedMentionableOption };
  readonly Attachment: { readonly value: ResolvedAttachmentOption };
}>;

export const SlashOptionValue = Data.taggedEnum<SlashOptionValue>();

export type SlashOptionMap = HashMap.HashMap<string, SlashOptionValue>;

export type Invocation = Data.TaggedEnum<{
  readonly SlashInvocation: {
    readonly interaction: ApplicationCommandInteraction;
    readonly commandName: string;
    readonly options: SlashOptionMap;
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
