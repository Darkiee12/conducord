import { Effect, Predicate } from "effect";
import {
  Client,
  type ClientCallOptions,
  type ClientFromRequestOptions,
  type ClientHeaderMap,
  type ClientOptions,
  type ClientProxy,
  type FetchFn,
  type RpcClientFailure,
  type RpcEndpointSignature,
  type RpcErrorFailure,
  type RpcProtocolFailure,
  type RpcResult,
  type RpcTransportFailure,
} from "#client";

export type {
  ClientCallOptions,
  ClientFromRequestOptions,
  ClientHeaderMap,
  ClientOptions,
  ClientProxy,
  FetchFn,
  RpcClientFailure,
  RpcEndpointSignature,
  RpcErrorFailure,
  RpcProtocolFailure,
  RpcResult,
  RpcTransportFailure,
};

export type EffectClientProxy<Contract> = {
  readonly [K in keyof Contract]: Contract[K] extends RpcEndpointSignature<
    infer Payload,
    infer Success,
    infer Error
  >
    ? [Payload] extends [void]
      ? (
          payload?: undefined,
          callOptions?: ClientCallOptions,
        ) => Effect.Effect<Success, RpcClientFailure<Error>>
      : [Payload] extends [undefined]
        ? (
            payload?: undefined,
            callOptions?: ClientCallOptions,
          ) => Effect.Effect<Success, RpcClientFailure<Error>>
        : (
            payload: Payload,
            callOptions?: ClientCallOptions,
          ) => Effect.Effect<Success, RpcClientFailure<Error>>
    : EffectClientProxy<Contract[K]>;
};

interface BackingProxy {
  (params?: never, callOptions?: ClientCallOptions): Promise<RpcResult<never, never>>;
  readonly [key: string]: BackingProxy | undefined;
}

type EffectProxyCallable = (
  params?: never,
  callOptions?: ClientCallOptions,
) => Effect.Effect<never, RpcClientFailure<never>>;

const RESERVED_KEYS: ReadonlySet<string> = new Set([
  "then",
  "catch",
  "finally",
  "toJSON",
  "toString",
  "valueOf",
  "constructor",
  "$$typeof",
]);

const effectClientBacking = new WeakMap<object, ClientProxy<unknown>>();

const isBackingProxy = <Contract>(
  value: ClientProxy<Contract> | BackingProxy,
): value is BackingProxy => Predicate.isFunction(value);

const mergeSignal = (
  fiberSignal: AbortSignal,
  callOptions?: ClientCallOptions,
): ClientCallOptions =>
  callOptions === undefined
    ? { signal: fiberSignal }
    : {
        ...callOptions,
        signal:
          callOptions.signal !== undefined
            ? AbortSignal.any([fiberSignal, callOptions.signal])
            : fiberSignal,
      };

function wrapProxy<Contract>(backing: ClientProxy<Contract>): EffectClientProxy<Contract>;
function wrapProxy(backing: BackingProxy): EffectProxyCallable;
function wrapProxy<Contract>(
  backing: ClientProxy<Contract> | BackingProxy,
): EffectClientProxy<Contract> | EffectProxyCallable {
  const dynamicBacking: BackingProxy | undefined = isBackingProxy(backing) ? backing : undefined;
  const children = new Map<string, EffectProxyCallable>();

  const target: EffectProxyCallable = (params, callOptions) =>
    Effect.promise((signal) => {
      if (dynamicBacking === undefined) {
        return Promise.resolve<RpcResult<never, never>>({
          ok: false,
          error: { kind: "RpcProtocolError", code: -32603, message: "Invalid RPC proxy target" },
        });
      }

      return dynamicBacking(params, mergeSignal(signal, callOptions));
    }).pipe(
      Effect.flatMap((result) =>
        result.ok ? Effect.succeed(result.value) : Effect.fail(result.error),
      ),
    );

  const proxy = new Proxy(target, {
    get(_target, prop) {
      if (Predicate.isSymbol(prop) || RESERVED_KEYS.has(prop)) {
        return undefined;
      }

      const cached = children.get(prop);

      if (cached !== undefined) {
        return cached;
      }

      const nextBacking = dynamicBacking?.[prop];

      if (nextBacking === undefined) {
        return undefined;
      }

      const child = wrapProxy(nextBacking);

      if (children.size < 256) {
        children.set(prop, child);
      }

      return child;
    },
  });

  return proxy;
}

const wrapRootProxy = <Contract>(backing: ClientProxy<Contract>): EffectClientProxy<Contract> => {
  const proxy = wrapProxy(backing);
  effectClientBacking.set(proxy, backing);

  return proxy;
};

function withOptions<Contract>(
  client: EffectClientProxy<Contract>,
  callOptions: ClientCallOptions,
): EffectClientProxy<Contract>;
function withOptions(
  client: EffectClientProxy<unknown>,
  callOptions: ClientCallOptions,
): EffectClientProxy<unknown> {
  const backing = effectClientBacking.get(client);

  if (backing === undefined) {
    throw new Error(
      "EffectClient.withOptions requires a client created by EffectClient.make, EffectClient.fromRequest, or EffectClient.fromClient",
    );
  }

  return wrapRootProxy(Client.withOptions(backing, callOptions));
}

export const EffectClient = {
  make: <Contract>(options: ClientOptions): EffectClientProxy<Contract> =>
    wrapRootProxy<Contract>(Client.make<Contract>(options)),

  fromRequest: <Contract>(
    request: Pick<Request, "headers"> & { readonly url?: string },
    options: ClientFromRequestOptions,
  ): EffectClientProxy<Contract> =>
    wrapRootProxy<Contract>(Client.fromRequest<Contract>(request, options)),

  fromClient: <Contract>(client: ClientProxy<Contract>): EffectClientProxy<Contract> =>
    wrapRootProxy<Contract>(client),

  withOptions,
} as const;
