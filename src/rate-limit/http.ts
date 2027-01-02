import { Array as Arr, Clock, Data, DateTime, Duration, Effect, Match, Option } from "effect";
import { type RateLimitTelemetryOutcome, TelemetryEvent, TelemetrySink } from "#observability";
import { Headers, HttpServerRequest, HttpServerResponse } from "effect/http";
import type { RateLimitStoreError } from "./errors.ts";
import { RateLimitStore } from "./store.ts";
import {
  RateLimitResult,
  type HttpProxyTrust,
  type RateLimitConsumeMode,
  type StoreFailureMode,
} from "./types.ts";

export const DEFAULT_HTTP_RATE_LIMIT_KEY_PREFIX = "rl:http";

const emitHttpRateLimitTelemetry = (
  bucket: string,
  outcome: RateLimitTelemetryOutcome,
  retryAfterMs: Option.Option<number>,
): Effect.Effect<void> =>
  Effect.flatMap(Effect.serviceOption(TelemetrySink), (maybeSink) =>
    Option.isNone(maybeSink)
      ? Effect.void
      : Effect.flatMap(DateTime.now, (timestamp) =>
          maybeSink.value.emit(
            TelemetryEvent.RateLimitChecked({
              surface: "http",
              bucket,
              outcome,
              retryAfterMs,
              guildId: Option.none(),
              userId: Option.none(),
              timestamp,
            }),
          ),
        ),
  );

export interface RateLimitCheckPolicy {
  readonly window: Duration.Input;
  readonly limit?: number;
  readonly keyPrefix?: string;
  readonly mode?: RateLimitConsumeMode;
}

export type LimitedRateLimitResult = Extract<RateLimitResult, { readonly _tag: "Limited" }>;

export interface HttpClientKeyOptions {
  readonly trustProxy?: HttpProxyTrust;
  readonly trustedProxyHops?: number;
}

export interface HttpRateLimitMiddlewareOptions<KeyE = never, KeyR = never> {
  readonly window: Duration.Input;
  readonly limit?: number;
  readonly keyPrefix?: string;
  readonly trustProxy?: HttpProxyTrust;
  readonly trustedProxyHops?: number;
  readonly keyResolver?: (
    request: HttpServerRequest.HttpServerRequest,
  ) => Option.Option<string> | Effect.Effect<Option.Option<string>, KeyE, KeyR>;
  readonly onStoreError?: StoreFailureMode;
  readonly includeHeaders?: boolean;
  readonly onLimited?: (
    result: LimitedRateLimitResult,
    request: HttpServerRequest.HttpServerRequest,
  ) => HttpServerResponse.HttpServerResponse;
}

type HttpRateLimitOutcome = Data.TaggedEnum<{
  readonly Checked: { readonly result: RateLimitResult };
  readonly FailOpen: {};
  readonly FailClosed: {};
}>;

const HttpRateLimitOutcome = Data.taggedEnum<HttpRateLimitOutcome>();

const decodeWindowMs = (window: Duration.Input): Option.Option<number> =>
  Duration.fromInput(window).pipe(
    Option.map(Duration.toMillis),
    Option.filter((ms) => Number.isFinite(ms) && ms > 0),
  );

const formatPrefixedKey = (keyPrefix: string | undefined, key: string): string =>
  Option.match(
    Option.fromUndefinedOr(keyPrefix).pipe(Option.filter((prefix) => prefix.length > 0)),
    {
      onNone: () => key,
      onSome: (prefix) => `${prefix}:${key}`,
    },
  );

export const checkRateLimit = (
  key: string,
  policy: RateLimitCheckPolicy,
): Effect.Effect<RateLimitResult, RateLimitStoreError, RateLimitStore> =>
  Effect.gen(function* () {
    const rawLimit = policy.limit ?? 1;
    const windowMsOption = decodeWindowMs(policy.window);

    if (!Number.isFinite(rawLimit) || Option.isNone(windowMsOption)) {
      const now = yield* Clock.currentTimeMillis;

      return RateLimitResult.Allowed({
        limit: 0,
        remaining: 0,
        resetAtMs: now,
      });
    }

    const limit = Math.floor(rawLimit);

    if (limit <= 0) {
      const now = yield* Clock.currentTimeMillis;

      return RateLimitResult.Allowed({
        limit: 0,
        remaining: 0,
        resetAtMs: now,
      });
    }

    const store = yield* RateLimitStore;
    const effectiveKey = formatPrefixedKey(policy.keyPrefix, key);

    if (policy.mode !== undefined) {
      return yield* store.consume(effectiveKey, limit, windowMsOption.value, {
        mode: policy.mode,
      });
    }

    return yield* store.consume(effectiveKey, limit, windowMsOption.value);
  });

