import { Effect, Option, Predicate, Schema, SchemaTransformation } from "effect";
import { ActivityPlatform, type ActivityWireMessage } from "./constants.ts";
import { ActivityNotEmbeddedError } from "./errors.ts";
import {
  ActivityChannelIdSchema,
  ActivityClientIdSchema,
  ActivityGuildIdSchema,
  ActivityUserIdSchema,
  type ActivityChannelId,
  type ActivityClientId,
  type ActivityGuildId,
  type ActivityUserId,
} from "./schemas.ts";

export interface ActivityPostMessageTarget {
  readonly postMessage: (message: ActivityWireMessage, targetOrigin: string) => void;
  readonly opener?: ActivityPostMessageTarget | null | undefined;
}

export interface ActivityMessageEventLike {
  readonly origin: string;
  readonly data: unknown;
}

export interface ActivityHostWindow {
  readonly location: {
    readonly origin: string;
    readonly search: string;
  };
  readonly parent?: ActivityPostMessageTarget | null | undefined;
  readonly document?: {
    readonly referrer?: string | undefined;
  };
  readonly addEventListener: (
    type: "message",
    listener: (event: ActivityMessageEventLike) => void,
  ) => void;
  readonly removeEventListener: (
    type: "message",
    listener: (event: ActivityMessageEventLike) => void,
  ) => void;
}

export interface ActivityContext {
  readonly clientId: ActivityClientId;
  readonly frameId: string;
  readonly instanceId: string;
  readonly platform: ActivityPlatform;
  readonly guildId: Option.Option<ActivityGuildId>;
  readonly channelId: Option.Option<ActivityChannelId>;
  readonly customId: Option.Option<string>;
  readonly referrerId: Option.Option<ActivityUserId>;
  readonly locationId: Option.Option<string>;
  readonly mobileAppVersion: Option.Option<string>;
}

export const methodGuard =
  <T>(keys: ReadonlyArray<string>) =>
  (value: unknown): value is T =>
    Predicate.isObject(value) &&
    keys.every((key) => Predicate.hasProperty(value, key) && Predicate.isFunction(value[key]));

const HostLocationSchema = Schema.Struct({
  origin: Schema.String,
  search: Schema.String,
});

const GlobalWithWindowSchema = Schema.Struct({
  window: Schema.Unknown,
});

const isHostLocation = Schema.is(HostLocationSchema);
const isGlobalWithWindow = Schema.is(GlobalWithWindowSchema);
const isPostMessageTarget = methodGuard<ActivityPostMessageTarget>(["postMessage"]);

const hasHostListeners = methodGuard<ActivityHostWindow>([
  "addEventListener",
  "removeEventListener",
]);

const isHostWindow = (value: unknown): value is ActivityHostWindow =>
  hasHostListeners(value) &&
  Predicate.hasProperty(value, "location") &&
  isHostLocation(value.location);

const decodeNonEmptyString = Schema.decodeUnknownOption(Schema.NonEmptyString);
const readParentOpener = Option.liftThrowable((parent: ActivityPostMessageTarget) => parent.opener);

export const resolveDefaultHostWindow = (): Option.Option<ActivityHostWindow> =>
  Option.liftPredicate(isGlobalWithWindow)(globalThis).pipe(
    Option.map((root) => root.window),
    Option.filter(isHostWindow),
  );

export const resolveRpcServerSource = (
  host: ActivityHostWindow,
): Option.Option<readonly [ActivityPostMessageTarget, string]> =>
  Option.fromNullishOr(host.parent).pipe(
    Option.filter(isPostMessageTarget),
    Option.map((parent) => {
      const target = readParentOpener(parent).pipe(
        Option.filter(isPostMessageTarget),
        Option.getOrElse(() => parent),
      );

      const targetOrigin = decodeNonEmptyString(host.document?.referrer).pipe(
        Option.getOrElse(() => "*"),
      );

      return [target, targetOrigin] as const;
    }),
  );

const optionalParam = <A extends string>(schema: Schema.Codec<A, string>) =>
  Schema.OptionFromOptional(Schema.String).pipe(
    Schema.decodeTo(
      Schema.Option(schema),
      SchemaTransformation.transform({
        decode: (value) => Option.filter(value, (entry) => entry.length > 0),
        encode: (value) => value,
      }),
    ),
  );

const OptionalNonEmptyParam = optionalParam(Schema.NonEmptyString);

const ActivityQueryParamsSchema = Schema.Struct({
  frameId: Schema.NonEmptyString,
  instanceId: Schema.NonEmptyString,
  platform: ActivityPlatform,
  guildId: optionalParam(ActivityGuildIdSchema),
  channelId: optionalParam(ActivityChannelIdSchema),
  customId: OptionalNonEmptyParam,
  referrerId: optionalParam(ActivityUserIdSchema),
  locationId: OptionalNonEmptyParam,
  mobileAppVersion: OptionalNonEmptyParam,
}).pipe(
  Schema.encodeKeys({
    frameId: "frame_id",
    instanceId: "instance_id",
    platform: "platform",
    guildId: "guild_id",
    channelId: "channel_id",
    customId: "custom_id",
    referrerId: "referrer_id",
    locationId: "location_id",
    mobileAppVersion: "mobile_app_version",
  }),
);

const ActivityQueryFromSearchParams = Schema.fromURLSearchParams(ActivityQueryParamsSchema);

const decodeActivityQueryEffect = Schema.decodeUnknownEffect(ActivityQueryFromSearchParams);
const decodeActivityQueryOption = Schema.decodeUnknownOption(ActivityQueryFromSearchParams);

const MajorMobileVersionFromString = Schema.Trim.pipe(
  Schema.check(Schema.isPattern(/^[0-9]+(?:\..*)?$/)),
  Schema.decodeTo(
    Schema.FiniteFromString,
    SchemaTransformation.transform({
      decode: (raw) => raw.replace(/\..*$/, ""),
      encode: (major) => major,
    }),
  ),
);

const decodeMajorMobileVersion = Schema.decodeUnknownOption(MajorMobileVersionFromString);

const decodeClientIdEffect = Schema.decodeUnknownEffect(ActivityClientIdSchema);

export const parseActivityContext = (
  clientId: string,
  search: string,
): Effect.Effect<ActivityContext, ActivityNotEmbeddedError> =>
  Effect.all({
    clientId: decodeClientIdEffect(clientId),
    parsed: decodeActivityQueryEffect(new URLSearchParams(search)),
  }).pipe(
    Effect.map(({ clientId: validClientId, parsed }) => ({
      clientId: validClientId,
      ...parsed,
    })),
    Effect.mapError(
      (error) =>
        new ActivityNotEmbeddedError({
          reason: `Invalid embedded activity query parameters: ${error.message}`,
        }),
    ),
  );

export const isActivityEmbedded = (search?: string): boolean => {
  const resolvedSearch =
    search !== undefined
      ? Option.some(search)
      : Option.map(resolveDefaultHostWindow(), (win) => win.location.search);

  return Option.exists(resolvedSearch, (value) =>
    Option.isSome(decodeActivityQueryOption(new URLSearchParams(value))),
  );
};

export const parseMajorMobileVersion = (version: Option.Option<string>): Option.Option<number> =>
  Option.flatMap(version, decodeMajorMobileVersion);
