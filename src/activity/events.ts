import { Data, Effect, Schema, Stream } from "effect";
import type { ActivityRpcArgs } from "./constants.ts";
import { ActivityDecodeError } from "./errors.ts";
import {
  ActivityChannelIdSchema,
  ActivityClientIdSchema,
  ActivityEntitlementSchema,
  ActivityGuildIdSchema,
  ActivityGuildMemberRpcSchema,
  ActivityLayoutModeSchema,
  ActivityLobbyIdSchema,
  ActivityQuestEnrollmentStatusSchema,
  ActivityRelationshipSchema,
  ActivityThermalStateSchema,
  ActivityUserIdSchema,
  ActivityUserSchema,
  ActivityUserVoiceStateSchema,
  ParticipantsResponseSchema,
  type ActivityChannelId,
  type ActivityLobbyId,
} from "./schemas.ts";
import { ActivityTransport } from "./transport.ts";

export const ActivityEventName = Schema.Literals([
  "ACTIVITY_INSTANCE_PARTICIPANTS_UPDATE",
  "CURRENT_USER_UPDATE",
  "ACTIVITY_LAYOUT_MODE_UPDATE",
  "VOICE_STATE_UPDATE",
  "SPEAKING_START",
  "SPEAKING_STOP",
  "CURRENT_GUILD_MEMBER_UPDATE",
  "ENTITLEMENT_CREATE",
  "THERMAL_STATE_UPDATE",
  "RELATIONSHIP_UPDATE",
  "ACTIVITY_JOIN",
  "QUEST_ENROLLMENT_STATUS_UPDATE",
]);

export type ActivityEventName = typeof ActivityEventName.Type;

export const ActivityLayoutModeUpdateSchema = Schema.Struct({
  layout_mode: ActivityLayoutModeSchema,
});

export type ActivityLayoutModeUpdate = typeof ActivityLayoutModeUpdateSchema.Type;

export const ActivitySpeakingEventSchema = Schema.Struct({
  user_id: ActivityUserIdSchema,
  channel_id: Schema.OptionFromOptional(ActivityChannelIdSchema),
  lobby_id: Schema.OptionFromOptional(ActivityLobbyIdSchema),
});

export type ActivitySpeakingEvent = typeof ActivitySpeakingEventSchema.Type;

export const ActivityEntitlementCreateSchema = Schema.Struct({
  entitlement: ActivityEntitlementSchema,
});

export type ActivityEntitlementCreate = typeof ActivityEntitlementCreateSchema.Type;

export const ActivityThermalStateUpdateSchema = Schema.Struct({
  thermal_state: ActivityThermalStateSchema,
});

export type ActivityThermalStateUpdate = typeof ActivityThermalStateUpdateSchema.Type;

export const ActivityJoinEventSchema = Schema.Struct({
  applicationId: ActivityClientIdSchema,
  secret: Schema.String,
});

export type ActivityJoinEvent = typeof ActivityJoinEventSchema.Type;

const VoiceStateUpdateArgsSchema = Schema.Struct({
  channelId: ActivityChannelIdSchema,
}).pipe(Schema.encodeKeys({ channelId: "channel_id" }));

export type VoiceStateUpdateArgs = typeof VoiceStateUpdateArgsSchema.Type;

const CurrentGuildMemberUpdateArgsSchema = Schema.Struct({
  guildId: ActivityGuildIdSchema,
}).pipe(Schema.encodeKeys({ guildId: "guild_id" }));

export type CurrentGuildMemberUpdateArgs = typeof CurrentGuildMemberUpdateArgsSchema.Type;

export type ActivitySpeakingTarget = Data.TaggedEnum<{
  readonly Channel: { readonly channelId: ActivityChannelId };
  readonly Lobby: { readonly lobbyId: ActivityLobbyId };
  readonly All: {};
}>;

export const ActivitySpeakingTarget = Data.taggedEnum<ActivitySpeakingTarget>();

const ChannelSpeakingArgsSchema = Schema.Struct({
  channelId: ActivityChannelIdSchema,
}).pipe(Schema.encodeKeys({ channelId: "channel_id" }));

const LobbySpeakingArgsSchema = Schema.Struct({
  lobbyId: ActivityLobbyIdSchema,
}).pipe(Schema.encodeKeys({ lobbyId: "lobby_id" }));

