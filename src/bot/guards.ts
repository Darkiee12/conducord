import { Effect, Option, Predicate, Ref, Result, Schema } from "effect";
import type { GuildId } from "effecord/model/guild";
import type { PermissionFlag } from "effecord/model/permission";
import type { RoleId } from "effecord/model/role";
import type { UserId } from "effecord/model/user";
import { Invocation } from "#bot/invocation";
import { Middleware, type MiddlewareDefinition } from "#bot/middleware";
import { GuardError, type GuardErrorCode } from "#errors";

export const RequireRolesMode = Schema.Literals(["any", "all"]);

export type RequireRolesMode = typeof RequireRolesMode.Type;

export interface GuardDenyOptions {
  readonly retryAfterMs?: number;
}

export interface RequireRolesOptions {
  readonly mode?: RequireRolesMode;
  readonly message?: string;
}

interface ResolvedRequireRolesOptions {
  readonly mode: RequireRolesMode;
  readonly message: string;
}

export type GuardMiddleware<R = never, E = never> = MiddlewareDefinition<
  Invocation,
  never,
  GuardError | E,
  R,
  "execute",
  "pre-ack"
>;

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

const normalizeGuildIds = (input: GuildId | ReadonlyArray<GuildId>): ReadonlyArray<GuildId> =>
  Predicate.isBigInt(input) ? [input] : input;

const resolveRequireRolesOptions = (
  options?: string | RequireRolesOptions,
): ResolvedRequireRolesOptions => {
  if (Predicate.isString(options)) {
    return { mode: "any", message: options };
  }

  return {
    mode: options?.mode ?? "any",
    message: options?.message ?? "You do not have the required role to use this command.",
  };
};

export const isGuardError = GuardError.is;

