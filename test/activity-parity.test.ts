import { describe, expect, it } from "bun:test";
import { Effect, Exit, Fiber, Option, Schema, Scope, Stream } from "effect";
import {
  Activity,
  ActivityChannelId,
  ActivityClientId,
  ActivityContextSurfaceSchema,
  ActivityDecodeError,
  ActivityEntitlementId,
  ActivityGuildId,
  ActivityLobbyId,
  ActivityNotEmbeddedError,
  ActivityPkceSchema,
  ActivityQuestId,
  ActivitySkuId,
  ActivityUserId,
  SetActivityPayloadSchema,
  parseActivityContext,
  ActivityPermissionsSchema,
  ActivityEntitlementType,
  ActivityOrientationLockState,
  ActivityPermission,
  ActivityProxy,
  ActivityRpcError,
  ActivitySkuType,
  ActivitySpeakingTarget,
  ActivityTransport,
  RpcErrorCode,
  hasActivityPermission,
  type ActivityPatchDocumentLike,
  type ActivityPatchElementLike,
  type ActivityPatchMutationObserverConstructor,
  type ActivityPatchMutationRecordLike,
  type ActivityPatchTarget,
  type ActivityPatchXhrPrototype,
} from "../src/activity/index.ts";

const UnknownNumberCode = Schema.TaggedStruct("Unknown", {
  code: Schema.Finite,
});

const UnknownStringCode = Schema.TaggedStruct("Unknown", {
  code: Schema.String,
});

const UnknownRaw = Schema.TaggedStruct("Unknown", {
  raw: Schema.Unknown,
});

const makeSampleUser = (id = "u-1") => ({
  id,
  username: "darkie",
  discriminator: "0",
  avatar: "avatar_hash",
  global_name: "Darkie",
  flags: 64,
  public_flags: 64,
  bot: false,
  avatar_decoration_data: {
    asset: "deco_asset",
    sku_id: "sku_1",
    expires_at: null,
  },
});

