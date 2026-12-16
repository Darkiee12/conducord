import assert from "node:assert/strict";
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

const hashed = await Effect.runPromise(CustomId.hashRoutePath("bot/actions/smoke.ts"));
assert.equal(hashed.length, 6);

const encoded = await Effect.runPromise(CustomId.encode(hashed, ["42", "ok"]));
const decoded = await Effect.runPromise(CustomId.decode(encoded));
assert.equal(decoded.routeKey, hashed);
assert.deepEqual(decoded.params, ["42", "ok"]);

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
assert.equal(typeof worker.fetch, "function");

const invalidSigResponse = await worker.fetch(
  new Request("https://example.com/", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: 1 }),
  }),
);
assert.equal(invalidSigResponse.status, 401);

const messageTree = Message({
  children: [
    TextDisplay({ children: "Runtime smoke check" }),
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
});
const serialized = await Effect.runPromise(Ui.make(messageTree));
assert.equal(serialized.components?.length, 2);

const cacheResult = await Effect.runPromise(
  Effect.gen(function* () {
    const reader = Cache.read({
      name: "smoke",
      key: (id) => id,
      schema: Schema.String,
      ttl: "1 minute",
      read: (id) => Effect.succeed(`val:${id}`),
    });
    const first = yield* reader.get("a");
    const second = yield* reader.get("a");
    return [first, second];
  }).pipe(Effect.provide(CacheDriver.memory({ maxEntries: 16 }))),
);
assert.deepEqual(cacheResult, ["val:a", "val:a"]);

const rlResult = await Effect.runPromise(
  Effect.gen(function* () {
    const store = yield* RateLimitStore;
    const first = yield* store.consume("k", 1, 60_000);
    const second = yield* store.consume("k", 1, 60_000);
    return [first._tag, second._tag];
  }).pipe(Effect.provide(RateLimitStore.memory({ maxCapacity: 16 }))),
);
assert.deepEqual(rlResult, ["Allowed", "Limited"]);

const parsed = parseCommandLine('deploy "prod us-east" --force');
assert.equal(Option.isSome(parsed), true);

assert.equal(typeof Client.make, "function");
assert.equal(typeof HttpEdge.fromApp, "function");
assert.equal(typeof Observability.layer, "function");
assert.equal(typeof TasksPlugin.make, "function");
const analyticsMem = AnalyticsDrivers.memory();
assert.equal(typeof AnalyticsPlugin.make({ driver: analyticsMem.layer }).name, "string");
