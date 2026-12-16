export interface RpcEndpointSignature<Payload, Success, Error> {
  readonly payload: Payload;
  readonly success: Success;
  readonly error: Error;
}

export interface RpcErrorFailure<E> {
  readonly kind: "RpcError";
  readonly error: E;
}

export interface RpcTransportFailure {
  readonly kind: "RpcTransportError";
  readonly status: number;
  readonly message: string;
}

export interface RpcProtocolFailure {
  readonly kind: "RpcProtocolError";
  readonly code: number;
  readonly message: string;
}

export type RpcClientFailure<E> = RpcErrorFailure<E> | RpcTransportFailure | RpcProtocolFailure;

export type RpcResult<A, E> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: RpcClientFailure<E> };

export interface ClientHeaderMap {
  readonly [key: string]: string;
}

export interface ClientCallOptions {
  readonly signal?: AbortSignal | undefined;
  readonly headers?: ClientHeaderMap | undefined;
  readonly timeoutMs?: number | undefined;
}

export type ClientProxy<Contract> = {
  readonly [K in keyof Contract]: Contract[K] extends RpcEndpointSignature<
    infer Payload,
    infer Success,
    infer Error
  >
    ? [Payload] extends [void]
      ? (payload?: undefined, callOptions?: ClientCallOptions) => Promise<RpcResult<Success, Error>>
      : [Payload] extends [undefined]
        ? (
            payload?: undefined,
            callOptions?: ClientCallOptions,
          ) => Promise<RpcResult<Success, Error>>
        : (payload: Payload, callOptions?: ClientCallOptions) => Promise<RpcResult<Success, Error>>
    : ClientProxy<Contract[K]>;
};

export type FetchFn = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface ClientOptions {
  readonly url: string;
  readonly fetch?: FetchFn;
  readonly headers?: ClientHeaderMap | (() => ClientHeaderMap | Promise<ClientHeaderMap>);
  readonly getTraceparent?: () => string | undefined | Promise<string | undefined>;
  readonly credentials?: NonNullable<RequestInit["credentials"]>;
  readonly timeoutMs?: number;
}

export interface ClientFromRequestOptions extends ClientOptions {
  readonly allowedOrigins?: ReadonlyArray<string>;
}

type JsonPrimitive = string | number | boolean | null;

interface CauseReasonEntry<E> {
  readonly _tag?: string;
  readonly error?: E;
}

interface JsonRpcWireError<E> {
  readonly _tag?: string;
  readonly code?: JsonPrimitive;
  readonly message?: JsonPrimitive;
  readonly data?:
    | Array<CauseReasonEntry<E>>
    | { readonly reasons?: Array<CauseReasonEntry<E>> }
    | JsonPrimitive;
}

interface JsonRpcEnvelope<A, E> {
  readonly jsonrpc?: JsonPrimitive;
  readonly id?: JsonPrimitive;
  readonly result: A;
  readonly error?: JsonRpcWireError<E> | JsonPrimitive;
}

type JsonRpcWireValue<A, E> =
  | JsonRpcEnvelope<A, E>
  | JsonPrimitive
  | Array<JsonPrimitive>
  | undefined;

interface ClientState {
  readonly options: ClientOptions;
  readonly fetchFn: FetchFn;
  readonly nextId: () => string;
  readonly methodPath: string;
  readonly callOptions?: ClientCallOptions | undefined;
}

type ProxyCallable = (
  params?: never,
  callOptions?: ClientCallOptions,
) => Promise<RpcResult<never, never>>;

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

const SSR_FORWARDED_HEADERS = ["cookie", "authorization", "traceparent"] as const;
const clientStates = new WeakMap<object, ClientState>();

const protocolError = <E>(code: number, message: string): RpcResult<never, E> => ({
  ok: false,
  error: { kind: "RpcProtocolError", code, message },
});

const transportError = <E>(status: number, message: string): RpcResult<never, E> => ({
  ok: false,
  error: { kind: "RpcTransportError", status, message },
});

const formatRejection = (reason: PromiseRejectedResult["reason"]): string =>
  reason instanceof Error ? reason.message : String(reason);

const parseJsonRpc = <A, E>(
  text: string,
  parse: (input: string) => JsonRpcWireValue<A, E> = JSON.parse,
): JsonRpcWireValue<A, E> => parse(text);

