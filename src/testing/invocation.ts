import { Array as Arr, HashMap, Option, Predicate, Record as EffectRecord, Schema } from "effect";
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
  ContextMenuTarget,
  ModalFieldsInputSchema,
  TestFixtures,
  TestInvocationBaseSchema,
} from "#testing/fixtures";

export type ComponentInvocationValue = Extract<
  Invocation,
  { readonly _tag: "ComponentInvocation" }
>;

export type ModalInvocationValue = Extract<Invocation, { readonly _tag: "ModalInvocation" }>;

export type SlashOptionInput =
  | SlashOptionMap
  | ReadonlyMap<string, SlashOptionValue>
  | EffectRecord.ReadonlyRecord<string, SlashOptionValue>;

const SlashOptionInputSchema = Schema.declare<SlashOptionInput>(
  (input): input is SlashOptionInput =>
    HashMap.isHashMap(input) || input instanceof Map || Predicate.isObject(input),
);

export const TestSlashInvocationSchema = Schema.Struct({
  ...TestInvocationBaseSchema.fields,
  commandName: Schema.OptionFromOptional(Schema.String),
  subcommandGroup: Schema.OptionFromOptional(Schema.String),
  subcommand: Schema.OptionFromOptional(Schema.String),
  routeKey: Schema.OptionFromOptional(Schema.String),
  options: Schema.OptionFromOptional(SlashOptionInputSchema),
});

export type TestSlashInvocationOptions = typeof TestSlashInvocationSchema.Encoded;

export const TestAutocompleteInvocationSchema = Schema.Struct({
  ...TestSlashInvocationSchema.fields,
  focusedOptionName: Schema.OptionFromOptional(Schema.String),
  focusedOptionValue: Schema.OptionFromOptional(Schema.Union([Schema.String, Schema.Finite])),
});

export type TestAutocompleteInvocationOptions = typeof TestAutocompleteInvocationSchema.Encoded;

export const TestComponentInvocationSchema = Schema.Struct({
  ...TestInvocationBaseSchema.fields,
  customId: Schema.OptionFromOptional(Schema.String),
  routeKey: Schema.OptionFromOptional(Schema.String),
  rawParams: Schema.OptionFromOptional(Schema.Array(Schema.String)),
  componentType: Schema.OptionFromOptional(Schema.Finite),
  values: Schema.OptionFromOptional(Schema.Array(Schema.String)),
});

export type TestComponentInvocationOptions = typeof TestComponentInvocationSchema.Encoded;

export const TestModalInvocationSchema = Schema.Struct({
  ...TestInvocationBaseSchema.fields,
  customId: Schema.OptionFromOptional(Schema.String),
  routeKey: Schema.OptionFromOptional(Schema.String),
  rawParams: Schema.OptionFromOptional(Schema.Array(Schema.String)),
  fields: Schema.OptionFromOptional(ModalFieldsInputSchema),
});

export type TestModalInvocationOptions = typeof TestModalInvocationSchema.Encoded;

export const TestUserMenuInvocationSchema = Schema.Struct({
  ...TestInvocationBaseSchema.fields,
  commandName: Schema.OptionFromOptional(Schema.String),
  routeKey: Schema.OptionFromOptional(Schema.String),
  targetUserId: Schema.OptionFromOptional(Schema.String),
  targetUsername: Schema.OptionFromOptional(Schema.String),
});

export type TestUserMenuInvocationOptions = typeof TestUserMenuInvocationSchema.Encoded;

export const TestMessageMenuInvocationSchema = Schema.Struct({
  ...TestInvocationBaseSchema.fields,
  commandName: Schema.OptionFromOptional(Schema.String),
  routeKey: Schema.OptionFromOptional(Schema.String),
  targetMessageId: Schema.OptionFromOptional(Schema.String),
  targetContent: Schema.OptionFromOptional(Schema.String),
});

export type TestMessageMenuInvocationOptions = typeof TestMessageMenuInvocationSchema.Encoded;

const decodeSlashOptions = Schema.decodeSync(TestSlashInvocationSchema);
const decodeAutocompleteOptions = Schema.decodeSync(TestAutocompleteInvocationSchema);
const decodeComponentOptions = Schema.decodeSync(TestComponentInvocationSchema);
const decodeModalOptions = Schema.decodeSync(TestModalInvocationSchema);
const decodeUserMenuOptions = Schema.decodeSync(TestUserMenuInvocationSchema);
const decodeMessageMenuOptions = Schema.decodeSync(TestMessageMenuInvocationSchema);

const isReadonlyMap = <V>(
  input: ReadonlyMap<string, V> | EffectRecord.ReadonlyRecord<string, V>,
): input is ReadonlyMap<string, V> => input instanceof Map;

const toSlashOptionMap = (options: Option.Option<SlashOptionInput>): SlashOptionMap =>
  Option.match(options, {
    onNone: () => HashMap.empty(),
    onSome: (input) => {
      if (HashMap.isHashMap(input)) {
        return input;
      }

      if (isReadonlyMap(input)) {
        return HashMap.fromIterable(input.entries());
      }

      return HashMap.fromIterable(EffectRecord.toEntries(input));
    },
  });

const defaultSlashRouteKey = (
  commandName: string,
  subcommandGroup: Option.Option<string>,
  subcommand: Option.Option<string>,
): string => {
  const parts = Arr.getSomes([Option.some(commandName), subcommandGroup, subcommand]);

  return `slash:${parts.join(" ")}`;
};

