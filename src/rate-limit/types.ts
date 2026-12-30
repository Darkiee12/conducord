import { Data, Schema, type Duration, type Effect } from "effect";
import type { PermissionFlag } from "effecord/model/permission";
import type { RoleId } from "effecord/model/role";
import type { UserId } from "effecord/model/user";
import type { Invocation } from "#bot/invocation";

export const RateLimitScope = Schema.Literals([
  "guild-user",
  "user",
  "channel",
  "channel-user",
  "guild",
  "global",
]);

export type RateLimitScope = typeof RateLimitScope.Type;

export const DmFallbackPolicy = Schema.Literals(["user", "bypass", "global"]);

export type DmFallbackPolicy = typeof DmFallbackPolicy.Type;

export const StoreFailureMode = Schema.Literals(["fail-open", "fail-closed"]);

export type StoreFailureMode = typeof StoreFailureMode.Type;

export const RateLimitTarget = Schema.Literals(["commands", "all", "slash", "components"]);

export type RateLimitTarget = typeof RateLimitTarget.Type;

export const RateLimitConsumeMode = Schema.Literals(["counter", "refundable"]);

export type RateLimitConsumeMode = typeof RateLimitConsumeMode.Type;

export interface RateLimitConsumeOptions {
  readonly mode?: RateLimitConsumeMode;
}

export const HttpProxyTrust = Schema.Literals([
  "none",
  "cloudflare",
  "x-forwarded-for",
  "x-real-ip",
]);

export type HttpProxyTrust = typeof HttpProxyTrust.Type;

export type RateLimitResult = Data.TaggedEnum<{
  readonly Allowed: {
    readonly limit: number;
    readonly remaining: number;
    readonly resetAtMs: number;
    readonly leaseToken?: string;
  };
  readonly Limited: {
    readonly limit: number;
    readonly remaining: 0;
    readonly retryAfterMs: number;
    readonly resetAtMs: number;
  };
}>;

export const RateLimitResult = Data.taggedEnum<RateLimitResult>();

export type RateLimitOverride = Data.TaggedEnum<{
  readonly User: {
    readonly userId: UserId;
    readonly window: Duration.Input;
    readonly limit?: number;
  };
  readonly Role: {
    readonly roleId: RoleId;
    readonly window: Duration.Input;
    readonly limit?: number;
  };
}>;

export const RateLimitOverride = Data.taggedEnum<RateLimitOverride>();

export interface RateLimitDeniedContext {
  readonly invocation: Invocation;
  readonly key: string;
  readonly limit: number;
  readonly retryAfterMs: number;
  readonly resetAtMs: number;
  readonly policy: RateLimitPolicy;
}

export interface RateLimitPolicy {
  readonly window: Duration.Input;
  readonly limit?: number;
  readonly scope?: RateLimitScope;
  readonly dmFallback?: DmFallbackPolicy;
  readonly bucket?: string;
  readonly overrides?: ReadonlyArray<RateLimitOverride>;
  readonly message?: string | ((context: RateLimitDeniedContext) => string);
}

export type RateLimitDecision = Data.TaggedEnum<{
  readonly Bypass: {};
  readonly Enforce: { readonly policy: RateLimitPolicy };
}>;

export const RateLimitDecision = Data.taggedEnum<RateLimitDecision>();

export type RateLimitRouteRule = RateLimitPolicy | RateLimitDecision;

export interface RateLimitBypassConfig<E = never, R = never> {
  readonly permissions?: ReadonlyArray<PermissionFlag>;
  readonly roleIds?: ReadonlyArray<RoleId>;
  readonly userIds?: ReadonlyArray<UserId>;
  readonly predicate?: (invocation: Invocation) => Effect.Effect<boolean, E, R>;
}
