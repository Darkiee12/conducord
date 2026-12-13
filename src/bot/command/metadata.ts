import { Array as Arr, Match, Option, Predicate } from "effect";
import type { ApplicationIntegrationType } from "effecord/model/application";
import {
  ApplicationCommandOptionType,
  ApplicationCommandType,
  type ApplicationCommandOption,
  type InteractionContextType,
  type LocalizationMap,
} from "effecord/model/interaction";
import type { PermissionFlags } from "effecord/model/permission";
import type { CreateApplicationCommandBody } from "effecord/rest";
import {
  encodeIntegrationTypes,
  encodeInteractionContexts,
  type ConducordTypeError,
  type IntegrationTypeInput,
} from "#bot/metadata";
import type { CompiledCommandOptions } from "#bot/options";
import type { CommandTrigger, TriggerTuple } from "./triggers.ts";
import {
  DefaultMemberPermissionsPolicy,
  type CommandDefaults,
  type CommandMetadataInput,
  type CommandRegistration,
  type CommandRouteScope,
  type NormalizedCommandMetadata,
} from "./types.ts";

export type ValidRegistrationForIntegrationTypes<
  IntegrationTypes extends ReadonlyArray<IntegrationTypeInput> | undefined,
  Registration extends CommandRegistration | undefined,
> = [Registration] extends ["guild"]
  ? [IntegrationTypes] extends [ReadonlyArray<infer Item>]
    ? Extract<Item, typeof ApplicationIntegrationType.enums.UserInstall | "user"> extends never
      ? Registration
      : ConducordTypeError<"Guild registration ('guild') cannot be combined with UserInstall ('user') integrationTypes">
    : Registration
  : Registration;

const toDefaultMemberPermissionsPolicy = (
  value: PermissionFlags | null | undefined,
): DefaultMemberPermissionsPolicy => {
  if (Predicate.isUndefined(value)) {
    return DefaultMemberPermissionsPolicy.Inherit();
  }

  if (Predicate.isNull(value)) {
    return DefaultMemberPermissionsPolicy.Public();
  }

  return DefaultMemberPermissionsPolicy.Restricted({ permissions: value });
};

export const normalizeCommandMetadata = (
  metadata: CommandMetadataInput,
): NormalizedCommandMetadata => ({
  integrationTypes: Option.map(
    Option.fromUndefinedOr(metadata.integrationTypes),
    encodeIntegrationTypes,
  ),
  contexts: Option.map(Option.fromUndefinedOr(metadata.contexts), encodeInteractionContexts),
  defaultMemberPermissions: toDefaultMemberPermissionsPolicy(metadata.defaultMemberPermissions),
  nsfw: Option.fromUndefinedOr(metadata.nsfw),
  registration: Option.fromUndefinedOr(metadata.registration),
  nameLocalizations: Option.fromUndefinedOr(metadata.nameLocalizations),
  descriptionLocalizations: Option.fromUndefinedOr(metadata.descriptionLocalizations),
});

export const hasTopLevelOnlyMetadata = (metadata: NormalizedCommandMetadata): boolean =>
  Option.isSome(metadata.integrationTypes) ||
  Option.isSome(metadata.contexts) ||
  !Predicate.isTagged(metadata.defaultMemberPermissions, "Inherit") ||
  Option.isSome(metadata.nsfw) ||
  Option.isSome(metadata.registration);

export const deriveCommandRouteScope = (
  triggers: TriggerTuple,
  metadata: NormalizedCommandMetadata,
): CommandRouteScope => {
  const isSlashOnly = triggers.length === 1 && triggers[0] === "slash";

  return isSlashOnly && !hasTopLevelOnlyMetadata(metadata) ? "leaf" : "top-level";
};

export interface MutableCommandBodyCommon {
  integrationTypes?: ReadonlyArray<ApplicationIntegrationType>;
  contexts?: ReadonlyArray<InteractionContextType>;
  defaultMemberPermissions?: PermissionFlags | null;
  nsfw?: boolean;
  nameLocalizations?: LocalizationMap;
  descriptionLocalizations?: LocalizationMap;
}

const resolveDefault = <A>(
  override: Option.Option<A>,
  defaults: Option.Option<CommandDefaults>,
  pick: (d: CommandDefaults) => A | undefined,
): Option.Option<A> =>
  Option.orElse(override, () => Option.flatMap(defaults, (d) => Option.fromUndefinedOr(pick(d))));

export const applyCommandMetadata = (
  target: MutableCommandBodyCommon,
  metadata: NormalizedCommandMetadata,
  defaults: Option.Option<CommandDefaults>,
  includeDescriptionLocalizations: boolean,
): void => {
  const effectiveIntegrationTypes = resolveDefault(metadata.integrationTypes, defaults, (d) =>
    Predicate.isNotUndefined(d.integrationTypes)
      ? encodeIntegrationTypes(d.integrationTypes)
      : undefined,
  );

  if (Option.isSome(effectiveIntegrationTypes)) {
    target.integrationTypes = effectiveIntegrationTypes.value;
  }

  const effectiveContexts = resolveDefault(metadata.contexts, defaults, (d) =>
    Predicate.isNotUndefined(d.contexts) ? encodeInteractionContexts(d.contexts) : undefined,
  );

  if (Option.isSome(effectiveContexts)) {
    target.contexts = effectiveContexts.value;
  }

  Match.valueTags(metadata.defaultMemberPermissions, {
    Inherit: () => {
      if (
        Option.isSome(defaults) &&
        Predicate.isNotUndefined(defaults.value.defaultMemberPermissions)
      ) {
        target.defaultMemberPermissions = defaults.value.defaultMemberPermissions;
      }
    },
    Public: () => {
      target.defaultMemberPermissions = null;
    },
    Restricted: ({ permissions }) => {
      target.defaultMemberPermissions = permissions;
    },
  });

  const effectiveNsfw = resolveDefault(metadata.nsfw, defaults, (d) => d.nsfw);

  if (Option.isSome(effectiveNsfw)) {
    target.nsfw = effectiveNsfw.value;
  }

  if (Option.isSome(metadata.nameLocalizations)) {
    target.nameLocalizations = metadata.nameLocalizations.value;
  }

  if (includeDescriptionLocalizations && Option.isSome(metadata.descriptionLocalizations)) {
    target.descriptionLocalizations = metadata.descriptionLocalizations.value;
  }
};

