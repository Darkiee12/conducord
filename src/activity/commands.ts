import { Effect, Option, Schema } from "effect";
import {
  RpcErrorCode,
  type ActivityJsonValue,
  type ActivityOrientationLockState,
  type ActivityRpcArgs,
} from "./constants.ts";
import { ActivityDecodeError, ActivityRpcError } from "./errors.ts";
import {
  ActivityChannelSchema,
  ActivityChannelSummarySchema,
  ActivityEntitlementSchema,
  ActivityGetContextResponseSchema,
  ActivityGuildMemberSchema,
  ActivityGuildSummarySchema,
  ActivityPermissionsSchema,
  ActivityPresenceActivitySchema,
  ActivityQuestEnrollmentStatusSchema,
  ActivityQuestSchema,
  ActivityRelationshipSchema,
  ActivityRoleSchema,
  ActivitySkuSchema,
  ActivityUserSchema,
} from "./schemas.ts";
import { ActivityTransport, type ActivitySendOptions } from "./transport.ts";

export { ActivityChannelSchema, ActivityUserSchema } from "./schemas.ts";

export type { ActivityChannel, ActivityUser } from "./schemas.ts";

const sendAndDecode = <A, I>(
  command: string,
  schema: Schema.Codec<A, I>,
  args?: ActivityRpcArgs,
  options?: ActivitySendOptions,
) =>
  Effect.gen(function* () {
    const transport = yield* ActivityTransport;
    const raw = yield* transport.send(command, args, options);

    return yield* Schema.decodeUnknownEffect(schema)(raw).pipe(
      Effect.mapError(
        (cause) =>
          new ActivityDecodeError({
            command,
            message: `Failed to decode response for Activity command "${command}".`,
            cause,
          }),
      ),
    );
  });

const sendAndDecodeOption = <A, I>(
  command: string,
  schema: Schema.Codec<A, I>,
  args?: ActivityRpcArgs,
  options?: ActivitySendOptions,
) =>
  Effect.gen(function* () {
    const transport = yield* ActivityTransport;
    const raw = yield* transport.send(command, args, options);

    if (raw === undefined || raw === null) {
      return Option.none<A>();
    }

    const decoded = yield* Schema.decodeUnknownEffect(schema)(raw).pipe(
      Effect.mapError(
        (cause) =>
          new ActivityDecodeError({
            command,
            message: `Failed to decode response for Activity command "${command}".`,
            cause,
          }),
      ),
    );

    return Option.some(decoded);
  });

const sendVoid = (command: string, args?: ActivityRpcArgs, options?: ActivitySendOptions) =>
  Effect.gen(function* () {
    const transport = yield* ActivityTransport;
    yield* transport.send(command, args, options);
  });

export const AuthorizeResponseSchema = Schema.Struct({
  code: Schema.String,
});

export type AuthorizeResponse = typeof AuthorizeResponseSchema.Type;

export interface AuthorizeInput {
  readonly scope: ReadonlyArray<string>;
  readonly responseType?: "code";
  readonly state?: string;
  readonly prompt?: "none";
  readonly codeChallenge?: string;
  readonly codeChallengeMethod?: "S256";
  readonly nonce?: string;
}

const buildAuthorizeArgs = (clientId: string, input: AuthorizeInput): ActivityRpcArgs => ({
  client_id: clientId,
  response_type: input.responseType ?? "code",
  scope: input.scope,
  ...(input.state !== undefined ? { state: input.state } : undefined),
  ...(input.prompt !== undefined ? { prompt: input.prompt } : undefined),
  ...(input.codeChallenge !== undefined ? { code_challenge: input.codeChallenge } : undefined),
  ...(input.codeChallengeMethod !== undefined
    ? { code_challenge_method: input.codeChallengeMethod }
    : undefined),
  ...(input.nonce !== undefined ? { nonce: input.nonce } : undefined),
});

