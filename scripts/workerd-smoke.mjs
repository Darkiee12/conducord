import { Effect, Layer, Option, Schema } from "effect";
import {
  Action,
  Command,
  Conducord,
  CustomId,
  InitialResponder,
  WorkerHandler,
} from "../dist/index.js";
import { AnalyticsDrivers, AnalyticsPlugin } from "../dist/analytics/index.js";
import { Cache, CacheDriver } from "../dist/cache/index.js";
import { Client } from "../dist/client/index.js";
import { HttpEdge } from "../dist/http/index.js";
import { Observability } from "../dist/observability/index.js";
import { parseCommandLine } from "../dist/prefix/index.js";
import { RateLimitStore } from "../dist/rate-limit/index.js";
import { TasksPlugin } from "../dist/tasks/index.js";
import { ActionRow, Button, Message, TextDisplay, Ui } from "../dist/ui/index.js";

export default {
  async fetch(request) {
    const hashed = await Effect.runPromise(CustomId.hashRoutePath("bot/actions/smoke.ts"));
    const encoded = await Effect.runPromise(CustomId.encode(hashed, ["42", "ok"]));
    const decoded = await Effect.runPromise(CustomId.decode(encoded));

    const pingCommand = Command.slash({
      name: "ping",
      description: "Smoke test command",
      ackPolicy: "Immediate",
      handler: () => InitialResponder.reply({ content: "pong" }),
    });

    const okButton = Action.button({
      id: "smoke-ok",
      ackPolicy: "Immediate",
      handler: () => InitialResponder.reply({ content: "clicked" }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [pingCommand, okButton],
        appLayer: Layer.empty,
      }),
    );

    const worker = WorkerHandler.make(app, { publicKey: "00".repeat(32) });
    const invalidSig = await worker.fetch(
      new Request(request.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ type: 1 }),
      }),
    );

    const serialized = await Effect.runPromise(
      Ui.make(
        Message({
          children: [
            TextDisplay({ children: "workerd smoke check" }),
            ActionRow({
              children: [
                Button({
                  style: "primary",
                  label: "Confirm",
                  customId: CustomId.unsafeButton("c1:smoke:1"),
                }),
              ],
            }),
          ],
        }),
      ),
    );

    const cacheVal = await Effect.runPromise(
      Effect.gen(function* () {
        const reader = Cache.read({
          name: "smoke",
          key: (id) => id,
          schema: Schema.String,
          ttl: "1 minute",
          read: (id) => Effect.succeed(`val:${id}`),
        });
        return yield* reader.get("a");
      }).pipe(Effect.provide(CacheDriver.memory({ maxEntries: 16 }))),
    );

    const rlTags = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* RateLimitStore;
        const first = yield* store.consume("k", 1, 60_000);
        const second = yield* store.consume("k", 1, 60_000);
        return [first._tag, second._tag];
      }).pipe(Effect.provide(RateLimitStore.memory({ maxCapacity: 16 }))),
    );

    const parsed = parseCommandLine('deploy "prod us-east" --force');

    const ok =
      hashed.length === 6 &&
      decoded.routeKey === hashed &&
      invalidSig.status === 401 &&
      serialized.components?.length === 2 &&
      cacheVal === "val:a" &&
      rlTags[0] === "Allowed" &&
      rlTags[1] === "Limited" &&
      Option.isSome(parsed) &&
      typeof Client.make === "function" &&
      typeof HttpEdge.fromApp === "function" &&
      typeof Observability.layer === "function" &&
      typeof TasksPlugin.make === "function" &&
      typeof AnalyticsPlugin.make({ driver: AnalyticsDrivers.memory().layer }).name === "string";

    return new Response(JSON.stringify({ ok }), {
      status: ok ? 200 : 500,
      headers: { "content-type": "application/json" },
    });
  },
};
