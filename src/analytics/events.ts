import { Data, type DateTime, Match, Option, Schema } from "effect";
import type { GuildId } from "effecord/model/guild";
import type { UserId } from "effecord/model/user";
import {
  CacheTelemetryOperation,
  CacheTelemetryOutcome,
  RateLimitTelemetryOutcome,
  RateLimitTelemetrySurface,
  TaskTelemetryOutcome,
  TaskTelemetryTrigger,
  TelemetryEvent,
  TelemetryInvocationKind,
  TelemetryOutcome,
  type TelemetryEventName,
  type TelemetryMetadata,
  type TelemetryPrimitive,
  type TelemetryPropertyValue,
} from "#observability";

export {
  CacheTelemetryOperation,
  CacheTelemetryOutcome,
  RateLimitTelemetryOutcome,
  RateLimitTelemetrySurface,
  TaskTelemetryOutcome,
  TaskTelemetryTrigger,
  TelemetryEvent,
  TelemetryInvocationKind,
  TelemetryOutcome,
  type TelemetryEventName,
  type TelemetryMetadata,
  type TelemetryPrimitive,
  type TelemetryPropertyValue,
};

export type AnalyticsEventName<
  PluginId extends string = string,
  Suffix extends string = string,
> = TelemetryEventName<PluginId, Suffix>;

export const AnalyticsInvocationKind = TelemetryInvocationKind;

export type AnalyticsInvocationKind = TelemetryInvocationKind;

export const AnalyticsOutcome = TelemetryOutcome;

export type AnalyticsOutcome = TelemetryOutcome;

export type AnalyticsPrimitive = TelemetryPrimitive;

export type AnalyticsPropertyValue = TelemetryPropertyValue;

export type AnalyticsMetadata = TelemetryMetadata;

export type AnalyticsIdentity = Data.TaggedEnum<{
  readonly Anonymous: {};
  readonly Hashed: {
    readonly distinctHash: Option.Option<string>;
    readonly guildHash: Option.Option<string>;
  };
  readonly Raw: {
    readonly userId: Option.Option<UserId>;
    readonly guildId: Option.Option<GuildId>;
  };
}>;

export const AnalyticsIdentity = Data.taggedEnum<AnalyticsIdentity>();

export interface AnalyticsEnvelope {
  readonly id: string;
  readonly timestamp: DateTime.Utc;
  readonly identity: AnalyticsIdentity;
  readonly traceId: Option.Option<string>;
  readonly metadata: AnalyticsMetadata;
  readonly event: TelemetryEvent;
}

export interface AnalyticsEventDefinition<
  PluginId extends string = string,
  Suffix extends string = string,
  A = Schema.JsonObject,
  I extends Schema.JsonObject = Schema.JsonObject,
> {
  readonly pluginId: PluginId;
  readonly suffix: Suffix;
  readonly event: AnalyticsEventName<PluginId, Suffix>;
  readonly schema: Schema.Codec<A, I, never, never>;
}

export const AnalyticsEvent = {
  define: <
    const PluginId extends string,
    const Suffix extends string,
    A,
    I extends Schema.JsonObject = Schema.JsonObject,
  >(options: {
    readonly pluginId: PluginId;
    readonly suffix: Suffix;
    readonly schema: Schema.Codec<A, I, never, never>;
  }): AnalyticsEventDefinition<PluginId, Suffix, A, I> => ({
    pluginId: options.pluginId,
    suffix: options.suffix,
    event: `${options.pluginId}:${options.suffix}`,
    schema: options.schema,
  }),

  decodeOption: <PluginId extends string, Suffix extends string, A, I extends Schema.JsonObject>(
    definition: AnalyticsEventDefinition<PluginId, Suffix, A, I>,
    envelope: AnalyticsEnvelope,
  ): Option.Option<A> =>
    Match.value(envelope.event).pipe(
      Match.tag("Custom", (custom) =>
        custom.event === definition.event
          ? Schema.decodeUnknownOption(definition.schema)(custom.payload)
          : Option.none(),
      ),
      Match.orElse(() => Option.none()),
    ),
} as const;
