import {
  type Cause,
  Data,
  HashMap,
  Option,
  Predicate,
  Record as EffectRecord,
  Schema,
} from "effect";
import {
  ERROR_FORMATTER_FALLBACK,
  type ErrorFormatterContext,
  type LifecycleError,
} from "#bot/error-formatter";
import type { Invocation } from "#bot/invocation";
import {
  ApplicationCommandAutocompleteInteraction,
  ApplicationCommandInteraction,
  ApplicationCommandType,
  type Interaction,
  InteractionContextType,
  InteractionType,
  MessageComponentInteraction,
  ModalSubmitInteraction,
} from "effecord/model/interaction";
import { Message, MessageId } from "effecord/model/message";
import { Permission, PermissionFlag } from "effecord/model/permission";
import { User, UserId } from "effecord/model/user";

const decodeSlashOrMenuInteraction = Schema.decodeSync(ApplicationCommandInteraction);
const decodeAutocompleteInteraction = Schema.decodeSync(ApplicationCommandAutocompleteInteraction);
const decodeComponentInteraction = Schema.decodeSync(MessageComponentInteraction);
const decodeModalInteraction = Schema.decodeSync(ModalSubmitInteraction);
const decodeMessage = Schema.decodeSync(Message);
const decodeUser = Schema.decodeSync(User);
const decodeUserId = Schema.decodeSync(UserId);
const decodeMessageId = Schema.decodeSync(MessageId);

const VALID_PERMISSION_FLAGS: ReadonlySet<string> = new Set(HashMap.keys(PermissionFlag));

const PermissionFlagSchema = Schema.declare<PermissionFlag>(
  (input): input is PermissionFlag =>
    Predicate.isString(input) && VALID_PERMISSION_FLAGS.has(input),
);

export type PermissionsInput = ReadonlyArray<PermissionFlag> | string;

export const PermissionsInputSchema = Schema.Union([
  Schema.Array(PermissionFlagSchema),
  Schema.String,
]);

export type ModalFieldsInput =
  | HashMap.HashMap<string, string>
  | ReadonlyMap<string, string>
  | EffectRecord.ReadonlyRecord<string, string>;

export const ModalFieldsInputSchema = Schema.declare<ModalFieldsInput>(
  (input): input is ModalFieldsInput =>
    HashMap.isHashMap(input) || input instanceof Map || Predicate.isObject(input),
);

export const TestInvocationBaseSchema = Schema.Struct({
  interactionId: Schema.OptionFromOptional(Schema.String),
  applicationId: Schema.OptionFromOptional(Schema.String),
  token: Schema.OptionFromOptional(Schema.String),
  guildId: Schema.OptionFromOptional(Schema.String),
  inDm: Schema.OptionFromOptional(Schema.Boolean),
  channelId: Schema.OptionFromOptional(Schema.String),
  userId: Schema.OptionFromOptional(Schema.String),
  username: Schema.OptionFromOptional(Schema.String),
  globalName: Schema.OptionFromOptionalNullOr(Schema.String),
  roles: Schema.OptionFromOptional(Schema.Array(Schema.String)),
  permissions: Schema.OptionFromOptional(PermissionsInputSchema),
  locale: Schema.OptionFromOptional(Schema.String),
  guildLocale: Schema.OptionFromOptional(Schema.String),
});

export type TestInvocationBaseOptions = typeof TestInvocationBaseSchema.Encoded;

export type NormalizedTestInvocationBase = typeof TestInvocationBaseSchema.Type;

export type ContextMenuTarget = Data.TaggedEnum<{
  readonly User: { readonly targetId: string };
  readonly Message: { readonly targetId: string };
}>;

export const ContextMenuTarget = Data.taggedEnum<ContextMenuTarget>();

const defaults = {
  interactionId: "100000000000000001",
  applicationId: "200000000000000001",
  guildId: "300000000000000001",
  channelId: "400000000000000001",
  userId: "500000000000000001",
  commandId: "600000000000000001",
  messageId: "700000000000000001",
  targetUserId: "800000000000000001",
} as const;