export const authorize = (input: AuthorizeInput, options?: ActivitySendOptions) =>
  Effect.gen(function* () {
    const transport = yield* ActivityTransport;
    const args = buildAuthorizeArgs(transport.context.clientId, input);

    return yield* sendAndDecode("AUTHORIZE", AuthorizeResponseSchema, args, options);
  });

export const AuthenticateApplicationSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  icon: Schema.OptionFromOptionalNullOr(Schema.String),
  rpc_origins: Schema.OptionFromOptional(Schema.Array(Schema.String)),
});

export const AuthenticateResponseSchema = Schema.Struct({
  access_token: Schema.String,
  user: ActivityUserSchema,
  scopes: Schema.Array(Schema.Union([Schema.String, Schema.Finite])),
  expires: Schema.String,
  application: AuthenticateApplicationSchema,
});

export type AuthenticateResponse = typeof AuthenticateResponseSchema.Type;

export interface AuthenticateInput {
  readonly accessToken: string | null;
}

export const authenticate = (input: AuthenticateInput, options?: ActivitySendOptions) =>
  sendAndDecode(
    "AUTHENTICATE",
    AuthenticateResponseSchema,
    { access_token: input.accessToken },
    options,
  );

export const OpenExternalLinkResponseSchema = Schema.Struct({
  opened: Schema.OptionFromOptionalNullOr(Schema.Boolean),
});

export type OpenExternalLinkResponse = typeof OpenExternalLinkResponseSchema.Type;

export interface OpenExternalLinkInput {
  readonly url: string;
}

export const openExternalLink = (input: OpenExternalLinkInput, options?: ActivitySendOptions) =>
  Effect.gen(function* () {
    const transport = yield* ActivityTransport;
    const raw = yield* transport.send("OPEN_EXTERNAL_LINK", { url: input.url }, options);

    if (raw === undefined || raw === null) {
      return { opened: Option.none<boolean>() };
    }

    return yield* Schema.decodeEffect(OpenExternalLinkResponseSchema)(raw).pipe(
      Effect.mapError(
        (cause) =>
          new ActivityDecodeError({
            command: "OPEN_EXTERNAL_LINK",
            message: 'Failed to decode response for Activity command "OPEN_EXTERNAL_LINK".',
            cause,
          }),
      ),
    );
  });

export const openInviteDialog = (options?: ActivitySendOptions) =>
  sendVoid("OPEN_INVITE_DIALOG", undefined, options);

export const ShareLinkResponseSchema = Schema.Struct({
  success: Schema.Boolean,
  didCopyLink: Schema.OptionFromOptional(Schema.Boolean),
  didSendMessage: Schema.OptionFromOptional(Schema.Boolean),
});

export type ShareLinkResponse = typeof ShareLinkResponseSchema.Type;

export interface ShareLinkInput {
  readonly message: string;
  readonly customId?: string;
  readonly linkId?: string;
}

const buildShareLinkArgs = (input: ShareLinkInput): ActivityRpcArgs => ({
  message: input.message,
  ...(input.customId !== undefined ? { custom_id: input.customId } : undefined),
  ...(input.linkId !== undefined ? { link_id: input.linkId } : undefined),
});

export const shareLink = (input: ShareLinkInput, options?: ActivitySendOptions) =>
  sendAndDecode("SHARE_LINK", ShareLinkResponseSchema, buildShareLinkArgs(input), options);

export interface GetChannelInput {
  readonly channelId: string;
}

export const getChannel = (input: GetChannelInput, options?: ActivitySendOptions) =>
  sendAndDecode("GET_CHANNEL", ActivityChannelSchema, { channel_id: input.channelId }, options);

export const ParticipantsResponseSchema = Schema.Struct({
  participants: Schema.Array(ActivityUserSchema),
});

export type ParticipantsResponse = typeof ParticipantsResponseSchema.Type;

export const getInstanceConnectedParticipants = (options?: ActivitySendOptions) =>
  sendAndDecode(
    "GET_ACTIVITY_INSTANCE_CONNECTED_PARTICIPANTS",
    ParticipantsResponseSchema,
    undefined,
    options,
  );

