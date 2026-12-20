import { Effect, Option, Schema, Struct } from "effect";
import { RpcErrorCode, type ActivityRpcArgs } from "./constants.ts";
import { ActivityDecodeError, ActivityRpcError } from "./errors.ts";
import {
  ActivityChannelIdSchema,
  ActivityChannelSchema,
  ActivityChannelSummarySchema,
  ActivityClientIdSchema,
  ActivityEntitlementSchema,
  ActivityGetContextResponseSchema,
  ActivityGuildIdSchema,
  ActivityGuildMemberSchema,
  ActivityGuildSummarySchema,
  ActivityPermissionsSchema,
  ActivityPidSchema,
  ActivityPresenceActivitySchema,
  ActivityQuestEnrollmentStatusSchema,
  ActivityQuestIdSchema,
  ActivityQuestSchema,
  ActivityRelationshipSchema,
  ActivityRoleSchema,
  ActivitySkuIdSchema,
  ActivitySkuSchema,
  ActivityUserIdSchema,
  ActivityUserSchema,
  OutboundOrientationLockStateSchema,
  ParticipantsResponseSchema,
} from "./schemas.ts";
import { ActivityTransport, type ActivitySendOptions } from "./transport.ts";

export {
  ActivityChannelSchema,
  ActivityUserSchema,
  ParticipantsResponseSchema,
} from "./schemas.ts";

export type { ActivityChannel, ActivityUser, ParticipantsResponse } from "./schemas.ts";

const encodeRpcArgs = <A, I extends ActivityRpcArgs>(
  command: string,
  schema: Schema.Codec<A, I>,
  input: A,
): Effect.Effect<ActivityRpcArgs, ActivityDecodeError> =>
  Schema.encodeEffect(schema)(input).pipe(
    Effect.mapError(
      (cause) =>
        new ActivityDecodeError({
          command,
          message: `Failed to encode arguments for Activity command "${command}".`,
          cause,
        }),
    ),
  );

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

const sendEncoded = <ArgsA, ArgsI extends ActivityRpcArgs, ResA, ResI>(
  command: string,
  argsSchema: Schema.Codec<ArgsA, ArgsI>,
  responseSchema: Schema.Codec<ResA, ResI>,
  input: ArgsA,
  options?: ActivitySendOptions,
) =>
  Effect.gen(function* () {
    const args = yield* encodeRpcArgs(command, argsSchema, input);

    return yield* sendAndDecode(command, responseSchema, args, options);
  });

const sendEncodedOption = <ArgsA, ArgsI extends ActivityRpcArgs, ResA, ResI>(
  command: string,
  argsSchema: Schema.Codec<ArgsA, ArgsI>,
  responseSchema: Schema.Codec<ResA, ResI>,
  input: ArgsA,
  options?: ActivitySendOptions,
) =>
  Effect.gen(function* () {
    const args = yield* encodeRpcArgs(command, argsSchema, input);

    return yield* sendAndDecodeOption(command, responseSchema, args, options);
  });

const sendEncodedVoid = <ArgsA, ArgsI extends ActivityRpcArgs>(
  command: string,
  argsSchema: Schema.Codec<ArgsA, ArgsI>,
  input: ArgsA,
  options?: ActivitySendOptions,
) =>
  Effect.gen(function* () {
    const args = yield* encodeRpcArgs(command, argsSchema, input);
    yield* sendVoid(command, args, options);
  });

const Base64UrlStringSchema = Schema.NonEmptyString.pipe(
  Schema.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/)),
);

export const ActivityPkceSchema = Schema.Struct({
  challenge: Base64UrlStringSchema,
  method: Schema.optionalKey(Schema.Literals(["S256"])),
});

export type ActivityPkce = typeof ActivityPkceSchema.Type;

export const AuthorizeResponseSchema = Schema.Struct({
  code: Schema.String,
});

export type AuthorizeResponse = typeof AuthorizeResponseSchema.Type;

export interface AuthorizeInput {
  readonly scope: ReadonlyArray<string>;
  readonly responseType?: "code";
  readonly state?: string;
  readonly prompt?: "none";
  readonly pkce?: ActivityPkce;
  readonly nonce?: string;
}