const COMMAND_BODY_BUILDERS: Record<
  CommandTrigger,
  (
    name: string,
    description: string,
    compiledOptions: CompiledCommandOptions,
    metadata: NormalizedCommandMetadata,
    defaults: Option.Option<CommandDefaults>,
  ) => CreateApplicationCommandBody
> = {
  slash: (name, description, compiledOptions, metadata, defaults) => {
    const body: MutableCommandBodyCommon & {
      type: typeof ApplicationCommandType.enums.ChatInput;
      name: string;
      description: string;
      options: ReadonlyArray<ApplicationCommandOption>;
    } = {
      type: ApplicationCommandType.enums.ChatInput,
      name,
      description,
      options: compiledOptions.discordOptions,
    };

    applyCommandMetadata(body, metadata, defaults, true);

    return body;
  },
  "user-menu": (name, _description, _compiledOptions, metadata, defaults) => {
    const body: MutableCommandBodyCommon & {
      type: typeof ApplicationCommandType.enums.User;
      name: string;
    } = {
      type: ApplicationCommandType.enums.User,
      name,
    };

    applyCommandMetadata(body, metadata, defaults, false);

    return body;
  },
  "message-menu": (name, _description, _compiledOptions, metadata, defaults) => {
    const body: MutableCommandBodyCommon & {
      type: typeof ApplicationCommandType.enums.Message;
      name: string;
    } = {
      type: ApplicationCommandType.enums.Message,
      name,
    };

    applyCommandMetadata(body, metadata, defaults, false);

    return body;
  },
};

export const compileCommandBodies = (
  name: string,
  description: string,
  triggers: TriggerTuple,
  compiledOptions: CompiledCommandOptions,
  metadata: NormalizedCommandMetadata,
  defaults: Option.Option<CommandDefaults>,
): ReadonlyArray<CreateApplicationCommandBody> =>
  Arr.map(triggers, (trigger) =>
    COMMAND_BODY_BUILDERS[trigger](name, description, compiledOptions, metadata, defaults),
  );

export const compileCommandGroupBody = (
  name: string,
  description: string,
  childOptions: ReadonlyArray<ApplicationCommandOption>,
  metadata: NormalizedCommandMetadata,
  defaults: Option.Option<CommandDefaults>,
): CreateApplicationCommandBody => {
  const body: MutableCommandBodyCommon & {
    type: typeof ApplicationCommandType.enums.ChatInput;
    name: string;
    description: string;
    options: ReadonlyArray<ApplicationCommandOption>;
  } = {
    type: ApplicationCommandType.enums.ChatInput,
    name,
    description,
    options: childOptions,
  };

  applyCommandMetadata(body, metadata, defaults, true);

  return body;
};

interface MutableSubcommandOption {
  type: typeof ApplicationCommandOptionType.enums.SubCommand;
  name: string;
  description: string;
  nameLocalizations?: LocalizationMap;
  descriptionLocalizations?: LocalizationMap;
  options?: ReadonlyArray<ApplicationCommandOption>;
}

interface MutableSubcommandGroupOption {
  type: typeof ApplicationCommandOptionType.enums.SubCommandGroup;
  name: string;
  description: string;
  nameLocalizations?: LocalizationMap;
  descriptionLocalizations?: LocalizationMap;
  options: ReadonlyArray<ApplicationCommandOption>;
}

export const buildSubcommandOption = (
  name: string,
  description: string,
  compiledOptions: CompiledCommandOptions,
  metadata: NormalizedCommandMetadata,
): ApplicationCommandOption => {
  const compiled = compiledOptions.discordOptions;

  const option: MutableSubcommandOption = {
    type: ApplicationCommandOptionType.enums.SubCommand,
    name,
    description,
  };

  if (compiled.length > 0) {
    option.options = compiled;
  }

  if (Option.isSome(metadata.nameLocalizations)) {
    option.nameLocalizations = metadata.nameLocalizations.value;
  }

  if (Option.isSome(metadata.descriptionLocalizations)) {
    option.descriptionLocalizations = metadata.descriptionLocalizations.value;
  }

  return option;
};

export const buildSubcommandGroupOption = (
  name: string,
  description: string,
  subcommandOptions: ReadonlyArray<ApplicationCommandOption>,
  metadata: NormalizedCommandMetadata,
): ApplicationCommandOption => {
  const option: MutableSubcommandGroupOption = {
    type: ApplicationCommandOptionType.enums.SubCommandGroup,
    name,
    description,
    options: subcommandOptions,
  };

  if (Option.isSome(metadata.nameLocalizations)) {
    option.nameLocalizations = metadata.nameLocalizations.value;
  }

  if (Option.isSome(metadata.descriptionLocalizations)) {
    option.descriptionLocalizations = metadata.descriptionLocalizations.value;
  }

  return option;
};
