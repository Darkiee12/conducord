import { Predicate, Schema, SchemaTransformation } from "effect";
import {
  ActivityEntitlementType,
  ActivityLayoutMode,
  ActivityOrientationLockState,
  ActivitySkuType,
  ActivityThermalState,
} from "./constants.ts";

export const ActivityClientIdSchema = Schema.NonEmptyString.pipe(Schema.brand("ActivityClientId"));

export type ActivityClientId = typeof ActivityClientIdSchema.Type;

export const ActivityClientId = Schema.decodeSync(ActivityClientIdSchema);

export const ActivityGuildIdSchema = Schema.NonEmptyString.pipe(Schema.brand("ActivityGuildId"));

export type ActivityGuildId = typeof ActivityGuildIdSchema.Type;

export const ActivityGuildId = Schema.decodeSync(ActivityGuildIdSchema);

export const ActivityChannelIdSchema = Schema.NonEmptyString.pipe(
  Schema.brand("ActivityChannelId"),
);

export type ActivityChannelId = typeof ActivityChannelIdSchema.Type;

export const ActivityChannelId = Schema.decodeSync(ActivityChannelIdSchema);

export const ActivityUserIdSchema = Schema.NonEmptyString.pipe(Schema.brand("ActivityUserId"));

export type ActivityUserId = typeof ActivityUserIdSchema.Type;

export const ActivityUserId = Schema.decodeSync(ActivityUserIdSchema);

export const ActivityRoleIdSchema = Schema.NonEmptyString.pipe(Schema.brand("ActivityRoleId"));

export type ActivityRoleId = typeof ActivityRoleIdSchema.Type;

export const ActivityRoleId = Schema.decodeSync(ActivityRoleIdSchema);

export const ActivityLobbyIdSchema = Schema.NonEmptyString.pipe(Schema.brand("ActivityLobbyId"));

export type ActivityLobbyId = typeof ActivityLobbyIdSchema.Type;

export const ActivityLobbyId = Schema.decodeSync(ActivityLobbyIdSchema);

export const ActivitySkuIdSchema = Schema.NonEmptyString.pipe(Schema.brand("ActivitySkuId"));

export type ActivitySkuId = typeof ActivitySkuIdSchema.Type;

export const ActivitySkuId = Schema.decodeSync(ActivitySkuIdSchema);

export const ActivityQuestIdSchema = Schema.NonEmptyString.pipe(Schema.brand("ActivityQuestId"));

export type ActivityQuestId = typeof ActivityQuestIdSchema.Type;

export const ActivityQuestId = Schema.decodeSync(ActivityQuestIdSchema);

export const ActivityEntitlementIdSchema = Schema.NonEmptyString.pipe(
  Schema.brand("ActivityEntitlementId"),
);

export type ActivityEntitlementId = typeof ActivityEntitlementIdSchema.Type;

export const ActivityEntitlementId = Schema.decodeSync(ActivityEntitlementIdSchema);

export const ActivityPidSchema = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)));

export type ActivityPid = typeof ActivityPidSchema.Type;

export const makeExtensibleEnumSchema = <
  const Wire extends string | number,
  const Mapping extends Readonly<Record<string, Wire>>,
>(
  wireSchema: Schema.Codec<Wire, Wire>,
  mapping: Mapping,
) => {
  const UnknownVariant = Schema.TaggedStruct("Unknown", {
    code: wireSchema,
  });

  const isUnknown = Schema.is(UnknownVariant);
  const byWire = new Map<Wire, keyof Mapping & string>();
  const knownNames: Array<keyof Mapping & string> = [];

  for (const [name, code] of Object.entries(mapping)) {
    byWire.set(code, name);
    knownNames.push(name);
  }

  const DomainSchema = Schema.Union([Schema.Literals(knownNames), UnknownVariant]);
  const wireByName: Readonly<Record<keyof Mapping & string, Wire>> = mapping;

  return wireSchema.pipe(
    Schema.decodeTo(
      DomainSchema,
      SchemaTransformation.transform({
        decode: (code) => {
          const matched = byWire.get(code);

          return Predicate.isNotUndefined(matched) ? matched : UnknownVariant.make({ code });
        },
        encode: (value): Wire => (isUnknown(value) ? value.code : wireByName[value]),
      }),
    ),
  );
};

