import { Duration, Effect, Match, Option, Predicate } from "effect";
import { interactionUser } from "effecord/model/interaction";
import type { RoleId } from "effecord/model/role";
import { hasEffectivePermissions } from "effecord/util";
import type { Invocation } from "#bot/invocation";
import type { RateLimitBypassConfig, RateLimitPolicy, RateLimitTarget } from "./types.ts";

export interface ResolvedRateLimitBudget {
  readonly windowMs: number;
  readonly limit: number;
}

const EMPTY_ROLES: ReadonlyArray<RoleId> = [];

const decodeWindowMillis = (input: Duration.Input): Option.Option<number> =>
  Duration.fromInput(input).pipe(
    Option.map(Duration.toMillis),
    Option.filter((ms) => Number.isFinite(ms)),
  );

const normalizeLimit = (rawLimit: number): number =>
  Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 0;

const pickMoreFavorableBudget = (
  existing: ResolvedRateLimitBudget | undefined,
  candidate: ResolvedRateLimitBudget,
): ResolvedRateLimitBudget => {
  if (existing === undefined) {
    return candidate;
  }

  if (candidate.windowMs < existing.windowMs) {
    return candidate;
  }

  if (candidate.windowMs > existing.windowMs) {
    return existing;
  }

  if (existing.limit <= 0) {
    return existing;
  }

  if (candidate.limit <= 0) {
    return candidate;
  }

  return candidate.limit > existing.limit ? candidate : existing;
};

const memberRolesOf = (invocation: Invocation): ReadonlyArray<RoleId> =>
  Option.fromUndefinedOr(invocation.interaction.member).pipe(
    Option.map((member) => member.roles),
    Option.getOrElse(() => EMPTY_ROLES),
  );

const memberPermissionsOf = (invocation: Invocation) =>
  Option.fromUndefinedOr(invocation.interaction.member).pipe(
    Option.flatMap((member) => Option.fromUndefinedOr(member.permissions)),
  );

const resolveDefaultBudget = (
  policy: RateLimitPolicy,
  defaultLimit: number,
): Option.Option<ResolvedRateLimitBudget> => {
  const windowMsOption = decodeWindowMillis(policy.window);

  if (Option.isNone(windowMsOption) || windowMsOption.value <= 0 || defaultLimit <= 0) {
    return Option.none();
  }

  return Option.some({ windowMs: windowMsOption.value, limit: defaultLimit });
};

const resolveBudgetForInvocation = (
  policy: RateLimitPolicy,
  invocation: Invocation,
): Option.Option<ResolvedRateLimitBudget> => {
  const defaultLimit = normalizeLimit(policy.limit ?? 1);
  const overrides = policy.overrides;

  if (overrides === undefined || overrides.length === 0) {
    return resolveDefaultBudget(policy, defaultLimit);
  }

  const userOption = interactionUser(invocation.interaction);
  const userId = Option.isSome(userOption) ? userOption.value.id : undefined;
  const memberRoleIds = memberRolesOf(invocation);
  const roleSet = memberRoleIds.length >= 8 ? new Set(memberRoleIds) : undefined;

  let bestUser: ResolvedRateLimitBudget | undefined = undefined;
  let bestRole: ResolvedRateLimitBudget | undefined = undefined;

  for (let i = 0; i < overrides.length; i += 1) {
    const override = overrides[i];

    if (override === undefined) {
      continue;
    }

    if (Predicate.isTagged(override, "User")) {
      if (userId !== override.userId) {
        continue;
      }

      const windowMsOption = decodeWindowMillis(override.window);

      if (Option.isSome(windowMsOption)) {
        bestUser = pickMoreFavorableBudget(bestUser, {
          windowMs: windowMsOption.value,
          limit: normalizeLimit(override.limit ?? defaultLimit),
        });
      }
    } else {
      const hasRole =
        roleSet !== undefined
          ? roleSet.has(override.roleId)
          : memberRoleIds.includes(override.roleId);

      if (!hasRole) {
        continue;
      }

      const windowMsOption = decodeWindowMillis(override.window);

      if (Option.isSome(windowMsOption)) {
        bestRole = pickMoreFavorableBudget(bestRole, {
          windowMs: windowMsOption.value,
          limit: normalizeLimit(override.limit ?? defaultLimit),
        });
      }
    }
  }

  const resolvedOverride = bestUser ?? bestRole;

  if (resolvedOverride !== undefined) {
    return resolvedOverride.windowMs > 0 && resolvedOverride.limit > 0
      ? Option.some(resolvedOverride)
      : Option.none();
  }

  return resolveDefaultBudget(policy, defaultLimit);
};

const evaluateBypass = <E, R>(
  bypass: RateLimitBypassConfig<E, R> | undefined,
  invocation: Invocation,
): Effect.Effect<boolean, E, R> => {
  if (bypass === undefined) {
    return Effect.succeed(false);
  }

  const userId = Option.map(interactionUser(invocation.interaction), (user) => user.id);

  if (
    bypass.userIds !== undefined &&
    bypass.userIds.length > 0 &&
    Option.exists(userId, (id) => bypass.userIds?.includes(id) === true)
  ) {
    return Effect.succeed(true);
  }

  if (
    bypass.permissions !== undefined &&
    bypass.permissions.length > 0 &&
    Option.exists(memberPermissionsOf(invocation), (memberPermissions) =>
      hasEffectivePermissions(memberPermissions, bypass.permissions ?? []),
    )
  ) {
    return Effect.succeed(true);
  }

  if (bypass.roleIds !== undefined && bypass.roleIds.length > 0) {
    const memberRoleIds = memberRolesOf(invocation);

    if (bypass.roleIds.some((roleId) => memberRoleIds.includes(roleId))) {
      return Effect.succeed(true);
    }
  }

  if (bypass.predicate !== undefined) {
    return bypass.predicate(invocation);
  }

  return Effect.succeed(false);
};

const matchesTarget = (invocation: Invocation, target: RateLimitTarget): boolean =>
  Match.valueTags(invocation, {
    SlashInvocation: () => target === "commands" || target === "all" || target === "slash",
    UserMenuInvocation: () => target === "commands" || target === "all",
    MessageMenuInvocation: () => target === "commands" || target === "all",
    ComponentInvocation: () => target === "all" || target === "components",
    ModalInvocation: () => target === "all" || target === "components",
    AutocompleteInvocation: () => false,
  });

export const RateLimitPolicyEvaluator = {
  resolveBudget: resolveBudgetForInvocation,
  shouldBypass: evaluateBypass,
  matchesTarget,
} as const;
