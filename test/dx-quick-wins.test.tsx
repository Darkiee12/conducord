import { describe, expect, it } from "bun:test";
import { Cause, Context, Data, Effect, Layer, Option, Schema } from "effect";
import {
  Action,
  ChannelId,
  Command,
  CommandGroup,
  Conducord,
  type ErrorFormatter,
  type RouteRegistry,
  GuardError,
  Guards,
  GuildId,
  InitialResponder,
  InteractionDispatcher,
  MessageId,
  Middleware,
  RoleId,
  Snowflake,
  UserId,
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

const makeDispatcher = <E, R>(built: {
  readonly registry: RouteRegistry<E, R>;
  readonly onError: Option.Option<ErrorFormatter<E, R>>;
}) => {
  if (Option.isSome(built.onError)) {
    return InteractionDispatcher.make(built.registry, { onError: built.onError.value });
  }

  return InteractionDispatcher.make(built.registry);
};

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
    expect(String(Effect.runSync(RoleId.from("111222333")))).toBe("111222333");
    expect(String(Effect.runSync(ChannelId.from("444555666")))).toBe("444555666");
    expect(String(Effect.runSync(MessageId.from("777888999")))).toBe("777888999");
    expect(Snowflake).toBeDefined();
    expect(isGuardError(guardErr)).toBe(true);
    expect(Guards.isGuardError(otherErr)).toBe(false);
    expect(Guards.isGuardError(null)).toBe(false);
    expect(Guards.isGuardError("GuardError")).toBe(false);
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

    const dispatcherA = makeDispatcher(builtWithUiMake);

    const dmInv = TestInvocation.slash({ commandName: "boom" });
    const resA = await Effect.runPromise(dispatcherA.dispatch(dmInv.interaction));
    expect(resA.type).toBe(4);
    expect(Bun.inspect(resA)).toContain("GUARD:GUILD_ONLY:Server required");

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

    const dispatcherB = makeDispatcher(builtWithDirectJsx);

    const resB = await Effect.runPromise(dispatcherB.dispatch(dmInv.interaction));
    expect(resB.type).toBe(4);
    expect(Bun.inspect(resB)).toContain("DIRECT:Server required");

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

    const dispatcherC = makeDispatcher(builtWithInvalidUi);

    const resC = await Effect.runPromise(dispatcherC.dispatch(dmInv.interaction));
    expect(resC.type).toBe(4);
    expect(Bun.inspect(resC)).toContain("Something went wrong");
  });
});
