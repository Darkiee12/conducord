# Conducord Plugins, Observability & Full-Stack Reference

All edge-safe plugins (`cache`, `rate-limit`, `tasks`, `observability`, `http`) work on both Cloudflare Workers and Bun/Node VPS. `conducord/prefix` and `conducord/tasks/bullmq` are Node/Bun Gateway-only.

## `conducord/cache` (Edge-Safe)

```ts
import { Effect, Schema } from "effect";
import { Cache, CacheDriver, CachePlugin } from "conducord/cache";

const cachePlugin = CachePlugin.make({
  driver: CacheDriver.memory(), // or CacheDriver.redis(redisClient, { keyPrefix: "bot:cache" })
});

export const guildConfigCache = Cache.readWrite({
  name: "guild-config",
  version: "v1",
  key: (guildId: string) => guildId,
  schema: Schema.Struct({ guildId: Schema.String, prefix: Schema.String }),
  ttl: "5 minutes",
  tags: (guildId) => [`guild:${guildId}`],
  read: (guildId) => Effect.succeed({ guildId, prefix: "!" }),
  mutate: (input: { guildId: string; prefix: string }) => Effect.succeed(input),
  mutationTags: (input) => [`guild:${input.guildId}`],
});

// Inside a handler (requires CacheStore from CachePlugin):
const cfg = yield* guildConfigCache.get(guildId);
const updated = yield* guildConfigCache.mutate({ guildId, prefix: "?" });
yield* guildConfigCache.invalidate(guildId);
yield* Cache.invalidateTag(`guild:${guildId}`);
```
- `failOpen: true` (default) falls back to `read` on store/decode errors; set `failOpen: false` to surface `CacheStoreError` / `CacheCodecError`.

## `conducord/rate-limit` (Edge-Safe)

```ts
import { RateLimit, RateLimitKey, RateLimitPlugin, RateLimitStore } from "conducord/rate-limit";

const rateLimitPlugin = RateLimitPlugin.make({
  store: RateLimitStore.memory(),
});

// Per-route middleware (pre-ack, fails with GuardError):
const guard = RateLimit.guard({
  name: "expensive-op",
  key: RateLimitKey.user, // .user | .guild | .channel | .custom((inv) => ...)
  limit: 3,
  window: "30 seconds",
});
```

## `conducord/tasks` (Edge-Safe) & `conducord/tasks/bullmq` (Node/Bun)

```ts
import { Effect, Schema } from "effect";
import { MemoryTaskDriver, Task, TaskSchedule, TaskScheduler, TasksPlugin } from "conducord/tasks";

export const reminderTask = Task.make({
  name: "send-reminder",
  payload: Schema.Struct({ channelId: Schema.String, text: Schema.String }),
  handler: ({ payload }) => Effect.logInfo(`Reminder for ${payload.channelId}: ${payload.text}`),
});

const tasksPlugin = TasksPlugin.make({
  driver: MemoryTaskDriver.layer(),
  tasks: [reminderTask],
});
// On VPS Gateway when tasks need DiscordRest after Ready: use TasksPlugin.gateway({ driver, tasks })
// On Cloudflare Workers Cron: configure autoStart: false and invoke triggerCron in scheduled()

// Inside a handler (requires TaskScheduler from TasksPlugin):
const scheduler = yield* TaskScheduler;
yield* scheduler.schedule(
  reminderTask,
  { channelId: "123", text: "Standup!" },
  TaskSchedule.Once({ runAt: new Date(Date.now() + 60_000) }),
);
```

## `conducord/prefix` (Gateway / VPS Only)

Key signatures (watch positional `PrefixOption` args, named `args` record, and `PrefixErrorContext`):

```tsx
import { Effect, Option } from "effect";
import {
  PrefixCommand,
  PrefixGuards,
  PrefixOption,
  PrefixPlugin,
  PrefixResponder,
} from "conducord/prefix";
import { Message } from "conducord/ui";

export const announceCommand = PrefixCommand.make({
  name: "announce",
  aliases: ["say"],
  description: "Broadcast a message",
  args: [
    PrefixOption.boolean("loud", { required: false }),
    PrefixOption.rest("body"),
  ] as const,
  middleware: [PrefixGuards.guildOnly()],
  handler: ({ args: { loud, body } }) =>
    Effect.gen(function* () {
      const responder = yield* PrefixResponder;
      const isLoud = Option.getOrElse(loud, () => false);
      yield* responder.replyUi(<Message content={isLoud ? body.toUpperCase() : body} />);
    }),
});

export const prefixPlugin = PrefixPlugin.make({
  commands: [announceCommand],
  allowMention: true,
  resolvePrefix: (guildId) =>
    Option.isSome(guildId) ? Effect.succeed(["!", "?"]) : Effect.succeed(Option.some("!")),
  onMentionOnly: ({ responder }) => responder.reply("Use `/help` or mention me with a command."),
  onError: (error, context) => {
    const name = Option.match(context.invocation, {
      onNone: () => "unknown",
      onSome: (inv) => inv.commandName,
    });
    return Effect.logWarning(`Prefix command ${name} failed: ${String(error)}`);
  },
});
```
- `PrefixOption`: `string`, `integer`, `number`, `boolean`, `user`, `channel`, `role`, `rest` — all take `(name: string, config?: { required?: boolean; description?: string })`. `rest` must be last.
- `args` in `handler` is a **named record** (`{ loud: Option<boolean>, body: string }`), not a tuple.
- `PrefixGuards`: `guildOnly(msg?)`, `dmOnly(msg?)`, `ownersOnly(idsOrEffect, msg?)`, `deny(...)`.

## `conducord/observability`

```ts
import { Observability } from "conducord/observability";

const obsLayer = Observability.layer({
  mode: "prod", // "dev" (pretty console) | "prod" (structured JSON)
  service: "my-bot",
  minLevel: "Info",
});
```

## Custom Plugins, `conducord/http` & `conducord/client`

- `Plugin.make({ name, routes?, layer?, middleware?, rpcGroup?, rawRoutes? })` — use `Layer.scoped` + `Effect.acquireRelease` for resource cleanup.
- `HttpEdge.fromApp(builtApp, { publicKey, ... })` (from `conducord/http`) mounts Discord interactions (`/interactions`), plugin RPC groups (`/api/rpc`), and `rawRoutes` on one shared `Layer.MemoMap`.
- `Client.make<RpcContract>({ url })` (from `conducord/client`) provides a zero-Effect browser JSON-RPC client.