describe("conducord/activity full 1-to-1 command & event parity", () => {
  it("executes all 27 remaining RPC commands with typed Effect decoding and extensible fallbacks", async () => {
    const memory = ActivityTransport.memory({
      handlers: {
        ENCOURAGE_HW_ACCELERATION: () => Effect.succeed({ enabled: true }),
        GET_CHANNELS: () =>
          Effect.succeed({
            channels: [
              { id: "c-1", name: "general", type: 0 },
              { id: "c-2", name: "future-type", type: 99999 },
            ],
          }),
        GET_CHANNEL_PERMISSIONS: () => Effect.succeed({ permissions: "2147483656" }),
        GET_CONTEXT: () =>
          Effect.succeed({
            surface: { type: 99, unknown_field: true },
            launch: { custom_id: "launch-1" },
            platform: "xr_headset",
          }),
        GET_CURRENT_USER: () => Effect.succeed(makeSampleUser("me")),
        GET_CURRENT_USER_GUILD_MEMBER: () =>
          Effect.succeed({
            user_id: "me",
            guild_id: "g-1",
            nick: "Boss",
            avatar: null,
            avatar_decoration_data: null,
            banner: null,
            roles: ["r-1"],
            joined_at: "2026-01-01T00:00:00Z",
            premium_since: null,
            communication_disabled_until: null,
            pending: false,
            flags: 0,
          }),
        GET_ENTITLEMENTS_EMBEDDED: () =>
          Effect.succeed({
            entitlements: [
              {
                id: "ent-1",
                sku_id: "sku-1",
                application_id: "app-1",
                user_id: "me",
                gift_code_flags: 0,
                type: ActivityEntitlementType.Purchase,
              },
              {
                id: "ent-2",
                sku_id: "sku-2",
                application_id: "app-1",
                user_id: "me",
                gift_code_flags: 0,
                type: 999,
              },
            ],
          }),
        GET_GUILD: () =>
          Effect.succeed({
            id: "g-1",
            name: "Conducord HQ",
            icon_url: null,
            vanity_url_code: "conducord",
          }),
        GET_GUILD_MEMBER: () => Effect.succeed(null),
        GET_PLATFORM_BEHAVIORS: () => Effect.succeed({ iosKeyboardResizesView: true }),
        GET_QUEST: () =>
          Effect.succeed({
            quest_id: "q-1",
            enrolled_at: null,
            completed_at: null,
            external_cta_url: "https://discord.com/quests/q-1",
          }),
        GET_QUEST_ENROLLMENT_STATUS: () =>
          Effect.succeed({
            quest_id: "q-1",
            is_enrolled: true,
            enrolled_at: "2026-12-20",
          }),
        GET_RELATIONSHIPS: () =>
          Effect.succeed({
            relationships: [
              {
                type: 1,
                user: makeSampleUser("u-2"),
                presence: {
                  status: "online",
                  activity: {
                    name: "SCUtilities",
                    type: 0,
                    party: { id: "party-1", size: [1, 4], privacy: 1 },
                  },
                },
              },
            ],
          }),
        GET_ROLES: () =>
          Effect.succeed({
            roles: [
              {
                id: "r-1",
                name: "Admin",
                color: 0xff0000,
                colors: { primary_color: 0xff0000, secondary_color: null, tertiary_color: null },
                hoist: true,
                position: 1,
                permissions: "8",
                managed: false,
                mentionable: true,
                icon: null,
                unicode_emoji: null,
                tags: {},
                flags: 0,
              },
            ],
          }),
        GET_SKUS_EMBEDDED: () =>
          Effect.succeed({
            skus: [
              {
                id: "sku-1",
                name: "Pro Pack",
                type: ActivitySkuType.Consumable,
                price: { amount: 499, currency: "usd" },
                application_id: "app-1",
                flags: 0,
                release_date: null,
              },
            ],
          }),
        GET_USER: () => Effect.succeed(makeSampleUser("u-9")),
        INITIATE_IMAGE_UPLOAD: () =>
          Effect.succeed({ image_url: "https://cdn.discordapp.com/ephemeral/img.png" }),
        INVITE_USER_EMBEDDED: () => Effect.succeed(null),
        OPEN_SHARE_MOMENT_DIALOG: () => Effect.succeed(null),
        OPEN_USER_PROFILE: () => Effect.succeed({ opened: true }),
        QUEST_START_TIMER: () => Effect.succeed({ success: true }),
        REQUEST_PROXY_TICKET_REFRESH: () => Effect.succeed({ ticket: "ticket-xyz" }),
        SET_ACTIVITY: () =>
          Effect.succeed({
            name: "Brawl Match",
            type: 0,
            state: "In Queue",
            details: "3v3 Ranked",
          }),
        SET_CONFIG: () => Effect.succeed({ use_interactive_pip: true }),
        START_PURCHASE: () => Effect.succeed(null),
        USER_SETTINGS_GET_LOCALE: () => Effect.succeed({ locale: "en-US" }),
      },
    });

    const program = Effect.gen(function* () {
      const hw = yield* Activity.encourageHardwareAcceleration();
      expect(hw.enabled).toBe(true);

      const channels = yield* Activity.getChannels({ guildId: ActivityGuildId("g-1") });
      expect(channels.channels[0]?.type).toBe("guildText");
      expect(channels.channels[1]?.type).toEqual(UnknownNumberCode.make({ code: 99999 }));

      const perms = yield* Activity.getChannelPermissions();
      expect(hasActivityPermission(perms.permissions, ActivityPermission.Administrator)).toBe(true);
      expect(
        hasActivityPermission(perms.permissions, ActivityPermission.UseApplicationCommands),
      ).toBe(true);
      expect(hasActivityPermission(perms.permissions, ActivityPermission.CreateInstantInvite)).toBe(
        false,
      );
      expect(ActivityPermission.UseExternalApps).toBe(1n << 50n);
      expect(Object.keys(ActivityPermission)).toHaveLength(49);

      const ctx = yield* Activity.getContext();
      expect(ctx.surface).toEqual(UnknownRaw.make({ raw: { type: 99, unknown_field: true } }));
      expect(ctx.platform).toEqual(UnknownStringCode.make({ code: "xr_headset" }));
      expect(Option.getOrNull(ctx.launch.custom_id)).toBe("launch-1");

      const currentUser = yield* Activity.getCurrentUser();
      expect(Option.isSome(currentUser)).toBe(true);

      const currentMember = yield* Activity.getCurrentUserGuildMember({
        guildId: ActivityGuildId("g-1"),
      });

      expect(Option.isSome(currentMember)).toBe(true);

      const entitlements = yield* Activity.getEntitlements();
      expect(entitlements.entitlements[0]?.type).toBe("purchase");
      expect(entitlements.entitlements[1]?.type).toEqual(UnknownNumberCode.make({ code: 999 }));

      const guild = yield* Activity.getGuild({ guildId: ActivityGuildId("g-1"), timeout: 10 });
      expect(guild.name).toBe("Conducord HQ");

      const missingMember = yield* Activity.getGuildMember({
        guildId: ActivityGuildId("g-1"),
        userId: ActivityUserId("u-missing"),
      });

      expect(Option.isNone(missingMember)).toBe(true);

      const behaviors = yield* Activity.getPlatformBehaviors();
      expect(Option.getOrNull(behaviors.iosKeyboardResizesView)).toBe(true);

      const quest = yield* Activity.getQuest();
      expect(quest.quest_id).toBe(ActivityQuestId("q-1"));

      const enrollment = yield* Activity.getQuestEnrollmentStatus({
        questId: ActivityQuestId("q-1"),
      });

      expect(enrollment.is_enrolled).toBe(true);

      const relationships = yield* Activity.getRelationships();
      expect(relationships.relationships).toHaveLength(1);

      const roles = yield* Activity.getRoles({ guildId: ActivityGuildId("g-1") });
      expect(hasActivityPermission(roles.roles[0]?.permissions ?? 0n, 8n)).toBe(true);
      expect(hasActivityPermission(8n, 8n)).toBe(true);

      const skus = yield* Activity.getSkus();
      expect(skus.skus[0]?.type).toBe("consumable");

      const user = yield* Activity.getUser({ id: ActivityUserId("u-9") });
      expect(Option.isSome(user)).toBe(true);

      const upload = yield* Activity.initiateImageUpload();
      expect(upload.image_url).toContain("cdn.discordapp.com");

      yield* Activity.inviteUserEmbedded({ userId: ActivityUserId("u-2"), content: "Join!" });
      yield* Activity.openShareMomentDialog({
        mediaUrl: "https://cdn.discordapp.com/ephemeral/img.png",
      });

      const profile = yield* Activity.openUserProfile({ userId: ActivityUserId("u-2") });
      expect(profile.opened).toBe(true);

      const timer = yield* Activity.questStartTimer({ questId: ActivityQuestId("q-1") });
      expect(timer.success).toBe(true);

      const ticket = yield* Activity.requestProxyTicketRefresh();
      expect(ticket.ticket).toBe("ticket-xyz");

      const presence = yield* Activity.setActivity({
        state: "In Queue",
        details: "3v3 Ranked",
        type: 0,
      });

      expect(Option.isSome(presence)).toBe(true);

      const cfg = yield* Activity.setConfig({ useInteractivePip: true });
      expect(cfg.use_interactive_pip).toBe(true);

      const cancelledPurchase = yield* Activity.startPurchase({ skuId: ActivitySkuId("sku-1") });
      expect(Option.isNone(cancelledPurchase)).toBe(true);

      const locale = yield* Activity.userSettingsGetLocale();
      expect(locale.locale).toBe("en-US");

      const sent = memory.sentCommands();
      const shareMomentCmd = sent.find((c) => c.cmd === "OPEN_SHARE_MOMENT_DIALOG");
      expect(shareMomentCmd?.args).toEqual({
        mediaUrl: "https://cdn.discordapp.com/ephemeral/img.png",
      });
    }).pipe(Effect.provide(memory.layer));

    await Effect.runPromise(Effect.scoped(program));
  });

  it("retries SET_ORIENTATION_LOCK_STATE without grid_lock_state on INVALID_PAYLOAD (4000)", async () => {
    const program = Effect.gen(function* () {
      let attempts = 0;

      const memory = ActivityTransport.memory({
        handlers: {
          SET_ORIENTATION_LOCK_STATE: (args) => {
            attempts += 1;

            if (args?.grid_lock_state !== undefined) {
              return Effect.fail(
                new ActivityRpcError({
                  command: "SET_ORIENTATION_LOCK_STATE",
                  code: RpcErrorCode.InvalidPayload,
                  message: "Unknown field grid_lock_state",
                }),
              );
            }

            return Effect.succeed({});
          },
        },
      });

      yield* Effect.provide(
        Activity.setOrientationLockState({
          lockState: "landscape",
          pictureInPictureLockState: "unlocked",
          gridLockState: "portrait",
        }),
        memory.layer,
      );

      expect(attempts).toBe(2);

      const sent = memory.sentCommands();
      expect(sent[0]?.args).toEqual({
        lock_state: ActivityOrientationLockState.Landscape,
        picture_in_picture_lock_state: ActivityOrientationLockState.Unlocked,
        grid_lock_state: ActivityOrientationLockState.Portrait,
      });
      expect(sent[1]?.args).toEqual({
        lock_state: ActivityOrientationLockState.Landscape,
        picture_in_picture_lock_state: ActivityOrientationLockState.Unlocked,
      });
    });

    await Effect.runPromise(Effect.scoped(program));
  });

  it("streams all 9 remaining Activity events with exact wire args and extensible thermal state", async () => {
    const program = Effect.gen(function* () {
      const memory = ActivityTransport.memory();

      const voiceFiber = yield* Effect.forkChild(
        Activity.events
          .voiceStateUpdate({ channelId: ActivityChannelId("ch-1") })
          .pipe(Stream.take(1), Stream.runCollect, Effect.provide(memory.layer)),
      );

      const speakingStartFiber = yield* Effect.forkChild(
        Activity.events
          .speakingStart(ActivitySpeakingTarget.Channel({ channelId: ActivityChannelId("ch-1") }))
          .pipe(Stream.take(1), Stream.runCollect, Effect.provide(memory.layer)),
      );

      const speakingStopFiber = yield* Effect.forkChild(
        Activity.events
          .speakingStop(ActivitySpeakingTarget.Lobby({ lobbyId: ActivityLobbyId("lobby-1") }))
          .pipe(Stream.take(1), Stream.runCollect, Effect.provide(memory.layer)),
      );

      const memberFiber = yield* Effect.forkChild(
        Activity.events
          .currentGuildMemberUpdate({ guildId: ActivityGuildId("g-1") })
          .pipe(Stream.take(1), Stream.runCollect, Effect.provide(memory.layer)),
      );

      const entitlementFiber = yield* Effect.forkChild(
        Activity.events.entitlementCreate.pipe(
          Stream.take(1),
          Stream.runCollect,
          Effect.provide(memory.layer),
        ),
      );

      const thermalFiber = yield* Effect.forkChild(
        Activity.events.thermalStateUpdate.pipe(
          Stream.take(2),
          Stream.runCollect,
          Effect.provide(memory.layer),
        ),
      );

      const relationshipFiber = yield* Effect.forkChild(
        Activity.events.relationshipUpdate.pipe(
          Stream.take(1),
          Stream.runCollect,
          Effect.provide(memory.layer),
        ),
      );

      const joinFiber = yield* Effect.forkChild(
        Activity.events.activityJoin.pipe(
          Stream.take(1),
          Stream.runCollect,
          Effect.provide(memory.layer),
        ),
      );

      const questFiber = yield* Effect.forkChild(
        Activity.events.questEnrollmentStatusUpdate.pipe(
          Stream.take(1),
          Stream.runCollect,
          Effect.provide(memory.layer),
        ),
      );

      yield* Effect.yieldNow;
      yield* Effect.yieldNow;

      yield* memory.emit("VOICE_STATE_UPDATE", {
        mute: false,
        nick: "Darkie",
        user: makeSampleUser("u-1"),
        voice_state: {
          mute: false,
          deaf: false,
          self_mute: false,
          self_deaf: false,
          suppress: false,
        },
        volume: 100,
      });

      yield* memory.emit("SPEAKING_START", { user_id: "u-1", channel_id: "ch-1" });
      yield* memory.emit("SPEAKING_STOP", { user_id: "u-1", lobby_id: "lobby-1" });
      yield* memory.emit("CURRENT_GUILD_MEMBER_UPDATE", {
        user_id: "u-1",
        guild_id: "g-1",
        nick: "Darkie",
        color_string: "#5865F2",
      });
      yield* memory.emit("ENTITLEMENT_CREATE", {
        entitlement: {
          id: "ent-1",
          sku_id: "sku-1",
          application_id: "app-1",
          user_id: "u-1",
          gift_code_flags: 0,
          type: ActivityEntitlementType.Purchase,
        },
      });
      yield* memory.emit("THERMAL_STATE_UPDATE", { thermal_state: 2 });
      yield* memory.emit("THERMAL_STATE_UPDATE", { thermal_state: 99 });
      yield* memory.emit("RELATIONSHIP_UPDATE", {
        type: 1,
        user: makeSampleUser("u-2"),
      });
      yield* memory.emit("ACTIVITY_JOIN", {
        applicationId: "app-1",
        secret: "join-secret-123",
      });
      yield* memory.emit("QUEST_ENROLLMENT_STATUS_UPDATE", {
        quest_id: "q-1",
        is_enrolled: true,
        enrolled_at: "2026-12-20",
      });

      const voice = yield* Fiber.join(voiceFiber);
      const start = yield* Fiber.join(speakingStartFiber);
      const stop = yield* Fiber.join(speakingStopFiber);
      const member = yield* Fiber.join(memberFiber);
      const entitlement = yield* Fiber.join(entitlementFiber);
      const thermal = yield* Fiber.join(thermalFiber);
      const relationship = yield* Fiber.join(relationshipFiber);
      const join = yield* Fiber.join(joinFiber);
      const quest = yield* Fiber.join(questFiber);

      expect(voice[0]?.nick).toBe("Darkie");
      expect(start[0]?.user_id).toBe(ActivityUserId("u-1"));
      expect(Option.getOrNull(stop[0]?.lobby_id ?? Option.none())).toBe(ActivityLobbyId("lobby-1"));
      expect(Option.getOrNull(member[0]?.color_string ?? Option.none())).toBe("#5865F2");
      expect(entitlement[0]?.entitlement.id).toBe(ActivityEntitlementId("ent-1"));
      expect(thermal[0]?.thermal_state).toBe("serious");
      expect(thermal[1]?.thermal_state).toEqual(UnknownNumberCode.make({ code: 99 }));
      expect(relationship[0]?.user.id).toBe(ActivityUserId("u-2"));
      expect(join[0]?.applicationId).toBe(ActivityClientId("app-1"));
      expect(quest[0]?.quest_id).toBe(ActivityQuestId("q-1"));
    });

    await Effect.runPromise(Effect.scoped(program));
  });

  it("encodes Activity.clearActivity, grouped PKCE authorize, ActivitySpeakingTarget.All, and preserves -1 wire codes", async () => {
    const memory = ActivityTransport.memory({
      handlers: {
        AUTHORIZE: () => Effect.succeed({ code: "pkce-code" }),
        SET_ACTIVITY: () => Effect.succeed(null),
      },
    });

    const program = Effect.gen(function* () {
      const auth = yield* Activity.authorize({
        scope: ["identify"],
        pkce: { challenge: "abc123", method: "S256" },
      });

      expect(auth.code).toBe("pkce-code");

      const cleared = yield* Activity.clearActivity(42);
      expect(Option.isNone(cleared)).toBe(true);

      const thermalFiber = yield* Effect.forkChild(
        Activity.events.thermalStateUpdate.pipe(Stream.take(1), Stream.runCollect),
      );

      const speakingAllFiber = yield* Effect.forkChild(
        Activity.events
          .speakingStart(ActivitySpeakingTarget.All())
          .pipe(Stream.take(1), Stream.runCollect),
      );

      yield* Effect.yieldNow;
      yield* Effect.yieldNow;

      yield* memory.emit("THERMAL_STATE_UPDATE", { thermal_state: -1 });
      yield* memory.emit("SPEAKING_START", { user_id: "u-all" });

      const thermal = yield* Fiber.join(thermalFiber);
      const speaking = yield* Fiber.join(speakingAllFiber);

      expect(thermal[0]?.thermal_state).toEqual(UnknownNumberCode.make({ code: -1 }));
      expect(speaking[0]?.user_id).toBe(ActivityUserId("u-all"));

      const sent = memory.sentCommands();
      const authCmd = sent.find((c) => c.cmd === "AUTHORIZE");
      expect(authCmd?.args).toEqual({
        client_id: "100000000000000000",
        response_type: "code",
        scope: ["identify"],
        code_challenge: "abc123",
        code_challenge_method: "S256",
      });

      const clearCmd = sent.find((c) => c.cmd === "SET_ACTIVITY");
      expect(clearCmd?.args).toEqual({ activity: null, pid: 42 });

      const subCmds = sent.filter((c) => c.cmd === "SUBSCRIBE");
      expect(subCmds).toHaveLength(2);
      expect(subCmds.map((c) => c.args)).toEqual([
        { evt: "THERMAL_STATE_UPDATE" },
        { evt: "SPEAKING_START" },
      ]);
    }).pipe(Effect.provide(memory.layer));

    await Effect.runPromise(Effect.scoped(program));
  });
});

