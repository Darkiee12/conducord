import {
  Context,
  Data,
  Effect,
  HashSet,
  Match,
  Option,
  Predicate,
  Record as EffectRecord,
  Redacted,
  Schema,
} from "effect";
import type { GuildId } from "effecord/model/guild";
import type { UserId } from "effecord/model/user";
import {
  AnalyticsIdentity,
  type AnalyticsEnvelope,
  type AnalyticsEventDefinition,
  type AnalyticsMetadata,
  type AnalyticsPrimitive,
  type AnalyticsPropertyValue,
} from "#analytics/events";
import {
  CurrentTelemetryRun,
  DEFAULT_REDACT_KEYS,
  redactValue,
  type TelemetryRunHandle,
} from "#observability";

export const AnalyticsDisabled = Context.Reference<boolean>("conducord/AnalyticsDisabled", {
  defaultValue: () => false,
});

export class AnalyticsHmacSecret extends Context.Service<
  AnalyticsHmacSecret,
  Redacted.Redacted<string>
>()("conducord/AnalyticsHmacSecret") {}

export type AnalyticsPrivacyMode = Data.TaggedEnum<{
  readonly Anonymous: {};
  readonly Hashed: {
    readonly hmacSecret: Redacted.Redacted<string>;
    readonly includeDistinctId: boolean;
    readonly includeGuildId: boolean;
  };
  readonly Identified: {
    readonly includeDistinctId: boolean;
    readonly includeGuildId: boolean;
  };
}>;

export const AnalyticsPrivacyMode = Data.taggedEnum<AnalyticsPrivacyMode>();

export type AnalyticsFilter = (envelope: AnalyticsEnvelope) => Option.Option<AnalyticsEnvelope>;

export interface AnalyticsTrackOptions {
  readonly guildId?: Option.Option<GuildId>;
  readonly userId?: Option.Option<UserId>;
}

export interface AnalyticsService {
  readonly track: <PluginId extends string, Suffix extends string, A, I extends Schema.JsonObject>(
    definition: AnalyticsEventDefinition<PluginId, Suffix, A, I>,
    payload: A,
    options?: AnalyticsTrackOptions,
  ) => Effect.Effect<void>;
  readonly flush: Effect.Effect<void>;
}

export class Analytics extends Context.Service<Analytics, AnalyticsService>()(
  "conducord/Analytics",
) {
  static readonly currentRun: Effect.Effect<Option.Option<TelemetryRunHandle>> =
    Effect.serviceOption(CurrentTelemetryRun).pipe(Effect.map(Option.flatten));

  static readonly withNoAnalytics = <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> => Effect.provideService(effect, AnalyticsDisabled, true);

  static readonly track = <
    PluginId extends string,
    Suffix extends string,
    A,
    I extends Schema.JsonObject,
  >(
    definition: AnalyticsEventDefinition<PluginId, Suffix, A, I>,
    payload: A,
    options?: AnalyticsTrackOptions,
  ): Effect.Effect<void> =>
    Effect.serviceOption(Analytics).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.void,
          onSome: (service) => service.track(definition, payload, options),
        }),
      ),
    );

  static readonly flush: Effect.Effect<void> = Effect.serviceOption(Analytics).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.void,
        onSome: (service) => service.flush,
      }),
    ),
  );
}

const ANALYTICS_REDACT_KEYS: HashSet.HashSet<string> = HashSet.union(
  DEFAULT_REDACT_KEYS,
  HashSet.fromIterable(["content", "message", "email", "ip", "custom_id", "raw_params"]),
);

const MAX_METADATA_KEYS = 32;
const MAX_METADATA_VALUE_LENGTH = 512;

const clampPrimitive = (value: AnalyticsPrimitive): AnalyticsPrimitive =>
  Predicate.isString(value) && value.length > MAX_METADATA_VALUE_LENGTH
    ? value.slice(0, MAX_METADATA_VALUE_LENGTH)
    : value;

const isTelemetryPrimitive = (value: AnalyticsPropertyValue): value is AnalyticsPrimitive =>
  Predicate.isString(value) ||
  Predicate.isNumber(value) ||
  Predicate.isBoolean(value) ||
  Predicate.isNull(value);

const sanitizePropertyValue = (
  key: string,
  value: AnalyticsPropertyValue,
): AnalyticsPropertyValue => {
  if (HashSet.has(ANALYTICS_REDACT_KEYS, key.toLowerCase())) {
    return redactValue(key, value, ANALYTICS_REDACT_KEYS);
  }

  if (isTelemetryPrimitive(value)) {
    return clampPrimitive(value);
  }

  return value.map(clampPrimitive);
};

export const sanitizeAnalyticsMetadata = (raw: AnalyticsMetadata): AnalyticsMetadata => {
  if (EffectRecord.isEmptyRecord(raw)) {
    return raw;
  }

  const sanitized: Record<string, AnalyticsPropertyValue> = {};
  let count = 0;

  for (const [key, value] of EffectRecord.toEntries(raw)) {
    if (count >= MAX_METADATA_KEYS) {
      break;
    }

    sanitized[key] = sanitizePropertyValue(key, value);
    count += 1;
  }

  return sanitized;
};

const textEncoder = new TextEncoder();

const toHex = (bytes: Uint8Array): string => {
  let out = "";

  for (const byte of bytes) {
    out += byte.toString(16).padStart(2, "0");
  }

  return out;
};

export const hmacSha256Hex = (
  secret: Redacted.Redacted<string>,
  value: string,
): Effect.Effect<string> =>
  Effect.promise(async () => {
    const key = await globalThis.crypto.subtle.importKey(
      "raw",
      textEncoder.encode(Redacted.value(secret)),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );

    const sig = await globalThis.crypto.subtle.sign("HMAC", key, textEncoder.encode(value));

    return toHex(new Uint8Array(sig));
  });

export const resolveAnalyticsIdentity = (
  mode: AnalyticsPrivacyMode,
  userId: Option.Option<UserId>,
  guildId: Option.Option<GuildId>,
): Effect.Effect<AnalyticsIdentity> =>
  Effect.gen(function* () {
    const secretOverride = yield* Effect.serviceOption(AnalyticsHmacSecret);

    return yield* Match.value(mode).pipe(
      Match.tag("Anonymous", () => Effect.succeed(AnalyticsIdentity.Anonymous())),
      Match.tag("Identified", (cfg) =>
        Effect.succeed(
          AnalyticsIdentity.Raw({
            userId: cfg.includeDistinctId ? userId : Option.none(),
            guildId: cfg.includeGuildId ? guildId : Option.none(),
          }),
        ),
      ),
      Match.tag("Hashed", (cfg) =>
        Effect.gen(function* () {
          const activeSecret = Option.getOrElse(secretOverride, () => cfg.hmacSecret);

          const distinctHash =
            cfg.includeDistinctId && Option.isSome(userId)
              ? Option.some(yield* hmacSha256Hex(activeSecret, String(userId.value)))
              : Option.none();

          const guildHash =
            cfg.includeGuildId && Option.isSome(guildId)
              ? Option.some(yield* hmacSha256Hex(activeSecret, String(guildId.value)))
              : Option.none();

          return AnalyticsIdentity.Hashed({ distinctHash, guildHash });
        }),
      ),
      Match.exhaustive,
    );
  });
