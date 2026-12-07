import { Context, Layer } from "effect";

export interface GatewayCapabilityService {
  readonly enabled: true;
}

export class GatewayCapability extends Context.Service<
  GatewayCapability,
  GatewayCapabilityService
>()("conducord/GatewayCapability") {
  static readonly live: Layer.Layer<GatewayCapability> = Layer.succeed(GatewayCapability, {
    enabled: true,
  });
}

export type RuntimeBindingsTag<Id extends string, Env> = Context.ServiceClass<
  RuntimeBindingsTag<Id, Env>,
  Id,
  Env
>;

export const RuntimeBindings = {
  tag: <Env, const Id extends string = "conducord/RuntimeBindings">(
    id: Id,
  ): Context.Service<Env, Env> => Context.Service<Env>(id),
} as const;