export const getActivityInstanceConnectedParticipants = getInstanceConnectedParticipants;

export const CaptureLogLevel = Schema.Literals(["log", "warn", "debug", "info", "error"]);

export type CaptureLogLevel = typeof CaptureLogLevel.Type;

export interface CaptureLogInput {
  readonly level: CaptureLogLevel;
  readonly message: string;
}

export const captureLog = (input: CaptureLogInput, options?: ActivitySendOptions) =>
  sendVoid("CAPTURE_LOG", { level: input.level, message: input.message }, options);

export const EncourageHardwareAccelerationResponseSchema = Schema.Struct({
  enabled: Schema.Boolean,
});

export type EncourageHardwareAccelerationResponse =
  typeof EncourageHardwareAccelerationResponseSchema.Type;

export const encourageHardwareAcceleration = (options?: ActivitySendOptions) =>
  sendAndDecode(
    "ENCOURAGE_HW_ACCELERATION",
    EncourageHardwareAccelerationResponseSchema,
    undefined,
    options,
  );

export const GetChannelsResponseSchema = Schema.Struct({
  channels: Schema.Array(ActivityChannelSummarySchema),
});

export type GetChannelsResponse = typeof GetChannelsResponseSchema.Type;

export interface GetChannelsInput {
  readonly guildId?: string | null;
}

export const getChannels = (input?: GetChannelsInput, options?: ActivitySendOptions) =>
  sendAndDecode(
    "GET_CHANNELS",
    GetChannelsResponseSchema,
    input?.guildId !== undefined ? { guild_id: input.guildId } : undefined,
    options,
  );

export const GetChannelPermissionsResponseSchema = Schema.Struct({
  permissions: ActivityPermissionsSchema,
});

export type GetChannelPermissionsResponse = typeof GetChannelPermissionsResponseSchema.Type;

export const getChannelPermissions = (options?: ActivitySendOptions) =>
  sendAndDecode("GET_CHANNEL_PERMISSIONS", GetChannelPermissionsResponseSchema, undefined, options);

export const getContext = (options?: ActivitySendOptions) =>
  sendAndDecode("GET_CONTEXT", ActivityGetContextResponseSchema, undefined, options);

export const getCurrentUser = (options?: ActivitySendOptions) =>
  sendAndDecodeOption("GET_CURRENT_USER", ActivityUserSchema, undefined, options);

export interface GetCurrentUserGuildMemberInput {
  readonly guildId: string;
}

export const getCurrentUserGuildMember = (
  input: GetCurrentUserGuildMemberInput,
  options?: ActivitySendOptions,
) =>
  sendAndDecodeOption(
    "GET_CURRENT_USER_GUILD_MEMBER",
    ActivityGuildMemberSchema,
    { guild_id: input.guildId },
    options,
  );

export const GetEntitlementsResponseSchema = Schema.Struct({
  entitlements: Schema.Array(ActivityEntitlementSchema),
});

export type GetEntitlementsResponse = typeof GetEntitlementsResponseSchema.Type;

export const getEntitlements = (options?: ActivitySendOptions) =>
  sendAndDecode("GET_ENTITLEMENTS_EMBEDDED", GetEntitlementsResponseSchema, undefined, options);

export interface GetGuildInput {
  readonly guildId: string;
  readonly timeout?: number;
}

export const getGuild = (input: GetGuildInput, options?: ActivitySendOptions) =>
  sendAndDecode(
    "GET_GUILD",
    ActivityGuildSummarySchema,
    {
      guild_id: input.guildId,
      ...(input.timeout !== undefined ? { timeout: input.timeout } : undefined),
    },
    options,
  );

export interface GetGuildMemberInput {
  readonly guildId: string;
  readonly userId: string;
}

