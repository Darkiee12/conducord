import { describe, expect, it } from "bun:test";
import { Cause, Context, Effect, Layer, Option, Predicate, Schema } from "effect";
import {
  ApplicationCommandType,
  Interaction,
  InteractionCallbackType,
  InteractionType,
} from "effecord/model/interaction";
import {
  Command,
  Conducord,
  Guards,
  InitialResponder,
  InteractionDispatcher,
  WorkerHandler,
} from "../src/index.ts";
import { HttpEdge } from "../src/http/index.ts";

const decodeInteraction = Schema.decodeUnknownSync(Interaction);

class Translator extends Context.Service<
  Translator,
  { readonly translate: (locale: Option.Option<string>, key: string) => string }
>()("test/Translator") {}

const translatorLayer = Layer.succeed(Translator, {
  translate: (locale, key) =>
    Option.getOrElse(locale, () => "en-US") === "vi" ? `[vi] ${key}` : `[en] ${key}`,
});

describe("foundation readiness: locale, effectful onError, and Worker scheduled()", () => {
  it("surfaces locale and guildLocale on Invocation", async () => {
    const observed: Array<{
      readonly locale: Option.Option<string>;
      readonly guildLocale: Option.Option<string>;
    }> = [];

    const cmd = Command.slash({
      name: "hello",
      description: "Greet user",
      handler: ({ invocation }) =>
        Effect.gen(function* () {
          observed.push({
            locale: invocation.locale,
            guildLocale: invocation.guildLocale,
          });
          const responder = yield* InitialResponder;

          yield* responder.reply("ok");
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [cmd],
        appLayer: Layer.empty,
      }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry);
    const dispatch = Option.getOrThrow(Option.fromUndefinedOr(dispatcher.dispatchWithFollowup));

    const interaction = decodeInteraction({
      id: "200000000000000101",
      application_id: "300000000000000010",
      type: InteractionType.enums.ApplicationCommand,
      token: "tok",
      version: 1,
      locale: "vi",
      guild_locale: "en-US",
      data: {
        id: "400000000000000101",
        name: "hello",
        type: ApplicationCommandType.enums.ChatInput,
      },
    });

    await Effect.runPromise(dispatch(interaction));

    expect(observed).toEqual([
      {
        locale: Option.some("vi"),
        guildLocale: Option.some("en-US"),
      },
    ]);
  });

  it("supports Effect-returning ErrorFormatter with services and locale context", async () => {
    const cmd = Command.slash({
      name: "limited",
      description: "Rate-limited command",
      handler: () => Guards.deny("RATE_LIMITED", "Slow down", { retryAfterMs: 3000 }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [cmd],
        appLayer: translatorLayer,
        onError: ({ cause, locale }) =>
          Effect.gen(function* () {
            const translator = yield* Translator;
            const err = Cause.findErrorOption(cause);

            const key = Option.exists(
              err,
              (value) => Predicate.isTagged(value, "GuardError") && value.code === "RATE_LIMITED",
            )
              ? "rate_limited"
              : "unknown";

            return { content: translator.translate(locale, key) };
          }),
      }),
    );

    const dispatcher = InteractionDispatcher.make(
      app.registry,
      Option.isSome(app.onError) ? { onError: app.onError.value } : {},
    );

    const dispatch = Option.getOrThrow(Option.fromUndefinedOr(dispatcher.dispatchWithFollowup));

    const interaction = decodeInteraction({
      id: "200000000000000102",
      application_id: "300000000000000010",
      type: InteractionType.enums.ApplicationCommand,
      token: "tok",
      version: 1,
      locale: "vi",
      data: {
        id: "400000000000000102",
        name: "limited",
        type: ApplicationCommandType.enums.ChatInput,
      },
    });

    const result = await Effect.runPromise(
      dispatch(interaction).pipe(Effect.provide(app.appLayer)),
    );

    expect(result.body.type).toBe(InteractionCallbackType.enums.ChannelMessageWithSource);

    if (result.body.type === InteractionCallbackType.enums.ChannelMessageWithSource) {
      expect(result.body.data.content).toBe("[vi] rate_limited");
    }
  });

  it("exposes Worker scheduled() hook on WorkerHandler.make and HttpEdge.fromApp when configured", async () => {
    const runs: Array<string> = [];

    const cmd = Command.slash({
      name: "ping",
      description: "Ping",
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("pong");
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [cmd],
        appLayer: translatorLayer,
      }),
    );

    const plainWorker = WorkerHandler.make(app, { publicKey: "00".repeat(32) });

    expect(plainWorker.scheduled).toBeUndefined();

    const scheduledWorker = WorkerHandler.make(app, {
      publicKey: "00".repeat(32),
      interactionsPath: "/interactions",
      onScheduled: (controller, env: { readonly label: string }) =>
        Effect.gen(function* () {
          const translator = yield* Translator;

          runs.push(
            `${env.label}:${controller.cron}:${translator.translate(Option.some("vi"), "cron")}`,
          );
        }),
    });

    expect(scheduledWorker.scheduled).toBeDefined();

    await scheduledWorker.scheduled?.(
      { cron: "*/5 * * * *", scheduledTime: 1700000000000 },
      { label: "worker" },
    );

    const edge = HttpEdge.fromApp(app, {
      publicKey: "00".repeat(32),
      onScheduled: (controller, env: { readonly label: string }) =>
        Effect.gen(function* () {
          const translator = yield* Translator;

          runs.push(
            `${env.label}:${controller.cron}:${translator.translate(Option.none(), "cron")}`,
          );
        }),
    });

    expect(edge.scheduled).toBeDefined();

    await edge.scheduled?.({ cron: "0 * * * *", scheduledTime: 1700000000000 }, { label: "edge" });

    await edge.dispose();

    expect(runs).toEqual(["worker:*/5 * * * *:[vi] cron", "edge:0 * * * *:[en] cron"]);
  });
});
