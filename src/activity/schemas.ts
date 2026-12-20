import { Schema, SchemaTransformation } from "effect";

export const extensibleLiteral = <
  const Values extends ReadonlyArray<string | number>,
  const Fallback extends string | number,
>(
  values: Values,
  fallback: Fallback,
) =>
  Schema.Unknown.pipe(
    Schema.decodeTo(
      Schema.Union([Schema.Literals(values), Schema.Literal(fallback)]),
      SchemaTransformation.transform({
        decode: (value): Values[number] | Fallback => {
          for (const candidate of values) {
            if (candidate === value) {
              return candidate;
            }
          }

          return fallback;
        },
        encode: (value) => value,
      }),
    ),
  );

export const ActivityChannelTypeSchema = extensibleLiteral(
  [0, 1, 2, 3, 4, 5, 6, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 10000] as const,
  -1,
);

export type ActivityChannelType = typeof ActivityChannelTypeSchema.Type;

export const ActivityEntitlementTypeSchema = extensibleLiteral(
  [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 16] as const,
  -1,
);

export type ActivityEntitlementTypeValue = typeof ActivityEntitlementTypeSchema.Type;

export const ActivitySkuTypeSchema = extensibleLiteral([1, 2, 3, 4, 5, 6] as const, -1);

export type ActivitySkuTypeValue = typeof ActivitySkuTypeSchema.Type;

export const ActivityThermalStateSchema = extensibleLiteral([0, 1, 2, 3] as const, -1);

export type ActivityThermalStateValue = typeof ActivityThermalStateSchema.Type;

export const ActivityContextPlatformSchema = extensibleLiteral(["desktop", "mobile"] as const, -1);

export type ActivityContextPlatform = typeof ActivityContextPlatformSchema.Type;

export const ActivityOrientationLockValueSchema = extensibleLiteral([1, 2, 3] as const, -1);

export type ActivityOrientationLockValue = typeof ActivityOrientationLockValueSchema.Type;

export const ActivityAvatarDecorationDataSchema = Schema.Struct({
  asset: Schema.OptionFromOptionalNullOr(Schema.String),
  sku_id: Schema.OptionFromOptionalNullOr(Schema.String),
  expires_at: Schema.OptionFromOptionalNullOr(Schema.Finite),
});

export type ActivityAvatarDecorationData = typeof ActivityAvatarDecorationDataSchema.Type;

export const ActivityUserSchema = Schema.Struct({
  id: Schema.String,
  username: Schema.String,
  discriminator: Schema.String,
  avatar: Schema.OptionFromOptionalNullOr(Schema.String),
  global_name: Schema.OptionFromOptionalNullOr(Schema.String),
  public_flags: Schema.OptionFromOptionalNullOr(Schema.Finite),
  flags: Schema.OptionFromOptionalNullOr(Schema.Finite),
  bot: Schema.OptionFromOptionalNullOr(Schema.Boolean),
  nickname: Schema.OptionFromOptionalNullOr(Schema.String),
  avatar_decoration_data: Schema.OptionFromOptionalNullOr(ActivityAvatarDecorationDataSchema),
});

export type ActivityUser = typeof ActivityUserSchema.Type;

export const ActivityVoiceStateSchema = Schema.Struct({
  mute: Schema.Boolean,
  deaf: Schema.Boolean,
  self_mute: Schema.Boolean,
  self_deaf: Schema.Boolean,
  suppress: Schema.Boolean,
});

export type ActivityVoiceState = typeof ActivityVoiceStateSchema.Type;

export const ActivityUserVoiceStateSchema = Schema.Struct({
  mute: Schema.Boolean,
  nick: Schema.String,
  user: ActivityUserSchema,
  voice_state: ActivityVoiceStateSchema,
  volume: Schema.Finite,
});

export type ActivityUserVoiceState = typeof ActivityUserVoiceStateSchema.Type;