export const getGuildMember = (input: GetGuildMemberInput, options?: ActivitySendOptions) =>
  sendAndDecodeOption(
    "GET_GUILD_MEMBER",
    ActivityGuildMemberSchema,
    { guild_id: input.guildId, user_id: input.userId },
    options,
  );

export const GetPlatformBehaviorsResponseSchema = Schema.Struct({
  iosKeyboardResizesView: Schema.OptionFromOptional(Schema.Boolean),
});

export type GetPlatformBehaviorsResponse = typeof GetPlatformBehaviorsResponseSchema.Type;

export const getPlatformBehaviors = (options?: ActivitySendOptions) =>
  sendAndDecode("GET_PLATFORM_BEHAVIORS", GetPlatformBehaviorsResponseSchema, undefined, options);

export const getQuest = (options?: ActivitySendOptions) =>
  sendAndDecode("GET_QUEST", ActivityQuestSchema, undefined, options);

export interface GetQuestEnrollmentStatusInput {
  readonly questId: string;
}

export const getQuestEnrollmentStatus = (
  input: GetQuestEnrollmentStatusInput,
  options?: ActivitySendOptions,
) =>
  sendAndDecode(
    "GET_QUEST_ENROLLMENT_STATUS",
    ActivityQuestEnrollmentStatusSchema,
    { quest_id: input.questId },
    options,
  );

export const GetRelationshipsResponseSchema = Schema.Struct({
  relationships: Schema.Array(ActivityRelationshipSchema),
});

export type GetRelationshipsResponse = typeof GetRelationshipsResponseSchema.Type;

export const getRelationships = (options?: ActivitySendOptions) =>
  sendAndDecode("GET_RELATIONSHIPS", GetRelationshipsResponseSchema, undefined, options);

export const GetRolesResponseSchema = Schema.Struct({
  roles: Schema.Array(ActivityRoleSchema),
});

export type GetRolesResponse = typeof GetRolesResponseSchema.Type;

export interface GetRolesInput {
  readonly guildId: string;
}

export const getRoles = (input: GetRolesInput, options?: ActivitySendOptions) =>
  sendAndDecode("GET_ROLES", GetRolesResponseSchema, { guild_id: input.guildId }, options);

export const GetSkusResponseSchema = Schema.Struct({
  skus: Schema.Array(ActivitySkuSchema),
});

export type GetSkusResponse = typeof GetSkusResponseSchema.Type;

export const getSkus = (options?: ActivitySendOptions) =>
  sendAndDecode("GET_SKUS_EMBEDDED", GetSkusResponseSchema, undefined, options);

export interface GetUserInput {
  readonly id: string;
}

export const getUser = (input: GetUserInput, options?: ActivitySendOptions) =>
  sendAndDecodeOption("GET_USER", ActivityUserSchema, { id: input.id }, options);

export const InitiateImageUploadResponseSchema = Schema.Struct({
  image_url: Schema.String,
});

export type InitiateImageUploadResponse = typeof InitiateImageUploadResponseSchema.Type;

export const initiateImageUpload = (options?: ActivitySendOptions) =>
  sendAndDecode("INITIATE_IMAGE_UPLOAD", InitiateImageUploadResponseSchema, undefined, options);

export interface InviteUserEmbeddedInput {
  readonly userId: string;
  readonly content?: string;
}

export const inviteUserEmbedded = (input: InviteUserEmbeddedInput, options?: ActivitySendOptions) =>
  sendVoid(
    "INVITE_USER_EMBEDDED",
    {
      user_id: input.userId,
      ...(input.content !== undefined ? { content: input.content } : undefined),
    },
    options,
  );

export interface OpenShareMomentDialogInput {
  readonly mediaUrl: string;
}

export const openShareMomentDialog = (
  input: OpenShareMomentDialogInput,
  options?: ActivitySendOptions,
) => sendVoid("OPEN_SHARE_MOMENT_DIALOG", { mediaUrl: input.mediaUrl }, options);

export const OpenUserProfileResponseSchema = Schema.Struct({
  opened: Schema.Boolean,
});

