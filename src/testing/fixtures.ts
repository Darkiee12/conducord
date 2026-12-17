import { Predicate, Schema } from "effect";
import {
  ApplicationCommandAutocompleteInteraction,
  ApplicationCommandInteraction,
  ApplicationCommandType,
  InteractionContextType,
  InteractionType,
  MessageComponentInteraction,
  ModalSubmitInteraction,
} from "effecord/model/interaction";
import { Message, MessageId } from "effecord/model/message";
import { Permission, type PermissionFlag } from "effecord/model/permission";
import { User, UserId } from "effecord/model/user";

const decodeSlashOrMenuInteraction = Schema.decodeSync(ApplicationCommandInteraction);
const decodeAutocompleteInteraction = Schema.decodeSync(ApplicationCommandAutocompleteInteraction);
const decodeComponentInteraction = Schema.decodeSync(MessageComponentInteraction);
const decodeModalInteraction = Schema.decodeSync(ModalSubmitInteraction);
const decodeMessage = Schema.decodeSync(Message);
const decodeUser = Schema.decodeSync(User);
const decodeUserId = Schema.decodeSync(UserId);
const decodeMessageId = Schema.decodeSync(MessageId);

export const DEFAULT_INTERACTION_ID = "100000000000000001";
export const DEFAULT_APPLICATION_ID = "200000000000000001";
export const DEFAULT_GUILD_ID = "300000000000000001";
export const DEFAULT_CHANNEL_ID = "400000000000000001";
export const DEFAULT_USER_ID = "500000000000000001";
export const DEFAULT_COMMAND_ID = "600000000000000001";
export const DEFAULT_MESSAGE_ID = "700000000000000001";
export const DEFAULT_TARGET_USER_ID = "800000000000000001";

export interface TestInvocationBaseOptions {
  readonly interactionId?: string;
  readonly applicationId?: string;
  readonly token?: string;
  readonly guildId?: string;
  readonly inDm?: boolean;
  readonly channelId?: string;
  readonly userId?: string;
  readonly username?: string;
  readonly globalName?: string | null;
  readonly roles?: ReadonlyArray<string>;
  readonly permissions?: ReadonlyArray<PermissionFlag> | string;
  readonly locale?: string;
  readonly guildLocale?: string;
}

export const encodePermissionString = (
  permissions?: ReadonlyArray<PermissionFlag> | string,
): string => {
  if (permissions === undefined) {
    return "0";
  }

  if (Predicate.isString(permissions)) {
    return permissions;
  }

  if (permissions.length === 0) {
    return "0";
  }

  return Permission.of(...permissions).bits.toString();
};

const makeWireUser = (options?: TestInvocationBaseOptions) => ({
  id: options?.userId ?? DEFAULT_USER_ID,
  username: options?.username ?? "testuser",
  discriminator: "0",
  global_name: options?.globalName ?? null,
  avatar: null,
});

const makeWireMember = (options?: TestInvocationBaseOptions) => ({
  user: makeWireUser(options),
  roles: [...(options?.roles ?? [])],
  joined_at: "2026-01-01T00:00:00.000Z",
  deaf: false,
  mute: false,
  flags: 0,
  permissions: encodePermissionString(options?.permissions),
});

const makeWireMessage = (id: string, channelId: string, content: string) => ({
  id,
  channel_id: channelId,
  author: {
    id: DEFAULT_TARGET_USER_ID,
    username: "targetuser",
    discriminator: "0",
    global_name: null,
    avatar: null,
  },
  content,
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

const resolveBaseFields = (options?: TestInvocationBaseOptions) => {
  const id = options?.interactionId ?? DEFAULT_INTERACTION_ID;
  const application_id = options?.applicationId ?? DEFAULT_APPLICATION_ID;
  const token = options?.token ?? "test-interaction-token";
  const channel_id = options?.channelId ?? DEFAULT_CHANNEL_ID;
  const locale = options?.locale ?? "en-US";
  const guild_locale = options?.guildLocale ?? "en-US";
  const guild_id = options?.guildId ?? DEFAULT_GUILD_ID;

  if (options?.inDm === true) {
    return {
      id,
      application_id,
      token,
      version: 1 as const,
      channel_id,
      user: makeWireUser(options),
      locale,
      context: InteractionContextType.enums.BotDm,
    };
  }

  return {
    id,
    application_id,
    token,
    version: 1 as const,
    guild_id,
    channel_id,
    member: makeWireMember(options),
    locale,
    guild_locale,
    context: InteractionContextType.enums.Guild,
  };
};

export const buildSlashInteraction = (
  commandName: string,
  options?: TestInvocationBaseOptions,
): ApplicationCommandInteraction =>
  decodeSlashOrMenuInteraction({
    ...resolveBaseFields(options),
    type: InteractionType.enums.ApplicationCommand,
    data: {
      id: DEFAULT_COMMAND_ID,
      name: commandName,
      type: ApplicationCommandType.enums.ChatInput,
    },
  });

export const buildContextMenuInteraction = (
  commandName: string,
  commandType:
    | typeof ApplicationCommandType.enums.User
    | typeof ApplicationCommandType.enums.Message,
  targetId: string,
  options?: TestInvocationBaseOptions,
): ApplicationCommandInteraction =>
  decodeSlashOrMenuInteraction({
    ...resolveBaseFields(options),
    type: InteractionType.enums.ApplicationCommand,
    data: {
      id: DEFAULT_COMMAND_ID,
      name: commandName,
      type: commandType,
      target_id: targetId,
    },
  });

export const buildAutocompleteInteraction = (
  commandName: string,
  options?: TestInvocationBaseOptions,
): ApplicationCommandAutocompleteInteraction =>
  decodeAutocompleteInteraction({
    ...resolveBaseFields(options),
    type: InteractionType.enums.ApplicationCommandAutocomplete,
    data: {
      id: DEFAULT_COMMAND_ID,
      name: commandName,
      type: ApplicationCommandType.enums.ChatInput,
    },
  });

export const buildComponentInteraction = (
  customId: string,
  componentType: number,
  values?: ReadonlyArray<string>,
  options?: TestInvocationBaseOptions,
): MessageComponentInteraction => {
  const base = resolveBaseFields(options);
  const message = makeWireMessage(DEFAULT_MESSAGE_ID, base.channel_id, "");

  const data =
    values !== undefined
      ? { custom_id: customId, component_type: componentType, values: [...values] }
      : { custom_id: customId, component_type: componentType };

  return decodeComponentInteraction({
    ...base,
    type: InteractionType.enums.MessageComponent,
    message,
    data,
  });
};

export const buildModalInteraction = (
  customId: string,
  fields?: Readonly<Record<string, string>>,
  options?: TestInvocationBaseOptions,
): ModalSubmitInteraction => {
  const components = Object.entries(fields ?? {}).map(([fieldId, value]) => ({
    type: 1,
    components: [{ type: 4, custom_id: fieldId, value }],
  }));

  return decodeModalInteraction({
    ...resolveBaseFields(options),
    type: InteractionType.enums.ModalSubmit,
    data: { custom_id: customId, components },
  });
};

export const buildTargetUser = (id: string, username: string): User =>
  decodeUser({
    id,
    username,
    discriminator: "0",
    global_name: null,
    avatar: null,
  });

export const buildTargetMessage = (id: string, channelId: string, content: string): Message =>
  decodeMessage(makeWireMessage(id, channelId, content));

export const parseTestUserId = (id: string): UserId => decodeUserId(id);

export const parseTestMessageId = (id: string): MessageId => decodeMessageId(id);
