import { Data, Effect, Option, Schema, Struct } from "effect";
import { RpcErrorCode, type ActivityJsonValue, type ActivityRpcArgs } from "./constants.ts";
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

const stripUndefinedEntries = (
  record: Readonly<Record<string, ActivityJsonValue | undefined>>,
): ActivityRpcArgs => {
  const result: Record<string, ActivityJsonValue> = {};

  for (const [key, value] of Object.entries(record)) {
    if (value !== undefined) {
      result[key] = value;
    }
  }

  return result;
};

const encodeRpcArgs = <A, I extends Readonly<Record<string, ActivityJsonValue | undefined>>>(
  command: string,
  schema: Schema.Codec<A, I>,
  input: A,
): Effect.Effect<ActivityRpcArgs, ActivityDecodeError> =>
  Schema.encodeEffect(schema)(input).pipe(
    Effect.map(stripUndefinedEntries),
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

const sendEncoded = <
  ArgsA,
  ArgsI extends Readonly<Record<string, ActivityJsonValue | undefined>>,
  ResA,
  ResI,
>(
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

const sendEncodedOption = <
  ArgsA,
  ArgsI extends Readonly<Record<string, ActivityJsonValue | undefined>>,
  ResA,
  ResI,
>(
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

const sendEncodedVoid = <
  ArgsA,
  ArgsI extends Readonly<Record<string, ActivityJsonValue | undefined>>,
>(
  command: string,
  argsSchema: Schema.Codec<ArgsA, ArgsI>,
  input: ArgsA,
  options?: ActivitySendOptions,
) =>
  Effect.gen(function* () {
    const args = yield* encodeRpcArgs(command, argsSchema, input);
    yield* sendVoid(command, args, options);
  });

export const ActivityPkceSchema = Schema.Struct({
  challenge: Schema.String,
  method: Schema.optional(Schema.Literals(["S256"])),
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
  clientId: Schema.String,
  responseType: Schema.Literals(["code"]),
  scope: Schema.Array(Schema.String),
  state: Schema.optional(Schema.String),
  prompt: Schema.optional(Schema.Literals(["none"])),
  codeChallenge: Schema.optional(Schema.String),
  codeChallengeMethod: Schema.optional(Schema.Literals(["S256"])),
  nonce: Schema.optional(Schema.String),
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

    return yield* sendEncoded(
      "AUTHORIZE",
      AuthorizeWireArgsSchema,
      AuthorizeResponseSchema,
      {
        clientId: transport.context.clientId,
        responseType: input.responseType ?? "code",
        scope: input.scope,
        state: input.state,
        prompt: input.prompt,
        codeChallenge: input.pkce?.challenge,
        codeChallengeMethod: input.pkce?.method,
        nonce: input.nonce,
      },
      options,
    );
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
  customId: Schema.optional(Schema.String),
  linkId: Schema.optional(Schema.String),
}).pipe(Schema.encodeKeys({ customId: "custom_id", linkId: "link_id" }));

export type ShareLinkInput = typeof ShareLinkArgsSchema.Type;

export const shareLink = (input: ShareLinkInput, options?: ActivitySendOptions) =>
  sendEncoded("SHARE_LINK", ShareLinkArgsSchema, ShareLinkResponseSchema, input, options);

const GetChannelArgsSchema = Schema.Struct({
  channelId: Schema.String,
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
  guildId: Schema.optional(Schema.NullOr(Schema.String)),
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
  guildId: Schema.String,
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
  guildId: Schema.String,
  timeout: Schema.optional(Schema.Finite),
}).pipe(Schema.encodeKeys({ guildId: "guild_id" }));

export type GetGuildInput = typeof GetGuildArgsSchema.Type;

export const getGuild = (input: GetGuildInput, options?: ActivitySendOptions) =>
  sendEncoded("GET_GUILD", GetGuildArgsSchema, ActivityGuildSummarySchema, input, options);

const GetGuildMemberArgsSchema = Schema.Struct({
  guildId: Schema.String,
  userId: Schema.String,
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
  questId: Schema.String,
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
  guildId: Schema.String,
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
  id: Schema.String,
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
  userId: Schema.String,
  content: Schema.optional(Schema.String),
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
  userId: Schema.String,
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
  questId: Schema.String,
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

export const SetActivityPayloadSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  type: Schema.optional(Schema.Finite),
  state: Schema.optional(Schema.String),
  state_url: Schema.optional(Schema.String),
  details: Schema.optional(Schema.String),
  details_url: Schema.optional(Schema.String),
  status_display_type: Schema.optional(Schema.Finite),
  timestamps: Schema.optional(
    Schema.Struct({
      start: Schema.optional(Schema.Finite),
      end: Schema.optional(Schema.Finite),
    }),
  ),
  assets: Schema.optional(
    Schema.Struct({
      large_image: Schema.optional(Schema.String),
      large_text: Schema.optional(Schema.String),
      large_url: Schema.optional(Schema.String),
      small_image: Schema.optional(Schema.String),
      small_text: Schema.optional(Schema.String),
      small_url: Schema.optional(Schema.String),
      invite_cover_image: Schema.optional(Schema.String),
    }),
  ),
  party: Schema.optional(
    Schema.Struct({
      id: Schema.optional(Schema.String),
      size: Schema.optional(Schema.Tuple([Schema.Finite, Schema.Finite])),
      privacy: Schema.optional(Schema.Finite),
    }),
  ),
  secrets: Schema.optional(
    Schema.Struct({
      match: Schema.optional(Schema.String),
      join: Schema.optional(Schema.String),
      spectate: Schema.optional(Schema.String),
    }),
  ),
  buttons: Schema.optional(
    Schema.Array(
      Schema.Struct({
        label: Schema.String,
        url: Schema.String,
      }),
    ),
  ),
  instance: Schema.optional(Schema.Boolean),
  supported_platforms: Schema.optional(Schema.Array(Schema.String)),
});

export type SetActivityPayload = typeof SetActivityPayloadSchema.Type;

export type ActivityPresence = Data.TaggedEnum<{
  readonly Set: { readonly activity: SetActivityPayload; readonly pid?: number };
  readonly Clear: { readonly pid?: number };
}>;

export const ActivityPresence = Data.taggedEnum<ActivityPresence>();

export type SetActivityInput = ActivityPresence;

const SetActivityArgsSchema = Schema.Struct({
  activity: Schema.NullOr(SetActivityPayloadSchema),
  pid: Schema.optional(Schema.Finite),
});

export const setActivity = (presence: ActivityPresence, options?: ActivitySendOptions) =>
  sendEncodedOption(
    "SET_ACTIVITY",
    SetActivityArgsSchema,
    ActivityPresenceActivitySchema,
    ActivityPresence.$match(presence, {
      Set: ({ activity, pid }) => ({ activity, pid }),
      Clear: ({ pid }) => ({ activity: null, pid }),
    }),
    options,
  );

export const clearActivity = (pid?: number, options?: ActivitySendOptions) =>
  setActivity(
    pid !== undefined ? ActivityPresence.Clear({ pid }) : ActivityPresence.Clear({}),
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
  pictureInPictureLockState: Schema.optional(Schema.NullOr(OutboundOrientationLockStateSchema)),
  gridLockState: Schema.optional(Schema.NullOr(OutboundOrientationLockStateSchema)),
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
  skuId: Schema.String,
  pid: Schema.optional(Schema.Finite),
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

export type { ActivityJsonValue };
