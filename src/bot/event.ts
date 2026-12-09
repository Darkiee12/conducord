import { Effect, Predicate } from "effect";
import type { GatewayEvent, GatewayEventTag } from "effecord/model/gateway";
import type { GatewayCapability } from "#runtime/context";

export interface EventMakeOptions<Tag extends GatewayEventTag, E, R> {
  readonly event: Tag;
  readonly handler: (
    event: Extract<GatewayEvent, { readonly _tag: Tag }>,
  ) => Effect.Effect<void, E, R>;
}

export interface EventRouteDefinition<
  Tag extends GatewayEventTag = GatewayEventTag,
  E = never,
  R = never,
> {
  readonly kind: "EventRoute";
  readonly event: Tag;
  readonly execute: (event: GatewayEvent) => Effect.Effect<void, E, R | GatewayCapability>;
}

const isMatchingGatewayEvent = <Tag extends GatewayEventTag>(
  event: GatewayEvent,
  expectedTag: Tag,
): event is Extract<GatewayEvent, { readonly _tag: Tag }> => Predicate.isTagged(expectedTag)(event);

function makeEvent<Tag extends GatewayEventTag, E = never, R = never>(
  config: EventMakeOptions<Tag, E, R>,
): EventRouteDefinition<Tag, E, Exclude<R, GatewayCapability>>;
function makeEvent<Tag extends GatewayEventTag, E = never, R = never>(
  config: EventMakeOptions<Tag, E, R>,
): EventRouteDefinition<Tag, E, R> {
  return {
    kind: "EventRoute",
    event: config.event,
    execute: (event) => {
      if (!isMatchingGatewayEvent(event, config.event)) {
        return Effect.void;
      }

      return config.handler(event);
    },
  };
}

export const Event = {
  make: makeEvent,
} as const;
