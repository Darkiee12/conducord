import { Clock, Data, type Duration, Effect, Option, Schema } from "effect";
import { resolveTtlMs } from "./store.ts";

const SWR_ENVELOPE_VERSION = 1;

export const CacheStaleStrategy = Schema.Literals(["swr", "revalidate-on-stale"]);

export type CacheStaleStrategy = typeof CacheStaleStrategy.Type;

export type SwrParseResult = Data.TaggedEnum<{
  readonly Envelope: {
    readonly freshUntil: number;
    readonly data: string;
  };
  readonly Legacy: {
    readonly data: string;
  };
  readonly Malformed: {};
}>;

export const SwrParseResult = Data.taggedEnum<SwrParseResult>();

export type ResolvedSwrConfig = Data.TaggedEnum<{
  readonly Disabled: {
    readonly storageTtlMs: Option.Option<number>;
  };
  readonly Enabled: {
    readonly freshTtlMs: number;
    readonly storageTtlMs: Option.Option<number>;
  };
  readonly Invalid: {
    readonly storageTtlMs: Option.Option<number>;
  };
}>;

export const ResolvedSwrConfig = Data.taggedEnum<ResolvedSwrConfig>();

const SwrEnvelopeObjectSchema = Schema.Struct({
  __conducord_swr: Schema.Literal(SWR_ENVELOPE_VERSION),
  freshUntil: Schema.Finite,
  data: Schema.String,
});

const SwrMarkerSchema = Schema.Struct({
  __conducord_swr: Schema.Literal(SWR_ENVELOPE_VERSION),
});

const SwrWireEnvelopeSchema = Schema.fromJsonString(SwrEnvelopeObjectSchema);

const encodeSwrEnvelope = Schema.encodeSync(SwrWireEnvelopeSchema);
const decodeUnknownJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const decodeSwrMarker = Schema.decodeUnknownOption(SwrMarkerSchema);
const decodeSwrEnvelopeObject = Schema.decodeUnknownOption(SwrEnvelopeObjectSchema);

export const parseSwrPayload = (raw: string): SwrParseResult => {
  const parsedOption = decodeUnknownJson(raw);

  if (Option.isNone(parsedOption)) {
    return SwrParseResult.Legacy({ data: raw });
  }

  if (Option.isNone(decodeSwrMarker(parsedOption.value))) {
    return SwrParseResult.Legacy({ data: raw });
  }

  return Option.match(decodeSwrEnvelopeObject(parsedOption.value), {
    onNone: () => SwrParseResult.Malformed(),
    onSome: (envelope) =>
      SwrParseResult.Envelope({
        freshUntil: envelope.freshUntil,
        data: envelope.data,
      }),
  });
};

export const resolveSwrFromMillis = (
  ttlMs: Option.Option<number>,
  staleTtlMs: Option.Option<number>,
  hasStaleTtl: boolean,
): ResolvedSwrConfig => {
  if (!hasStaleTtl) {
    return ResolvedSwrConfig.Disabled({ storageTtlMs: ttlMs });
  }

  if (
    Option.isSome(ttlMs) &&
    ttlMs.value > 0 &&
    Option.isSome(staleTtlMs) &&
    staleTtlMs.value > 0
  ) {
    return ResolvedSwrConfig.Enabled({
      freshTtlMs: ttlMs.value,
      storageTtlMs: Option.some(ttlMs.value + staleTtlMs.value),
    });
  }

  return ResolvedSwrConfig.Invalid({ storageTtlMs: ttlMs });
};

export const resolveSwrConfig = (
  ttl: Duration.Input | undefined,
  staleTtl: Duration.Input | undefined,
): ResolvedSwrConfig =>
  resolveSwrFromMillis(resolveTtlMs(ttl), resolveTtlMs(staleTtl), staleTtl !== undefined);

export const formatSwrPayload = (
  swr: ResolvedSwrConfig,
  encodedJson: string,
): Effect.Effect<string> =>
  ResolvedSwrConfig.$is("Enabled")(swr)
    ? Effect.map(Clock.currentTimeMillis, (now) =>
        encodeSwrEnvelope({
          __conducord_swr: SWR_ENVELOPE_VERSION,
          freshUntil: now + swr.freshTtlMs,
          data: encodedJson,
        }),
      )
    : Effect.succeed(encodedJson);
