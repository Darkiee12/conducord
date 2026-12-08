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

export type ClientProxy<Contract> = {
  readonly [K in keyof Contract]: Contract[K] extends RpcEndpointSignature<
    infer Payload,
    infer Success,
    infer Error
  >
    ? [Payload] extends [void]
      ? () => Promise<RpcResult<Success, Error>>
      : [Payload] extends [undefined]
        ? () => Promise<RpcResult<Success, Error>>
        : (payload: Payload) => Promise<RpcResult<Success, Error>>
    : ClientProxy<Contract[K]>;
};

export interface ClientHeaderMap {
  readonly [key: string]: string;
}

export type FetchFn = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface ClientOptions {
  readonly url: string;
  readonly fetch?: FetchFn;
  readonly headers?: ClientHeaderMap | (() => ClientHeaderMap | Promise<ClientHeaderMap>);
  readonly getTraceparent?: () => string | undefined | Promise<string | undefined>;
}

interface JsonRpcRequestBody<P> {
  readonly jsonrpc: "2.0";
  readonly id: string;
  readonly method: string;
  readonly params?: P;
}

interface CauseReasonEntry<E> {
  readonly _tag?: string;
  readonly error?: E;
}

interface EncodedCausePayload<E> {
  readonly reasons?: ReadonlyArray<CauseReasonEntry<E>>;
}

interface JsonRpcWireError<E> {
  readonly _tag?: string;
  readonly code: number;
  readonly message: string;
  readonly data?: EncodedCausePayload<E> | ReadonlyArray<CauseReasonEntry<E>>;
}

interface JsonRpcWireResponse<A, E> {
  readonly jsonrpc?: string;
  readonly id?: string | number | null;
  readonly result?: A;
  readonly error?: JsonRpcWireError<E>;
}

const isCallable = (
  value: ClientOptions["headers"],
): value is () => ClientHeaderMap | Promise<ClientHeaderMap> =>
  Object.prototype.toString.call(value) === "[object Function]" ||
  Object.prototype.toString.call(value) === "[object AsyncFunction]";

const isStringValue = (value: string | symbol | undefined): value is string =>
  Object.prototype.toString.call(value) === "[object String]";

interface TaggedWireNode {
  readonly _tag?: string;
}

const readTagProperty = (target: TaggedWireNode): string | undefined =>
  isStringValue(target._tag) ? target._tag : undefined;

const extractFailFromReasons = <E>(
  reasons: ReadonlyArray<CauseReasonEntry<E>>,
): { readonly found: true; readonly error: E } | { readonly found: false } => {
  for (const reason of reasons) {
    if (readTagProperty(reason) === "Fail" && "error" in reason && reason.error !== undefined) {
      return { found: true, error: reason.error };
    }
  }

  return { found: false };
};

const extractTypedRpcError = <E>(
  wireError: JsonRpcWireError<E>,
): { readonly found: true; readonly error: E } | { readonly found: false } => {
  if (readTagProperty(wireError) !== "Cause" || !wireError.data) {
    return { found: false };
  }

  if (Array.isArray(wireError.data)) {
    return extractFailFromReasons(wireError.data);
  }

  if ("reasons" in wireError.data && Array.isArray(wireError.data.reasons)) {
    return extractFailFromReasons(wireError.data.reasons);
  }

  return { found: false };
};

const resolveHeaders = async (options: ClientOptions): Promise<Headers> => {
  const headers = new Headers({
    "content-type": "application/json",
  });

  if (options.headers) {
    const resolved = isCallable(options.headers) ? await options.headers() : options.headers;

    for (const key in resolved) {
      if (Object.hasOwn(resolved, key)) {
        const value = resolved[key];

        if (isStringValue(value)) {
          headers.set(key, value);
        }
      }
    }
  }

  if (options.getTraceparent) {
    const traceparent = await options.getTraceparent();

    if (isStringValue(traceparent) && traceparent.length > 0) {
      headers.set("traceparent", traceparent);
    }
  }

  return headers;
};

