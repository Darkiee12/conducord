import { Effect, Layer, Match, Option, Ref } from "effect";
import type { ChannelId } from "effecord/model/channel";
import type { GuildId } from "effecord/model/guild";
import type { UserId } from "effecord/model/user";
import { DiscordRest } from "effecord/rest";
import { Event } from "#bot/event";
import { Plugin, type PluginDefinition } from "#bot/plugin";
import { AllowedMentionsPolicy } from "#bot/responders";
import type { AnyPrefixCommand, PrefixCommandError, PrefixCommandRequirements } from "./command.ts";
import type { PrefixArgumentError, PrefixResponderError } from "./errors.ts";
import {
  runPrefixMiddlewareChain,
  type AnyPrefixMiddleware,
  type PrefixMiddlewareError,
  type PrefixMiddlewareProvides,
  type PrefixMiddlewareRequirements,
  type PrefixMiddlewareTuple,
} from "./middleware.ts";
import { matchBotMention, matchCustomPrefix, parseCommandLine } from "./parser.ts";
import { PrefixResponder, type PrefixResponderService } from "./responder.ts";
import {
  PrefixBotUserState,
  PrefixInvocation,
  type PrefixInvocationData,
  type PrefixMessage,
  type PrefixResolver,
} from "./types.ts";

export const DEFAULT_PREFIX_PLUGIN_NAME = "conducord:prefix";

export interface PrefixMentionOnlyContext {
  readonly message: PrefixMessage;
  readonly botUserId: UserId;
  readonly guildId: Option.Option<GuildId>;
  readonly channelId: ChannelId;
  readonly authorId: UserId;
  readonly responder: PrefixResponderService;
}

export interface PrefixErrorContext {
  readonly message: PrefixMessage;
  readonly guildId: Option.Option<GuildId>;
  readonly channelId: ChannelId;
  readonly authorId: UserId;
  readonly invocation: Option.Option<PrefixInvocationData>;
  readonly responder: PrefixResponderService;
}

export type PrefixErrorHandler<E, ErrE = never, R = never> = (
  error: E,
  context: PrefixErrorContext,
) => Effect.Effect<void, ErrE, R>;

export interface PrefixPluginMakeOptions<
  CmdE,
  CmdR,
  Commands extends ReadonlyArray<AnyPrefixCommand<CmdE, CmdR>>,
  ResolveE,
  ResolveR,
  MentionE,
  MentionR,
  MwE,
  MwR,
  Mws extends PrefixMiddlewareTuple<MwE, MwR>,
  ErrE,
  ErrR,
> {
  readonly name?: string;
  readonly commands: Commands & ReadonlyArray<AnyPrefixCommand<CmdE, CmdR>>;
  readonly allowMention?: boolean;
  readonly resolvePrefix?: PrefixResolver<ResolveE, ResolveR>;
  readonly onMentionOnly?: (
    context: PrefixMentionOnlyContext,
  ) => Effect.Effect<void, MentionE, MentionR>;
  readonly ignoreBots?: boolean;
  readonly defaultAllowedMentions?: AllowedMentionsPolicy;
  readonly middleware?: Mws & PrefixMiddlewareTuple<MwE, MwR>;
  readonly onError?: PrefixErrorHandler<
    | PrefixCommandError<NoInfer<Commands>[number]>
    | PrefixMiddlewareError<NoInfer<Mws>[number]>
    | PrefixArgumentError
    | PrefixResponderError
    | ResolveE
    | MentionE,
    ErrE,
    ErrR
  >;
}

interface PrefixPluginImplOptions<
  CmdE,
  CmdR,
  ResolveE,
  ResolveR,
  MentionE,
  MentionR,
  MwE,
  MwR,
  ErrE,
  ErrR,
> {
  readonly name?: string;
  readonly commands: ReadonlyArray<AnyPrefixCommand<CmdE, CmdR>>;
  readonly allowMention?: boolean;
  readonly resolvePrefix?: PrefixResolver<ResolveE, ResolveR>;
  readonly onMentionOnly?: (
    context: PrefixMentionOnlyContext,
  ) => Effect.Effect<void, MentionE, MentionR>;
  readonly ignoreBots?: boolean;
  readonly defaultAllowedMentions?: AllowedMentionsPolicy;
  readonly middleware?: ReadonlyArray<AnyPrefixMiddleware<MwE, MwR>>;
  readonly onError?: PrefixErrorHandler<
    CmdE | MwE | PrefixArgumentError | PrefixResponderError | ResolveE | MentionE,
    ErrE,
    ErrR
  >;
}

const EMPTY_MIDDLEWARE: ReadonlyArray<AnyPrefixMiddleware<never, never>> = [];

