import { Effect, Option, Predicate, Ref, Result, Schema } from "effect";
import type { GuildId } from "effecord/model/guild";
import type { PermissionFlag } from "effecord/model/permission";
import type { RoleId } from "effecord/model/role";
import type { UserId } from "effecord/model/user";
import { Invocation } from "#bot/invocation";
import type {
  MiddlewareDefinition,
  MiddlewareError,
  MiddlewareRequirements,
} from "#bot/middleware";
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

export type GuardMiddleware<
  R = never,
  E = never,
  Filterable extends boolean = boolean,
> = MiddlewareDefinition<Invocation, never, GuardError | E, R, "execute", "pre-ack", Filterable>;

export type FilterableGuardMiddleware<R = never, E = never> = GuardMiddleware<R, E, true>;

type IsFilterableGuard<M> =
  M extends MiddlewareDefinition<
    Invocation,
    never,
    infer _E,
    infer _R,
    "execute",
    "pre-ack",
    infer Filterable
  >
    ? [Filterable] extends [true]
      ? true
      : false
    : false;

type AllGuardsFilterable<T extends ReadonlyArray<AnyPreAckGuard>> =
  IsFilterableGuard<T[number]> extends true ? true : false;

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

function requireGuild(
  allowedGuilds: GuildId | ReadonlyArray<GuildId>,
  message?: string,
): FilterableGuardMiddleware;
function requireGuild<E = never, R = never>(
  allowedGuilds: Effect.Effect<GuildId | ReadonlyArray<GuildId>, E, R>,
  message?: string,
): GuardMiddleware<R, E>;
function requireGuild<E = never, R = never>(
  allowedGuilds:
    | GuildId
    | ReadonlyArray<GuildId>
    | Effect.Effect<GuildId | ReadonlyArray<GuildId>, E, R>,
  message = "This command cannot be used in this server.",
): GuardMiddleware<R, E> {
  return {
    kind: "Middleware",
    name: "guards:requireGuild",
    phase: "pre-ack",
    scope: "execute",
    ...(!Effect.isEffect(allowedGuilds) ? { filterable: true as const } : {}),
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
  };
}

function requireRoles(
  roles: ReadonlyArray<RoleId>,
  options?: string | RequireRolesOptions,
): FilterableGuardMiddleware;
function requireRoles<E = never, R = never>(
  roles: Effect.Effect<ReadonlyArray<RoleId>, E, R>,
  options?: string | RequireRolesOptions,
): GuardMiddleware<R, E>;
function requireRoles<E = never, R = never>(
  roles: ReadonlyArray<RoleId> | Effect.Effect<ReadonlyArray<RoleId>, E, R>,
  options?: string | RequireRolesOptions,
): GuardMiddleware<R, E> {
  const resolvedOptions = resolveRequireRolesOptions(options);

  return {
    kind: "Middleware",
    name: "guards:requireRoles",
    phase: "pre-ack",
    scope: "execute",
    ...(!Effect.isEffect(roles) ? { filterable: true as const } : {}),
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
}

function ownersOnly(owners: ReadonlyArray<UserId>, message?: string): FilterableGuardMiddleware;
function ownersOnly<E = never, R = never>(
  owners: Effect.Effect<ReadonlyArray<UserId>, E, R>,
  message?: string,
): GuardMiddleware<R, E>;
function ownersOnly<E = never, R = never>(
  owners: ReadonlyArray<UserId> | Effect.Effect<ReadonlyArray<UserId>, E, R>,
  message = "Only bot owners can use this command.",
): GuardMiddleware<R, E> {
  return {
    kind: "Middleware",
    name: "guards:ownersOnly",
    phase: "pre-ack",
    scope: "execute",
    ...(!Effect.isEffect(owners) ? { filterable: true as const } : {}),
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
  };
}

type AnyPreAckGuard = MiddlewareDefinition<Invocation, never, any, any, "execute", "pre-ack">;

const anyGuard = <const T extends readonly [AnyPreAckGuard, ...ReadonlyArray<AnyPreAckGuard>]>(
  guards: T,
  fallbackMessage?: string,
): AllGuardsFilterable<T> extends true
  ? FilterableGuardMiddleware<MiddlewareRequirements<T[number]>, MiddlewareError<T[number]>>
  : GuardMiddleware<MiddlewareRequirements<T[number]>, MiddlewareError<T[number]>> => {
  const allFilterable = guards.every((guard) => guard.filterable === true);

  return {
    kind: "Middleware",
    name: "guards:any",
    phase: "pre-ack",
    scope: "execute",
    ...(allFilterable ? { filterable: true as const } : {}),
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
  } as AllGuardsFilterable<T> extends true
    ? FilterableGuardMiddleware<MiddlewareRequirements<T[number]>, MiddlewareError<T[number]>>
    : GuardMiddleware<MiddlewareRequirements<T[number]>, MiddlewareError<T[number]>>;
};

export const Guards = {
  deny: (
    code: GuardErrorCode,
    message: string,
    options?: GuardDenyOptions,
  ): Effect.Effect<never, GuardError> => Effect.fail(makeGuardError(code, message, options)),

  guildOnly: (
    message = "This command can only be used inside a server.",
  ): FilterableGuardMiddleware => ({
    kind: "Middleware",
    name: "guards:guildOnly",
    phase: "pre-ack",
    scope: "execute",
    filterable: true,
    run: (invocation, next) =>
      Option.isSome(Invocation.guildId(invocation))
        ? next
        : Effect.fail(makeGuardError("GUILD_ONLY", message)),
  }),

  dmOnly: (
    message = "This command can only be used in direct messages.",
  ): FilterableGuardMiddleware => ({
    kind: "Middleware",
    name: "guards:dmOnly",
    phase: "pre-ack",
    scope: "execute",
    filterable: true,
    run: (invocation, next) =>
      Option.isNone(Invocation.guildId(invocation))
        ? next
        : Effect.fail(makeGuardError("DM_ONLY", message)),
  }),

  requirePermissions: (
    permissions: ReadonlyArray<PermissionFlag>,
    message = "You do not have permission to use this command.",
  ): FilterableGuardMiddleware => ({
    kind: "Middleware",
    name: "guards:requirePermissions",
    phase: "pre-ack",
    scope: "execute",
    filterable: true,
    run: (invocation, next) =>
      Invocation.hasPermissions(invocation, permissions)
        ? next
        : Effect.fail(makeGuardError("MISSING_PERMISSIONS", message)),
  }),

  requireGuild,
  requireRoles,
  ownersOnly,
  any: anyGuard,
} as const;