export type OpenUserProfileResponse = typeof OpenUserProfileResponseSchema.Type;

export interface OpenUserProfileInput {
  readonly userId: string;
}

export const openUserProfile = (input: OpenUserProfileInput, options?: ActivitySendOptions) =>
  sendAndDecode(
    "OPEN_USER_PROFILE",
    OpenUserProfileResponseSchema,
    { user_id: input.userId },
    options,
  );

export const QuestStartTimerResponseSchema = Schema.Struct({
  success: Schema.Boolean,
});

export type QuestStartTimerResponse = typeof QuestStartTimerResponseSchema.Type;

export interface QuestStartTimerInput {
  readonly questId: string;
}

export const questStartTimer = (input: QuestStartTimerInput, options?: ActivitySendOptions) =>
  sendAndDecode(
    "QUEST_START_TIMER",
    QuestStartTimerResponseSchema,
    { quest_id: input.questId },
    options,
  );

export const RequestProxyTicketRefreshResponseSchema = Schema.Struct({
  ticket: Schema.String,
});

export type RequestProxyTicketRefreshResponse = typeof RequestProxyTicketRefreshResponseSchema.Type;

export const requestProxyTicketRefresh = (options?: ActivitySendOptions) =>
  sendAndDecode(
    "REQUEST_PROXY_TICKET_REFRESH",
    RequestProxyTicketRefreshResponseSchema,
    undefined,
    options,
  );

export interface SetActivityPayload {
  readonly name?: string;
  readonly type?: number;
  readonly state?: string;
  readonly state_url?: string;
  readonly details?: string;
  readonly details_url?: string;
  readonly status_display_type?: number;
  readonly timestamps?: {
    readonly start?: number;
    readonly end?: number;
  };
  readonly assets?: {
    readonly large_image?: string;
    readonly large_text?: string;
    readonly large_url?: string;
    readonly small_image?: string;
    readonly small_text?: string;
    readonly small_url?: string;
    readonly invite_cover_image?: string;
  };
  readonly party?: {
    readonly id?: string;
    readonly size?: readonly [number, number];
    readonly privacy?: number;
  };
  readonly secrets?: {
    readonly match?: string;
    readonly join?: string;
    readonly spectate?: string;
  };
  readonly buttons?: ReadonlyArray<{
    readonly label: string;
    readonly url: string;
  }>;
  readonly instance?: boolean;
  readonly supported_platforms?: ReadonlyArray<string>;
}

export interface SetActivityInput {
  readonly activity: SetActivityPayload | null;
  readonly pid?: number;
}

const serializeSetActivityPayload = (payload: SetActivityPayload): ActivityRpcArgs => ({
  ...(payload.name !== undefined ? { name: payload.name } : undefined),
  ...(payload.type !== undefined ? { type: payload.type } : undefined),
  ...(payload.state !== undefined ? { state: payload.state } : undefined),
  ...(payload.state_url !== undefined ? { state_url: payload.state_url } : undefined),
  ...(payload.details !== undefined ? { details: payload.details } : undefined),
  ...(payload.details_url !== undefined ? { details_url: payload.details_url } : undefined),
  ...(payload.status_display_type !== undefined
    ? { status_display_type: payload.status_display_type }
    : undefined),
  ...(payload.timestamps !== undefined ? { timestamps: payload.timestamps } : undefined),
  ...(payload.assets !== undefined ? { assets: payload.assets } : undefined),
  ...(payload.party !== undefined ? { party: payload.party } : undefined),
  ...(payload.secrets !== undefined ? { secrets: payload.secrets } : undefined),
  ...(payload.buttons !== undefined ? { buttons: payload.buttons } : undefined),
  ...(payload.instance !== undefined ? { instance: payload.instance } : undefined),
  ...(payload.supported_platforms !== undefined
    ? { supported_platforms: payload.supported_platforms }
    : undefined),
});

