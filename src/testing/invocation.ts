import { HashMap, Option } from "effect";
import { ApplicationCommandType } from "effecord/model/interaction";
import type {
  AutocompleteInvocationValue,
  MessageMenuInvocationValue,
  SlashInvocationValue,
  UserMenuInvocationValue,
} from "#bot/command";
import {
  Invocation,
  invocationInstallMetadata,
  type SlashOptionMap,
  type SlashOptionValue,
} from "#bot/invocation";
import {
  DEFAULT_CHANNEL_ID,
  DEFAULT_MESSAGE_ID,
  DEFAULT_TARGET_USER_ID,
  buildContextMenuInteraction,
  buildSlashInteraction,
  buildAutocompleteInteraction,
  buildComponentInteraction,
  buildModalInteraction,
  buildTargetMessage,
  buildTargetUser,
  parseTestMessageId,
  parseTestUserId,
  type TestInvocationBaseOptions,
} from "#testing/fixtures";

export type ComponentInvocationValue = Extract<
  Invocation,
  { readonly _tag: "ComponentInvocation" }
>;

export type ModalInvocationValue = Extract<Invocation, { readonly _tag: "ModalInvocation" }>;

export interface TestSlashInvocationOptions extends TestInvocationBaseOptions {
  readonly commandName?: string;
  readonly subcommandGroup?: string;
  readonly subcommand?: string;
  readonly routeKey?: string;
  readonly options?: Readonly<Record<string, SlashOptionValue>> | SlashOptionMap;
}

export interface TestAutocompleteInvocationOptions extends TestSlashInvocationOptions {
  readonly focusedOptionName?: string;
  readonly focusedOptionValue?: string | number;
}

export interface TestComponentInvocationOptions extends TestInvocationBaseOptions {
  readonly customId?: string;
  readonly routeKey?: string;
  readonly rawParams?: ReadonlyArray<string>;
  readonly componentType?: number;
  readonly values?: ReadonlyArray<string>;
}

export interface TestModalInvocationOptions extends TestInvocationBaseOptions {
  readonly customId?: string;
  readonly routeKey?: string;
  readonly rawParams?: ReadonlyArray<string>;
  readonly fields?: Readonly<Record<string, string>>;
}

export interface TestUserMenuInvocationOptions extends TestInvocationBaseOptions {
  readonly commandName?: string;
  readonly routeKey?: string;
  readonly targetUserId?: string;
  readonly targetUsername?: string;
}

export interface TestMessageMenuInvocationOptions extends TestInvocationBaseOptions {
  readonly commandName?: string;
  readonly routeKey?: string;
  readonly targetMessageId?: string;
  readonly targetContent?: string;
}

const toSlashOptionMap = (
  options?: Readonly<Record<string, SlashOptionValue>> | SlashOptionMap,
): SlashOptionMap => {
  if (options === undefined) {
    return HashMap.empty();
  }

  if (HashMap.isHashMap(options)) {
    return options;
  }

  return HashMap.fromIterable(Object.entries(options));
};

const defaultSlashRouteKey = (
  commandName: string,
  subcommandGroup?: string,
  subcommand?: string,
): string => {
  const parts = [commandName];

  if (subcommandGroup !== undefined) {
    parts.push(subcommandGroup);
  }

  if (subcommand !== undefined) {
    parts.push(subcommand);
  }

  return `slash:${parts.join(" ")}`;
};

export const TestInvocation = {
  slash: (options?: TestSlashInvocationOptions): SlashInvocationValue => {
    const commandName = options?.commandName ?? "test";
    const interaction = buildSlashInteraction(commandName, options);

    return Invocation.SlashInvocation({
      ...invocationInstallMetadata(interaction),
      interaction,
      commandName,
      subcommandGroup: Option.fromUndefinedOr(options?.subcommandGroup),
      subcommand: Option.fromUndefinedOr(options?.subcommand),
      routeKey:
        options?.routeKey ??
        defaultSlashRouteKey(commandName, options?.subcommandGroup, options?.subcommand),
      options: toSlashOptionMap(options?.options),
    });
  },

  autocomplete: (options?: TestAutocompleteInvocationOptions): AutocompleteInvocationValue => {
    const commandName = options?.commandName ?? "test";
    const interaction = buildAutocompleteInteraction(commandName, options);

    return Invocation.AutocompleteInvocation({
      ...invocationInstallMetadata(interaction),
      interaction,
      commandName,
      subcommandGroup: Option.fromUndefinedOr(options?.subcommandGroup),
      subcommand: Option.fromUndefinedOr(options?.subcommand),
      routeKey:
        options?.routeKey ??
        defaultSlashRouteKey(commandName, options?.subcommandGroup, options?.subcommand),
      focusedOptionName: options?.focusedOptionName ?? "query",
      focusedOptionValue: options?.focusedOptionValue ?? "",
      options: toSlashOptionMap(options?.options),
    });
  },

  component: (options?: TestComponentInvocationOptions): ComponentInvocationValue => {
    const customId = options?.customId ?? "c1:test";

    const interaction = buildComponentInteraction(
      customId,
      options?.componentType ?? 2,
      options?.values,
      options,
    );

    return Invocation.ComponentInvocation({
      ...invocationInstallMetadata(interaction),
      interaction,
      routeKey: options?.routeKey ?? `component:${customId}`,
      customId,
      rawParams: options?.rawParams ?? [],
    });
  },

  modal: (options?: TestModalInvocationOptions): ModalInvocationValue => {
    const customId = options?.customId ?? "c1:modal";
    const interaction = buildModalInteraction(customId, options?.fields, options);

    return Invocation.ModalInvocation({
      ...invocationInstallMetadata(interaction),
      interaction,
      routeKey: options?.routeKey ?? `modal:${customId}`,
      customId,
      rawParams: options?.rawParams ?? [],
    });
  },

  userMenu: (options?: TestUserMenuInvocationOptions): UserMenuInvocationValue => {
    const commandName = options?.commandName ?? "Inspect User";
    const targetUserId = options?.targetUserId ?? DEFAULT_TARGET_USER_ID;
    const targetUsername = options?.targetUsername ?? "targetuser";

    const interaction = buildContextMenuInteraction(
      commandName,
      ApplicationCommandType.enums.User,
      targetUserId,
      options,
    );

    return Invocation.UserMenuInvocation({
      ...invocationInstallMetadata(interaction),
      interaction,
      commandName,
      routeKey: options?.routeKey ?? `user-menu:${commandName}`,
      targetId: parseTestUserId(targetUserId),
      targetUser: buildTargetUser(targetUserId, targetUsername),
      targetMember: Option.none(),
    });
  },

  messageMenu: (options?: TestMessageMenuInvocationOptions): MessageMenuInvocationValue => {
    const commandName = options?.commandName ?? "Inspect Message";
    const targetMessageId = options?.targetMessageId ?? DEFAULT_MESSAGE_ID;
    const targetContent = options?.targetContent ?? "Test message";

    const interaction = buildContextMenuInteraction(
      commandName,
      ApplicationCommandType.enums.Message,
      targetMessageId,
      options,
    );

    return Invocation.MessageMenuInvocation({
      ...invocationInstallMetadata(interaction),
      interaction,
      commandName,
      routeKey: options?.routeKey ?? `message-menu:${commandName}`,
      targetId: parseTestMessageId(targetMessageId),
      targetMessage: buildTargetMessage(
        targetMessageId,
        options?.channelId ?? DEFAULT_CHANNEL_ID,
        targetContent,
      ),
    });
  },
} as const;