const encodeEventArgs = <A, I extends ActivityRpcArgs>(
  event: string,
  schema: Schema.Codec<A, I>,
  input: A,
): Effect.Effect<ActivityRpcArgs, ActivityDecodeError> =>
  Schema.encodeEffect(schema)(input).pipe(
    Effect.mapError(
      (cause) =>
        new ActivityDecodeError({
          command: `EVENT:${event}`,
          message: `Failed to encode subscription arguments for Activity event "${event}".`,
          cause,
        }),
    ),
  );

export const subscribe = <A, I>(
  event: string,
  schema: Schema.Codec<A, I>,
  args?: ActivityRpcArgs,
) =>
  Stream.unwrap(
    Effect.map(ActivityTransport, (transport) =>
      transport.subscribe(event, args).pipe(
        Stream.mapEffect((raw) =>
          Schema.decodeUnknownEffect(schema)(raw).pipe(
            Effect.mapError(
              (cause) =>
                new ActivityDecodeError({
                  command: `EVENT:${event}`,
                  message: `Failed to decode payload for Activity event "${event}".`,
                  cause,
                }),
            ),
          ),
        ),
      ),
    ),
  );

const subscribeEncoded = <ArgsA, ArgsI extends ActivityRpcArgs, ResA, ResI>(
  event: ActivityEventName,
  argsSchema: Schema.Codec<ArgsA, ArgsI>,
  responseSchema: Schema.Codec<ResA, ResI>,
  args: ArgsA,
) =>
  Stream.unwrap(
    Effect.map(encodeEventArgs(event, argsSchema, args), (wireArgs) =>
      subscribe(event, responseSchema, wireArgs),
    ),
  );

const subscribeSpeaking = (
  event: "SPEAKING_START" | "SPEAKING_STOP",
  target: ActivitySpeakingTarget = ActivitySpeakingTarget.All(),
) =>
  ActivitySpeakingTarget.$match(target, {
    All: () => subscribe(event, ActivitySpeakingEventSchema),
    Channel: ({ channelId }) =>
      subscribeEncoded(event, ChannelSpeakingArgsSchema, ActivitySpeakingEventSchema, {
        channelId,
      }),
    Lobby: ({ lobbyId }) =>
      subscribeEncoded(event, LobbySpeakingArgsSchema, ActivitySpeakingEventSchema, {
        lobbyId,
      }),
  });

export const participantsUpdate = subscribe(
  "ACTIVITY_INSTANCE_PARTICIPANTS_UPDATE",
  ParticipantsResponseSchema,
);

export const currentUserUpdate = subscribe("CURRENT_USER_UPDATE", ActivityUserSchema);

export const layoutModeUpdate = subscribe(
  "ACTIVITY_LAYOUT_MODE_UPDATE",
  ActivityLayoutModeUpdateSchema,
);

export const voiceStateUpdate = (args: VoiceStateUpdateArgs) =>
  subscribeEncoded(
    "VOICE_STATE_UPDATE",
    VoiceStateUpdateArgsSchema,
    ActivityUserVoiceStateSchema,
    args,
  );

export const speakingStart = (target?: ActivitySpeakingTarget) =>
  subscribeSpeaking("SPEAKING_START", target);

export const speakingStop = (target?: ActivitySpeakingTarget) =>
  subscribeSpeaking("SPEAKING_STOP", target);

export const currentGuildMemberUpdate = (args: CurrentGuildMemberUpdateArgs) =>
  subscribeEncoded(
    "CURRENT_GUILD_MEMBER_UPDATE",
    CurrentGuildMemberUpdateArgsSchema,
    ActivityGuildMemberRpcSchema,
    args,
  );

export const entitlementCreate = subscribe("ENTITLEMENT_CREATE", ActivityEntitlementCreateSchema);

export const thermalStateUpdate = subscribe(
  "THERMAL_STATE_UPDATE",
  ActivityThermalStateUpdateSchema,
);

export const relationshipUpdate = subscribe("RELATIONSHIP_UPDATE", ActivityRelationshipSchema);

export const activityJoin = subscribe("ACTIVITY_JOIN", ActivityJoinEventSchema);

export const questEnrollmentStatusUpdate = subscribe(
  "QUEST_ENROLLMENT_STATUS_UPDATE",
  ActivityQuestEnrollmentStatusSchema,
);