export const setActivity = (input: SetActivityInput, options?: ActivitySendOptions) =>
  sendAndDecodeOption(
    "SET_ACTIVITY",
    ActivityPresenceActivitySchema,
    {
      activity: input.activity === null ? null : serializeSetActivityPayload(input.activity),
      ...(input.pid !== undefined ? { pid: input.pid } : undefined),
    },
    options,
  );

export const SetConfigResponseSchema = Schema.Struct({
  use_interactive_pip: Schema.Boolean,
});

export type SetConfigResponse = typeof SetConfigResponseSchema.Type;

export interface SetConfigInput {
  readonly useInteractivePip: boolean;
}

export const setConfig = (input: SetConfigInput, options?: ActivitySendOptions) =>
  sendAndDecode(
    "SET_CONFIG",
    SetConfigResponseSchema,
    { use_interactive_pip: input.useInteractivePip },
    options,
  );

export interface SetOrientationLockStateInput {
  readonly lockState: ActivityOrientationLockState;
  readonly pictureInPictureLockState?: ActivityOrientationLockState | null;
  readonly gridLockState?: ActivityOrientationLockState | null;
}

const buildOrientationLockArgs = (
  input: SetOrientationLockStateInput,
  includeGrid: boolean,
): ActivityRpcArgs => ({
  lock_state: input.lockState,
  ...(input.pictureInPictureLockState !== undefined
    ? { picture_in_picture_lock_state: input.pictureInPictureLockState }
    : undefined),
  ...(includeGrid && input.gridLockState !== undefined
    ? { grid_lock_state: input.gridLockState }
    : undefined),
});

export const setOrientationLockState = (
  input: SetOrientationLockStateInput,
  options?: ActivitySendOptions,
) =>
  sendVoid("SET_ORIENTATION_LOCK_STATE", buildOrientationLockArgs(input, true), options).pipe(
    Effect.catchIf(
      (error): error is ActivityRpcError =>
        error instanceof ActivityRpcError &&
        error.code === RpcErrorCode.InvalidPayload &&
        input.gridLockState !== undefined,
      () => sendVoid("SET_ORIENTATION_LOCK_STATE", buildOrientationLockArgs(input, false), options),
    ),
  );

export const StartPurchaseResponseSchema = Schema.Array(ActivityEntitlementSchema);

export type StartPurchaseResponse = typeof StartPurchaseResponseSchema.Type;

export interface StartPurchaseInput {
  readonly skuId: string;
  readonly pid?: number;
}

export const startPurchase = (input: StartPurchaseInput, options?: ActivitySendOptions) =>
  sendAndDecodeOption(
    "START_PURCHASE",
    StartPurchaseResponseSchema,
    {
      sku_id: input.skuId,
      ...(input.pid !== undefined ? { pid: input.pid } : undefined),
    },
    options,
  );

export const UserSettingsGetLocaleResponseSchema = Schema.Struct({
  locale: Schema.String,
});

export type UserSettingsGetLocaleResponse = typeof UserSettingsGetLocaleResponseSchema.Type;

export const userSettingsGetLocale = (options?: ActivitySendOptions) =>
  sendAndDecode(
    "USER_SETTINGS_GET_LOCALE",
    UserSettingsGetLocaleResponseSchema,
    undefined,
    options,
  );

export const ready = Effect.gen(function* () {
  const transport = yield* ActivityTransport;

  return yield* transport.ready;
});

export const context = Effect.gen(function* () {
  const transport = yield* ActivityTransport;

  return transport.context;
});

export const close = (code?: number, message?: string) =>
  Effect.gen(function* () {
    const transport = yield* ActivityTransport;

    return yield* transport.close(code, message);
  });

export const sendRaw = (command: string, args?: ActivityRpcArgs, options?: ActivitySendOptions) =>
  Effect.gen(function* () {
    const transport = yield* ActivityTransport;

    return yield* transport.send(command, args, options);
  });

export type { ActivityJsonValue };
