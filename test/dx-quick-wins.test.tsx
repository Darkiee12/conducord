import { describe, expect, it } from "bun:test";
import { Cause, Context, Data, Effect, Layer, Option, Schema } from "effect";
import {
  Action,
  Command,
  CommandGroup,
  Conducord,
  ChannelId,
  GuardError,
  GuildId,
  MessageId,
  RoleId,
  Snowflake,
  UserId,
  Guards,
  InitialResponder,
  InteractionDispatcher,
  Middleware,
  isGuardError,
} from "../src/index.ts";
import { TestInvocation } from "../src/testing/index.ts";
import { Container, Message, TextDisplay, Ui } from "../src/ui/index.ts";

class GuildTenant extends Context.Service<GuildTenant, { readonly tenantId: string }>()(
  "test/GuildTenant",
) {}

class AdminActor extends Context.Service<AdminActor, { readonly role: string }>()(
  "test/AdminActor",
) {}

class CustomDomainError extends Data.TaggedError("CustomDomainError")<{
  readonly reason: string;
}> {}

const provideTenant = Middleware.make<GuildTenant, never, never>({
  name: "provideTenant",
  phase: "pre-ack",
  scope: "execute",
  run: (_invocation, next) => Effect.provideService(next, GuildTenant, { tenantId: "tenant-1" }),
});

const requireTenantProvideAdmin = Middleware.make<AdminActor, never, GuildTenant>({
  name: "requireTenantProvideAdmin",
  phase: "pre-ack",
  scope: "execute",
  run: (_invocation, next) =>
    Effect.gen(function* () {
      const tenant = yield* GuildTenant;
      return yield* Effect.provideService(next, AdminActor, { role: `admin:${tenant.tenantId}` });
    }),
});

const serializeResponse = (value: unknown): string =>
  JSON.stringify(value, (_key, item) => (typeof item === "bigint" ? String(item) : item));