export const formatRateLimitHeaders = (result: RateLimitResult): Readonly<Record<string, string>> =>
  RateLimitResult.$match(result, {
    Allowed: (allowed) => ({
      "X-RateLimit-Limit": String(allowed.limit),
      "X-RateLimit-Remaining": String(allowed.remaining),
      "X-RateLimit-Reset": String(Math.ceil(allowed.resetAtMs / 1000)),
    }),
    Limited: (limited) => ({
      "X-RateLimit-Limit": String(limited.limit),
      "X-RateLimit-Remaining": "0",
      "X-RateLimit-Reset": String(Math.ceil(limited.resetAtMs / 1000)),
      "Retry-After": String(Math.max(1, Math.ceil(limited.retryAfterMs / 1000))),
    }),
  });

const IPV4_OR_V6_CHARS = /^[0-9a-fA-F.:]+$/;

const normalizeIpCandidate = (raw: string): Option.Option<string> => {
  const trimmed = raw.trim();

  if (trimmed.length === 0) {
    return Option.none();
  }

  let candidate = trimmed;

  if (candidate.startsWith("[")) {
    const closeBracket = candidate.indexOf("]");

    if (closeBracket <= 1) {
      return Option.none();
    }

    candidate = candidate.slice(1, closeBracket);
  } else {
    const colonCount = candidate.split(":").length - 1;

    if (colonCount === 1) {
      const colonIdx = candidate.indexOf(":");
      candidate = candidate.slice(0, colonIdx);
    }
  }

  if (candidate.length === 0 || candidate.length > 45 || !IPV4_OR_V6_CHARS.test(candidate)) {
    return Option.none();
  }

  return Option.some(candidate);
};

const readHeaderTrimmed = (
  request: HttpServerRequest.HttpServerRequest,
  name: string,
): Option.Option<string> =>
  Headers.get(request.headers, name).pipe(
    Option.map((value) => value.trim()),
    Option.filter((value) => value.length > 0),
  );

const readRemoteAddress = (request: HttpServerRequest.HttpServerRequest): Option.Option<string> =>
  request.remoteAddress.pipe(Option.flatMap(normalizeIpCandidate));

const readForwardedForIp = (
  request: HttpServerRequest.HttpServerRequest,
  trustedProxyHops: number,
): Option.Option<string> => {
  if (!Number.isFinite(trustedProxyHops)) {
    return Option.none();
  }

  const hops = Math.floor(trustedProxyHops);

  if (hops < 1) {
    return Option.none();
  }

  return readHeaderTrimmed(request, "x-forwarded-for").pipe(
    Option.flatMap((header) => {
      const entries = header
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);

      const targetIndex = entries.length - hops;

      return targetIndex >= 0
        ? Arr.get(entries, targetIndex).pipe(Option.flatMap(normalizeIpCandidate))
        : Option.none();
    }),
  );
};

export const extractHttpClientKey = (
  request: HttpServerRequest.HttpServerRequest,
  options?: HttpClientKeyOptions,
): Option.Option<string> => {
  const trustProxy: HttpProxyTrust = options?.trustProxy ?? "none";
  const trustedProxyHops = options?.trustedProxyHops ?? 1;

  return Match.value(trustProxy).pipe(
    Match.when("none", () => readRemoteAddress(request)),
    Match.when("cloudflare", () =>
      Option.orElse(
        readHeaderTrimmed(request, "cf-connecting-ip").pipe(Option.flatMap(normalizeIpCandidate)),
        () => readRemoteAddress(request),
      ),
    ),
    Match.when("x-forwarded-for", () =>
      Option.orElse(readForwardedForIp(request, trustedProxyHops), () =>
        readRemoteAddress(request),
      ),
    ),
    Match.when("x-real-ip", () =>
      Option.orElse(
        readHeaderTrimmed(request, "x-real-ip").pipe(Option.flatMap(normalizeIpCandidate)),
        () => readRemoteAddress(request),
      ),
    ),
    Match.exhaustive,
  );
};

const resolveHttpKey = <KeyE, KeyR>(
  value: Option.Option<string> | Effect.Effect<Option.Option<string>, KeyE, KeyR>,
): Effect.Effect<Option.Option<string>, KeyE, KeyR> =>
  Effect.isEffect(value) ? value : Effect.succeed(value);

