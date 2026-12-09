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
}

export const invocationInstallMetadata = (interaction: Interaction): InvocationInstallMetadata => ({
  context: interactionContext(interaction),
  authorizingIntegrationOwners: Option.fromUndefinedOr(interaction.authorizingIntegrationOwners),
});

export type Invocation = Data.TaggedEnum<{
  readonly SlashInvocation: {
    readonly interaction: ApplicationCommandInteraction;
    readonly commandName: string;
    readonly subcommandGroup: Option.Option<string>;
    readonly subcommand: Option.Option<string>;
    readonly routeKey: string;
    readonly context: Option.Option<InteractionContextType>;
    readonly authorizingIntegrationOwners: Option.Option<AuthorizingIntegrationOwners>;
    readonly options: SlashOptionMap;
  };
  readonly AutocompleteInvocation: {
    readonly interaction: ApplicationCommandAutocompleteInteraction;
    readonly commandName: string;
    readonly subcommandGroup: Option.Option<string>;
    readonly subcommand: Option.Option<string>;
    readonly routeKey: string;
    readonly focusedOptionName: string;
    readonly focusedOptionValue: string | number;
    readonly context: Option.Option<InteractionContextType>;
    readonly authorizingIntegrationOwners: Option.Option<AuthorizingIntegrationOwners>;
    readonly options: SlashOptionMap;
  };
  readonly UserMenuInvocation: {
    readonly interaction: ApplicationCommandInteraction;
    readonly commandName: string;
    readonly routeKey: string;
    readonly context: Option.Option<InteractionContextType>;
    readonly authorizingIntegrationOwners: Option.Option<AuthorizingIntegrationOwners>;
    readonly targetId: UserId;
    readonly targetUser: User;
    readonly targetMember: Option.Option<ResolvedMember>;
  };
  readonly MessageMenuInvocation: {
    readonly interaction: ApplicationCommandInteraction;
    readonly commandName: string;
    readonly routeKey: string;
    readonly context: Option.Option<InteractionContextType>;
    readonly authorizingIntegrationOwners: Option.Option<AuthorizingIntegrationOwners>;
    readonly targetId: MessageId;
    readonly targetMessage: Message;
  };
  readonly ComponentInvocation: {
    readonly interaction: MessageComponentInteraction;
    readonly routeKey: string;
    readonly context: Option.Option<InteractionContextType>;
    readonly authorizingIntegrationOwners: Option.Option<AuthorizingIntegrationOwners>;
    readonly customId: string;
    readonly rawParams: ReadonlyArray<string>;
  };
  readonly ModalInvocation: {
    readonly interaction: ModalSubmitInteraction;
    readonly routeKey: string;
    readonly context: Option.Option<InteractionContextType>;
    readonly authorizingIntegrationOwners: Option.Option<AuthorizingIntegrationOwners>;
    readonly customId: string;
    readonly rawParams: ReadonlyArray<string>;
  };
}>;

export const Invocation = Data.taggedEnum<Invocation>();