export const ActivityChannelTypeSchema = makeExtensibleEnumSchema(Schema.Finite, {
  guildText: 0,
  dm: 1,
  guildVoice: 2,
  groupDm: 3,
  guildCategory: 4,
  guildAnnouncement: 5,
  guildStore: 6,
  announcementThread: 10,
  publicThread: 11,
  privateThread: 12,
  guildStageVoice: 13,
  guildDirectory: 14,
  guildForum: 15,
  guildMedia: 16,
  lobby: 17,
  ephemeralDm: 18,
  gdmInvite: 19,
  guildModMail: 20,
  guildChat: 21,
  activity: 10000,
} as const);

export type ActivityChannelType = typeof ActivityChannelTypeSchema.Type;

export const ActivityEntitlementTypeSchema = makeExtensibleEnumSchema(Schema.Finite, {
  purchase: ActivityEntitlementType.Purchase,
  premiumSubscription: ActivityEntitlementType.PremiumSubscription,
  developerGift: ActivityEntitlementType.DeveloperGift,
  testModePurchase: ActivityEntitlementType.TestModePurchase,
  freePurchase: ActivityEntitlementType.FreePurchase,
  userGift: ActivityEntitlementType.UserGift,
  premiumPurchase: ActivityEntitlementType.PremiumPurchase,
  applicationSubscription: ActivityEntitlementType.ApplicationSubscription,
  freeStaffPurchase: ActivityEntitlementType.FreeStaffPurchase,
  questReward: ActivityEntitlementType.QuestReward,
  fractionalRedemption: ActivityEntitlementType.FractionalRedemption,
  virtualCurrencyRedemption: ActivityEntitlementType.VirtualCurrencyRedemption,
  guildPowerup: ActivityEntitlementType.GuildPowerup,
} as const);

export type ActivityEntitlementTypeValue = typeof ActivityEntitlementTypeSchema.Type;

export const ActivitySkuTypeSchema = makeExtensibleEnumSchema(Schema.Finite, {
  application: ActivitySkuType.Application,
  dlc: ActivitySkuType.Dlc,
  consumable: ActivitySkuType.Consumable,
  bundle: ActivitySkuType.Bundle,
  subscription: ActivitySkuType.Subscription,
  subscriptionGroup: ActivitySkuType.SubscriptionGroup,
} as const);

export type ActivitySkuTypeValue = typeof ActivitySkuTypeSchema.Type;

export const ActivityLayoutModeSchema = makeExtensibleEnumSchema(Schema.Finite, {
  focused: ActivityLayoutMode.Focused,
  pip: ActivityLayoutMode.Pip,
  grid: ActivityLayoutMode.Grid,
} as const);

export type ActivityLayoutModeValue = typeof ActivityLayoutModeSchema.Type;

export const ActivityThermalStateSchema = makeExtensibleEnumSchema(Schema.Finite, {
  nominal: ActivityThermalState.Nominal,
  fair: ActivityThermalState.Fair,
  serious: ActivityThermalState.Serious,
  critical: ActivityThermalState.Critical,
} as const);

export type ActivityThermalStateValue = typeof ActivityThermalStateSchema.Type;

export const ActivityContextPlatformSchema = makeExtensibleEnumSchema(Schema.String, {
  desktop: "desktop",
  mobile: "mobile",
} as const);

export type ActivityContextPlatform = typeof ActivityContextPlatformSchema.Type;

const OUTBOUND_ORIENTATION_WIRE = {
  unlocked: ActivityOrientationLockState.Unlocked,
  portrait: ActivityOrientationLockState.Portrait,
  landscape: ActivityOrientationLockState.Landscape,
} as const;

export const ActivityOrientationLockValueSchema = makeExtensibleEnumSchema(
  Schema.Finite,
  OUTBOUND_ORIENTATION_WIRE,
);

export type ActivityOrientationLockValue = typeof ActivityOrientationLockValueSchema.Type;

