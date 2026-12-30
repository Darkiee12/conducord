import {
  Context,
  Data,
  Effect,
  HashSet,
  Option,
  Predicate,
  Record as EffectRecord,
  Redacted,
  Schema,
} from "effect";
import type { GuildId } from "effecord/model/guild";
import type { UserId } from "effecord/model/user";
import { scrubDriverErrorReason } from "#analytics/driver";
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

export interface AnalyticsHmacKeyRingConfig {
  readonly activeVersion: string;
  readonly keys: Readonly<Record<string, Redacted.Redacted<string>>>;
}

export class AnalyticsHmacKeyRing extends Context.Service<
  AnalyticsHmacKeyRing,
  AnalyticsHmacKeyRingConfig
>()("conducord/AnalyticsHmacKeyRing") {}

export type AnalyticsPrivacyMode = Data.TaggedEnum<{
  readonly Anonymous: {};
  readonly Hashed: {
    readonly hmacSecret: Redacted.Redacted<string>;
    readonly keyRing?: AnalyticsHmacKeyRingConfig;
    readonly keyVersion?: string;
    readonly includeDistinctId: boolean;
    readonly includeGuildId: boolean;
  };
  readonly Identified: {
    readonly includeDistinctId: boolean;
    readonly includeGuildId: boolean;
  };
}>;

export const AnalyticsPrivacyMode = Data.taggedEnum<AnalyticsPrivacyMode>();

export type AnalyticsFilter<FilterR = never> = (
  envelope: AnalyticsEnvelope,
) => Effect.Effect<Option.Option<AnalyticsEnvelope>, never, FilterR>;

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
  readonly purgeSubject: (distinctId: string) => Effect.Effect<void>;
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

  static readonly purgeSubject = (distinctId: string): Effect.Effect<void> =>
    Effect.serviceOption(Analytics).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.void,
          onSome: (service) => service.purgeSubject(distinctId),
        }),
      ),
    );
}

export const ANALYTICS_REDACT_KEYS: HashSet.HashSet<string> = HashSet.union(
  DEFAULT_REDACT_KEYS,
  HashSet.fromIterable(["content", "message", "email", "ip", "custom_id", "raw_params"]),
);

const MAX_METADATA_KEYS = 32;
const MAX_METADATA_VALUE_LENGTH = 512;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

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

const readRedactedSecret = Option.liftThrowable((secret: Redacted.Redacted<string>) =>
  Redacted.value(secret),
);

const hmacKeyCache = new WeakMap<Redacted.Redacted<string>, Promise<CryptoKey>>();

const getOrImportHmacKey = (
  secret: Redacted.Redacted<string>,
  rawSecret: string,
): Promise<CryptoKey> => {
  const cached = hmacKeyCache.get(secret);

  if (cached !== undefined) {
    return cached;
  }

  const keyPromise = globalThis.crypto.subtle
    .importKey("raw", textEncoder.encode(rawSecret), { name: "HMAC", hash: "SHA-256" }, false, [
      "sign",
    ])
    .catch((error) => {
      hmacKeyCache.delete(secret);
      throw error;
    });

  hmacKeyCache.set(secret, keyPromise);

  return keyPromise;
};

export const hmacSha256Hex = (
  secret: Redacted.Redacted<string>,
  value: string,
): Effect.Effect<Option.Option<string>> => {
  const maybeRaw = readRedactedSecret(secret);

  if (Option.isNone(maybeRaw)) {
    hmacKeyCache.delete(secret);

    return Effect.logWarning("Analytics HMAC secret has been wiped; omitting Hashed identity").pipe(
      Effect.as(Option.none<string>()),
    );
  }

  const rawSecret = maybeRaw.value;

  if (rawSecret.length === 0) {
    return Effect.logWarning("Analytics HMAC secret is empty; omitting Hashed identity").pipe(
      Effect.as(Option.none<string>()),
    );
  }

  return Effect.tryPromise({
    try: async () => {
      const key = await getOrImportHmacKey(secret, rawSecret);
      const sig = await globalThis.crypto.subtle.sign("HMAC", key, textEncoder.encode(value));

      return Option.some(toHex(new Uint8Array(sig)));
    },
    catch: (error) => scrubDriverErrorReason(String(error)),
  }).pipe(
    Effect.catch((reason) =>
      Effect.logWarning("Analytics HMAC signing failed; omitting Hashed identity").pipe(
        Effect.annotateLogs({ reason }),
        Effect.as(Option.none<string>()),
      ),
    ),
  );
};

const resolveKeyRingSecret = (
  ring: AnalyticsHmacKeyRingConfig,
): Effect.Effect<{
  readonly secret: Option.Option<Redacted.Redacted<string>>;
  readonly version: Option.Option<string>;
}> => {
  const version = ring.activeVersion;
  const candidate = EffectRecord.get(ring.keys, version);

  if (Option.isNone(candidate)) {
    return Effect.logWarning(
      "Analytics HMAC keyRing activeVersion not found in keys; omitting Hashed identity",
    ).pipe(
      Effect.annotateLogs({ active_version: version }),
      Effect.as({
        secret: Option.none<Redacted.Redacted<string>>(),
        version: Option.none<string>(),
      }),
    );
  }

  return Effect.succeed({
    secret: candidate,
    version: Option.some(version),
  });
};