const AuthorizeWireArgsSchema = Schema.Struct({
  clientId: ActivityClientIdSchema,
  responseType: Schema.Literals(["code"]),
  scope: Schema.Array(Schema.String),
  state: Schema.optionalKey(Schema.String),
  prompt: Schema.optionalKey(Schema.Literals(["none"])),
  codeChallenge: Schema.optionalKey(Base64UrlStringSchema),
  codeChallengeMethod: Schema.optionalKey(Schema.Literals(["S256"])),
  nonce: Schema.optionalKey(Schema.String),
}).pipe(
  Schema.encodeKeys({
    clientId: "client_id",
    responseType: "response_type",
    codeChallenge: "code_challenge",
    codeChallengeMethod: "code_challenge_method",
  }),
);

export const authorize = (input: AuthorizeInput, options?: ActivitySendOptions) =>
  Effect.gen(function* () {
    const transport = yield* ActivityTransport;

    const base = {
      ...Struct.omit(input, ["pkce"]),
      clientId: transport.context.clientId,
      responseType: input.responseType ?? "code",
    };

    const wireInput =
      input.pkce === undefined
        ? base
        : input.pkce.method === undefined
          ? { ...base, codeChallenge: input.pkce.challenge }
          : {
              ...base,
              codeChallenge: input.pkce.challenge,
              codeChallengeMethod: input.pkce.method,
            };

    return yield* sendEncoded(
      "AUTHORIZE",
      AuthorizeWireArgsSchema,
      AuthorizeResponseSchema,
      wireInput,
      options,
    );
  });