export const OutboundOrientationLockStateSchema = Schema.Literals([1, 2, 3]).pipe(
  Schema.decodeTo(
    Schema.Literals(["unlocked", "portrait", "landscape"]),
    SchemaTransformation.transform({
      decode: (code) => {
        switch (code) {
          case 1:
            return "unlocked";
          case 2:
            return "portrait";
          case 3:
            return "landscape";
        }
      },
      encode: (value) => OUTBOUND_ORIENTATION_WIRE[value],
    }),
  ),
);

export type OutboundOrientationLockState = typeof OutboundOrientationLockStateSchema.Type;

export const ActivityAvatarDecorationDataSchema = Schema.Struct({
  asset: Schema.OptionFromOptionalNullOr(Schema.String),
  sku_id: Schema.OptionFromOptionalNullOr(ActivitySkuIdSchema),
  expires_at: Schema.OptionFromOptionalNullOr(Schema.Finite),
});

export type ActivityAvatarDecorationData = typeof ActivityAvatarDecorationDataSchema.Type;

export const ActivityUserSchema = Schema.Struct({
  id: ActivityUserIdSchema,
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
  id: ActivityChannelIdSchema,
  type: ActivityChannelTypeSchema,
  guild_id: Schema.OptionFromOptionalNullOr(ActivityGuildIdSchema),
  name: Schema.OptionFromOptionalNullOr(Schema.String),
  topic: Schema.OptionFromOptionalNullOr(Schema.String),
  bitrate: Schema.OptionFromOptionalNullOr(Schema.Finite),
  user_limit: Schema.OptionFromOptionalNullOr(Schema.Finite),
  position: Schema.OptionFromOptionalNullOr(Schema.Finite),
  voice_states: Schema.OptionFromOptionalNullOr(Schema.Array(ActivityUserVoiceStateSchema)),
});

export type ActivityChannel = typeof ActivityChannelSchema.Type;

export const ActivityChannelSummarySchema = Schema.Struct({
  id: ActivityChannelIdSchema,
  name: Schema.String,
  type: ActivityChannelTypeSchema,
});

export type ActivityChannelSummary = typeof ActivityChannelSummarySchema.Type;

export const ActivityGuildSummarySchema = Schema.Struct({
  id: ActivityGuildIdSchema,
  name: Schema.String,
  icon_url: Schema.OptionFromOptionalNullOr(Schema.String),
  vanity_url_code: Schema.OptionFromOptionalNullOr(Schema.String),
});

export type ActivityGuildSummary = typeof ActivityGuildSummarySchema.Type;

export const ActivityGuildMemberSchema = Schema.Struct({
  user_id: ActivityUserIdSchema,
  guild_id: ActivityGuildIdSchema,
  nick: Schema.OptionFromOptionalNullOr(Schema.String),
  avatar: Schema.OptionFromOptionalNullOr(Schema.String),
  avatar_decoration_data: Schema.OptionFromOptionalNullOr(ActivityAvatarDecorationDataSchema),
  banner: Schema.OptionFromOptionalNullOr(Schema.String),
  roles: Schema.Array(ActivityRoleIdSchema),
  joined_at: Schema.OptionFromOptionalNullOr(Schema.String),
  premium_since: Schema.OptionFromOptionalNullOr(Schema.String),
  communication_disabled_until: Schema.OptionFromOptionalNullOr(Schema.String),
  pending: Schema.Boolean,
  flags: Schema.Finite,
});

export type ActivityGuildMember = typeof ActivityGuildMemberSchema.Type;

export const ActivityGuildMemberRpcSchema = Schema.Struct({
  user_id: ActivityUserIdSchema,
  guild_id: ActivityGuildIdSchema,
  nick: Schema.OptionFromOptionalNullOr(Schema.String),
  avatar: Schema.OptionFromOptionalNullOr(Schema.String),
  avatar_decoration_data: Schema.OptionFromOptionalNullOr(ActivityAvatarDecorationDataSchema),
  color_string: Schema.OptionFromOptionalNullOr(Schema.String),
});

export type ActivityGuildMemberRpc = typeof ActivityGuildMemberRpcSchema.Type;

const NumericPermissionsStringSchema = Schema.String.pipe(Schema.check(Schema.isPattern(/^\d+$/)));