const buildCommandLookup = <CmdE, CmdR>(
  commands: ReadonlyArray<AnyPrefixCommand<CmdE, CmdR>>,
): ReadonlyMap<string, AnyPrefixCommand<CmdE, CmdR>> => {
  const map = new Map<string, AnyPrefixCommand<CmdE, CmdR>>();

  for (const command of commands) {
    map.set(command.name.toLowerCase(), command);

    for (const alias of command.aliases) {
      map.set(alias.toLowerCase(), command);
    }
  }

  return map;
};

interface ResolvedPrefixMatch {
  readonly matchedPrefix: string;
  readonly isMentionPrefix: boolean;
  readonly rest: string;
}

function makePrefixPlugin<
  CmdE = never,
  CmdR = never,
  const Commands extends ReadonlyArray<AnyPrefixCommand<CmdE, CmdR>> = readonly [],
  ResolveE = never,
  ResolveR = never,
  MentionE = never,
  MentionR = never,
  MwE = never,
  MwR = never,
  const Mws extends PrefixMiddlewareTuple<MwE, MwR> = readonly [],
  ErrE = never,
  ErrR = never,
>(
  options: PrefixPluginMakeOptions<
    CmdE,
    CmdR,
    Commands,
    ResolveE,
    ResolveR,
    MentionE,
    MentionR,
    MwE,
    MwR,
    Mws,
    ErrE,
    ErrR
  >,
): PluginDefinition<
  string,
  {
    readonly routeE: never;
    readonly routeR:
      | DiscordRest
      | PrefixBotUserState
      | Exclude<PrefixCommandRequirements<Commands[number]>, PrefixMiddlewareProvides<Mws[number]>>
      | PrefixMiddlewareRequirements<Mws[number]>
      | ResolveR
      | Exclude<MentionR, PrefixResponder>
      | Exclude<ErrR, PrefixResponder | PrefixInvocation>;
    readonly routeAckR: never;
    readonly routeAutoR: never;
    readonly provides: PrefixBotUserState;
    readonly layerE: never;
    readonly layerR: never;
    readonly mwE: never;
    readonly mwR: never;
    readonly mwProvides: never;
    readonly preMwProvides: never;
    readonly autoMwProvides: never;
    readonly httpE: never;
    readonly httpR: never;
    readonly daemonE: never;
    readonly daemonR: never;
    readonly ingressR: never;
  }
>;
function makePrefixPlugin<CmdE, CmdR, ResolveE, ResolveR, MentionE, MentionR, MwE, MwR, ErrE, ErrR>(
  options: PrefixPluginImplOptions<
    CmdE,
    CmdR,
    ResolveE,
    ResolveR,
    MentionE,
    MentionR,
    MwE,
    MwR,
    ErrE,
    ErrR
  >,
): PluginDefinition<
  string,
  {
    readonly routeE: never;
    readonly routeR: DiscordRest | PrefixBotUserState | CmdR | MwR | ResolveR | MentionR | ErrR;
    readonly routeAckR: never;
    readonly routeAutoR: never;
    readonly provides: PrefixBotUserState;
    readonly layerE: never;
    readonly layerR: never;
    readonly mwE: never;
    readonly mwR: never;
    readonly mwProvides: never;
    readonly preMwProvides: never;
    readonly autoMwProvides: never;
    readonly httpE: never;
    readonly httpR: never;
    readonly daemonE: never;
    readonly daemonR: never;
    readonly ingressR: never;
  }
