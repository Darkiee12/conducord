import { Data, Option, type HashMap } from "effect";
import type {
  ResolvedAttachmentOption,
  ResolvedChannelOption,
  ResolvedMember,
  ResolvedMentionableOption,
  ResolvedRoleOption,
  ResolvedUserOption,
} from "effecord/interactions";
import type { GuildId } from "effecord/model/guild";
import {
  InteractionType,
  interactionContext,
  interactionGuildId,
  interactionUser,
  type ApplicationCommandAutocompleteInteraction,
  type ApplicationCommandInteraction,
  type AuthorizingIntegrationOwners,
  type Interaction,
  type InteractionContextType,
  type MessageComponentInteraction,
  type ModalSubmitInteraction,
} from "effecord/model/interaction";
import type { Message, MessageId } from "effecord/model/message";
import type { PermissionBitSet, PermissionFlag } from "effecord/model/permission";
import type { RoleId } from "effecord/model/role";
import type { User, UserId } from "effecord/model/user";
import { hasEffectivePermissions } from "effecord/util";
import { readRouteMeta, type RouteMetaKey, type RouteMetaMap } from "#bot/route-meta";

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
  readonly routeMeta?: RouteMetaMap | undefined;
}

export const invocationInstallMetadata = (
  interaction: Interaction,
  routeMeta?: RouteMetaMap,
): InvocationInstallMetadata => ({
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
  routeMeta,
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

export type InvocationMember = NonNullable<Invocation["interaction"]["member"]>;

const EMPTY_ROLES: ReadonlyArray<RoleId> = [];

const InvocationEnum = Data.taggedEnum<Invocation>();

const guildId = (invocation: Invocation): Option.Option<GuildId> =>
  interactionGuildId(invocation.interaction);

const user = (invocation: Invocation): Option.Option<User> =>
  interactionUser(invocation.interaction);

const userId = (invocation: Invocation): Option.Option<UserId> =>
  Option.map(interactionUser(invocation.interaction), (u) => u.id);

const member = (invocation: Invocation): Option.Option<InvocationMember> =>
  Option.fromUndefinedOr(invocation.interaction.member);

const memberRoles = (invocation: Invocation): ReadonlyArray<RoleId> =>
  Option.match(member(invocation), {
    onNone: () => EMPTY_ROLES,
    onSome: (m) => m.roles,
  });

const memberPermissions = (invocation: Invocation): Option.Option<PermissionBitSet> =>
  Option.flatMap(member(invocation), (m) => Option.fromUndefinedOr(m.permissions));

const hasPermissions = (
  invocation: Invocation,
  permissions: ReadonlyArray<PermissionFlag>,
): boolean =>
  Option.exists(memberPermissions(invocation), (perms) =>
    hasEffectivePermissions(perms, permissions),
  );

const hasRole = (invocation: Invocation, roleId: RoleId): boolean =>
  memberRoles(invocation).includes(roleId);

const hasAnyRole = (invocation: Invocation, roleIds: ReadonlyArray<RoleId>): boolean => {
  const roles = memberRoles(invocation);

  if (roles.length === 0 || roleIds.length === 0) {
    return false;
  }

  return roleIds.some((roleId) => roles.includes(roleId));
};

const meta = <A>(invocation: Invocation, key: RouteMetaKey<A>): Option.Option<A> =>
  readRouteMeta(invocation.routeMeta, key);

const metaOrElse = <A>(invocation: Invocation, key: RouteMetaKey<A>, defaultValue: A): A =>
  Option.getOrElse(readRouteMeta(invocation.routeMeta, key), () => defaultValue);

export const Invocation = {
  SlashInvocation: InvocationEnum.SlashInvocation,
  AutocompleteInvocation: InvocationEnum.AutocompleteInvocation,
  UserMenuInvocation: InvocationEnum.UserMenuInvocation,
  MessageMenuInvocation: InvocationEnum.MessageMenuInvocation,
  ComponentInvocation: InvocationEnum.ComponentInvocation,
  ModalInvocation: InvocationEnum.ModalInvocation,
  $is: InvocationEnum.$is,
  $match: InvocationEnum.$match,
  guildId,
  user,
  userId,
  member,
  memberRoles,
  memberPermissions,
  hasPermissions,
  hasRole,
  hasAnyRole,
  meta,
  metaOrElse,
} as const;