describe("ActivityProxy.rewriteUrl and Scope-managed patchUrlMappings", () => {
  const baseUrl = "https://123456.discordsays.com/";

  it("matches Discord URL mappings and fixes upstream host-anchoring, dot-escaping, and {port} bugs", () => {
    const mappings = [
      { prefix: "/api", target: "example.com" },
      { prefix: "/sub/{subdomain}", target: "{subdomain}.discord.com/foo/bar" },
      { prefix: "/hathora/{subdomain}/{port}", target: "{subdomain}.edge.hathora.dev:{port}" },
    ];

    expect(
      ActivityProxy.rewriteUrl("https://example.com/v1/users?active=1", mappings, {
        baseUrl,
      }).toString(),
    ).toBe("https://123456.discordsays.com/api/v1/users?active=1");

    expect(
      ActivityProxy.rewriteUrl("wss://example.com/socket", mappings, {
        baseUrl,
      }).toString(),
    ).toBe("wss://123456.discordsays.com/api/socket");

    expect(
      ActivityProxy.rewriteUrl("https://test-hyphen.discord.com/foo/bar/baz.bundle", mappings, {
        baseUrl,
      }).toString(),
    ).toBe("https://123456.discordsays.com/sub/test-hyphen/baz.bundle");

    expect(
      ActivityProxy.rewriteUrl("https://us-east.edge.hathora.dev:7777/match", mappings, {
        baseUrl,
      }).toString(),
    ).toBe("https://123456.discordsays.com/hathora/us-east/7777/match");

    expect(
      ActivityProxy.rewriteUrl("https://cdn.example.com/image.png", mappings, {
        baseUrl,
      }).toString(),
    ).toBe("https://cdn.example.com/image.png");

    expect(
      ActivityProxy.rewriteUrl("https://notexample.com/foo", mappings, {
        baseUrl,
      }).toString(),
    ).toBe("https://notexample.com/foo");

    expect(
      ActivityProxy.rewriteUrl("https://exampleXcom/foo", mappings, {
        baseUrl,
      }).toString(),
    ).toBe("https://examplexcom/foo");

    expect(
      ActivityProxy.rewriteUrl("https://other.com/login?next=https://example.com/", mappings, {
        baseUrl,
      }).toString(),
    ).toBe("https://other.com/login?next=https://example.com/");

    const once = ActivityProxy.rewriteUrl("https://example.com/v1/ping", mappings, {
      baseUrl,
      proxyPrefix: "/.proxy",
    }).toString();

    expect(once).toBe("https://123456.discordsays.com/.proxy/api/v1/ping");

    const twice = ActivityProxy.rewriteUrl(once, mappings, {
      baseUrl,
      proxyPrefix: "/.proxy",
    }).toString();

    expect(twice).toBe(once);
  });

  it("patches fetch, WebSocket, XHR (preserving 2-arg async), and DOM src, prevents double-patching, and restores on Scope close", async () => {
    const fetchCalls: Array<{
      readonly url: string;
      readonly method: string;
      readonly body: string;
    }> = [];

    const wsCalls: Array<{
      readonly url: string;
      readonly protocols: string | Array<string> | undefined;
    }> = [];

    const xhrCalls: Array<{ readonly args: ReadonlyArray<unknown> }> = [];
    let observerDisconnected = false;

    const originalFetch = async (input: string | URL | Request, init?: RequestInit) => {
      if (input instanceof Request) {
        const body = input.method === "GET" || input.method === "HEAD" ? "" : await input.text();
        fetchCalls.push({ url: input.url, method: input.method, body });
      } else {
        fetchCalls.push({
          url: input.toString(),
          method: init?.method ?? "GET",
          body: "",
        });
      }

      return new Response("ok");
    };

    class MockWebSocket {
      readonly url: string;
      readonly protocols: string | Array<string> | undefined;

      constructor(url: string | URL, protocols?: string | Array<string>) {
        this.url = url.toString();
        this.protocols = protocols;
        wsCalls.push({ url: this.url, protocols });
      }
    }

    class MockXhr implements ActivityPatchXhrPrototype {
      open(method: string, url: string | URL, ...rest: ReadonlyArray<unknown>): void {
        xhrCalls.push({ args: [method, url, ...rest] });
      }
    }

    const attrs = new Map<string, string>([["src", "https://cdn.game.dev/sprite.png"]]);

    const mockElement: ActivityPatchElementLike = {
      getAttribute: (name) => attrs.get(name) ?? null,
      setAttribute: (name, value) => {
        attrs.set(name, value);
      },
      hasAttribute: (name) => attrs.has(name),
      querySelectorAll: () => [],
    };

    const mockDocument: ActivityPatchDocumentLike = {
      querySelectorAll: () => [mockElement],
    };

    let triggerMutations:
      | ((records: ReadonlyArray<ActivityPatchMutationRecordLike>) => void)
      | undefined;

    const MockMutationObserver: ActivityPatchMutationObserverConstructor = class {
      constructor(callback: (mutations: ReadonlyArray<ActivityPatchMutationRecordLike>) => void) {
        triggerMutations = callback;
      }

      observe(): void {}

      disconnect(): void {
        observerDisconnected = true;
      }
    };

    const target: ActivityPatchTarget = {
      location: {
        href: "https://123456.discordsays.com/",
        host: "123456.discordsays.com",
        protocol: "https:",
      },
      fetch: originalFetch,
      WebSocket: MockWebSocket,
      XMLHttpRequest: MockXhr,
      document: mockDocument,
      MutationObserver: MockMutationObserver,
    };

    const mappings = [
      { prefix: "/api", target: "api.game.dev" },
      { prefix: "/cdn", target: "cdn.game.dev" },
    ];

    const scope = Scope.makeUnsafe();

    await Effect.runPromise(
      ActivityProxy.patchUrlMappings(mappings, {
        target,
        patchSrcAttributes: true,
        proxyPrefix: "/.proxy",
      }).pipe(Effect.provideService(Scope.Scope, scope)),
    );

    await Effect.runPromise(
      ActivityProxy.patchUrlMappings(mappings, {
        target,
        patchSrcAttributes: true,
        proxyPrefix: "/.proxy",
      }).pipe(Effect.provideService(Scope.Scope, scope)),
    );

    expect(attrs.get("src")).toBe("https://123456.discordsays.com/.proxy/cdn/sprite.png");

    attrs.set("src", "https://cdn.game.dev/audio.mp3");
    triggerMutations?.([{ type: "attributes", target: mockElement, addedNodes: [] }]);
    expect(attrs.get("src")).toBe("https://123456.discordsays.com/.proxy/cdn/audio.mp3");

    await target.fetch?.("https://api.game.dev/health");
    await target.fetch?.(
      new Request("https://api.game.dev/score", {
        method: "POST",
        headers: { "x-test": "1" },
        body: JSON.stringify({ score: 42 }),
      }),
    );

    expect(fetchCalls[0]?.url).toBe("https://123456.discordsays.com/.proxy/api/health");
    expect(fetchCalls[1]?.url).toBe("https://123456.discordsays.com/.proxy/api/score");
    expect(fetchCalls[1]?.method).toBe("POST");
    expect(fetchCalls[1]?.body).toBe('{"score":42}');

    const ws =
      target.WebSocket !== undefined
        ? new target.WebSocket("wss://api.game.dev/ws", "v1")
        : undefined;

    expect(ws instanceof MockWebSocket).toBe(true);
    expect(wsCalls[0]).toEqual({
      url: "wss://123456.discordsays.com/.proxy/api/ws",
      protocols: "v1",
    });

    const xhr = new MockXhr();
    xhr.open("GET", "https://api.game.dev/async-check");
    xhr.open("GET", "https://api.game.dev/sync-check", false);
    expect(xhrCalls[0]?.args).toEqual([
      "GET",
      "https://123456.discordsays.com/.proxy/api/async-check",
    ]);
    expect(xhrCalls[1]?.args).toEqual([
      "GET",
      "https://123456.discordsays.com/.proxy/api/sync-check",
      false,
    ]);

    await Effect.runPromise(Scope.close(scope, Exit.void));

    expect(target.fetch).toBe(originalFetch);
    expect(target.WebSocket).toBe(MockWebSocket);
    expect(observerDisconnected).toBe(true);

    xhr.open("GET", "https://api.game.dev/after-restore");
    expect(xhrCalls[2]?.args).toEqual(["GET", "https://api.game.dev/after-restore"]);
  });

  it("is a clean no-op in non-browser SSR environments without window", async () => {
    await Effect.runPromise(
      Effect.scoped(ActivityProxy.patchUrlMappings([{ prefix: "/api", target: "api.game.dev" }])),
    );
  });

  it("decodes optional voice_states on getChannel and recreates <script> tags in patchSrcAttributes", async () => {
    const memory = ActivityTransport.memory({
      handlers: {
        GET_CHANNEL: () =>
          Effect.succeed({
            id: "ch-voice",
            type: 2,
            name: "Voice",
            voice_states: [
              {
                mute: false,
                nick: "Darkie",
                user: makeSampleUser("u-1"),
                voice_state: {
                  mute: false,
                  deaf: false,
                  self_mute: false,
                  self_deaf: false,
                  suppress: false,
                },
                volume: 100,
              },
            ],
          }),
      },
    });

    const channel = await Effect.runPromise(
      Effect.scoped(
        Activity.getChannel({ channelId: ActivityChannelId("ch-voice") }).pipe(
          Effect.provide(memory.layer),
        ),
      ),
    );

    const voiceStates = Option.getOrElse(channel.voice_states, () => []);
    expect(voiceStates).toHaveLength(1);
    expect(voiceStates[0]?.nick).toBe("Darkie");

    const scriptAttrs = new Map<string, string>([
      ["src", "https://cdn.game.dev/engine.js"],
      ["async", "true"],
    ]);

    let insertedAfter: ActivityPatchElementLike | undefined;
    let removed = false;

    const scriptNode: ActivityPatchElementLike = {
      tagName: "SCRIPT",
      innerHTML: "window.__boot = true;",
      attributes: [
        { name: "src", value: "https://cdn.game.dev/engine.js" },
        { name: "async", value: "true" },
      ],
      getAttribute: (name) => scriptAttrs.get(name) ?? null,
      setAttribute: (name, value) => {
        scriptAttrs.set(name, value);
      },
      hasAttribute: (name) => scriptAttrs.has(name),
      querySelectorAll: () => [],
      after(node) {
        if (this !== scriptNode) {
          throw new TypeError("Illegal invocation");
        }

        insertedAfter = node;
      },
      remove() {
        if (this !== scriptNode) {
          throw new TypeError("Illegal invocation");
        }

        removed = true;
      },
    };

    const replacementAttrs = new Map<string, string>();
    const setAttrCalls: Array<readonly [string, string]> = [];

    const createdElement: ActivityPatchElementLike = {
      tagName: "SCRIPT",
      innerHTML: "",
      getAttribute: (name) => replacementAttrs.get(name) ?? null,
      setAttribute: (name, value) => {
        setAttrCalls.push([name, value]);
        replacementAttrs.set(name, value);
      },
      hasAttribute: (name) => replacementAttrs.has(name),
      querySelectorAll: () => [],
    };

    const doc: ActivityPatchDocumentLike = {
      querySelectorAll: () => [scriptNode],
      createElement() {
        if (this !== doc) {
          throw new TypeError("Illegal invocation");
        }

        return createdElement;
      },
    };

    const MockObserver: ActivityPatchMutationObserverConstructor = class {
      observe(): void {}

      disconnect(): void {}
    };

    const target: ActivityPatchTarget = {
      location: {
        href: "https://123456.discordsays.com/",
        host: "123456.discordsays.com",
        protocol: "https:",
      },
      document: doc,
      MutationObserver: MockObserver,
    };

    await Effect.runPromise(
      Effect.scoped(
        ActivityProxy.patchUrlMappings([{ prefix: "/cdn", target: "cdn.game.dev" }], {
          target,
          patchFetch: false,
          patchWebSocket: false,
          patchXhr: false,
          patchSrcAttributes: true,
          proxyPrefix: "/.proxy",
        }),
      ),
    );

    expect(insertedAfter).toBe(createdElement);
    expect(removed).toBe(true);
    expect(createdElement.innerHTML).toBe("window.__boot = true;");
    expect(replacementAttrs.get("async")).toBe("true");
    expect(replacementAttrs.get("src")).toBe("https://123456.discordsays.com/.proxy/cdn/engine.js");
    expect(setAttrCalls).toEqual([
      ["async", "true"],
      ["src", "https://123456.discordsays.com/.proxy/cdn/engine.js"],
    ]);
  });

  it("round-trips known ActivityContextSurface variants (0..4) and Unknown raw payloads, and rejects non-numeric permission strings", () => {
    const knownWireFixtures = [
      { type: 0, channel_id: "ch-0", guild_id: "g-0" },
      { type: 0 },
      { type: 1, channel_id: "ch-1", guild_id: "g-1" },
      { type: 2, channel_id: "ch-2" },
      { type: 3, channel_id: "ch-3", guild_id: "g-3" },
      { type: 4 },
    ] as const;

    const decodeSurface = Schema.decodeUnknownSync(ActivityContextSurfaceSchema);
    const encodeSurface = Schema.encodeSync(ActivityContextSurfaceSchema);

    for (const fixture of knownWireFixtures) {
      const decoded = decodeSurface(fixture);

      expect(encodeSurface(decoded)).toEqual(fixture);
    }

    const unknownWire = { type: 99, future_flag: true };
    const decodedUnknown = decodeSurface(unknownWire);

    expect(decodedUnknown).toEqual(UnknownRaw.make({ raw: unknownWire }));
    expect(encodeSurface(decodedUnknown)).toEqual(unknownWire);

    const decodePerms = Schema.decodeUnknownOption(ActivityPermissionsSchema);

    expect(Option.isSome(decodePerms("2147483656"))).toBe(true);
    expect(Option.isSome(decodePerms(8n))).toBe(true);
    expect(Option.isNone(decodePerms("abc"))).toBe(true);
    expect(Option.isNone(decodePerms(""))).toBe(true);
    expect(Option.isNone(decodePerms("-1"))).toBe(true);
  });

  it("enforces branded entity IDs, non-negative integer pid, closed SetActivity enums, and base64url PKCE challenge", async () => {
    expect(() => ActivityGuildId("")).toThrow();
    expect(() => ActivityUserId("")).toThrow();
    expect(() => ActivityChannelId("")).toThrow();
    expect(() => ActivityClientId("")).toThrow();

    const emptyClientError = await Effect.runPromise(
      Effect.flip(parseActivityContext("", "?frame_id=f1&instance_id=i1&platform=desktop")),
    );

    expect(emptyClientError).toBeInstanceOf(ActivityNotEmbeddedError);

    const guildId = ActivityGuildId("g-1");
    const userId = ActivityUserId("u-1");

    const swappedMemberArgs: Parameters<typeof Activity.getGuildMember>[0] = {
      // @ts-expect-error User IDs cannot be passed where a Guild ID is required
      guildId: userId,
      // @ts-expect-error Guild IDs cannot be passed where a User ID is required
      userId: guildId,
    };

    expect(swappedMemberArgs).toBeDefined();

    const memory = ActivityTransport.memory({
      handlers: {
        SET_ACTIVITY: () => Effect.succeed(null),
        START_PURCHASE: () => Effect.succeed(null),
        AUTHORIZE: () => Effect.succeed({ code: "ok" }),
      },
    });

    const badPids = [Number.NaN, -1, 1.5, Number.POSITIVE_INFINITY];

    const pidErrors = await Effect.runPromise(
      Effect.forEach(badPids, (badPid) =>
        Effect.all([
          Effect.flip(Activity.setActivity({ state: "test" }, badPid)),
          Effect.flip(Activity.clearActivity(badPid)),
          Effect.flip(Activity.startPurchase({ skuId: ActivitySkuId("sku-1"), pid: badPid })),
        ]),
      ).pipe(Effect.provide(memory.layer)),
    );

    for (const [setErr, clearErr, purchaseErr] of pidErrors) {
      expect(setErr).toBeInstanceOf(ActivityDecodeError);
      expect(clearErr).toBeInstanceOf(ActivityDecodeError);
      expect(purchaseErr).toBeInstanceOf(ActivityDecodeError);
    }

    const validZeroPid = await Effect.runPromise(
      Activity.clearActivity(0).pipe(Effect.provide(memory.layer)),
    );

    expect(Option.isNone(validZeroPid)).toBe(true);

    const decodeSetActivity = Schema.decodeUnknownSync(SetActivityPayloadSchema);

    expect(decodeSetActivity({ type: 5, status_display_type: 2, party: { privacy: 1 } })).toEqual({
      type: 5,
      status_display_type: 2,
      party: { privacy: 1 },
    });
    expect(() => decodeSetActivity({ type: 99 })).toThrow();
    expect(() => decodeSetActivity({ status_display_type: 3 })).toThrow();
    expect(() => decodeSetActivity({ party: { privacy: 2 } })).toThrow();

    const decodePkce = Schema.decodeUnknownSync(ActivityPkceSchema);

    expect(decodePkce({ challenge: "abc_DEF-0123", method: "S256" })).toEqual({
      challenge: "abc_DEF-0123",
      method: "S256",
    });

    const badChallenges = ["", "bad+char", "bad/char", "padded=", "has space"];

    for (const badChallenge of badChallenges) {
      expect(() => decodePkce({ challenge: badChallenge })).toThrow();
    }

    const authErrors = await Effect.runPromise(
      Effect.forEach(badChallenges, (badChallenge) =>
        Effect.flip(
          Activity.authorize({
            scope: ["identify"],
            pkce: { challenge: badChallenge, method: "S256" },
          }),
        ),
      ).pipe(Effect.provide(memory.layer)),
    );

    for (const authErr of authErrors) {
      expect(authErr).toBeInstanceOf(ActivityDecodeError);
    }
  });
});
