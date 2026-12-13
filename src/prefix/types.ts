import { Context, type Effect, type Option, type Ref } from "effect";
import type { ChannelId } from "effecord/model/channel";
import type { GuildId } from "effecord/model/guild";
import type { GatewayMessage } from "effecord/model/message";
import type { UserId } from "effecord/model/user";

export type PrefixMessage = typeof GatewayMessage.Type;

export interface PrefixInvocationData {
  readonly commandName: string;
  readonly matchedPrefix: string;
  readonly isMentionPrefix: boolean;
  readonly message: PrefixMessage;
  readonly guildId: Option.Option<GuildId>;
  readonly channelId: ChannelId;
  readonly authorId: UserId;
  readonly rawArgs: ReadonlyArray<string>;
}

export class PrefixInvocation extends Context.Service<PrefixInvocation, PrefixInvocationData>()(
  "conducord/PrefixInvocation",
) {}

export interface PrefixBotUserStateService {
  readonly botUserId: Ref.Ref<Option.Option<UserId>>;
}

export class PrefixBotUserState extends Context.Service<
  PrefixBotUserState,
  PrefixBotUserStateService
>()("conducord/PrefixBotUserState") {}

export type PrefixResolverResult = Option.Option<string> | ReadonlyArray<string>;

export type PrefixResolver<E = never, R = never> = (
  guildId: Option.Option<GuildId>,
) => Effect.Effect<PrefixResolverResult, E, R>;
