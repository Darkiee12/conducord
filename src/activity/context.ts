import { Effect, Option, Predicate, Schema } from "effect";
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

const PostMessageTargetSchema: Schema.Codec<ActivityPostMessageTarget> = Schema.declare(
  (value): value is ActivityPostMessageTarget =>
    Predicate.isObject(value) &&
    Predicate.hasProperty(value, "postMessage") &&
    Predicate.isFunction(value.postMessage),
);

const HostWindowSchema: Schema.Codec<ActivityHostWindow> = Schema.declare(
  (value): value is ActivityHostWindow => {
    if (!Predicate.isObject(value)) {
      return false;
    }

    if (
      !Predicate.hasProperty(value, "location") ||
      !Predicate.isObject(value.location) ||
      !Predicate.hasProperty(value.location, "origin") ||
      !Predicate.isString(value.location.origin) ||
      !Predicate.hasProperty(value.location, "search") ||
      !Predicate.isString(value.location.search)
    ) {
      return false;
    }

    return (
      Predicate.hasProperty(value, "addEventListener") &&
      Predicate.isFunction(value.addEventListener) &&
      Predicate.hasProperty(value, "removeEventListener") &&
      Predicate.isFunction(value.removeEventListener)
    );
  },
);

const GlobalWithHostWindowSchema = Schema.Struct({
  window: HostWindowSchema,
});

const decodeGlobalHostWindow = Schema.decodeUnknownOption(GlobalWithHostWindowSchema);
const isPostMessageTarget = Schema.is(PostMessageTargetSchema);

export const resolveDefaultHostWindow = (): Option.Option<ActivityHostWindow> =>
  Option.map(decodeGlobalHostWindow(globalThis), (decoded) => decoded.window);

export const resolveRpcServerSource = (
  host: ActivityHostWindow,
): Option.Option<readonly [ActivityPostMessageTarget, string]> => {
  const parent = host.parent;

  if (!isPostMessageTarget(parent)) {
    return Option.none();
  }

  const opener = parent.opener;
  const target = isPostMessageTarget(opener) ? opener : parent;
  const referrer = host.document?.referrer;
  const targetOrigin = referrer !== undefined && referrer.length > 0 ? referrer : "*";

  return Option.some([target, targetOrigin] as const);
};

const nonEmptyParam = (params: URLSearchParams, key: string): Option.Option<string> => {
  const value = params.get(key);

  if (value === null || value.length === 0) {
    return Option.none();
  }

  return Option.some(value);
};

const isActivityPlatform = Schema.is(ActivityPlatform);

export const parseActivityContext = (
  clientId: string,
  search: string,
): Effect.Effect<ActivityContext, ActivityNotEmbeddedError> => {
  const params = new URLSearchParams(search);
  const frameId = nonEmptyParam(params, "frame_id");

  if (Option.isNone(frameId)) {
    return Effect.fail(
      new ActivityNotEmbeddedError({
        reason: "Missing required query parameter: frame_id",
      }),
    );
  }

  const instanceId = nonEmptyParam(params, "instance_id");

  if (Option.isNone(instanceId)) {
    return Effect.fail(
      new ActivityNotEmbeddedError({
        reason: "Missing required query parameter: instance_id",
      }),
    );
  }

  const rawPlatform = nonEmptyParam(params, "platform");

  if (Option.isNone(rawPlatform)) {
    return Effect.fail(
      new ActivityNotEmbeddedError({
        reason: "Missing required query parameter: platform",
      }),
    );
  }

  if (!isActivityPlatform(rawPlatform.value)) {
    return Effect.fail(
      new ActivityNotEmbeddedError({
        reason: `Invalid query parameter "platform": "${rawPlatform.value}". Expected "desktop" or "mobile".`,
      }),
    );
  }

  return Effect.succeed({
    clientId,
    frameId: frameId.value,
    instanceId: instanceId.value,
    platform: rawPlatform.value,
    guildId: nonEmptyParam(params, "guild_id"),
    channelId: nonEmptyParam(params, "channel_id"),
    customId: nonEmptyParam(params, "custom_id"),
    referrerId: nonEmptyParam(params, "referrer_id"),
    locationId: nonEmptyParam(params, "location_id"),
    mobileAppVersion: nonEmptyParam(params, "mobile_app_version"),
  });
};

export const isActivityEmbedded = (search?: string): boolean => {
  const resolvedSearch =
    search !== undefined
      ? Option.some(search)
      : Option.map(resolveDefaultHostWindow(), (win) => win.location.search);

  if (Option.isNone(resolvedSearch)) {
    return false;
  }

  const params = new URLSearchParams(resolvedSearch.value);
  const frameId = params.get("frame_id");
  const instanceId = params.get("instance_id");
  const platform = params.get("platform");

  return (
    frameId !== null &&
    frameId.length > 0 &&
    instanceId !== null &&
    instanceId.length > 0 &&
    platform !== null &&
    isActivityPlatform(platform)
  );
};

export const parseMajorMobileVersion = (version: Option.Option<string>): Option.Option<number> => {
  if (Option.isNone(version)) {
    return Option.none();
  }

  const raw = version.value.trim();

  if (raw.length === 0) {
    return Option.none();
  }

  const dotIndex = raw.indexOf(".");
  const majorPart = dotIndex === -1 ? raw : raw.slice(0, dotIndex);

  if (!/^[0-9]+$/.test(majorPart)) {
    return Option.none();
  }

  const major = Number.parseInt(majorPart, 10);

  return Number.isFinite(major) ? Option.some(major) : Option.none();
};