> {
  type AllPrefixErrors =
    | CmdE
    | MwE
    | PrefixArgumentError
    | PrefixResponderError
    | ResolveE
    | MentionE;

  const pluginName = options.name ?? DEFAULT_PREFIX_PLUGIN_NAME;
  const allowMention = options.allowMention ?? true;
  const ignoreBots = options.ignoreBots ?? true;
  const allowedMentionsPolicy = options.defaultAllowedMentions ?? AllowedMentionsPolicy.None();

  const pluginMiddlewares: ReadonlyArray<AnyPrefixMiddleware<MwE, MwR>> =
    options.middleware ?? EMPTY_MIDDLEWARE;

  const commandLookup = buildCommandLookup(options.commands);

  const botUserLayer: Layer.Layer<PrefixBotUserState> = Layer.effect(
    PrefixBotUserState,
    Effect.map(Ref.make<Option.Option<UserId>>(Option.none()), (botUserId) => ({
      botUserId,
    })),
  );

  const readyRoute = Event.make({
    event: "Ready",
    handler: (event) =>
      Effect.flatMap(PrefixBotUserState, (state) =>
        Ref.set(state.botUserId, Option.some(event.data.user.id)),
      ),
  });

  const handleFailure = (
    error: AllPrefixErrors,
    errorContext: PrefixErrorContext,
  ): Effect.Effect<void, never, ErrR> => {
    const onError = options.onError;

    if (onError === undefined) {
      return Effect.logError("Prefix command execution failed", {
        channelId: errorContext.channelId,
        authorId: errorContext.authorId,
        commandName: Option.match(errorContext.invocation, {
          onNone: () => undefined,
          onSome: (inv) => inv.commandName,
        }),
        error,
      });
    }

    const baseEffect = onError(error, errorContext).pipe(
      Effect.provideService(PrefixResponder, errorContext.responder),
    );

    const withInvocation = Option.match(errorContext.invocation, {
      onNone: () => baseEffect,
      onSome: (inv) => Effect.provideService(baseEffect, PrefixInvocation, inv),
    });

    return withInvocation.pipe(
      Effect.catchCause((cause) => Effect.logError("Prefix onError handler failed", cause)),
    );
  };

  const messageCreateRoute = Event.make({
    event: "MessageCreate",
    handler: (event) =>
      Effect.gen(function* () {
        const message = event.data;

        if (ignoreBots && message.author.bot === true) {
          return;
        }

        if (message.webhookId !== undefined) {
          return;
        }

        if (message.content.trim().length === 0) {
          return;
        }

        const guildId = Option.fromUndefinedOr(message.guildId);
        const channelId = message.channelId;
        const authorId = message.author.id;
        const state = yield* PrefixBotUserState;
        const botUserId = yield* Ref.get(state.botUserId);
        const rest = yield* DiscordRest;
        const responder = PrefixResponder.make(message, rest, allowedMentionsPolicy);

        const baseErrorContext: PrefixErrorContext = {
          message,
          guildId,
          channelId,
          authorId,
          invocation: Option.none(),
          responder,
        };

        let resolvedMatch: Option.Option<ResolvedPrefixMatch> = Option.none();

        if (allowMention && Option.isSome(botUserId)) {
          const mentionMatch = matchBotMention(message.content, botUserId.value);

          if (Option.isSome(mentionMatch)) {
            const handledMentionOnly = yield* Match.valueTags(mentionMatch.value, {
              MentionOnly: () => {
                const onMentionOnly = options.onMentionOnly;

                if (onMentionOnly === undefined) {
                  return Effect.succeed(true);
                }

                return onMentionOnly({
                  message,
                  botUserId: botUserId.value,
                  guildId,
                  channelId,
                  authorId,
                  responder,
                }).pipe(
                  Effect.provideService(PrefixResponder, responder),
                  Effect.catch((error) => handleFailure(error, baseErrorContext)),
                  Effect.as(true),
                );
              },
              MentionCommand: ({ matchedPrefix, rest: remaining }) => {
                resolvedMatch = Option.some({
                  matchedPrefix,
                  isMentionPrefix: true,
                  rest: remaining,
                });

                return Effect.succeed(false);
              },
            });

            if (handledMentionOnly) {
              return;
            }
          }
        }

        if (Option.isNone(resolvedMatch) && options.resolvePrefix !== undefined) {
          const resolveResult = yield* options.resolvePrefix(guildId).pipe(
            Effect.asSome,
            Effect.catch((error) =>
              handleFailure(error, baseErrorContext).pipe(Effect.as(Option.none())),
            ),
          );

          if (Option.isNone(resolveResult)) {
            return;
          }

          resolvedMatch = Option.map(
            matchCustomPrefix(message.content, resolveResult.value),
            (custom) => ({
              matchedPrefix: custom.matchedPrefix,
              isMentionPrefix: false,
              rest: custom.rest,
            }),
          );
        }

        if (Option.isNone(resolvedMatch)) {
          return;
        }

        const parsedLine = parseCommandLine(resolvedMatch.value.rest);

        if (Option.isNone(parsedLine)) {
          return;
        }

        const command = commandLookup.get(parsedLine.value.commandName.toLowerCase());

        if (command === undefined) {
          return;
        }

        const invocation: PrefixInvocationData = {
          commandName: command.name,
          matchedPrefix: resolvedMatch.value.matchedPrefix,
          isMentionPrefix: resolvedMatch.value.isMentionPrefix,
          message,
          guildId,
          channelId,
          authorId,
          rawArgs: parsedLine.value.rawArgs,
        };

        const commandErrorContext: PrefixErrorContext = {
          message,
          guildId,
          channelId,
          authorId,
          invocation: Option.some(invocation),
          responder,
        };

        const terminal = command.execute(
          invocation,
          responder,
          parsedLine.value.argsSlice,
          parsedLine.value.tokens,
        );

        yield* runPrefixMiddlewareChain(pluginMiddlewares, invocation, terminal).pipe(
          Effect.provideService(PrefixInvocation, invocation),
          Effect.provideService(PrefixResponder, responder),
          Effect.withSpan("conducord.prefix", {
            attributes: {
              "conducord.prefix.command": command.name,
              "conducord.prefix.matched": invocation.matchedPrefix,
              "conducord.prefix.is_mention": invocation.isMentionPrefix,
            },
          }),
          Effect.catch((error) => handleFailure(error, commandErrorContext)),
        );
      }),
  });

  return Plugin.make({
    name: pluginName,
    layer: botUserLayer,
    routes: [readyRoute, messageCreateRoute],
  });
}

export const PrefixPlugin = {
  make: makePrefixPlugin,
} as const;