export const ActivityPermissionsSchema = Schema.Union([
  Schema.BigInt,
  NumericPermissionsStringSchema,
]);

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
  bot_id: Schema.OptionFromOptional(ActivityUserIdSchema),
  integration_id: Schema.OptionFromOptional(Schema.String),
  premium_subscriber: Schema.OptionFromOptionalNullOr(Schema.Null),
  subscription_listing_id: Schema.OptionFromOptional(Schema.String),
  available_for_purchase: Schema.OptionFromOptionalNullOr(Schema.Null),
  guild_connections: Schema.OptionFromOptionalNullOr(Schema.Null),
});

export type ActivityRoleTags = typeof ActivityRoleTagsSchema.Type;

export const ActivityRoleSchema = Schema.Struct({
  id: ActivityRoleIdSchema,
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
  id: ActivityEntitlementIdSchema,
  sku_id: ActivitySkuIdSchema,
  application_id: ActivityClientIdSchema,
  user_id: ActivityUserIdSchema,
  gift_code_flags: Schema.Finite,
  type: ActivityEntitlementTypeSchema,
  gifter_user_id: Schema.OptionFromOptionalNullOr(ActivityUserIdSchema),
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
  id: ActivitySkuIdSchema,
  name: Schema.String,
  type: ActivitySkuTypeSchema,
  price: ActivitySkuPriceSchema,
  application_id: ActivityClientIdSchema,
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
  application_id: Schema.OptionFromOptional(ActivityClientIdSchema),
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

const KnownContextSurfaceSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal(0),
    channel_id: Schema.OptionFromOptional(ActivityChannelIdSchema),
    guild_id: Schema.OptionFromOptional(ActivityGuildIdSchema),
  }),
  Schema.Struct({
    type: Schema.Literal(1),
    channel_id: ActivityChannelIdSchema,
    guild_id: Schema.OptionFromOptional(ActivityGuildIdSchema),
  }),
  Schema.Struct({
    type: Schema.Literal(2),
    channel_id: ActivityChannelIdSchema,
    guild_id: Schema.OptionFromOptional(ActivityGuildIdSchema),
  }),
  Schema.Struct({
    type: Schema.Literal(3),
    channel_id: ActivityChannelIdSchema,
    guild_id: Schema.OptionFromOptional(ActivityGuildIdSchema),
  }),
  Schema.Struct({
    type: Schema.Literal(4),
  }),
]);

const UnknownContextSurfaceSchema = Schema.TaggedStruct("Unknown", {
  raw: Schema.Unknown,
});

const UnknownContextSurfaceFromRaw = Schema.Unknown.pipe(
  Schema.decodeTo(
    UnknownContextSurfaceSchema,
    SchemaTransformation.transform({
      decode: (raw) => UnknownContextSurfaceSchema.make({ raw }),
      encode: (value) => value.raw,
    }),
  ),
);

export const ActivityContextSurfaceSchema = Schema.Union([
  KnownContextSurfaceSchema,
  UnknownContextSurfaceFromRaw,
]);

export type ActivityContextSurface = typeof ActivityContextSurfaceSchema.Type;

export const ActivityContextLaunchSchema = Schema.Struct({
  custom_id: Schema.OptionFromOptional(Schema.String),
  referrer_id: Schema.OptionFromOptional(ActivityUserIdSchema),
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
  quest_id: ActivityQuestIdSchema,
  enrolled_at: Schema.OptionFromOptionalNullOr(Schema.String),
  completed_at: Schema.OptionFromOptionalNullOr(Schema.String),
  external_cta_url: Schema.String,
});

export type ActivityQuest = typeof ActivityQuestSchema.Type;

export const ActivityQuestEnrollmentStatusSchema = Schema.Struct({
  quest_id: ActivityQuestIdSchema,
  is_enrolled: Schema.Boolean,
  enrolled_at: Schema.OptionFromOptionalNullOr(Schema.String),
});

export type ActivityQuestEnrollmentStatus = typeof ActivityQuestEnrollmentStatusSchema.Type;

export const ParticipantsResponseSchema = Schema.Struct({
  participants: Schema.Array(ActivityUserSchema),
});

export type ParticipantsResponse = typeof ParticipantsResponseSchema.Type;