const buildSignal = (
  userSignal: AbortSignal | undefined,
  timeoutMs: number | undefined,
): AbortSignal | undefined => {
  if (timeoutMs === undefined) {
    return userSignal;
  }

  const timeoutSignal = AbortSignal.timeout(timeoutMs);

  return userSignal !== undefined ? AbortSignal.any([userSignal, timeoutSignal]) : timeoutSignal;
};

const mergeCallOptions = (
  base?: ClientCallOptions,
  override?: ClientCallOptions,
): ClientCallOptions | undefined => {
  if (base === undefined || override === undefined) {
    return override ?? base;
  }

  return {
    signal:
      base.signal !== undefined && override.signal !== undefined
        ? AbortSignal.any([base.signal, override.signal])
        : (override.signal ?? base.signal),
    headers:
      base.headers !== undefined && override.headers !== undefined
        ? { ...base.headers, ...override.headers }
        : (override.headers ?? base.headers),
    timeoutMs: override.timeoutMs ?? base.timeoutMs,
  };
};

const resolveHeaders = async (
  options: ClientOptions,
  callHeaders?: ClientHeaderMap,
): Promise<Headers> => {
  const headers = new Headers({ "content-type": "application/json" });

  if (options.headers !== undefined) {
    const resolved =
      typeof options.headers === "function" ? await options.headers() : options.headers;

    for (const [key, value] of Object.entries(resolved)) {
      headers.set(key, value);
    }
  }

  if (options.getTraceparent !== undefined) {
    const traceparent = await options.getTraceparent();

    if (traceparent !== undefined && traceparent.length > 0) {
      headers.set("traceparent", traceparent);
    }
  }

  if (callHeaders !== undefined) {
    for (const [key, value] of Object.entries(callHeaders)) {
      headers.set(key, value);
    }
  }

  return headers;
};

const decodeWireError = <E>(
  wireError: JsonRpcWireError<E> | JsonPrimitive | undefined,
): RpcResult<never, E> => {
  if (typeof wireError !== "object" || wireError === null || Array.isArray(wireError)) {
    return protocolError(-32603, "Invalid JSON-RPC 2.0 error object");
  }

  const { _tag: errorTag, code, message, data } = wireError;

  if (errorTag === "Cause") {
    const reasons = Array.isArray(data)
      ? data
      : typeof data === "object" && data !== null && Array.isArray(data.reasons)
        ? data.reasons
        : undefined;

    const typedError = reasons?.find(
      ({ _tag, error }) => _tag === "Fail" && error !== undefined,
    )?.error;

    return typedError !== undefined
      ? { ok: false, error: { kind: "RpcError", error: typedError } }
      : protocolError(-32603, "Internal error");
  }

  if (typeof code !== "number" || !Number.isInteger(code) || typeof message !== "string") {
    return protocolError(-32603, "Invalid JSON-RPC 2.0 error object");
  }

  return protocolError(code, message);
};

const decodeWireResponse = <A, E>(
  raw: JsonRpcWireValue<A, E>,
  requestId: string,
): RpcResult<A, E> => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw) || raw.jsonrpc !== "2.0") {
    return protocolError(-32603, "Invalid JSON-RPC 2.0 response");
  }

  const hasResult = Object.hasOwn(raw, "result");
  const hasError = Object.hasOwn(raw, "error");

  if (hasResult === hasError) {
    return protocolError(-32603, "Invalid JSON-RPC 2.0 response envelope");
  }

  if (hasError) {
    return raw.id !== requestId && raw.id !== null
      ? protocolError(-32603, "JSON-RPC 2.0 response id mismatch")
      : decodeWireError(raw.error);
  }

  return raw.id !== requestId
    ? protocolError(-32603, "JSON-RPC 2.0 response id mismatch")
    : { ok: true, value: raw.result };
};

