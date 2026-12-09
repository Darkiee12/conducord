import { Effect, Option } from "effect";
import { interactionGuildId, interactionUser } from "effecord/model/interaction";
import type { PermissionFlag } from "effecord/model/permission";
import type { UserId } from "effecord/model/user";
import { hasEffectivePermissions } from "effecord/util";
import type { Invocation } from "#bot/invocation";
import { Middleware, type MiddlewareDefinition } from "#bot/middleware";
import { GuardError, type GuardErrorCode } from "#errors";

export interface GuardDenyOptions {
  readonly retryAfterMs?: number;
}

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

const memberPermissionsOf = (invocation: Invocation) =>
  Option.fromUndefinedOr(invocation.interaction.member).pipe(
    Option.flatMap((member) => Option.fromUndefinedOr(member.permissions)),
  );

export const Guards = {
  deny: (
    code: GuardErrorCode,
    message: string,
    options?: GuardDenyOptions,
  ): Effect.Effect<never, GuardError> => Effect.fail(makeGuardError(code, message, options)),

  guildOnly: (
    message = "This command can only be used inside a server.",
  ): MiddlewareDefinition<Invocation, never, GuardError, never, "execute", "pre-ack"> =>
    Middleware.make({
      name: "guards:guildOnly",
      phase: "pre-ack",
      scope: "execute",
      run: (invocation, next) =>
        Option.isSome(interactionGuildId(invocation.interaction))
          ? next
          : Effect.fail(makeGuardError("GUILD_ONLY", message)),
    }),

  dmOnly: (
    message = "This command can only be used in direct messages.",
  ): MiddlewareDefinition<Invocation, never, GuardError, never, "execute", "pre-ack"> =>
    Middleware.make({
      name: "guards:dmOnly",
      phase: "pre-ack",
      scope: "execute",
      run: (invocation, next) =>
        Option.isNone(interactionGuildId(invocation.interaction))
          ? next
          : Effect.fail(makeGuardError("DM_ONLY", message)),
    }),

  requirePermissions: (
    permissions: ReadonlyArray<PermissionFlag>,
    message = "You do not have permission to use this command.",
  ): MiddlewareDefinition<Invocation, never, GuardError, never, "execute", "pre-ack"> =>
    Middleware.make({
      name: "guards:requirePermissions",
      phase: "pre-ack",
      scope: "execute",
      run: (invocation, next) =>
        Option.match(memberPermissionsOf(invocation), {
          onNone: () => Effect.fail(makeGuardError("MISSING_PERMISSIONS", message)),
          onSome: (memberPermissions) =>
            hasEffectivePermissions(memberPermissions, permissions)
              ? next
              : Effect.fail(makeGuardError("MISSING_PERMISSIONS", message)),
        }),
    }),

  ownersOnly: <E = never, R = never>(
    owners: ReadonlyArray<UserId> | Effect.Effect<ReadonlyArray<UserId>, E, R>,
    message = "Only bot owners can use this command.",
  ): MiddlewareDefinition<Invocation, never, GuardError | E, R, "execute", "pre-ack"> => ({
    kind: "Middleware",
    name: "guards:ownersOnly",
    phase: "pre-ack",
    scope: "execute",
    run: (invocation, next) =>
      Effect.gen(function* () {
        const user = interactionUser(invocation.interaction);

        if (Option.isNone(user)) {
          return yield* makeGuardError("OWNERS_ONLY", message);
        }

        const allowedOwners = Effect.isEffect(owners) ? yield* owners : owners;

        if (!allowedOwners.includes(user.value.id)) {
          return yield* makeGuardError("OWNERS_ONLY", message);
        }

        return yield* next;
      }),
  }),
} as const;