export const AuthenticateApplicationSchema = Schema.Struct({
  id: ActivityClientIdSchema,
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

const AuthenticateArgsSchema = Schema.Struct({
  accessToken: Schema.NullOr(Schema.String),
}).pipe(Schema.encodeKeys({ accessToken: "access_token" }));

export type AuthenticateInput = typeof AuthenticateArgsSchema.Type;

export const authenticate = (input: AuthenticateInput, options?: ActivitySendOptions) =>
  sendEncoded("AUTHENTICATE", AuthenticateArgsSchema, AuthenticateResponseSchema, input, options);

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

const ShareLinkArgsSchema = Schema.Struct({
  message: Schema.String,
  customId: Schema.optionalKey(Schema.String),
  linkId: Schema.optionalKey(Schema.String),
}).pipe(Schema.encodeKeys({ customId: "custom_id", linkId: "link_id" }));

export type ShareLinkInput = typeof ShareLinkArgsSchema.Type;

export const shareLink = (input: ShareLinkInput, options?: ActivitySendOptions) =>
  sendEncoded("SHARE_LINK", ShareLinkArgsSchema, ShareLinkResponseSchema, input, options);

const GetChannelArgsSchema = Schema.Struct({
  channelId: ActivityChannelIdSchema,
}).pipe(Schema.encodeKeys({ channelId: "channel_id" }));

export type GetChannelInput = typeof GetChannelArgsSchema.Type;

export const getChannel = (input: GetChannelInput, options?: ActivitySendOptions) =>
  sendEncoded("GET_CHANNEL", GetChannelArgsSchema, ActivityChannelSchema, input, options);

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

const CaptureLogArgsSchema = Schema.Struct({
  level: CaptureLogLevel,
  message: Schema.String,
});

export type CaptureLogInput = typeof CaptureLogArgsSchema.Type;

export const captureLog = (input: CaptureLogInput, options?: ActivitySendOptions) =>
  sendEncodedVoid("CAPTURE_LOG", CaptureLogArgsSchema, input, options);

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

const GetChannelsArgsSchema = Schema.Struct({
  guildId: Schema.optionalKey(Schema.NullOr(ActivityGuildIdSchema)),
}).pipe(Schema.encodeKeys({ guildId: "guild_id" }));

export type GetChannelsInput = typeof GetChannelsArgsSchema.Type;

export const getChannels = (input?: GetChannelsInput, options?: ActivitySendOptions) =>
  input === undefined
    ? sendAndDecode("GET_CHANNELS", GetChannelsResponseSchema, undefined, options)
    : sendEncoded("GET_CHANNELS", GetChannelsArgsSchema, GetChannelsResponseSchema, input, options);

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

const GetCurrentUserGuildMemberArgsSchema = Schema.Struct({
  guildId: ActivityGuildIdSchema,
}).pipe(Schema.encodeKeys({ guildId: "guild_id" }));

export type GetCurrentUserGuildMemberInput = typeof GetCurrentUserGuildMemberArgsSchema.Type;

export const getCurrentUserGuildMember = (
  input: GetCurrentUserGuildMemberInput,
  options?: ActivitySendOptions,
) =>
  sendEncodedOption(
    "GET_CURRENT_USER_GUILD_MEMBER",
    GetCurrentUserGuildMemberArgsSchema,
    ActivityGuildMemberSchema,
    input,
    options,
  );

export const GetEntitlementsResponseSchema = Schema.Struct({
  entitlements: Schema.Array(ActivityEntitlementSchema),
});

export type GetEntitlementsResponse = typeof GetEntitlementsResponseSchema.Type;

export const getEntitlements = (options?: ActivitySendOptions) =>
  sendAndDecode("GET_ENTITLEMENTS_EMBEDDED", GetEntitlementsResponseSchema, undefined, options);

const GetGuildArgsSchema = Schema.Struct({
  guildId: ActivityGuildIdSchema,
  timeout: Schema.optionalKey(Schema.Finite),
}).pipe(Schema.encodeKeys({ guildId: "guild_id" }));

export type GetGuildInput = typeof GetGuildArgsSchema.Type;

export const getGuild = (input: GetGuildInput, options?: ActivitySendOptions) =>
  sendEncoded("GET_GUILD", GetGuildArgsSchema, ActivityGuildSummarySchema, input, options);

const GetGuildMemberArgsSchema = Schema.Struct({
  guildId: ActivityGuildIdSchema,
  userId: ActivityUserIdSchema,
}).pipe(Schema.encodeKeys({ guildId: "guild_id", userId: "user_id" }));

export type GetGuildMemberInput = typeof GetGuildMemberArgsSchema.Type;

export const getGuildMember = (input: GetGuildMemberInput, options?: ActivitySendOptions) =>
  sendEncodedOption(
    "GET_GUILD_MEMBER",
    GetGuildMemberArgsSchema,
    ActivityGuildMemberSchema,
    input,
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

const GetQuestEnrollmentStatusArgsSchema = Schema.Struct({
  questId: ActivityQuestIdSchema,
}).pipe(Schema.encodeKeys({ questId: "quest_id" }));

export type GetQuestEnrollmentStatusInput = typeof GetQuestEnrollmentStatusArgsSchema.Type;

export const getQuestEnrollmentStatus = (
  input: GetQuestEnrollmentStatusInput,
  options?: ActivitySendOptions,
) =>
  sendEncoded(
    "GET_QUEST_ENROLLMENT_STATUS",
    GetQuestEnrollmentStatusArgsSchema,
    ActivityQuestEnrollmentStatusSchema,
    input,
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

const GetRolesArgsSchema = Schema.Struct({
  guildId: ActivityGuildIdSchema,
}).pipe(Schema.encodeKeys({ guildId: "guild_id" }));

export type GetRolesInput = typeof GetRolesArgsSchema.Type;

export const getRoles = (input: GetRolesInput, options?: ActivitySendOptions) =>
  sendEncoded("GET_ROLES", GetRolesArgsSchema, GetRolesResponseSchema, input, options);

export const GetSkusResponseSchema = Schema.Struct({
  skus: Schema.Array(ActivitySkuSchema),
});

export type GetSkusResponse = typeof GetSkusResponseSchema.Type;

export const getSkus = (options?: ActivitySendOptions) =>
  sendAndDecode("GET_SKUS_EMBEDDED", GetSkusResponseSchema, undefined, options);

const GetUserArgsSchema = Schema.Struct({
  id: ActivityUserIdSchema,
});

export type GetUserInput = typeof GetUserArgsSchema.Type;

export const getUser = (input: GetUserInput, options?: ActivitySendOptions) =>
  sendEncodedOption("GET_USER", GetUserArgsSchema, ActivityUserSchema, input, options);

export const InitiateImageUploadResponseSchema = Schema.Struct({
  image_url: Schema.String,
});

export type InitiateImageUploadResponse = typeof InitiateImageUploadResponseSchema.Type;

export const initiateImageUpload = (options?: ActivitySendOptions) =>
  sendAndDecode("INITIATE_IMAGE_UPLOAD", InitiateImageUploadResponseSchema, undefined, options);

const InviteUserEmbeddedArgsSchema = Schema.Struct({
  userId: ActivityUserIdSchema,
  content: Schema.optionalKey(Schema.String),
}).pipe(Schema.encodeKeys({ userId: "user_id" }));

export type InviteUserEmbeddedInput = typeof InviteUserEmbeddedArgsSchema.Type;

export const inviteUserEmbedded = (input: InviteUserEmbeddedInput, options?: ActivitySendOptions) =>
  sendEncodedVoid("INVITE_USER_EMBEDDED", InviteUserEmbeddedArgsSchema, input, options);

const OpenShareMomentDialogArgsSchema = Schema.Struct({
  mediaUrl: Schema.String,
});

export type OpenShareMomentDialogInput = typeof OpenShareMomentDialogArgsSchema.Type;

export const openShareMomentDialog = (
  input: OpenShareMomentDialogInput,
  options?: ActivitySendOptions,
) => sendEncodedVoid("OPEN_SHARE_MOMENT_DIALOG", OpenShareMomentDialogArgsSchema, input, options);

export const OpenUserProfileResponseSchema = Schema.Struct({
  opened: Schema.Boolean,
});

export type OpenUserProfileResponse = typeof OpenUserProfileResponseSchema.Type;

const OpenUserProfileArgsSchema = Schema.Struct({
  userId: ActivityUserIdSchema,
}).pipe(Schema.encodeKeys({ userId: "user_id" }));

export type OpenUserProfileInput = typeof OpenUserProfileArgsSchema.Type;

export const openUserProfile = (input: OpenUserProfileInput, options?: ActivitySendOptions) =>
  sendEncoded(
    "OPEN_USER_PROFILE",
    OpenUserProfileArgsSchema,
    OpenUserProfileResponseSchema,
    input,
    options,
  );

export const QuestStartTimerResponseSchema = Schema.Struct({
  success: Schema.Boolean,
});

export type QuestStartTimerResponse = typeof QuestStartTimerResponseSchema.Type;

const QuestStartTimerArgsSchema = Schema.Struct({
  questId: ActivityQuestIdSchema,
}).pipe(Schema.encodeKeys({ questId: "quest_id" }));

export type QuestStartTimerInput = typeof QuestStartTimerArgsSchema.Type;

export const questStartTimer = (input: QuestStartTimerInput, options?: ActivitySendOptions) =>
  sendEncoded(
    "QUEST_START_TIMER",
    QuestStartTimerArgsSchema,
    QuestStartTimerResponseSchema,
    input,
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

export const ActivityPresenceTypeSchema = Schema.Literals([0, 1, 2, 3, 4, 5]);

export type ActivityPresenceType = typeof ActivityPresenceTypeSchema.Type;

export const ActivityStatusDisplayTypeSchema = Schema.Literals([0, 1, 2]);

export type ActivityStatusDisplayType = typeof ActivityStatusDisplayTypeSchema.Type;

export const ActivityPartyPrivacySchema = Schema.Literals([0, 1]);

export type ActivityPartyPrivacy = typeof ActivityPartyPrivacySchema.Type;

export const SetActivityPayloadSchema = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  type: Schema.optionalKey(ActivityPresenceTypeSchema),
  state: Schema.optionalKey(Schema.String),
  state_url: Schema.optionalKey(Schema.String),
  details: Schema.optionalKey(Schema.String),
  details_url: Schema.optionalKey(Schema.String),
  status_display_type: Schema.optionalKey(ActivityStatusDisplayTypeSchema),
  timestamps: Schema.optionalKey(
    Schema.Struct({
      start: Schema.optionalKey(Schema.Finite),
      end: Schema.optionalKey(Schema.Finite),
    }),
  ),
  assets: Schema.optionalKey(
    Schema.Struct({
      large_image: Schema.optionalKey(Schema.String),
      large_text: Schema.optionalKey(Schema.String),
      large_url: Schema.optionalKey(Schema.String),
      small_image: Schema.optionalKey(Schema.String),
      small_text: Schema.optionalKey(Schema.String),
      small_url: Schema.optionalKey(Schema.String),
      invite_cover_image: Schema.optionalKey(Schema.String),
    }),
  ),
  party: Schema.optionalKey(
    Schema.Struct({
      id: Schema.optionalKey(Schema.String),
      size: Schema.optionalKey(Schema.Tuple([Schema.Finite, Schema.Finite])),
      privacy: Schema.optionalKey(ActivityPartyPrivacySchema),
    }),
  ),
  secrets: Schema.optionalKey(
    Schema.Struct({
      match: Schema.optionalKey(Schema.String),
      join: Schema.optionalKey(Schema.String),
      spectate: Schema.optionalKey(Schema.String),
    }),
  ),
  buttons: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        label: Schema.String,
        url: Schema.String,
      }),
    ),
  ),
  instance: Schema.optionalKey(Schema.Boolean),
  supported_platforms: Schema.optionalKey(Schema.Array(Schema.String)),
});

