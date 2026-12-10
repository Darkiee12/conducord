import { Match, Option } from "effect";
import type { ChannelId } from "effecord/model/channel";
import type { GuildId } from "effecord/model/guild";
import {
  interactionChannelId,
  interactionGuildId,
  interactionUser,
} from "effecord/model/interaction";
import type { UserId } from "effecord/model/user";
import type { Invocation } from "#bot/invocation";
import type { DmFallbackPolicy, RateLimitScope } from "./types.js";

export const DEFAULT_KEY_PREFIX = "rl";

export const ROUTE_KEY_PREFIX = "rl:route";

export interface RateLimitKeyResolveOptions {
  readonly scope?: RateLimitScope;
  readonly bucket?: string;
  readonly dmFallback?: DmFallbackPolicy;
  readonly keyPrefix?: string;
}

const formatGlobalKey = (bucket: string, prefix = DEFAULT_KEY_PREFIX): string =>
  `${prefix}:${bucket}:global`;

const formatUserKey = (bucket: string, userId: UserId, prefix = DEFAULT_KEY_PREFIX): string =>
  `${prefix}:${bucket}:u:${String(userId)}`;

const formatGuildKey = (bucket: string, guildId: GuildId, prefix = DEFAULT_KEY_PREFIX): string =>
  `${prefix}:${bucket}:g:${String(guildId)}`;

const formatGuildUserKey = (
  bucket: string,
  guildId: GuildId,
  userId: UserId,
  prefix = DEFAULT_KEY_PREFIX,
): string => `${prefix}:${bucket}:g:${String(guildId)}:u:${String(userId)}`;

const formatChannelKey = (
  bucket: string,
  channelId: ChannelId,
  prefix = DEFAULT_KEY_PREFIX,
): string => `${prefix}:${bucket}:c:${String(channelId)}`;

const formatChannelUserKey = (
  bucket: string,
  channelId: ChannelId,
  userId: UserId,
  prefix = DEFAULT_KEY_PREFIX,
): string => `${prefix}:${bucket}:c:${String(channelId)}:u:${String(userId)}`;

const resolveDmFallbackKey = (
  dmFallback: DmFallbackPolicy,
  bucket: string,
  userId: Option.Option<UserId>,
  prefix: string,
): Option.Option<string> =>
  Match.value(dmFallback).pipe(
    Match.when("bypass", () => Option.none<string>()),
    Match.when("global", () => Option.some(formatGlobalKey(bucket, prefix))),
    Match.when("user", () => Option.map(userId, (id) => formatUserKey(bucket, id, prefix))),
    Match.exhaustive,
  );

const resolveKey = (
  invocation: Invocation,
  options?: RateLimitKeyResolveOptions,
): Option.Option<string> => {
  const scope = options?.scope ?? "guild-user";
  const bucket = options?.bucket ?? invocation.routeKey;
  const dmFallback = options?.dmFallback ?? "user";
  const prefix = options?.keyPrefix ?? DEFAULT_KEY_PREFIX;

  const guildId = interactionGuildId(invocation.interaction);
  const channelId = interactionChannelId(invocation.interaction);
  const userId = Option.map(interactionUser(invocation.interaction), (user) => user.id);

  return Match.value(scope).pipe(
    Match.when("global", () => Option.some(formatGlobalKey(bucket, prefix))),
    Match.when("user", () => Option.map(userId, (id) => formatUserKey(bucket, id, prefix))),
    Match.when("guild", () =>
      Option.match(guildId, {
        onSome: (gid) => Option.some(formatGuildKey(bucket, gid, prefix)),
        onNone: () => resolveDmFallbackKey(dmFallback, bucket, userId, prefix),
      }),
    ),
    Match.when("guild-user", () =>
      Option.match(guildId, {
        onSome: (gid) => Option.map(userId, (uid) => formatGuildUserKey(bucket, gid, uid, prefix)),
        onNone: () => resolveDmFallbackKey(dmFallback, bucket, userId, prefix),
      }),
    ),
    Match.when("channel", () =>
      Option.map(channelId, (cid) => formatChannelKey(bucket, cid, prefix)),
    ),
    Match.when("channel-user", () =>
      Option.flatMap(channelId, (cid) =>
        Option.map(userId, (uid) => formatChannelUserKey(bucket, cid, uid, prefix)),
      ),
    ),
    Match.exhaustive,
  );
};

export const RateLimitKey = {
  DEFAULT_PREFIX: DEFAULT_KEY_PREFIX,
  ROUTE_PREFIX: ROUTE_KEY_PREFIX,
  resolve: resolveKey,
  global: formatGlobalKey,
  user: formatUserKey,
  guild: formatGuildKey,
  guildUser: formatGuildUserKey,
  channel: formatChannelKey,
  channelUser: formatChannelUserKey,
} as const;