const callMethod = async <P, A, E>(
  state: ClientState,
  params?: P,
  callOptions?: ClientCallOptions,
): Promise<RpcResult<A, E>> => {
  const id = state.nextId();
  const effectiveCall = mergeCallOptions(state.callOptions, callOptions);

  const body =
    params === undefined
      ? { jsonrpc: "2.0", id, method: state.methodPath }
      : { jsonrpc: "2.0", id, method: state.methodPath, params };

  const signal = buildSignal(
    effectiveCall?.signal,
    effectiveCall?.timeoutMs ?? state.options.timeoutMs,
  );

  let response: Response;

  try {
    const init: RequestInit = {
      method: "POST",
      headers: await resolveHeaders(state.options, effectiveCall?.headers),
      body: JSON.stringify(body),
    };

    if (state.options.credentials !== undefined) {
      init.credentials = state.options.credentials;
    }

    if (signal !== undefined) {
      init.signal = signal;
    }

    response = await state.fetchFn(state.options.url, init);
  } catch (reason) {
    return transportError(0, formatRejection(reason));
  }

  if (!response.ok) {
    try {
      await response.body?.cancel();
    } catch {}

    return transportError(
      response.status,
      response.statusText || `HTTP ${String(response.status)}`,
    );
  }

  let payload: JsonRpcWireValue<A, E>;

  try {
    payload = parseJsonRpc<A, E>(await response.text());
  } catch (reason) {
    return protocolError(-32700, formatRejection(reason));
  }

  return decodeWireResponse<A, E>(payload, id);
};

function createProxy<Contract>(state: ClientState): ClientProxy<Contract>;
function createProxy<Contract>(state: ClientState): ClientProxy<Contract> | ProxyCallable {
  const children = new Map<string, ClientProxy<Contract> | ProxyCallable>();
  const target: ProxyCallable = (params, callOptions) => callMethod(state, params, callOptions);

  const proxy = new Proxy(target, {
    get(_target, prop) {
      if (typeof prop === "symbol" || RESERVED_KEYS.has(prop)) {
        return undefined;
      }

      const cached = children.get(prop);

      if (cached !== undefined) {
        return cached;
      }

      const nextPath = state.methodPath.length === 0 ? prop : `${state.methodPath}.${prop}`;
      const child = createProxy<Contract>({ ...state, methodPath: nextPath });

      if (children.size < 256) {
        children.set(prop, child);
      }

      return child;
    },
  });

  clientStates.set(proxy, state);

  return proxy;
}

const makeClient = <Contract>(options: ClientOptions): ClientProxy<Contract> => {
  const fetchFn: FetchFn = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  let sequence = 0;

  return createProxy<Contract>({
    options,
    fetchFn,
    nextId: () => String(++sequence),
    methodPath: "",
  });
};

export const Client = {
  make: makeClient,
  withOptions: <Contract>(
    client: ClientProxy<Contract>,
    callOptions: ClientCallOptions,
  ): ClientProxy<Contract> => {
    const state = clientStates.get(client);

    if (state === undefined) {
      throw new Error("Client.withOptions requires a client created by Client.make");
    }

    return createProxy<Contract>({
      ...state,
      callOptions: mergeCallOptions(state.callOptions, callOptions),
    });
  },
  fromRequest: <Contract>(
    request: Pick<Request, "headers"> & { readonly url?: string },
    options: ClientFromRequestOptions,
  ): ClientProxy<Contract> => {
    const canForwardCredentials = (() => {
      if (options.url.startsWith("/")) {
        try {
          const dummyOrigin = "https://conducord.invalid";

          return new URL(options.url, dummyOrigin).origin === dummyOrigin;
        } catch {
          return false;
        }
      }

      try {
        const targetOrigin = new URL(options.url).origin;

        if (targetOrigin === "null") {
          return false;
        }

        if (options.allowedOrigins !== undefined) {
          const isAllowed = options.allowedOrigins.some((origin) => {
            try {
              const normalized = new URL(origin).origin;

              return normalized !== "null" && normalized === targetOrigin;
            } catch {
              return false;
            }
          });

          if (isAllowed) {
            return true;
          }
        }

        if (request.url !== undefined && request.url.length > 0) {
          return new URL(request.url).origin === targetOrigin;
        }
      } catch {
        return false;
      }

      return false;
    })();

    const forwarded: Record<string, string> = {};

    for (const name of SSR_FORWARDED_HEADERS) {
      if ((name === "cookie" || name === "authorization") && !canForwardCredentials) {
        continue;
      }

      const value = request.headers.get(name);

      if (value !== null && value.length > 0) {
        forwarded[name] = value;
      }
    }

    const baseHeaders = options.headers;

    const mergedHeaders =
      baseHeaders === undefined
        ? forwarded
        : typeof baseHeaders === "function"
          ? async (): Promise<ClientHeaderMap> => ({ ...forwarded, ...(await baseHeaders()) })
          : { ...forwarded, ...baseHeaders };

    return makeClient<Contract>({ ...options, headers: mergedHeaders });
  },
} as const;