const decodeBaseSchema = Schema.decodeSync(TestInvocationBaseSchema);

const isReadonlyMap = <V>(
  input: ReadonlyMap<string, V> | EffectRecord.ReadonlyRecord<string, V>,
): input is ReadonlyMap<string, V> => input instanceof Map;

const toModalFieldEntries = (
  fields: Option.Option<ModalFieldsInput>,
): ReadonlyArray<readonly [string, string]> =>
  Option.match(fields, {
    onNone: () => [],
    onSome: (input) => {
      if (HashMap.isHashMap(input)) {
        return Array.from(HashMap.entries(input));
      }

      if (isReadonlyMap(input)) {
        return Array.from(input.entries());
      }

      return EffectRecord.toEntries(input);
    },
  });

const encodePermissionString = (permissions: Option.Option<PermissionsInput>): string =>
  Option.match(permissions, {
    onNone: () => "0",
    onSome: (perms) =>
      Predicate.isString(perms)
        ? perms
        : perms.length === 0
          ? "0"
          : Permission.of(...perms).bits.toString(),
  });

const makeWireUser = (base: NormalizedTestInvocationBase) => ({
  id: Option.getOrElse(base.userId, () => defaults.userId),
  username: Option.getOrElse(base.username, () => "testuser"),
  discriminator: "0",
  global_name: Option.getOrNull(base.globalName),
  avatar: null,
});

const makeWireMember = (base: NormalizedTestInvocationBase) => ({
  user: makeWireUser(base),
  roles: [...Option.getOrElse(base.roles, (): ReadonlyArray<string> => [])],
  joined_at: "2026-01-01T00:00:00.000Z",
  deaf: false,
  mute: false,
  flags: 0,
  permissions: encodePermissionString(base.permissions),
});

