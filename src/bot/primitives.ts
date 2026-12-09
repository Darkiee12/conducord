import { Effect, Option, Predicate, Schema } from "effect";
import type { GatewayEventTag } from "effecord/model/gateway";
import type { ActionRouteDefinition } from "#bot/action";
import type {
  CommandGroupRouteDefinition,
  CommandRouteDefinition,
  CommandRouteScope,
} from "#bot/command";
import type { EventRouteDefinition } from "#bot/event";
import type { Invocation } from "#bot/invocation";
import type {
  DeferredResponder,
  FollowupResponder,
  InitialResponder,
  UpdateResponder,
} from "#bot/responders";

export const AckPolicy = Schema.Literals(["Immediate", "Defer", "DeferEphemeral", "DeferUpdate"]);

export type AckPolicy = typeof AckPolicy.Type;

export type AllResponders =
  | InitialResponder
  | UpdateResponder
  | DeferredResponder
  | FollowupResponder;

export type ResponderRequirementsFor<Policy extends AckPolicy> = [Policy] extends ["Immediate"]
  ? InitialResponder | UpdateResponder | FollowupResponder
  : [Policy] extends [Exclude<AckPolicy, "Immediate">]
    ? DeferredResponder | FollowupResponder
    : InitialResponder | UpdateResponder | DeferredResponder | FollowupResponder;

export type AckPolicyResolver<Policy extends AckPolicy = AckPolicy, AckE = never, AckR = never> = (
  invocation: Invocation,
) => Effect.Effect<Policy, AckE, AckR>;

export type AckPolicyConfig<Policy extends AckPolicy = AckPolicy, AckE = never, AckR = never> =
  | Policy
  | AckPolicyResolver<Policy, AckE, AckR>;

export const toAckPolicyResolver = <Policy extends AckPolicy, AckE, AckR>(
  config: Option.Option<AckPolicyConfig<Policy, AckE, AckR>>,
  fallback: Policy,
): AckPolicyResolver<Policy, AckE, AckR> =>
  Option.match(config, {
    onNone: () => () => Effect.succeed(fallback),
    onSome: (policyOrFn) =>
      Predicate.isFunction(policyOrFn) ? policyOrFn : () => Effect.succeed(policyOrFn),
  });

export type AnyBotRoute<E = never, R = never, AckR = never, AutoR = never> =
  | CommandRouteDefinition<E, R, AckR, CommandRouteScope, AutoR>
  | CommandGroupRouteDefinition<E, R, AckR, AutoR>
  | ActionRouteDefinition<E, R, never, AckR>
  | EventRouteDefinition<GatewayEventTag, E, R>;
