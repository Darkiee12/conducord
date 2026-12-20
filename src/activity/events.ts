import { Effect, Schema, Stream } from "effect";
import { ParticipantsResponseSchema } from "./commands.ts";
import type { ActivityRpcArgs } from "./constants.ts";
import { ActivityDecodeError } from "./errors.ts";
import {
  ActivityEntitlementSchema,
  ActivityGuildMemberRpcSchema,
  ActivityQuestEnrollmentStatusSchema,
  ActivityRelationshipSchema,
  ActivityThermalStateSchema,
  ActivityUserSchema,
  ActivityUserVoiceStateSchema,
} from "./schemas.ts";
import { ActivityTransport } from "./transport.ts";

export const ActivityLayoutModeUpdateSchema = Schema.Struct({
  layout_mode: Schema.Finite,
});

export type ActivityLayoutModeUpdate = typeof ActivityLayoutModeUpdateSchema.Type;

export const ActivitySpeakingEventSchema = Schema.Struct({
  user_id: Schema.String,
  channel_id: Schema.OptionFromOptional(Schema.String),
  lobby_id: Schema.OptionFromOptional(Schema.String),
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
  applicationId: Schema.String,
  secret: Schema.String,
});

export type ActivityJoinEvent = typeof ActivityJoinEventSchema.Type;

export interface VoiceStateUpdateArgs {
  readonly channelId: string;
}

export interface SpeakingEventArgs {
  readonly channelId?: string | null;
  readonly lobbyId?: string | null;
}

export interface CurrentGuildMemberUpdateArgs {
  readonly guildId: string;
}

const buildSpeakingArgs = (args?: SpeakingEventArgs): ActivityRpcArgs | undefined => {
  if (args === undefined) {
    return undefined;
  }

  const record: Record<string, string | null> = {};

  if (args.channelId !== undefined) {
    record.channel_id = args.channelId;
  }

  if (args.lobbyId !== undefined) {
    record.lobby_id = args.lobbyId;
  }

  return Object.keys(record).length > 0 ? record : undefined;
};

export const subscribe = <A, I>(
  event: string,
  schema: Schema.Codec<A, I>,
  args?: ActivityRpcArgs,
) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const transport = yield* ActivityTransport;

      return transport.subscribe(event, args).pipe(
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
      );
    }),
  );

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
  subscribe("VOICE_STATE_UPDATE", ActivityUserVoiceStateSchema, {
    channel_id: args.channelId,
  });

export const speakingStart = (args?: SpeakingEventArgs) =>
  subscribe("SPEAKING_START", ActivitySpeakingEventSchema, buildSpeakingArgs(args));

export const speakingStop = (args?: SpeakingEventArgs) =>
  subscribe("SPEAKING_STOP", ActivitySpeakingEventSchema, buildSpeakingArgs(args));

export const currentGuildMemberUpdate = (args: CurrentGuildMemberUpdateArgs) =>
  subscribe("CURRENT_GUILD_MEMBER_UPDATE", ActivityGuildMemberRpcSchema, {
    guild_id: args.guildId,
  });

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