export const TestInvocation = {
  toSlashOptionMap,
  defaultSlashRouteKey,

  slash: (options?: TestSlashInvocationOptions): SlashInvocationValue => {
    const normalized = decodeSlashOptions(
      Option.getOrElse(Option.fromUndefinedOr(options), () => ({})),
    );

    const commandName = Option.getOrElse(normalized.commandName, () => "test");
    const interaction = TestFixtures.buildSlashInteraction(commandName, normalized);

    return Invocation.SlashInvocation({
      ...invocationInstallMetadata(interaction),
      interaction,
      commandName,
      subcommandGroup: normalized.subcommandGroup,
      subcommand: normalized.subcommand,
      routeKey: Option.getOrElse(normalized.routeKey, () =>
        defaultSlashRouteKey(commandName, normalized.subcommandGroup, normalized.subcommand),
      ),
      options: toSlashOptionMap(normalized.options),
    });
  },

  autocomplete: (options?: TestAutocompleteInvocationOptions): AutocompleteInvocationValue => {
    const normalized = decodeAutocompleteOptions(
      Option.getOrElse(Option.fromUndefinedOr(options), () => ({})),
    );

    const commandName = Option.getOrElse(normalized.commandName, () => "test");
    const interaction = TestFixtures.buildAutocompleteInteraction(commandName, normalized);

    return Invocation.AutocompleteInvocation({
      ...invocationInstallMetadata(interaction),
      interaction,
      commandName,
      subcommandGroup: normalized.subcommandGroup,
      subcommand: normalized.subcommand,
      routeKey: Option.getOrElse(normalized.routeKey, () =>
        defaultSlashRouteKey(commandName, normalized.subcommandGroup, normalized.subcommand),
      ),
      focusedOptionName: Option.getOrElse(normalized.focusedOptionName, () => "query"),
      focusedOptionValue: Option.getOrElse(normalized.focusedOptionValue, () => ""),
      options: toSlashOptionMap(normalized.options),
    });
  },

  component: (options?: TestComponentInvocationOptions): ComponentInvocationValue => {
    const normalized = decodeComponentOptions(
      Option.getOrElse(Option.fromUndefinedOr(options), () => ({})),
    );

    const customId = Option.getOrElse(normalized.customId, () => "c1:test");
    const componentType = Option.getOrElse(normalized.componentType, () => 2);

    const interaction = TestFixtures.buildComponentInteraction(
      customId,
      componentType,
      normalized.values,
      normalized,
    );

    return Invocation.ComponentInvocation({
      ...invocationInstallMetadata(interaction),
      interaction,
      routeKey: Option.getOrElse(normalized.routeKey, () => `component:${customId}`),
      customId,
      rawParams: Option.getOrElse(normalized.rawParams, (): ReadonlyArray<string> => []),
    });
  },

  menuItem: (
    options?: Omit<TestComponentInvocationOptions, "componentType">,
  ): ComponentInvocationValue =>
    TestInvocation.component({
      ...options,
      componentType: 26,
    }),

  modal: (options?: TestModalInvocationOptions): ModalInvocationValue => {
    const normalized = decodeModalOptions(
      Option.getOrElse(Option.fromUndefinedOr(options), () => ({})),
    );

    const customId = Option.getOrElse(normalized.customId, () => "c1:modal");
    const interaction = TestFixtures.buildModalInteraction(customId, normalized.fields, normalized);

    return Invocation.ModalInvocation({
      ...invocationInstallMetadata(interaction),
      interaction,
      routeKey: Option.getOrElse(normalized.routeKey, () => `modal:${customId}`),
      customId,
      rawParams: Option.getOrElse(normalized.rawParams, (): ReadonlyArray<string> => []),
    });
  },

  userMenu: (options?: TestUserMenuInvocationOptions): UserMenuInvocationValue => {
    const normalized = decodeUserMenuOptions(
      Option.getOrElse(Option.fromUndefinedOr(options), () => ({})),
    );

    const commandName = Option.getOrElse(normalized.commandName, () => "Inspect User");

    const targetUserId = Option.getOrElse(
      normalized.targetUserId,
      () => TestFixtures.defaults.targetUserId,
    );

    const targetUsername = Option.getOrElse(normalized.targetUsername, () => "targetuser");

    const interaction = TestFixtures.buildContextMenuInteraction(
      commandName,
      ContextMenuTarget.User({ targetId: targetUserId }),
      normalized,
    );

    return Invocation.UserMenuInvocation({
      ...invocationInstallMetadata(interaction),
      interaction,
      commandName,
      routeKey: Option.getOrElse(normalized.routeKey, () => `user-menu:${commandName}`),
      targetId: TestFixtures.parseUserId(targetUserId),
      targetUser: TestFixtures.buildTargetUser(targetUserId, targetUsername),
      targetMember: Option.none(),
    });
  },

  messageMenu: (options?: TestMessageMenuInvocationOptions): MessageMenuInvocationValue => {
    const normalized = decodeMessageMenuOptions(
      Option.getOrElse(Option.fromUndefinedOr(options), () => ({})),
    );

    const commandName = Option.getOrElse(normalized.commandName, () => "Inspect Message");

    const targetMessageId = Option.getOrElse(
      normalized.targetMessageId,
      () => TestFixtures.defaults.messageId,
    );

    const targetContent = Option.getOrElse(normalized.targetContent, () => "Test message");
    const channelId = Option.getOrElse(normalized.channelId, () => TestFixtures.defaults.channelId);

    const interaction = TestFixtures.buildContextMenuInteraction(
      commandName,
      ContextMenuTarget.Message({ targetId: targetMessageId }),
      normalized,
    );

    return Invocation.MessageMenuInvocation({
      ...invocationInstallMetadata(interaction),
      interaction,
      commandName,
      routeKey: Option.getOrElse(normalized.routeKey, () => `message-menu:${commandName}`),
      targetId: TestFixtures.parseMessageId(targetMessageId),
      targetMessage: TestFixtures.buildTargetMessage(targetMessageId, channelId, targetContent),
    });
  },
} as const;