export const ActivityChannelSchema = Schema.Struct({
  id: Schema.String,
  type: ActivityChannelTypeSchema,
  guild_id: Schema.OptionFromOptionalNullOr(Schema.String),
  name: Schema.OptionFromOptionalNullOr(Schema.String),
  topic: Schema.OptionFromOptionalNullOr(Schema.String),
  bitrate: Schema.OptionFromOptionalNullOr(Schema.Finite),
  user_limit: Schema.OptionFromOptionalNullOr(Schema.Finite),
  position: Schema.OptionFromOptionalNullOr(Schema.Finite),
  voice_states: Schema.OptionFromOptionalNullOr(Schema.Array(ActivityUserVoiceStateSchema)),
});

export type ActivityChannel = typeof ActivityChannelSchema.Type;

export const ActivityChannelSummarySchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  type: ActivityChannelTypeSchema,
});

export type ActivityChannelSummary = typeof ActivityChannelSummarySchema.Type;

export const ActivityGuildSummarySchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  icon_url: Schema.OptionFromOptionalNullOr(Schema.String),
  vanity_url_code: Schema.OptionFromOptionalNullOr(Schema.String),
});

export type ActivityGuildSummary = typeof ActivityGuildSummarySchema.Type;

export const ActivityGuildMemberSchema = Schema.Struct({
  user_id: Schema.String,
  guild_id: Schema.String,
  nick: Schema.OptionFromOptionalNullOr(Schema.String),
  avatar: Schema.OptionFromOptionalNullOr(Schema.String),
  avatar_decoration_data: Schema.OptionFromOptionalNullOr(ActivityAvatarDecorationDataSchema),
  banner: Schema.OptionFromOptionalNullOr(Schema.String),
  roles: Schema.Array(Schema.String),
  joined_at: Schema.OptionFromOptionalNullOr(Schema.String),
  premium_since: Schema.OptionFromOptionalNullOr(Schema.String),
  communication_disabled_until: Schema.OptionFromOptionalNullOr(Schema.String),
  pending: Schema.Boolean,
  flags: Schema.Finite,
});

export type ActivityGuildMember = typeof ActivityGuildMemberSchema.Type;

export const ActivityGuildMemberRpcSchema = Schema.Struct({
  user_id: Schema.String,
  guild_id: Schema.String,
  nick: Schema.OptionFromOptionalNullOr(Schema.String),
  avatar: Schema.OptionFromOptionalNullOr(Schema.String),
  avatar_decoration_data: Schema.OptionFromOptionalNullOr(ActivityAvatarDecorationDataSchema),
  color_string: Schema.OptionFromOptionalNullOr(Schema.String),
});

export type ActivityGuildMemberRpc = typeof ActivityGuildMemberRpcSchema.Type;

export const ActivityPermissionsSchema = Schema.Union([Schema.BigInt, Schema.String]);

export type ActivityPermissions = typeof ActivityPermissionsSchema.Type;

export const hasActivityPermission = (permissions: ActivityPermissions, flag: bigint): boolean => {
  const bitfield = BigInt(permissions);

  return (bitfield & flag) === flag;
};

export const ActivityRoleColorsSchema = Schema.Struct({
  primary_color: Schema.Finite,
  secondary_color: Schema.OptionFromOptionalNullOr(Schema.Finite),
  tertiary_color: Schema.OptionFromOptionalNullOr(Schema.Finite),
});

export type ActivityRoleColors = typeof ActivityRoleColorsSchema.Type;

export const ActivityRoleTagsSchema = Schema.Struct({
  bot_id: Schema.OptionFromOptional(Schema.String),
  integration_id: Schema.OptionFromOptional(Schema.String),
  premium_subscriber: Schema.OptionFromOptionalNullOr(Schema.Null),
  subscription_listing_id: Schema.OptionFromOptional(Schema.String),
  available_for_purchase: Schema.OptionFromOptionalNullOr(Schema.Null),
  guild_connections: Schema.OptionFromOptionalNullOr(Schema.Null),
});

export type ActivityRoleTags = typeof ActivityRoleTagsSchema.Type;

export const ActivityRoleSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  color: Schema.Finite,
  colors: ActivityRoleColorsSchema,
  hoist: Schema.Boolean,
  position: Schema.Finite,
  permissions: ActivityPermissionsSchema,
  managed: Schema.Boolean,
  mentionable: Schema.Boolean,
  icon: Schema.OptionFromOptionalNullOr(Schema.String),
  unicode_emoji: Schema.OptionFromOptionalNullOr(Schema.String),
  tags: ActivityRoleTagsSchema,
  flags: Schema.Finite,
});

