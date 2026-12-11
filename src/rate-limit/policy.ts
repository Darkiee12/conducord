import { Duration, Effect, Match, Option } from "effect";
import { interactionUser } from "effecord/model/interaction";
import type { RoleId } from "effecord/model/role";
import { hasEffectivePermissions } from "effecord/util";
import type { Invocation } from "#bot/invocation";
import type {
  RateLimitBypassConfig,
  RateLimitOverride,
  RateLimitPolicy,
  RateLimitTarget,
} from "./types.js";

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
  current: Option.Option<ResolvedRateLimitBudget>,
  candidate: ResolvedRateLimitBudget,
): Option.Option<ResolvedRateLimitBudget> =>
  Option.match(current, {
    onNone: () => Option.some(candidate),
    onSome: (existing) => {
      if (candidate.windowMs < existing.windowMs) {
        return Option.some(candidate);
      }

      if (candidate.windowMs > existing.windowMs) {
        return current;
      }

      if (existing.limit <= 0) {
        return current;
      }

      if (candidate.limit <= 0) {
        return Option.some(candidate);
      }

      return candidate.limit > existing.limit ? Option.some(candidate) : current;
    },
  });

const memberRolesOf = (invocation: Invocation): ReadonlyArray<RoleId> =>
  Option.fromUndefinedOr(invocation.interaction.member).pipe(
    Option.map((member) => member.roles),
    Option.getOrElse(() => EMPTY_ROLES),
  );

const memberPermissionsOf = (invocation: Invocation) =>
  Option.fromUndefinedOr(invocation.interaction.member).pipe(
    Option.flatMap((member) => Option.fromUndefinedOr(member.permissions)),
  );

const resolveBudgetForInvocation = (
  policy: RateLimitPolicy,
  invocation: Invocation,
): Option.Option<ResolvedRateLimitBudget> => {
  const defaultLimit = normalizeLimit(policy.limit ?? 1);
  const overrides = policy.overrides ?? [];
  const userId = Option.map(interactionUser(invocation.interaction), (user) => user.id);
  const memberRoleIds = memberRolesOf(invocation);

  let bestUser: Option.Option<ResolvedRateLimitBudget> = Option.none();
  let bestRole: Option.Option<ResolvedRateLimitBudget> = Option.none();

  for (const override of overrides) {
    const windowMsOption = decodeWindowMillis(override.window);

    if (Option.isNone(windowMsOption)) {
      continue;
    }

    const candidate: ResolvedRateLimitBudget = {
      windowMs: windowMsOption.value,
      limit: normalizeLimit(override.limit ?? defaultLimit),
    };

    const matched: "user" | "role" | "none" = Match.valueTags(override, {
      User: (userOverride: Extract<RateLimitOverride, { readonly _tag: "User" }>) =>
        Option.exists(userId, (id) => id === userOverride.userId) ? "user" : "none",
      Role: (roleOverride: Extract<RateLimitOverride, { readonly _tag: "Role" }>) =>
        memberRoleIds.includes(roleOverride.roleId) ? "role" : "none",
    });

    if (matched === "user") {
      bestUser = pickMoreFavorableBudget(bestUser, candidate);
    } else if (matched === "role") {
      bestRole = pickMoreFavorableBudget(bestRole, candidate);
    }
  }

  const resolvedOverride = Option.orElse(bestUser, () => bestRole);

  const effectiveBudget = Option.match(resolvedOverride, {
    onSome: (budget) => Option.some(budget),
    onNone: () =>
      Option.map(decodeWindowMillis(policy.window), (windowMs) => ({
        windowMs,
        limit: defaultLimit,
      })),
  });

  return Option.filter(effectiveBudget, (budget) => budget.windowMs > 0 && budget.limit > 0);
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