const parseWireResponse = async <A, E>(
  response: Response,
): Promise<
  | { readonly ok: true; readonly payload: JsonRpcWireResponse<A, E> }
  | { readonly ok: false; readonly message: string }
> => {
  try {
    const parseJson: (text: string) => JsonRpcWireResponse<A, E> = JSON.parse;
    const raw = parseJson(await response.text());

    if (
      Object.prototype.toString.call(raw) === "[object Object]" &&
      (Object.hasOwn(raw, "result") || Object.hasOwn(raw, "error"))
    ) {
      return { ok: true, payload: raw };
    }

    return { ok: false, message: "Invalid JSON-RPC 2.0 response payload" };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
};

const invokeRpcMethod = async <P, A, E>(
  options: ClientOptions,
  nextId: () => string,
  method: string,
  params?: P,
): Promise<RpcResult<A, E>> => {
  const fetchFn = options.fetch ?? globalThis.fetch;
  const headers = await resolveHeaders(options);

  const body: JsonRpcRequestBody<P> =
    params === undefined
      ? { jsonrpc: "2.0", id: nextId(), method }
      : { jsonrpc: "2.0", id: nextId(), method, params };

  let response: Response;

  try {
    response = await fetchFn(options.url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);

    return {
      ok: false,
      error: {
        kind: "RpcTransportError",
        status: 0,
        message,
      },
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      error: {
        kind: "RpcTransportError",
        status: response.status,
        message: response.statusText || `HTTP ${String(response.status)}`,
      },
    };
  }

  const parsedResult = await parseWireResponse<A, E>(response);

  if (!parsedResult.ok) {
    return {
      ok: false,
      error: {
        kind: "RpcProtocolError",
        code: -32700,
        message: parsedResult.message,
      },
    };
  }

  const parsed = parsedResult.payload;

  if (parsed.error) {
    const extracted = extractTypedRpcError(parsed.error);

    if (extracted.found) {
      return {
        ok: false,
        error: {
          kind: "RpcError",
          error: extracted.error,
        },
      };
    }

    return {
      ok: false,
      error: {
        kind: "RpcProtocolError",
        code: parsed.error.code,
        message: parsed.error.message,
      },
    };
  }

  if (!("result" in parsed) || parsed.result === undefined) {
    return {
      ok: false,
      error: {
        kind: "RpcProtocolError",
        code: -32603,
        message: "Missing result in JSON-RPC 2.0 response",
      },
    };
  }

  return {
    ok: true,
    value: parsed.result,
  };
};

interface ProxyTarget {
  (): void;
}

function makeNamespaceProxy<U extends object>(
  options: ClientOptions,
  nextId: () => string,
  segments: ReadonlyArray<string>,
): U;
function makeNamespaceProxy(
  options: ClientOptions,
  nextId: () => string,
  segments: ReadonlyArray<string>,
): ProxyTarget {
  const target: ProxyTarget = () => {};

  return new Proxy(target, {
    get(_target, prop) {
      if (!isStringValue(prop) || prop === "then") {
        return undefined;
      }

      return makeNamespaceProxy<ProxyTarget>(options, nextId, [...segments, prop]);
    },
    apply(_target, _thisArg, argList) {
      const method = segments.join(".");
      const hasPayload = argList.length > 0;

      return hasPayload
        ? invokeRpcMethod(options, nextId, method, argList[0])
        : invokeRpcMethod(options, nextId, method);
    },
  });
}

export const Client = {
  make: <Contract extends object>(options: ClientOptions): ClientProxy<Contract> => {
    let counter = 0;

    const nextId = (): string => {
      counter += 1;

      return String(counter);
    };

    return makeNamespaceProxy<ClientProxy<Contract>>(options, nextId, []);
  },
} as const;