export type ActivityRole = typeof ActivityRoleSchema.Type;

export const ActivityEntitlementSchema = Schema.Struct({
  id: Schema.String,
  sku_id: Schema.String,
  application_id: Schema.String,
  user_id: Schema.String,
  gift_code_flags: Schema.Finite,
  type: ActivityEntitlementTypeSchema,
  gifter_user_id: Schema.OptionFromOptionalNullOr(Schema.String),
  branches: Schema.OptionFromOptionalNullOr(Schema.Array(Schema.String)),
  starts_at: Schema.OptionFromOptionalNullOr(Schema.String),
  ends_at: Schema.OptionFromOptionalNullOr(Schema.String),
  parent_id: Schema.OptionFromOptionalNullOr(Schema.String),
  consumed: Schema.OptionFromOptionalNullOr(Schema.Boolean),
  deleted: Schema.OptionFromOptionalNullOr(Schema.Boolean),
  gift_code_batch_id: Schema.OptionFromOptionalNullOr(Schema.String),
});

export type ActivityEntitlement = typeof ActivityEntitlementSchema.Type;

export const ActivitySkuPriceSchema = Schema.Struct({
  amount: Schema.Finite,
  currency: Schema.String,
});

export type ActivitySkuPrice = typeof ActivitySkuPriceSchema.Type;

export const ActivitySkuSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  type: ActivitySkuTypeSchema,
  price: ActivitySkuPriceSchema,
  application_id: Schema.String,
  flags: Schema.Finite,
  release_date: Schema.OptionFromOptionalNullOr(Schema.String),
});

export type ActivitySku = typeof ActivitySkuSchema.Type;

export const ActivityEmojiSchema = Schema.Struct({
  name: Schema.String,
  id: Schema.OptionFromOptionalNullOr(Schema.String),
  animated: Schema.OptionFromOptionalNullOr(Schema.Boolean),
});

export type ActivityEmoji = typeof ActivityEmojiSchema.Type;

export const ActivityAssetsSchema = Schema.Struct({
  large_image: Schema.OptionFromOptional(Schema.String),
  large_text: Schema.OptionFromOptional(Schema.String),
  large_url: Schema.OptionFromOptional(Schema.String),
  small_image: Schema.OptionFromOptional(Schema.String),
  small_text: Schema.OptionFromOptional(Schema.String),
  small_url: Schema.OptionFromOptional(Schema.String),
});

export const ActivityTimestampsSchema = Schema.Struct({
  start: Schema.OptionFromOptional(Schema.Finite),
  end: Schema.OptionFromOptional(Schema.Finite),
});

export const ActivityPartySchema = Schema.Struct({
  id: Schema.OptionFromOptional(Schema.String),
  size: Schema.OptionFromOptional(Schema.Tuple([Schema.Finite, Schema.Finite])),
  privacy: Schema.OptionFromOptional(Schema.Finite),
});

export const ActivitySecretsSchema = Schema.Struct({
  match: Schema.OptionFromOptional(Schema.String),
  join: Schema.OptionFromOptional(Schema.String),
});

export const ActivityPresenceActivitySchema = Schema.Struct({
  session_id: Schema.OptionFromOptional(Schema.String),
  name: Schema.String,
  type: Schema.OptionFromOptional(Schema.Finite),
  url: Schema.OptionFromOptionalNullOr(Schema.String),
  application_id: Schema.OptionFromOptional(Schema.String),
  status_display_type: Schema.OptionFromOptional(Schema.Finite),
  state: Schema.OptionFromOptional(Schema.String),
  state_url: Schema.OptionFromOptional(Schema.String),
  details: Schema.OptionFromOptional(Schema.String),
  details_url: Schema.OptionFromOptional(Schema.String),
  emoji: Schema.OptionFromOptionalNullOr(ActivityEmojiSchema),
  assets: Schema.OptionFromOptional(ActivityAssetsSchema),
  timestamps: Schema.OptionFromOptional(ActivityTimestampsSchema),
  party: Schema.OptionFromOptional(ActivityPartySchema),
  secrets: Schema.OptionFromOptional(ActivitySecretsSchema),
  sync_id: Schema.OptionFromOptional(Schema.String),
  created_at: Schema.OptionFromOptional(Schema.Finite),
  instance: Schema.OptionFromOptional(Schema.Boolean),
  flags: Schema.OptionFromOptional(Schema.Finite),
  metadata: Schema.OptionFromOptional(
    Schema.Struct({
      button_urls: Schema.OptionFromOptional(Schema.Array(Schema.String)),
    }),
  ),
  platform: Schema.OptionFromOptional(Schema.String),
  supported_platforms: Schema.OptionFromOptional(Schema.Array(Schema.String)),
  buttons: Schema.OptionFromOptional(Schema.Array(Schema.String)),
});

