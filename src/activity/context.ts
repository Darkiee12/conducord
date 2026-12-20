import { Effect, Option, Predicate, Schema, SchemaTransformation } from "effect";
import { ActivityPlatform, type ActivityWireMessage } from "./constants.ts";
import { ActivityNotEmbeddedError } from "./errors.ts";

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
  readonly clientId: string;
  readonly frameId: string;
  readonly instanceId: string;
  readonly platform: ActivityPlatform;
  readonly guildId: Option.Option<string>;
  readonly channelId: Option.Option<string>;
  readonly customId: Option.Option<string>;
  readonly referrerId: Option.Option<string>;
  readonly locationId: Option.Option<string>;
  readonly mobileAppVersion: Option.Option<string>;
}

const PostMessageFnSchema = Schema.declare(
  (value): value is ActivityPostMessageTarget["postMessage"] => Predicate.isFunction(value),
);

const AddEventListenerFnSchema = Schema.declare(
  (value): value is ActivityHostWindow["addEventListener"] => Predicate.isFunction(value),
);

const RemoveEventListenerFnSchema = Schema.declare(
  (value): value is ActivityHostWindow["removeEventListener"] => Predicate.isFunction(value),
);

const PostMessageTargetSchema = Schema.Struct({
  postMessage: PostMessageFnSchema,
});

const HostWindowSchema = Schema.Struct({
  location: Schema.Struct({
    origin: Schema.String,
    search: Schema.String,
  }),
  addEventListener: AddEventListenerFnSchema,
  removeEventListener: RemoveEventListenerFnSchema,
});

const GlobalWithWindowSchema = Schema.Struct({
  window: Schema.Unknown,
});

const isPostMessageTarget = Schema.is(PostMessageTargetSchema);
const isHostWindow = Schema.is(HostWindowSchema);
const isGlobalWithWindow = Schema.is(GlobalWithWindowSchema);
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

const OptionalNonEmptyParam = Schema.OptionFromOptional(Schema.String).pipe(
  Schema.decodeTo(
    Schema.Option(Schema.NonEmptyString),
    SchemaTransformation.transform({
      decode: (value) => Option.filter(value, (entry) => entry.length > 0),
      encode: (value) => value,
    }),
  ),
);

const ActivityQueryParamsSchema = Schema.Struct({
  frameId: Schema.NonEmptyString,
  instanceId: Schema.NonEmptyString,
  platform: ActivityPlatform,
  guildId: OptionalNonEmptyParam,
  channelId: OptionalNonEmptyParam,
  customId: OptionalNonEmptyParam,
  referrerId: OptionalNonEmptyParam,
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

export const parseActivityContext = (
  clientId: string,
  search: string,
): Effect.Effect<ActivityContext, ActivityNotEmbeddedError> =>
  decodeActivityQueryEffect(new URLSearchParams(search)).pipe(
    Effect.map((parsed) => ({
      clientId,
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
