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
  readonly signal?: AbortSignal;
  readonly headers?: ClientHeaderMap;
  readonly timeoutMs?: number;
}

export type ClientProxy<Contract> = {
  readonly [K in keyof Contract]: Contract[K] extends RpcEndpointSignature<
    infer Payload,
    infer Success,
    infer Error
  >
    ? [Payload] extends [void]
      ? (callOptions?: ClientCallOptions) => Promise<RpcResult<Success, Error>>
      : [Payload] extends [undefined]
        ? (callOptions?: ClientCallOptions) => Promise<RpcResult<Success, Error>>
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

interface CauseReasonEntry<E> {
  readonly _tag?: string;
  readonly error?: E;
}

type CauseData<E> =
  | ReadonlyArray<CauseReasonEntry<E>>
  | { readonly reasons?: ReadonlyArray<CauseReasonEntry<E>> };

interface JsonRpcWireError<E> {
  readonly _tag?: string;
  readonly code: number;
  readonly message: string;
  readonly data?: CauseData<E>;
}

interface JsonRpcEnvelope<A, E> {
  readonly jsonrpc?: string;
  readonly id?: string | number | null;
  readonly result?: A;
  readonly error?: JsonRpcWireError<E>;
}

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

const fail = <E>(error: RpcClientFailure<E>): RpcResult<never, E> => ({ ok: false, error });

const protocolError = <E>(code: number, message: string): RpcResult<never, E> =>
  fail({ kind: "RpcProtocolError", code, message });

const transportError = <E>(status: number, message: string): RpcResult<never, E> =>
  fail({ kind: "RpcTransportError", status, message });

const readTag = (node: { readonly _tag?: string }): string | undefined => node._tag;

const isReasonArray = <E>(data: CauseData<E>): data is ReadonlyArray<CauseReasonEntry<E>> =>
  Array.isArray(data);

const extractCauseFailure = <E>(wireError: JsonRpcWireError<E>): E | undefined => {
  if (readTag(wireError) !== "Cause" || wireError.data === undefined) {
    return undefined;
  }

  const reasons = isReasonArray(wireError.data) ? wireError.data : wireError.data.reasons;

  if (reasons === undefined) {
    return undefined;
  }

  return reasons.find((entry) => readTag(entry) === "Fail" && entry.error !== undefined)?.error;
};

interface MutableClientCallOptions {
  signal?: AbortSignal;
  headers?: ClientHeaderMap;
  timeoutMs?: number;
}

interface RequestSignalHandle {
  readonly signal?: AbortSignal;
  readonly cleanup: () => void;
}

const isHeaderMap = (value: ClientHeaderMap | null | undefined): value is ClientHeaderMap => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  for (const entry of Object.values(value)) {
    if (typeof entry !== "string") {
      return false;
    }
  }

  return true;
};

const extractCallOptions = (
  value: ClientCallOptions | null | undefined,
): ClientCallOptions | undefined => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }

  const keys = Object.keys(value);

  if (
    keys.length === 0 ||
    !keys.every((key) => key === "signal" || key === "headers" || key === "timeoutMs")
  ) {
    return undefined;
  }

  const result: MutableClientCallOptions = {};
  let matched = false;

  if ("signal" in value && value.signal instanceof AbortSignal) {
    result.signal = value.signal;
    matched = true;
  }

  if ("timeoutMs" in value && typeof value.timeoutMs === "number") {
    result.timeoutMs = value.timeoutMs;
    matched = true;
  }

  if ("headers" in value && isHeaderMap(value.headers)) {
    result.headers = value.headers;
    matched = true;
  }

  return matched ? result : undefined;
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

const decodeWireResponse = <A, E>(
  raw: JsonRpcEnvelope<A, E> | null | undefined,
  requestId: string,
): RpcResult<A, E> => {
  if (typeof raw !== "object" || raw === null || raw.jsonrpc !== "2.0") {
    return protocolError(-32700, "Invalid JSON-RPC 2.0 response payload");
  }

  if (raw.error !== undefined) {
    if (raw.id !== requestId && raw.id !== null) {
      return protocolError(-32700, "Invalid JSON-RPC 2.0 response payload");
    }

    const typedError = extractCauseFailure(raw.error);

    if (typedError !== undefined) {
      return fail({ kind: "RpcError", error: typedError });
    }

    if (readTag(raw.error) === "Cause") {
      return protocolError(-32603, "Internal error");
    }

    return protocolError(raw.error.code, raw.error.message);
  }

  if (raw.id !== requestId || raw.result === undefined) {
    return protocolError(-32700, "Invalid JSON-RPC 2.0 response payload");
  }

  return { ok: true, value: raw.result };
};

const formatRejection = (reason: PromiseRejectedResult["reason"]): string =>
  reason instanceof Error ? reason.message : String(reason);