export type SetActivityPayload = typeof SetActivityPayloadSchema.Type;

const SetActivityArgsSchema = Schema.Struct({
  activity: Schema.NullOr(SetActivityPayloadSchema),
  pid: Schema.optionalKey(ActivityPidSchema),
});

export const setActivity = (
  activity: SetActivityPayload,
  pid?: number,
  options?: ActivitySendOptions,
) =>
  sendEncodedOption(
    "SET_ACTIVITY",
    SetActivityArgsSchema,
    ActivityPresenceActivitySchema,
    pid === undefined ? { activity } : { activity, pid },
    options,
  );

export const clearActivity = (pid?: number, options?: ActivitySendOptions) =>
  sendEncodedOption(
    "SET_ACTIVITY",
    SetActivityArgsSchema,
    ActivityPresenceActivitySchema,
    pid === undefined ? { activity: null } : { activity: null, pid },
    options,
  );

export const SetConfigResponseSchema = Schema.Struct({
  use_interactive_pip: Schema.Boolean,
});

export type SetConfigResponse = typeof SetConfigResponseSchema.Type;

const SetConfigArgsSchema = Schema.Struct({
  useInteractivePip: Schema.Boolean,
}).pipe(Schema.encodeKeys({ useInteractivePip: "use_interactive_pip" }));