export const resolvePurgeSubjectIds = (
  mode: AnalyticsPrivacyMode,
  distinctId: string,
): Effect.Effect<ReadonlyArray<string>> =>
  Effect.gen(function* () {
    if (!AnalyticsPrivacyMode.$is("Hashed")(mode) || SHA256_HEX_RE.test(distinctId)) {
      return [distinctId];
    }

    const keyRingOverride = yield* Effect.serviceOption(AnalyticsHmacKeyRing);
    const secretOverride = yield* Effect.serviceOption(AnalyticsHmacSecret);

    const secrets: Array<Redacted.Redacted<string>> = [];

    if (Option.isSome(keyRingOverride)) {
      for (const secret of EffectRecord.values(keyRingOverride.value.keys)) {
        secrets.push(secret);
      }
    }

    if (mode.keyRing !== undefined) {
      for (const secret of EffectRecord.values(mode.keyRing.keys)) {
        secrets.push(secret);
      }
    }

    if (Option.isSome(secretOverride)) {
      secrets.push(secretOverride.value);
    }

    secrets.push(mode.hmacSecret);

    const targets = new Set<string>();

    for (const secret of secrets) {
      const hashed = yield* hmacSha256Hex(secret, distinctId);

      if (Option.isSome(hashed)) {
        targets.add(hashed.value);
      }
    }

    return Array.from(targets);
  });

const ANONYMOUS_IDENTITY_EFFECT: Effect.Effect<AnalyticsIdentity> = Effect.succeed(
  AnalyticsIdentity.Anonymous(),
);

const EMPTY_HASHED_IDENTITY_EFFECT: Effect.Effect<AnalyticsIdentity> = Effect.succeed(
  AnalyticsIdentity.Hashed({
    distinctHash: Option.none(),
    guildHash: Option.none(),
    keyVersion: Option.none(),
  }),
);

export type CompiledIdentityResolver = (
  userId: Option.Option<UserId>,
  guildId: Option.Option<GuildId>,
) => Effect.Effect<AnalyticsIdentity>;

export const compileIdentityResolver = (mode: AnalyticsPrivacyMode): CompiledIdentityResolver =>
  AnalyticsPrivacyMode.$match(mode, {
    Anonymous: () => () => ANONYMOUS_IDENTITY_EFFECT,
    Identified:
      ({ includeDistinctId, includeGuildId }) =>
      (userId: Option.Option<UserId>, guildId: Option.Option<GuildId>) =>
        Effect.succeed(
          AnalyticsIdentity.Raw({
            userId: includeDistinctId ? userId : Option.none(),
            guildId: includeGuildId ? guildId : Option.none(),
          }),
        ),
    Hashed: (cfg) => {
      const { hmacSecret, includeDistinctId, includeGuildId } = cfg;

      if (!includeDistinctId && !includeGuildId) {
        return () => EMPTY_HASHED_IDENTITY_EFFECT;
      }

      const configuredKeyRing = Option.fromUndefinedOr(cfg.keyRing);
      const configuredKeyVersion = Option.fromUndefinedOr(cfg.keyVersion);

      return (userId: Option.Option<UserId>, guildId: Option.Option<GuildId>) => {
        const targetUserId = includeDistinctId ? userId : Option.none();
        const targetGuildId = includeGuildId ? guildId : Option.none();

        if (Option.isNone(targetUserId) && Option.isNone(targetGuildId)) {
          return EMPTY_HASHED_IDENTITY_EFFECT;
        }

        return Effect.gen(function* () {
          const keyRingOverride = yield* Effect.serviceOption(AnalyticsHmacKeyRing);
          const secretOverride = yield* Effect.serviceOption(AnalyticsHmacSecret);
          const activeRing = Option.orElse(keyRingOverride, () => configuredKeyRing);

          const resolved = Option.isSome(activeRing)
            ? yield* resolveKeyRingSecret(activeRing.value)
            : Option.isSome(secretOverride)
              ? {
                  secret: secretOverride,
                  version: Option.none<string>(),
                }
              : {
                  secret: Option.some(hmacSecret),
                  version: configuredKeyVersion,
                };

          if (Option.isNone(resolved.secret)) {
            return AnalyticsIdentity.Hashed({
              distinctHash: Option.none(),
              guildHash: Option.none(),
              keyVersion: Option.none(),
            });
          }

          const secret = resolved.secret.value;

          const distinctHash = Option.isSome(targetUserId)
            ? yield* hmacSha256Hex(secret, String(targetUserId.value))
            : Option.none();

          const guildHash = Option.isSome(targetGuildId)
            ? yield* hmacSha256Hex(secret, String(targetGuildId.value))
            : Option.none();

          const hasAnyHash = Option.isSome(distinctHash) || Option.isSome(guildHash);

          return AnalyticsIdentity.Hashed({
            distinctHash,
            guildHash,
            keyVersion: hasAnyHash ? resolved.version : Option.none(),
          });
        });
      };
    },
  });

export const resolveAnalyticsIdentity = (
  mode: AnalyticsPrivacyMode,
  userId: Option.Option<UserId>,
  guildId: Option.Option<GuildId>,
): Effect.Effect<AnalyticsIdentity> => compileIdentityResolver(mode)(userId, guildId);
