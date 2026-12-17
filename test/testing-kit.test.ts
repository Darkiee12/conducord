import { describe, expect, it } from "bun:test";
import { Context, Data, Effect, Exit, HashMap, Layer, Option, Schema } from "effect";
import { GuildId } from "effecord/model/guild";
import { RoleId } from "effecord/model/role";
import { UserId } from "effecord/model/user";
import {
  GuardError,
  Guards,
  Invocation,
  Middleware,
  SlashOptionValue,
  type GuardMiddleware,
} from "../src/index";
import {
  ContextMenuTarget,
  TestFixtures,
  TestInvocation,
  TestMiddleware,
} from "../src/testing/index";

const decodeGuildId = Schema.decodeSync(GuildId);
const decodeRoleId = Schema.decodeSync(RoleId);
const decodeUserId = Schema.decodeSync(UserId);

class AppConfig extends Context.Service<
  AppConfig,
  {
    readonly genesisGuildId: GuildId;
    readonly staffRoleId: RoleId;
  }
>()("test/AppConfig") {}

class RequestContext extends Context.Service<RequestContext, { readonly actor: string }>()(
  "test/RequestContext",
) {}

class ConfigOfflineError extends Data.TaggedError("ConfigOfflineError")<{
  readonly reason: string;
}> {}

describe("Invocation namespace accessors", () => {
  it("exposes guild, user, member, role, and permission helpers without effecord imports", () => {
    const inv = TestInvocation.slash({
      commandName: "genesis",
      subcommand: "status",
      guildId: "300000000000000099",
      userId: "500000000000000077",
      username: "admin-user",
      roles: ["900000000000000001", "900000000000000002"],
      permissions: ["ManageGuild", "ModerateMembers"],
    });

    const role1 = decodeRoleId("900000000000000001");
    const roleMissing = decodeRoleId("900000000000000099");

    expect(Option.getOrUndefined(Invocation.guildId(inv))).toBe(
      decodeGuildId("300000000000000099"),
    );
    expect(Option.getOrUndefined(Invocation.userId(inv))).toBe(decodeUserId("500000000000000077"));
    expect(Option.map(Invocation.user(inv), (u) => u.username)).toEqual(Option.some("admin-user"));
    expect(Option.isSome(Invocation.member(inv))).toBe(true);
    expect(Invocation.memberRoles(inv)).toEqual([role1, decodeRoleId("900000000000000002")]);
    expect(Invocation.hasRole(inv, role1)).toBe(true);
    expect(Invocation.hasRole(inv, roleMissing)).toBe(false);
    expect(Invocation.hasAnyRole(inv, [roleMissing, role1])).toBe(true);
    expect(Invocation.hasAnyRole(inv, [roleMissing])).toBe(false);
    expect(Invocation.hasPermissions(inv, ["ManageGuild"])).toBe(true);
    expect(Invocation.hasPermissions(inv, ["Administrator"])).toBe(false);
  });

  it("handles DM invocations cleanly with empty roles and None guild/member", () => {
    const dmInv = TestInvocation.slash({
      commandName: "ping",
      inDm: true,
      userId: "500000000000000088",
    });

    expect(Option.isNone(Invocation.guildId(dmInv))).toBe(true);
    expect(Option.isNone(Invocation.member(dmInv))).toBe(true);
    expect(Option.isNone(Invocation.memberPermissions(dmInv))).toBe(true);
    expect(Invocation.memberRoles(dmInv)).toEqual([]);
    expect(Invocation.hasPermissions(dmInv, ["SendMessages"])).toBe(false);
    expect(Invocation.hasRole(dmInv, decodeRoleId("900000000000000001"))).toBe(false);
    expect(Option.getOrUndefined(Invocation.userId(dmInv))).toBe(
      decodeUserId("500000000000000088"),
    );
  });
});

