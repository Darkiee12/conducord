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