const makeWireMessage = (id: string, channelId: string, content: string) => ({
  id,
  channel_id: channelId,
  author: {
    id: defaults.targetUserId,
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

const resolveBaseFields = (base: NormalizedTestInvocationBase) => {
  const id = Option.getOrElse(base.interactionId, () => defaults.interactionId);
  const application_id = Option.getOrElse(base.applicationId, () => defaults.applicationId);
  const token = Option.getOrElse(base.token, () => "test-interaction-token");
  const channel_id = Option.getOrElse(base.channelId, () => defaults.channelId);
  const locale = Option.getOrElse(base.locale, () => "en-US");
  const guild_locale = Option.getOrElse(base.guildLocale, () => "en-US");
  const guild_id = Option.getOrElse(base.guildId, () => defaults.guildId);

  if (Option.getOrElse(base.inDm, () => false)) {
    return {
      id,
      application_id,
      token,
      version: 1 as const,
      channel_id,
      user: makeWireUser(base),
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
    member: makeWireMember(base),
    locale,
    guild_locale,
    context: InteractionContextType.enums.Guild,
  };
};

export const TestFixtures = {
  defaults,

  decodeBase: (options?: TestInvocationBaseOptions): NormalizedTestInvocationBase =>
    decodeBaseSchema(Option.getOrElse(Option.fromUndefinedOr(options), () => ({}))),

  encodePermissionString,

  buildSlashInteraction: (
    commandName: string,
    base: NormalizedTestInvocationBase,
  ): ApplicationCommandInteraction =>
    decodeSlashOrMenuInteraction({
      ...resolveBaseFields(base),
      type: InteractionType.enums.ApplicationCommand,
      data: {
        id: defaults.commandId,
        name: commandName,
        type: ApplicationCommandType.enums.ChatInput,
      },
    }),

  buildContextMenuInteraction: (
    commandName: string,
    target: ContextMenuTarget,
    base: NormalizedTestInvocationBase,
  ): ApplicationCommandInteraction => {
    const resolvedBase = resolveBaseFields(base);

    return decodeSlashOrMenuInteraction({
      ...resolvedBase,
      type: InteractionType.enums.ApplicationCommand,
      data: ContextMenuTarget.$match(target, {
        User: ({ targetId }) => ({
          id: defaults.commandId,
          name: commandName,
          type: ApplicationCommandType.enums.User,
          target_id: targetId,
          resolved: {
            users: {
              [targetId]: {
                id: targetId,
                username: "target",
                discriminator: "0",
                global_name: null,
                avatar: null,
              },
            },
          },
        }),
        Message: ({ targetId }) => ({
          id: defaults.commandId,
          name: commandName,
          type: ApplicationCommandType.enums.Message,
          target_id: targetId,
          resolved: {
            messages: {
              [targetId]: {
                id: targetId,
                channel_id: resolvedBase.channel_id,
                author: {
                  id: resolvedBase.member?.user.id ?? resolvedBase.user?.id ?? defaults.userId,
                  username: "author",
                  discriminator: "0",
                  global_name: null,
                  avatar: null,
                },
                content: "",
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
              },
            },
          },
        }),
      }),
    });
  },

  buildAutocompleteInteraction: (
    commandName: string,
    base: NormalizedTestInvocationBase,
  ): ApplicationCommandAutocompleteInteraction =>
    decodeAutocompleteInteraction({
      ...resolveBaseFields(base),
      type: InteractionType.enums.ApplicationCommandAutocomplete,
      data: {
        id: defaults.commandId,
        name: commandName,
        type: ApplicationCommandType.enums.ChatInput,
      },
    }),

  buildComponentInteraction: (
    customId: string,
    componentType: number,
    values: Option.Option<ReadonlyArray<string>>,
    base: NormalizedTestInvocationBase,
  ): MessageComponentInteraction => {
    const resolved = resolveBaseFields(base);
    const message = makeWireMessage(defaults.messageId, resolved.channel_id, "");

    const data = Option.match(values, {
      onNone: () => ({ custom_id: customId, component_type: componentType }),
      onSome: (selected) => ({
        custom_id: customId,
        component_type: componentType,
        values: [...selected],
      }),
    });

    return decodeComponentInteraction({
      ...resolved,
      type: InteractionType.enums.MessageComponent,
      message,
      data,
    });
  },

  buildModalInteraction: (
    customId: string,
    fields: Option.Option<ModalFieldsInput>,
    base: NormalizedTestInvocationBase,
  ): ModalSubmitInteraction => {
    const components = toModalFieldEntries(fields).map(([fieldId, value]) => ({
      type: 1,
      components: [{ type: 4, custom_id: fieldId, value }],
    }));

    return decodeModalInteraction({
      ...resolveBaseFields(base),
      type: InteractionType.enums.ModalSubmit,
      data: { custom_id: customId, components },
    });
  },

  buildTargetUser: (id: string, username: string): User =>
    decodeUser({
      id,
      username,
      discriminator: "0",
      global_name: null,
      avatar: null,
    }),

  buildTargetMessage: (id: string, channelId: string, content: string): Message =>
    decodeMessage(makeWireMessage(id, channelId, content)),

  parseUserId: (id: string): UserId => decodeUserId(id),

  parseMessageId: (id: string): MessageId => decodeMessageId(id),
} as const;

export interface TestErrorFormatterContextOptions<E = never> {
  readonly cause: Cause.Cause<E | LifecycleError>;
  readonly traceId?: string | undefined;
  readonly interaction?: Interaction | undefined;
  readonly routeKey?: string | undefined;
  readonly invocation?: Invocation | undefined;
  readonly locale?: string | undefined;
  readonly guildLocale?: string | undefined;
}

export const makeTestErrorFormatterContext = <E = never>(
  options: TestErrorFormatterContextOptions<E>,
): ErrorFormatterContext<E> => ({
  cause: options.cause,
  traceId: Option.fromUndefinedOr(options.traceId),
  interaction:
    options.interaction ?? TestFixtures.buildSlashInteraction("test", TestFixtures.decodeBase()),
  routeKey: Option.fromUndefinedOr(options.routeKey),
  invocation: Option.fromUndefinedOr(options.invocation),
  locale: Option.fromUndefinedOr(options.locale),
  guildLocale: Option.fromUndefinedOr(options.guildLocale),
  fallback: () => ERROR_FORMATTER_FALLBACK,
});