describe("Guards combinators & GuardMiddleware alias", () => {
  const genesisGuildId = decodeGuildId("300000000000000010");
  const staffRoleId = decodeRoleId("900000000000000010");
  const extraRoleId = decodeRoleId("900000000000000020");

  const configLayer = Layer.succeed(AppConfig, { genesisGuildId, staffRoleId });

  const genesisGuildGuard: GuardMiddleware<AppConfig> = Guards.requireGuild(
    Effect.map(AppConfig, (cfg) => cfg.genesisGuildId),
    "Genesis server only.",
  );

  const genesisStaffGuard: GuardMiddleware<AppConfig> = Guards.any(
    [
      Guards.requirePermissions(["Administrator"]),
      Guards.requireRoles(Effect.map(AppConfig, (cfg) => [cfg.staffRoleId])),
    ],
    "Staff or Administrator required.",
  );

  it("enforces Guards.requireGuild for DM, wrong guild, and allowed guild", async () => {
    const dmExit = await Effect.runPromiseExit(
      TestMiddleware.run(genesisGuildGuard, TestInvocation.slash({ inDm: true })).pipe(
        Effect.provide(configLayer),
      ),
    );

    expect(Exit.isFailure(dmExit)).toBe(true);

    const wrongGuildExit = await Effect.runPromiseExit(
      TestMiddleware.run(
        genesisGuildGuard,
        TestInvocation.slash({ guildId: "300000000000000099" }),
      ).pipe(Effect.provide(configLayer)),
    );

    expect(Exit.isFailure(wrongGuildExit)).toBe(true);

    const okResult = await Effect.runPromise(
      TestMiddleware.run(
        genesisGuildGuard,
        TestInvocation.slash({ guildId: "300000000000000010" }),
      ).pipe(Effect.provide(configLayer)),
    );

    expect(okResult.nextCalled).toBe(true);
  });

  it("supports Guards.requireRoles in both any and all modes", async () => {
    const anyRoleGuard = Guards.requireRoles([staffRoleId, extraRoleId]);
    const allRolesGuard = Guards.requireRoles([staffRoleId, extraRoleId], { mode: "all" });

    const oneRoleInv = TestInvocation.slash({ roles: ["900000000000000010"] });

    const bothRolesInv = TestInvocation.slash({
      roles: ["900000000000000010", "900000000000000020"],
    });

    const anyRes = await Effect.runPromise(TestMiddleware.run(anyRoleGuard, oneRoleInv));
    expect(anyRes.nextCalled).toBe(true);

    const allFail = await Effect.runPromiseExit(TestMiddleware.run(allRolesGuard, oneRoleInv));
    expect(Exit.isFailure(allFail)).toBe(true);

    const allPass = await Effect.runPromise(TestMiddleware.run(allRolesGuard, bothRolesInv));
    expect(allPass.nextCalled).toBe(true);
  });

  it("composes Guards.any, runs next exactly once, and propagates non-GuardError failures", async () => {
    const adminInv = TestInvocation.slash({ permissions: ["Administrator"] });
    const staffInv = TestInvocation.slash({ roles: ["900000000000000010"] });

    const bothInv = TestInvocation.slash({
      permissions: ["Administrator"],
      roles: ["900000000000000010"],
    });

    const guestInv = TestInvocation.slash();

    expect(
      (
        await Effect.runPromise(
          TestMiddleware.run(genesisStaffGuard, adminInv).pipe(Effect.provide(configLayer)),
        )
      ).nextCalled,
    ).toBe(true);

    expect(
      (
        await Effect.runPromise(
          TestMiddleware.run(genesisStaffGuard, staffInv).pipe(Effect.provide(configLayer)),
        )
      ).nextCalled,
    ).toBe(true);

    let nextCount = 0;

    await Effect.runPromise(
      TestMiddleware.runWith(
        genesisStaffGuard,
        bothInv,
        Effect.sync(() => {
          nextCount += 1;

          return "ok";
        }),
      ).pipe(Effect.provide(configLayer)),
    );
    expect(nextCount).toBe(1);

    const guestFailure = await Effect.runPromise(
      TestMiddleware.run(genesisStaffGuard, guestInv).pipe(
        Effect.provide(configLayer),
        Effect.flip,
      ),
    );

    expect(guestFailure).toBeInstanceOf(GuardError);
    expect(guestFailure.message).toBe("Staff or Administrator required.");

    const brokenGuard: GuardMiddleware<never, ConfigOfflineError> = {
      kind: "Middleware",
      name: "broken-config",
      phase: "pre-ack",
      scope: "execute",
      run: () => Effect.fail(new ConfigOfflineError({ reason: "redis down" })),
    };

    const composedWithInfraError = Guards.any([brokenGuard, Guards.guildOnly()]);

    const infraFailure = await Effect.runPromise(
      TestMiddleware.run(composedWithInfraError, guestInv).pipe(Effect.flip),
    );

    expect(infraFailure._tag).toBe("ConfigOfflineError");
  });
});