export type SetConfigInput = typeof SetConfigArgsSchema.Type;

export const setConfig = (input: SetConfigInput, options?: ActivitySendOptions) =>
  sendEncoded("SET_CONFIG", SetConfigArgsSchema, SetConfigResponseSchema, input, options);

const OrientationLockArgsSchema = Schema.Struct({
  lockState: OutboundOrientationLockStateSchema,
  pictureInPictureLockState: Schema.optionalKey(Schema.NullOr(OutboundOrientationLockStateSchema)),
  gridLockState: Schema.optionalKey(Schema.NullOr(OutboundOrientationLockStateSchema)),
}).pipe(
  Schema.encodeKeys({
    lockState: "lock_state",
    pictureInPictureLockState: "picture_in_picture_lock_state",
    gridLockState: "grid_lock_state",
  }),
);

export type SetOrientationLockStateInput = typeof OrientationLockArgsSchema.Type;

export const setOrientationLockState = (
  input: SetOrientationLockStateInput,
  options?: ActivitySendOptions,
) =>
  sendEncodedVoid("SET_ORIENTATION_LOCK_STATE", OrientationLockArgsSchema, input, options).pipe(
    Effect.catchIf(
      (error): error is ActivityRpcError =>
        error instanceof ActivityRpcError &&
        error.code === RpcErrorCode.InvalidPayload &&
        input.gridLockState !== undefined,
      () =>
        sendEncodedVoid(
          "SET_ORIENTATION_LOCK_STATE",
          OrientationLockArgsSchema,
          Struct.omit(input, ["gridLockState"]),
          options,
        ),
    ),
  );

export const StartPurchaseResponseSchema = Schema.Array(ActivityEntitlementSchema);

export type StartPurchaseResponse = typeof StartPurchaseResponseSchema.Type;

const StartPurchaseArgsSchema = Schema.Struct({
  skuId: ActivitySkuIdSchema,
  pid: Schema.optionalKey(ActivityPidSchema),
}).pipe(Schema.encodeKeys({ skuId: "sku_id" }));

export type StartPurchaseInput = typeof StartPurchaseArgsSchema.Type;

export const startPurchase = (input: StartPurchaseInput, options?: ActivitySendOptions) =>
  sendEncodedOption(
    "START_PURCHASE",
    StartPurchaseArgsSchema,
    StartPurchaseResponseSchema,
    input,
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