export type ActivityPresenceActivity = typeof ActivityPresenceActivitySchema.Type;

export const ActivityRelationshipPresenceSchema = Schema.Struct({
  status: Schema.String,
  activity: Schema.OptionFromOptionalNullOr(ActivityPresenceActivitySchema),
});

export const ActivityRelationshipSchema = Schema.Struct({
  type: Schema.Finite,
  user: ActivityUserSchema,
  presence: Schema.OptionFromOptional(ActivityRelationshipPresenceSchema),
});

export type ActivityRelationship = typeof ActivityRelationshipSchema.Type;

const KnownContextSurfaceWireSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal(0),
    channel_id: Schema.optional(Schema.String),
    guild_id: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal(1),
    channel_id: Schema.String,
    guild_id: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal(2),
    channel_id: Schema.String,
    guild_id: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal(3),
    channel_id: Schema.String,
    guild_id: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal(4),
  }),
]);

const KnownContextSurfaceSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal(0),
    channel_id: Schema.OptionFromOptional(Schema.String),
    guild_id: Schema.OptionFromOptional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal(1),
    channel_id: Schema.String,
    guild_id: Schema.OptionFromOptional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal(2),
    channel_id: Schema.String,
    guild_id: Schema.OptionFromOptional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal(3),
    channel_id: Schema.String,
    guild_id: Schema.OptionFromOptional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal(4),
  }),
]);

const UnhandledContextSurfaceSchema = Schema.Struct({
  type: Schema.Literal(-1),
});

const isKnownContextSurfaceWire = Schema.is(KnownContextSurfaceWireSchema);

export const ActivityContextSurfaceSchema = Schema.Unknown.pipe(
  Schema.decodeTo(
    Schema.Union([KnownContextSurfaceSchema, UnhandledContextSurfaceSchema]),
    SchemaTransformation.transform({
      decode: (value) => (isKnownContextSurfaceWire(value) ? value : { type: -1 as const }),
      encode: (value) => value,
    }),
  ),
);

export type ActivityContextSurface = typeof ActivityContextSurfaceSchema.Type;

export const ActivityContextLaunchSchema = Schema.Struct({
  custom_id: Schema.OptionFromOptional(Schema.String),
  referrer_id: Schema.OptionFromOptional(Schema.String),
  interaction_id: Schema.OptionFromOptional(Schema.String),
});

export type ActivityContextLaunch = typeof ActivityContextLaunchSchema.Type;

export const ActivityGetContextResponseSchema = Schema.Struct({
  surface: ActivityContextSurfaceSchema,
  launch: ActivityContextLaunchSchema,
  platform: ActivityContextPlatformSchema,
});

export type ActivityGetContextResponse = typeof ActivityGetContextResponseSchema.Type;

export const ActivityQuestSchema = Schema.Struct({
  quest_id: Schema.String,
  enrolled_at: Schema.OptionFromOptionalNullOr(Schema.String),
  completed_at: Schema.OptionFromOptionalNullOr(Schema.String),
  external_cta_url: Schema.String,
});

export type ActivityQuest = typeof ActivityQuestSchema.Type;

export const ActivityQuestEnrollmentStatusSchema = Schema.Struct({
  quest_id: Schema.String,
  is_enrolled: Schema.Boolean,
  enrolled_at: Schema.OptionFromOptionalNullOr(Schema.String),
});

export type ActivityQuestEnrollmentStatus = typeof ActivityQuestEnrollmentStatusSchema.Type;