describe("conducord/testing builders & TestMiddleware", () => {
  it("constructs all 6 Invocation variants with schema-valid effecord models", () => {
    const slash = TestInvocation.slash({
      commandName: "mod",
      subcommandGroup: "user",
      subcommand: "ban",
      options: { reason: SlashOptionValue.String({ value: "spam" }) },
    });

    expect(slash._tag).toBe("SlashInvocation");
    expect(slash.routeKey).toBe("slash:mod user ban");
    expect(HashMap.get(slash.options, "reason")).toEqual(
      Option.some(SlashOptionValue.String({ value: "spam" })),
    );

    const auto = TestInvocation.autocomplete({
      commandName: "search",
      focusedOptionName: "query",
      focusedOptionValue: "brawl",
    });

    expect(auto._tag).toBe("AutocompleteInvocation");
    expect(auto.focusedOptionName).toBe("query");
    expect(auto.focusedOptionValue).toBe("brawl");

    const comp = TestInvocation.component({
      customId: "c1:btn:42",
      rawParams: ["42"],
      values: ["opt-a"],
    });

    expect(comp._tag).toBe("ComponentInvocation");
    expect(comp.rawParams).toEqual(["42"]);

    const modal = TestInvocation.modal({
      customId: "c1:report",
      fields: { summary: "Bug" },
    });

    expect(modal._tag).toBe("ModalInvocation");
    expect(modal.customId).toBe("c1:report");

    const userMenu = TestInvocation.userMenu({
      commandName: "Inspect",
      targetUsername: "alice",
    });

    expect(userMenu._tag).toBe("UserMenuInvocation");
    expect(userMenu.targetUser.username).toBe("alice");

    const messageMenu = TestInvocation.messageMenu({
      commandName: "Quote",
      targetContent: "hello world",
    });

    expect(messageMenu._tag).toBe("MessageMenuInvocation");
    expect(messageMenu.targetMessage.content).toBe("hello world");
  });

  it("runs MiddlewareStack and service-providing middleware via TestMiddleware.runWith", async () => {
    const provideActor = Middleware.make<RequestContext>({
      name: "provide-actor",
      run: (inv, next) =>
        next.pipe(
          Effect.provideService(RequestContext, {
            actor: Option.getOrElse(
              Option.map(Invocation.user(inv), (u) => u.username),
              () => "unknown",
            ),
          }),
        ),
    });

    const stack = Middleware.empty.pipe(
      Middleware.andThen(Guards.guildOnly()),
      Middleware.andThen(Guards.requirePermissions(["ManageMessages"])),
    );

    const inv = TestInvocation.slash({
      username: "darkie",
      permissions: ["ManageMessages"],
    });

    const stackResult = await Effect.runPromise(TestMiddleware.run(stack, inv));
    expect(stackResult.nextCalled).toBe(true);

    const withResult = await Effect.runPromise(
      TestMiddleware.runWith(
        provideActor,
        inv,
        Effect.map(RequestContext, (ctx) => ctx.actor),
      ),
    );

    expect(withResult.nextCalled).toBe(true);
    expect(withResult.value).toEqual(Option.some("darkie"));
  });

  it("supports HashMap and Map inputs, ContextMenuTarget ADT, MiddlewareStack service propagation, and short-circuiting", async () => {
    const slashFromMap = TestInvocation.slash({
      commandName: "mod",
      options: new Map([["reason", SlashOptionValue.String({ value: "from-map" })]]),
    });

    const slashFromHashMap = TestInvocation.slash({
      commandName: "mod",
      options: HashMap.make(["reason", SlashOptionValue.String({ value: "from-hashmap" })]),
    });

    expect(HashMap.get(slashFromMap.options, "reason")).toEqual(
      Option.some(SlashOptionValue.String({ value: "from-map" })),
    );
    expect(HashMap.get(slashFromHashMap.options, "reason")).toEqual(
      Option.some(SlashOptionValue.String({ value: "from-hashmap" })),
    );

    const modalFromMap = TestInvocation.modal({
      customId: "c1:modal",
      fields: new Map([["note", "hello"]]),
    });

    expect(modalFromMap.interaction.data.components.length).toBe(1);

    const base = TestFixtures.decodeBase({ guildId: "300000000000000010" });

    const ctxUser = TestFixtures.buildContextMenuInteraction(
      "Inspect",
      ContextMenuTarget.User({ targetId: "800000000000000001" }),
      base,
    );

    expect(ctxUser.data.name).toBe("Inspect");

    expect(Invocation.hasAnyRole(TestInvocation.slash({ roles: ["900000000000000001"] }), [])).toBe(
      false,
    );
    expect(Option.isSome(Invocation.guildId(TestInvocation.component()))).toBe(true);
    expect(Option.isSome(Invocation.user(TestInvocation.modal()))).toBe(true);
    expect(Option.isSome(Invocation.userId(TestInvocation.userMenu()))).toBe(true);
    expect(Option.isSome(Invocation.userId(TestInvocation.messageMenu()))).toBe(true);
    expect(Option.isSome(Invocation.guildId(TestInvocation.autocomplete()))).toBe(true);

    const provideActor = Middleware.make<RequestContext>({
      name: "provide-actor-stack",
      run: (inv, next) =>
        next.pipe(
          Effect.provideService(RequestContext, {
            actor: Option.getOrElse(
              Option.map(Invocation.user(inv), (u) => u.username),
              () => "unknown",
            ),
          }),
        ),
    });

    const stackWithService = Middleware.empty.pipe(
      Middleware.andThen(Guards.guildOnly()),
      Middleware.andThen(provideActor),
    );

    const stackWithResult = await Effect.runPromise(
      TestMiddleware.runWith(
        stackWithService,
        TestInvocation.slash({ username: "stack-user" }),
        Effect.map(RequestContext, (ctx) => ctx.actor),
      ),
    );

    expect(stackWithResult.nextCalled).toBe(true);
    expect(stackWithResult.value).toEqual(Option.some("stack-user"));

    const silentShortCircuit = Middleware.make({
      name: "silent-short-circuit",
      phase: "pre-ack",
      scope: "execute",
      run: () => Effect.void,
    });

    const silentRun = await Effect.runPromise(
      TestMiddleware.run(silentShortCircuit, TestInvocation.slash()),
    );

    const silentWith = await Effect.runPromise(
      TestMiddleware.runWith(silentShortCircuit, TestInvocation.slash(), Effect.succeed("never")),
    );

    expect(silentRun.nextCalled).toBe(false);
    expect(silentWith.nextCalled).toBe(false);
    expect(silentWith.value).toEqual(Option.none());

    const emptyAllRolesFail = await Effect.runPromise(
      TestMiddleware.run(
        Guards.requireRoles([], { mode: "all", message: "No roles configured" }),
        TestInvocation.slash({ inDm: true }),
      ).pipe(Effect.flip),
    );

    expect(emptyAllRolesFail.code).toBe("MISSING_ROLES");
    expect(emptyAllRolesFail.message).toBe("No roles configured");

    const strOptFail = await Effect.runPromise(
      TestMiddleware.run(
        Guards.requireRoles([Schema.decodeSync(RoleId)("900000000000000099")], "Custom msg"),
        TestInvocation.slash(),
      ).pipe(Effect.flip),
    );

    expect(strOptFail.message).toBe("Custom msg");

    const noFallbackAny = await Effect.runPromise(
      TestMiddleware.run(
        Guards.any([
          Guards.requirePermissions(["Administrator"], "Need admin"),
          Guards.dmOnly("DM only"),
        ]),
        TestInvocation.slash(),
      ).pipe(Effect.flip),
    );

    expect(noFallbackAny.code).toBe("DM_ONLY");
    expect(noFallbackAny.message).toBe("DM only");

    const silentAny = await Effect.runPromise(
      TestMiddleware.run(Guards.any([silentShortCircuit]), TestInvocation.slash()).pipe(
        Effect.flip,
      ),
    );

    expect(silentAny.code).toBe("MISSING_PERMISSIONS");

    const deniedWithRetry = await Effect.runPromise(
      Guards.deny("RATE_LIMITED", "Slow down", { retryAfterMs: 1500 }).pipe(Effect.flip),
    );

    expect(deniedWithRetry.retryAfterMs).toEqual(Option.some(1500));
  });
});
