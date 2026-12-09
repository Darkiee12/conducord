import { Data, Option, type HashMap } from "effect";
import type {
  ResolvedAttachmentOption,
  ResolvedChannelOption,
  ResolvedMember,
  ResolvedMentionableOption,
  ResolvedRoleOption,
  ResolvedUserOption,
} from "effecord/interactions";
import {
  InteractionType,
  interactionContext,
  type ApplicationCommandAutocompleteInteraction,
  type ApplicationCommandInteraction,
  type AuthorizingIntegrationOwners,
  type Interaction,
  type InteractionContextType,
  type MessageComponentInteraction,
  type ModalSubmitInteraction,
} from "effecord/model/interaction";
import type { Message, MessageId } from "effecord/model/message";
import type { User, UserId } from "effecord/model/user";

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

export interface InvocationInstallMetadata {
  readonly context: Option.Option<InteractionContextType>;
  readonly authorizingIntegrationOwners: Option.Option<AuthorizingIntegrationOwners>;
  readonly locale: Option.Option<string>;
  readonly guildLocale: Option.Option<string>;
}

export const invocationInstallMetadata = (interaction: Interaction): InvocationInstallMetadata => ({
  context: interactionContext(interaction),
  authorizingIntegrationOwners: Option.fromUndefinedOr(interaction.authorizingIntegrationOwners),
  locale:
    interaction.type === InteractionType.enums.Ping
      ? Option.none()
      : Option.fromUndefinedOr(interaction.locale),
  guildLocale:
    interaction.type === InteractionType.enums.Ping
      ? Option.none()
      : Option.fromUndefinedOr(interaction.guildLocale),
});

export type Invocation = Data.TaggedEnum<{
  readonly SlashInvocation: InvocationInstallMetadata & {
    readonly interaction: ApplicationCommandInteraction;
    readonly commandName: string;
    readonly subcommandGroup: Option.Option<string>;
    readonly subcommand: Option.Option<string>;
    readonly routeKey: string;
    readonly options: SlashOptionMap;
  };
  readonly AutocompleteInvocation: InvocationInstallMetadata & {
    readonly interaction: ApplicationCommandAutocompleteInteraction;
    readonly commandName: string;
    readonly subcommandGroup: Option.Option<string>;
    readonly subcommand: Option.Option<string>;
    readonly routeKey: string;
    readonly focusedOptionName: string;
    readonly focusedOptionValue: string | number;
    readonly options: SlashOptionMap;
  };
  readonly UserMenuInvocation: InvocationInstallMetadata & {
    readonly interaction: ApplicationCommandInteraction;
    readonly commandName: string;
    readonly routeKey: string;
    readonly targetId: UserId;
    readonly targetUser: User;
    readonly targetMember: Option.Option<ResolvedMember>;
  };
  readonly MessageMenuInvocation: InvocationInstallMetadata & {
    readonly interaction: ApplicationCommandInteraction;
    readonly commandName: string;
    readonly routeKey: string;
    readonly targetId: MessageId;
    readonly targetMessage: Message;
  };
  readonly ComponentInvocation: InvocationInstallMetadata & {
    readonly interaction: MessageComponentInteraction;
    readonly routeKey: string;
    readonly customId: string;
    readonly rawParams: ReadonlyArray<string>;
  };
  readonly ModalInvocation: InvocationInstallMetadata & {
    readonly interaction: ModalSubmitInteraction;
    readonly routeKey: string;
    readonly customId: string;
    readonly rawParams: ReadonlyArray<string>;
  };
}>;

export const Invocation = Data.taggedEnum<Invocation>();
