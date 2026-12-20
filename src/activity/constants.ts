import { Schema } from "effect";

export const ActivityOpcode = {
  Handshake: 0,
  Frame: 1,
  Close: 2,
  Hello: 3,
} as const;

export type ActivityOpcode = (typeof ActivityOpcode)[keyof typeof ActivityOpcode];

export const RpcCloseCode = {
  CloseNormal: 1000,
  CloseUnsupported: 1003,
  CloseAbnormal: 1006,
  InvalidClientId: 4000,
  InvalidOrigin: 4001,
  RateLimited: 4002,
  TokenRevoked: 4003,
  InvalidVersion: 4004,
  InvalidEncoding: 4005,
} as const;

export type RpcCloseCode = (typeof RpcCloseCode)[keyof typeof RpcCloseCode];

export const RpcErrorCode = {
  InvalidPayload: 4000,
  InvalidCommand: 4002,
  InvalidGuild: 4003,
  InvalidEvent: 4004,
  InvalidChannel: 4005,
  InvalidPermissions: 4006,
  InvalidClientId: 4007,
  InvalidOrigin: 4008,
  InvalidToken: 4009,
  InvalidUser: 4010,
} as const;

export type RpcErrorCode = (typeof RpcErrorCode)[keyof typeof RpcErrorCode];

export const ActivityPlatform = Schema.Literals(["desktop", "mobile"]);

export type ActivityPlatform = typeof ActivityPlatform.Type;

export const ActivityLayoutMode = {
  Unhandled: -1,
  Focused: 0,
  Pip: 1,
  Grid: 2,
} as const;

export type ActivityLayoutMode = (typeof ActivityLayoutMode)[keyof typeof ActivityLayoutMode];

export const ActivityOrientationLockState = {
  Unhandled: -1,
  Unlocked: 1,
  Portrait: 2,
  Landscape: 3,
} as const;

export type ActivityOrientationLockState =
  (typeof ActivityOrientationLockState)[keyof typeof ActivityOrientationLockState];

export const ActivityThermalState = {
  Unhandled: -1,
  Nominal: 0,
  Fair: 1,
  Serious: 2,
  Critical: 3,
} as const;

export type ActivityThermalState = (typeof ActivityThermalState)[keyof typeof ActivityThermalState];

export const ActivityJoinIntent = {
  Unhandled: -1,
  Play: 0,
  Spectate: 1,
} as const;

export type ActivityJoinIntent = (typeof ActivityJoinIntent)[keyof typeof ActivityJoinIntent];

export const ActivityEntitlementType = {
  Unhandled: -1,
  Purchase: 1,
  PremiumSubscription: 2,
  DeveloperGift: 3,
  TestModePurchase: 4,
  FreePurchase: 5,
  UserGift: 6,
  PremiumPurchase: 7,
  ApplicationSubscription: 8,
  FreeStaffPurchase: 9,
  QuestReward: 10,
  FractionalRedemption: 11,
  VirtualCurrencyRedemption: 12,
  GuildPowerup: 16,
} as const;

export type ActivityEntitlementType =
  (typeof ActivityEntitlementType)[keyof typeof ActivityEntitlementType];

export const ActivitySkuType = {
  Unhandled: -1,
  Application: 1,
  Dlc: 2,
  Consumable: 3,
  Bundle: 4,
  Subscription: 5,
  SubscriptionGroup: 6,
} as const;

export type ActivitySkuType = (typeof ActivitySkuType)[keyof typeof ActivitySkuType];

export const ActivityPermission = {
  CreateInstantInvite: 1n << 0n,
  KickMembers: 1n << 1n,
  BanMembers: 1n << 2n,
  Administrator: 1n << 3n,
  ManageChannels: 1n << 4n,
  ManageGuild: 1n << 5n,
  AddReactions: 1n << 6n,
  ViewAuditLog: 1n << 7n,
  PrioritySpeaker: 1n << 8n,
  Stream: 1n << 9n,
  ViewChannel: 1n << 10n,
  SendMessages: 1n << 11n,
  SendTtsMessages: 1n << 12n,
  ManageMessages: 1n << 13n,
  EmbedLinks: 1n << 14n,
  AttachFiles: 1n << 15n,
  ReadMessageHistory: 1n << 16n,
  MentionEveryone: 1n << 17n,
  UseExternalEmojis: 1n << 18n,
  ViewGuildInsights: 1n << 19n,
  Connect: 1n << 20n,
  Speak: 1n << 21n,
  MuteMembers: 1n << 22n,
  DeafenMembers: 1n << 23n,
  MoveMembers: 1n << 24n,
  UseVad: 1n << 25n,
  ChangeNickname: 1n << 26n,
  ManageNicknames: 1n << 27n,
  ManageRoles: 1n << 28n,
  ManageWebhooks: 1n << 29n,
  ManageGuildExpressions: 1n << 30n,
  UseApplicationCommands: 1n << 31n,
  RequestToSpeak: 1n << 32n,
  ManageEvents: 1n << 33n,
  ManageThreads: 1n << 34n,
  CreatePublicThreads: 1n << 35n,
  CreatePrivateThreads: 1n << 36n,
  UseExternalStickers: 1n << 37n,
  SendMessagesInThreads: 1n << 38n,
  UseEmbeddedActivities: 1n << 39n,
  ModerateMembers: 1n << 40n,
  ViewCreatorMonetizationAnalytics: 1n << 41n,
  UseSoundboard: 1n << 42n,
  CreateGuildExpressions: 1n << 43n,
  CreateEvents: 1n << 44n,
  UseExternalSounds: 1n << 45n,
  SendVoiceMessages: 1n << 46n,
  SendPolls: 1n << 49n,
  UseExternalApps: 1n << 50n,
} as const;

export type ActivityPermission = (typeof ActivityPermission)[keyof typeof ActivityPermission];

export type ActivityJsonValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | ReadonlyArray<ActivityJsonValue>
  | { readonly [key: string]: ActivityJsonValue };

export interface ActivityRpcArgs {
  readonly [key: string]: ActivityJsonValue;
}

export interface ActivityHandshakePayload {
  readonly v: 1;
  readonly encoding: "json";
  readonly client_id: string;
  readonly frame_id: string;
  readonly sdk_version?: string;
}

export interface ActivityClosePayload {
  readonly code: number;
  readonly message: string;
  readonly nonce?: string;
}

export interface ActivityWireFrame {
  readonly cmd: string;
  readonly evt?: string | null;
  readonly nonce?: string | null;
  readonly args?: ActivityRpcArgs;
  readonly data?: ActivityJsonValue;
}

export type ActivityWireMessage =
  | readonly [typeof ActivityOpcode.Handshake, ActivityHandshakePayload]
  | readonly [typeof ActivityOpcode.Frame, ActivityWireFrame]
  | readonly [typeof ActivityOpcode.Close, ActivityClosePayload]
  | readonly [typeof ActivityOpcode.Hello, ActivityRpcArgs];

export const HANDSHAKE_SDK_VERSION_MINIMUM_MOBILE_VERSION = 250;
export const DEFAULT_ACTIVITY_SDK_VERSION = "2.5.0";

export const DEFAULT_ALLOWED_ORIGINS: ReadonlyArray<string> = [
  "https://discord.com",
  "https://discordapp.com",
  "https://ptb.discord.com",
  "https://ptb.discordapp.com",
  "https://canary.discord.com",
  "https://canary.discordapp.com",
  "https://staging.discord.co",
  "http://localhost:3333",
  "https://pax.discord.com",
  "null",
];