describe("Tier 1 DX quick wins", () => {
  it("Guards.isGuardError and isGuardError narrow GuardError accurately", () => {
    const guardErr = new GuardError({
      code: "GUILD_ONLY",
      message: "Guild only",
      retryAfterMs: Option.none(),
    });
    const otherErr = new CustomDomainError({ reason: "nope" });

    expect(GuardError.is(guardErr)).toBe(true);
    expect(GuardError.is(otherErr)).toBe(false);
    expect(Guards.isGuardError(guardErr)).toBe(true);
    expect(String(Effect.runSync(GuildId.from("123456789")))).toBe("123456789");
    expect(String(Effect.runSync(UserId.from("987654321")))).toBe("987654321");
    expect(typeof RoleId.from).toBe("function");
    expect(typeof ChannelId.from).toBe("function");
    expect(typeof MessageId.from).toBe("function");
    expect(Snowflake).toBeDefined();
    expect(isGuardError(guardErr)).toBe(true);
    expect(Guards.isGuardError(otherErr)).toBe(false);
    expect(Guards.isGuardError(null)).toBe(false);
    expect(Guards.isGuardError("GuardError")).toBe(false);
    expect(Guards.isGuardError({ _tag: "GuardError" })).toBe(true);
  });

  it("folds sequential middleware tuples and mixed MiddlewareStack arrays at compile time and runtime", async () => {
    const order: Array<string> = [];

    const first = Middleware.make<GuildTenant, never, never>({
      name: "first",
      phase: "pre-ack",
      scope: "execute",
      run: (_inv, next) =>
        Effect.sync(() => {
          order.push("first");
        }).pipe(Effect.andThen(Effect.provideService(next, GuildTenant, { tenantId: "t-42" }))),
    });

    const second = Middleware.make<AdminActor, never, GuildTenant>({
      name: "second",
      phase: "pre-ack",
      scope: "execute",
      run: (_inv, next) =>
        Effect.gen(function* () {
          const tenant = yield* GuildTenant;
          order.push(`second:${tenant.tenantId}`);
          return yield* Effect.provideService(next, AdminActor, { role: "owner" });
        }),
    });

    const slashCmd = Command.slash({
      name: "tuple-test",
      description: "Verifies sequential middleware tuple folding",
      ackPolicy: "Immediate",
      middleware: [Guards.guildOnly(), first, second],
      handler: () =>
        Effect.gen(function* () {
          const tenant = yield* GuildTenant;
          const admin = yield* AdminActor;
          const responder = yield* InitialResponder;
          order.push(`handler:${tenant.tenantId}:${admin.role}`);
          yield* responder.reply(`ok:${tenant.tenantId}:${admin.role}`);
        }),
    });

    const chainedStack = Middleware.chain(provideTenant, requireTenantProvideAdmin);

    const modalAction = Action.modal({
      id: "dx-modal",
      params: [Schema.String] as const,
      ackPolicy: "Immediate",
      middleware: [Guards.guildOnly(), chainedStack],
      handler: ({ params }) =>
        Effect.gen(function* () {
          const admin = yield* AdminActor;
          const responder = yield* InitialResponder;
          yield* responder.reply(`${params[0]}:${admin.role}`);
        }),
    });

    const checkSub = Command.subcommand({
      name: "check",
      description: "Checks inherited services",
      ackPolicy: "Immediate",
      handler: () =>
        Effect.gen(function* () {
          const admin = yield* AdminActor;
          const responder = yield* InitialResponder;
          yield* responder.reply(admin.role);
        }),
    });

    const groupCmd = CommandGroup.make({
      name: "dx-group",
      description: "Group with tuple middleware",
      middleware: [Guards.guildOnly(), provideTenant, requireTenantProvideAdmin],
      subcommands: [checkSub],
    });

    const _checkSlash: import("../src/index.ts").CommandRouteDefinition<
      any,
      never,
      never,
      any,
      never,
      any
    > = slashCmd;
    const _checkModal: import("../src/index.ts").ModalActionRouteDefinition<
      any,
      never,
      any,
      never,
      any
    > = modalAction;
    const _checkGroup: import("../src/index.ts").CommandGroupRouteDefinition<
      any,
      never,
      never,
      never
    > = groupCmd;
    void _checkSlash;
    void _checkModal;
    void _checkGroup;
    const built = await Effect.runPromise(
      Conducord.make({
        routes: [slashCmd, modalAction, groupCmd],
        appLayer: Layer.empty,
      }),
    );

    const dispatcher = InteractionDispatcher.make(built.registry);
    const inv = TestInvocation.slash({
      commandName: "tuple-test",
      guildId: "123456789",
    });

    const response = await Effect.runPromise(dispatcher.dispatch(inv.interaction));
    expect(response.type).toBe(4);
    expect(order).toEqual(["first", "second:t-42", "handler:t-42:owner"]);
  });

  it("supports Ui.make and direct JSX UiSerializable in onError without Effect.orDie and falls back on UiValidationError", async () => {
    const failingCmd = Command.slash({
      name: "boom",
      description: "Fails with GuardError",
      ackPolicy: "Immediate",
      handler: () => Guards.deny("GUILD_ONLY", "Server required"),
    });

    const builtWithUiMake = await Effect.runPromise(
      Conducord.make({
        routes: [failingCmd],
        appLayer: Layer.empty,
        onError: ({ cause }) => {
          const errOpt = Cause.findErrorOption(cause);
          const text =
            Option.isSome(errOpt) && Guards.isGuardError(errOpt.value)
              ? `GUARD:${errOpt.value.code}:${errOpt.value.message}`
              : "UNKNOWN";

          return Ui.make(
            <Message>
              <Container>
                <TextDisplay>{text}</TextDisplay>
              </Container>
            </Message>,
          );
        },
      }),
    );

    const dispatcherA = InteractionDispatcher.make(builtWithUiMake.registry, {
      ...(Option.isSome(builtWithUiMake.onError) ? { onError: builtWithUiMake.onError.value } : {}),
    });

    const dmInv = TestInvocation.slash({ commandName: "boom" });
    const resA = await Effect.runPromise(dispatcherA.dispatch(dmInv.interaction));
    expect(resA.type).toBe(4);
    expect(serializeResponse(resA)).toContain("GUARD:GUILD_ONLY:Server required");

    const builtWithDirectJsx = await Effect.runPromise(
      Conducord.make({
        routes: [failingCmd],
        appLayer: Layer.empty,
        onError: ({ cause }) => {
          const errOpt = Cause.findErrorOption(cause);
          const text =
            Option.isSome(errOpt) && Guards.isGuardError(errOpt.value)
              ? `DIRECT:${errOpt.value.message}`
              : "UNKNOWN";

          return (
            <Message>
              <Container>
                <TextDisplay>{text}</TextDisplay>
              </Container>
            </Message>
          );
        },
      }),
    );

    const dispatcherB = InteractionDispatcher.make(builtWithDirectJsx.registry, {
      ...(Option.isSome(builtWithDirectJsx.onError)
        ? { onError: builtWithDirectJsx.onError.value }
        : {}),
    });

    const resB = await Effect.runPromise(dispatcherB.dispatch(dmInv.interaction));
    expect(resB.type).toBe(4);
    expect(serializeResponse(resB)).toContain("DIRECT:Server required");

    const builtWithInvalidUi = await Effect.runPromise(
      Conducord.make({
        routes: [failingCmd],
        appLayer: Layer.empty,
        onError: () =>
          Ui.make(
            <Message content="conflict">
              <TextDisplay>v2</TextDisplay>
            </Message>,
          ),
      }),
    );

    const dispatcherC = InteractionDispatcher.make(builtWithInvalidUi.registry, {
      ...(Option.isSome(builtWithInvalidUi.onError)
        ? { onError: builtWithInvalidUi.onError.value }
        : {}),
    });

    const resC = await Effect.runPromise(dispatcherC.dispatch(dmInv.interaction));
    expect(resC.type).toBe(4);
    expect(serializeResponse(resC)).toContain("Something went wrong");
  });
});
