import { Effect, Option } from "effect";
import type { UserId } from "effecord/model/user";
import type { GuardDenyOptions } from "#bot/guards";
import { GuardError, type GuardErrorCode } from "#errors";
import { PrefixMiddleware, type PrefixMiddlewareDefinition } from "./middleware.js";

const makeGuardError = (
  code: GuardErrorCode,
  message: string,
  options?: GuardDenyOptions,
): GuardError =>
  new GuardError({
    code,
    message,
    retryAfterMs: Option.fromUndefinedOr(options?.retryAfterMs),
  });

export const PrefixGuards = {
  deny: (
    code: GuardErrorCode,
    message: string,
    options?: GuardDenyOptions,
  ): Effect.Effect<never, GuardError> => Effect.fail(makeGuardError(code, message, options)),

  guildOnly: (
    message = "This command can only be used inside a server.",
  ): PrefixMiddlewareDefinition<never, GuardError, never> =>
    PrefixMiddleware.make<never, GuardError, never>({
      name: "prefixGuards:guildOnly",
      handle: (invocation, next) =>
        Option.isSome(invocation.guildId)
          ? next
          : Effect.fail(makeGuardError("GUILD_ONLY", message)),
    }),

  dmOnly: (
    message = "This command can only be used in direct messages.",
  ): PrefixMiddlewareDefinition<never, GuardError, never> =>
    PrefixMiddleware.make<never, GuardError, never>({
      name: "prefixGuards:dmOnly",
      handle: (invocation, next) =>
        Option.isNone(invocation.guildId) ? next : Effect.fail(makeGuardError("DM_ONLY", message)),
    }),

  ownersOnly: <E = never, R = never>(
    ownerIds: ReadonlyArray<UserId> | Effect.Effect<ReadonlyArray<UserId>, E, R>,
    message = "Only bot owners can use this command.",
  ): PrefixMiddlewareDefinition<never, GuardError | E, R> =>
    PrefixMiddleware.make<never, GuardError | E, R>({
      name: "prefixGuards:ownersOnly",
      handle: (invocation, next) =>
        Effect.gen(function* () {
          const allowedOwners = Effect.isEffect(ownerIds) ? yield* ownerIds : ownerIds;

          if (!allowedOwners.includes(invocation.authorId)) {
            return yield* makeGuardError("OWNERS_ONLY", message);
          }

          return yield* next;
        }),
    }),
} as const;
