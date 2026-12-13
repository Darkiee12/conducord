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

const resolveHeaders = async (options: ClientOptions): Promise<Headers> => {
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

const callMethod = async <P, A, E>(
  options: ClientOptions,
  fetchFn: FetchFn,
  nextId: () => string,
  method: string,
  params?: P,
): Promise<RpcResult<A, E>> => {
  const id = nextId();

  const body =
    params === undefined ? { jsonrpc: "2.0", id, method } : { jsonrpc: "2.0", id, method, params };

  let response: Response;

  try {
    const headers = await resolveHeaders(options);
    response = await fetchFn(options.url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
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
};

interface ProxyCallable {
  (payload?: never): Promise<RpcResult<never, never>>;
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

  const target: ProxyCallable = (payload) =>
    callMethod(options, fetchFn, nextId, methodPath, payload);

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

export const Client = {
  make: <Contract>(options: ClientOptions): ClientProxy<Contract> => {
    const fetchFn: FetchFn = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    let sequence = 0;

    const nextId = (): string => {
      sequence += 1;

      return String(sequence);
    };

    return createProxy<Contract>(options, fetchFn, nextId, "");
  },
} as const;