export const Guards = {
  isGuardError,

  deny: (
    code: GuardErrorCode,
    message: string,
    options?: GuardDenyOptions,
  ): Effect.Effect<never, GuardError> => Effect.fail(makeGuardError(code, message, options)),

  guildOnly: (message = "This command can only be used inside a server."): GuardMiddleware =>
    Middleware.make({
      name: "guards:guildOnly",
      phase: "pre-ack",
      scope: "execute",
      run: (invocation, next) =>
        Option.isSome(Invocation.guildId(invocation))
          ? next
          : Effect.fail(makeGuardError("GUILD_ONLY", message)),
    }),

  dmOnly: (message = "This command can only be used in direct messages."): GuardMiddleware =>
    Middleware.make({
      name: "guards:dmOnly",
      phase: "pre-ack",
      scope: "execute",
      run: (invocation, next) =>
        Option.isNone(Invocation.guildId(invocation))
          ? next
          : Effect.fail(makeGuardError("DM_ONLY", message)),
    }),

  requirePermissions: (
    permissions: ReadonlyArray<PermissionFlag>,
    message = "You do not have permission to use this command.",
  ): GuardMiddleware =>
    Middleware.make({
      name: "guards:requirePermissions",
      phase: "pre-ack",
      scope: "execute",
      run: (invocation, next) =>
        Invocation.hasPermissions(invocation, permissions)
          ? next
          : Effect.fail(makeGuardError("MISSING_PERMISSIONS", message)),
    }),

  requireGuild: <E = never, R = never>(
    allowedGuilds:
      | GuildId
      | ReadonlyArray<GuildId>
      | Effect.Effect<GuildId | ReadonlyArray<GuildId>, E, R>,
    message = "This command cannot be used in this server.",
  ): GuardMiddleware<R, E> => ({
    kind: "Middleware",
    name: "guards:requireGuild",
    phase: "pre-ack",
    scope: "execute",
    run: (invocation, next) =>
      Effect.gen(function* () {
        const guildId = Invocation.guildId(invocation);

        if (Option.isNone(guildId)) {
          return yield* makeGuardError("GUILD_ONLY", message);
        }

        const resolved = Effect.isEffect(allowedGuilds) ? yield* allowedGuilds : allowedGuilds;
        const allowed = normalizeGuildIds(resolved);

        if (!allowed.includes(guildId.value)) {
          return yield* makeGuardError("GUILD_NOT_ALLOWED", message);
        }

        return yield* next;
      }),
  }),

  requireRoles: <E = never, R = never>(
    roles: ReadonlyArray<RoleId> | Effect.Effect<ReadonlyArray<RoleId>, E, R>,
    options?: string | RequireRolesOptions,
  ): GuardMiddleware<R, E> => {
    const resolvedOptions = resolveRequireRolesOptions(options);

    return {
      kind: "Middleware",
      name: "guards:requireRoles",
      phase: "pre-ack",
      scope: "execute",
      run: (invocation, next) =>
        Effect.gen(function* () {
          const memberRoles = Invocation.memberRoles(invocation);

          if (memberRoles.length === 0) {
            return yield* makeGuardError("MISSING_ROLES", resolvedOptions.message);
          }

          const required = Effect.isEffect(roles) ? yield* roles : roles;

          if (required.length === 0) {
            return yield* makeGuardError("MISSING_ROLES", resolvedOptions.message);
          }

          const matched =
            resolvedOptions.mode === "all"
              ? required.every((roleId) => memberRoles.includes(roleId))
              : required.some((roleId) => memberRoles.includes(roleId));

          if (!matched) {
            return yield* makeGuardError("MISSING_ROLES", resolvedOptions.message);
          }

          return yield* next;
        }),
    };
  },

  ownersOnly: <E = never, R = never>(
    owners: ReadonlyArray<UserId> | Effect.Effect<ReadonlyArray<UserId>, E, R>,
    message = "Only bot owners can use this command.",
  ): GuardMiddleware<R, E> => ({
    kind: "Middleware",
    name: "guards:ownersOnly",
    phase: "pre-ack",
    scope: "execute",
    run: (invocation, next) =>
      Effect.gen(function* () {
        const userId = Invocation.userId(invocation);

        if (Option.isNone(userId)) {
          return yield* makeGuardError("OWNERS_ONLY", message);
        }

        const allowedOwners = Effect.isEffect(owners) ? yield* owners : owners;

        if (!allowedOwners.includes(userId.value)) {
          return yield* makeGuardError("OWNERS_ONLY", message);
        }

        return yield* next;
      }),
  }),

  any: <MwE, MwR>(
    guards: readonly [
      MiddlewareDefinition<Invocation, never, MwE, MwR, "execute", "pre-ack">,
      ...ReadonlyArray<MiddlewareDefinition<Invocation, never, MwE, MwR, "execute", "pre-ack">>,
    ],
    fallbackMessage?: string,
  ): GuardMiddleware<MwR, MwE> => ({
    kind: "Middleware",
    name: "guards:any",
    phase: "pre-ack",
    scope: "execute",
    run: (invocation, next) =>
      Effect.gen(function* () {
        let lastGuardError: Option.Option<GuardError> = Option.none();

        for (const guard of guards) {
          const passedRef = yield* Ref.make(false);
          const probe = Ref.set(passedRef, true);
          const outcome = yield* Effect.result(guard.run(invocation, probe));

          if (Result.isSuccess(outcome)) {
            const passed = yield* Ref.get(passedRef);

            if (passed) {
              return yield* next;
            }

            continue;
          }

          const failure = outcome.failure;

          if (failure instanceof GuardError) {
            lastGuardError = Option.some(failure);
            continue;
          }

          return yield* Effect.fail(failure);
        }

        const finalError = Option.match(lastGuardError, {
          onNone: () =>
            makeGuardError(
              "MISSING_PERMISSIONS",
              fallbackMessage ?? "You do not have permission to use this command.",
            ),
          onSome: (err) =>
            Predicate.isString(fallbackMessage)
              ? new GuardError({
                  code: err.code,
                  message: fallbackMessage,
                  retryAfterMs: err.retryAfterMs,
                })
              : err,
        });

        return yield* finalError;
      }),
  }),
} as const;