const createRequestSignal = (
  userSignal: AbortSignal | undefined,
  timeoutMs: number | undefined,
): RequestSignalHandle => {
  if (timeoutMs === undefined) {
    return userSignal !== undefined
      ? { signal: userSignal, cleanup: () => undefined }
      : { cleanup: () => undefined };
  }

  const controller = new AbortController();

  const onUserAbort = (): void => {
    controller.abort(userSignal?.reason);
  };

  if (userSignal !== undefined) {
    if (userSignal.aborted) {
      controller.abort(userSignal.reason);

      return { signal: controller.signal, cleanup: () => undefined };
    }

    userSignal.addEventListener("abort", onUserAbort, { once: true });
  }

  const timer = setTimeout(() => {
    controller.abort(new Error(`Request timed out after ${String(timeoutMs)}ms`));
  }, timeoutMs);

  const cleanup = (): void => {
    clearTimeout(timer);

    if (userSignal !== undefined) {
      userSignal.removeEventListener("abort", onUserAbort);
    }
  };

  return { signal: controller.signal, cleanup };
};

const callMethod = async <P, A, E>(
  options: ClientOptions,
  fetchFn: FetchFn,
  nextId: () => string,
  method: string,
  params?: P,
  callOptions?: ClientCallOptions,
): Promise<RpcResult<A, E>> => {
  const id = nextId();

  const body =
    params === undefined ? { jsonrpc: "2.0", id, method } : { jsonrpc: "2.0", id, method, params };

  const effectiveTimeoutMs = callOptions?.timeoutMs ?? options.timeoutMs;
  const { signal, cleanup } = createRequestSignal(callOptions?.signal, effectiveTimeoutMs);

  try {
    let response: Response;

    try {
      const headers = await resolveHeaders(options, callOptions?.headers);

      const init: RequestInit = {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      };

      if (options.credentials !== undefined) {
        init.credentials = options.credentials;
      }

      if (signal !== undefined) {
        init.signal = signal;
      }

      response = await fetchFn(options.url, init);
    } catch (reason) {
      return transportError(0, formatRejection(reason));
    }

    if (!response.ok) {
      return transportError(
        response.status,
        response.statusText || `HTTP ${String(response.status)}`,
      );
    }

    const parseJson: (text: string) => JsonRpcEnvelope<A, E> | null | undefined = JSON.parse;
    let payload: JsonRpcEnvelope<A, E> | null | undefined;

    try {
      const text = await response.text();
      payload = parseJson(text);
    } catch (reason) {
      return protocolError(-32700, formatRejection(reason));
    }

    return decodeWireResponse<A, E>(payload, id);
  } finally {
    cleanup();
  }
};

interface ProxyCallable {
  (first?: never, second?: ClientCallOptions): Promise<RpcResult<never, never>>;
}

function createProxy<Contract>(
  options: ClientOptions,
  fetchFn: FetchFn,
  nextId: () => string,
  methodPath: string,
): ClientProxy<Contract>;
function createProxy<Contract>(
  options: ClientOptions,
  fetchFn: FetchFn,
  nextId: () => string,
  methodPath: string,
): ClientProxy<Contract> | ProxyCallable {
  const children = new Map<string, ClientProxy<Contract> | ProxyCallable>();

  const target: ProxyCallable = (first, second) => {
    if (second !== undefined) {
      return callMethod(options, fetchFn, nextId, methodPath, first, second);
    }

    const detected = extractCallOptions(first);

    if (detected !== undefined) {
      return callMethod(options, fetchFn, nextId, methodPath, undefined, detected);
    }

    return callMethod(options, fetchFn, nextId, methodPath, first);
  };

  return new Proxy(target, {
    get(_target, prop) {
      if (typeof prop === "symbol") {
        return undefined;
      }

      if (RESERVED_KEYS.has(prop)) {
        return undefined;
      }

      const cached = children.get(prop);

      if (cached !== undefined) {
        return cached;
      }

      const nextPath = methodPath.length === 0 ? prop : `${methodPath}.${prop}`;
      const child = createProxy<Contract>(options, fetchFn, nextId, nextPath);

      if (children.size < 256) {
        children.set(prop, child);
      }

      return child;
    },
  });
}

const makeClient = <Contract>(options: ClientOptions): ClientProxy<Contract> => {
  const fetchFn: FetchFn = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  let sequence = 0;

  const nextId = (): string => {
    sequence += 1;

    return String(sequence);
  };

  return createProxy<Contract>(options, fetchFn, nextId, "");
};

export const Client = {
  make: makeClient,
  fromRequest: <Contract>(
    request: Pick<Request, "headers">,
    options: ClientOptions,
  ): ClientProxy<Contract> => {
    const forwarded: Record<string, string> = {};

    for (const name of SSR_FORWARDED_HEADERS) {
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
          ? async (): Promise<ClientHeaderMap> => ({
              ...forwarded,
              ...(await baseHeaders()),
            })
          : {
              ...forwarded,
              ...baseHeaders,
            };

    return makeClient<Contract>({
      ...options,
      headers: mergedHeaders,
    });
  },
} as const;