export const createHttpRateLimitMiddleware = <KeyE = never, KeyR = never>(
  options: HttpRateLimitMiddlewareOptions<KeyE, KeyR>,
) => {
  const keyPrefix = options.keyPrefix ?? DEFAULT_HTTP_RATE_LIMIT_KEY_PREFIX;
  const onStoreError = options.onStoreError ?? "fail-open";
  const includeHeaders = options.includeHeaders ?? true;
  const trustProxy: HttpProxyTrust = options.trustProxy ?? "none";

  const clientKeyOptions: HttpClientKeyOptions = Option.match(
    Option.fromUndefinedOr(options.trustedProxyHops),
    {
      onNone: () => ({ trustProxy }),
      onSome: (trustedProxyHops) => ({ trustProxy, trustedProxyHops }),
    },
  );

  const keyResolverOption = Option.fromUndefinedOr(options.keyResolver);
  const limitOption = Option.fromUndefinedOr(options.limit);
  const onLimitedOption = Option.fromUndefinedOr(options.onLimited);

  return <E, R>(
    httpEffect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  ): Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    E | KeyE,
    R | KeyR | RateLimitStore | HttpServerRequest.HttpServerRequest
  > =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;

      const keyOption = yield* Option.match(keyResolverOption, {
        onSome: (resolver) => resolveHttpKey(resolver(request)),
        onNone: () =>
          Option.match(extractHttpClientKey(request, clientKeyOptions), {
            onSome: (key) => Effect.succeedSome(key),
            onNone: () =>
              Effect.logWarning(
                "HTTP rate limit could not resolve client IP; falling back to shared unknown key",
              ).pipe(
                Effect.annotateLogs({ trust_proxy: trustProxy }),
                Effect.as(Option.some("unknown")),
              ),
          }),
      });

      if (Option.isNone(keyOption)) {
        return yield* httpEffect;
      }

      const policy: RateLimitCheckPolicy = Option.match(limitOption, {
        onSome: (limit) => ({ window: options.window, limit, keyPrefix, mode: "counter" }),
        onNone: () => ({ window: options.window, keyPrefix, mode: "counter" }),
      });

      const outcome = yield* checkRateLimit(keyOption.value, policy).pipe(
        Effect.map((result): HttpRateLimitOutcome => HttpRateLimitOutcome.Checked({ result })),
        Effect.catchTag("RateLimitStoreError", (storeError) =>
          Match.value(onStoreError).pipe(
            Match.when("fail-open", () =>
              Effect.logWarning(
                "HTTP rate limit store error; failing open",
                storeError.reason,
              ).pipe(
                Effect.annotateLogs({
                  operation: storeError.operation,
                  rate_limit_key: storeError.key,
                }),
                Effect.as<HttpRateLimitOutcome>(HttpRateLimitOutcome.FailOpen()),
              ),
            ),
            Match.when("fail-closed", () =>
              Effect.logError(
                "HTTP rate limit store error; failing closed",
                storeError.reason,
              ).pipe(
                Effect.annotateLogs({
                  operation: storeError.operation,
                  rate_limit_key: storeError.key,
                }),
                Effect.as<HttpRateLimitOutcome>(HttpRateLimitOutcome.FailClosed()),
              ),
            ),
            Match.exhaustive,
          ),
        ),
      );

      const telemetryBucket = keyPrefix.length > 0 ? keyPrefix : "http";

      return yield* HttpRateLimitOutcome.$match(outcome, {
        FailOpen: () =>
          emitHttpRateLimitTelemetry(telemetryBucket, "fail-open", Option.none()).pipe(
            Effect.andThen(httpEffect),
          ),
        FailClosed: () =>
          emitHttpRateLimitTelemetry(telemetryBucket, "fail-closed", Option.none()).pipe(
            Effect.as(
              HttpServerResponse.text("Rate limit service is temporarily unavailable.", {
                status: 503,
              }),
            ),
          ),
        Checked: ({ result }) =>
          RateLimitResult.$match(result, {
            Limited: (limited) =>
              emitHttpRateLimitTelemetry(
                telemetryBucket,
                "limited",
                Option.some(limited.retryAfterMs),
              ).pipe(
                Effect.as(
                  Option.match(onLimitedOption, {
                    onSome: (onLimited) => onLimited(limited, request),
                    onNone: () =>
                      includeHeaders
                        ? HttpServerResponse.text("Too Many Requests", {
                            status: 429,
                            headers: formatRateLimitHeaders(limited),
                          })
                        : HttpServerResponse.text("Too Many Requests", {
                            status: 429,
                          }),
                  }),
                ),
              ),
            Allowed: (allowed) =>
              emitHttpRateLimitTelemetry(telemetryBucket, "allowed", Option.none()).pipe(
                Effect.andThen(
                  Effect.map(httpEffect, (response) =>
                    includeHeaders
                      ? HttpServerResponse.setHeaders(response, formatRateLimitHeaders(allowed))
                      : response,
                  ),
                ),
              ),
          }),
      });
    });
};
