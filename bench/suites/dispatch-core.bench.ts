import { Context, Effect, Layer, Logger, ManagedRuntime, Option, References, Schema } from "effect";
import { Interaction } from "effecord/model/interaction";
import { Message } from "effecord/model/message";
import {
  Action,
  Command,
  CommandGroup,
  CommandOption,
  Conducord,
  DeferredResponder,
  Guards,
  InitialResponder,
  InteractionDispatcher,
  Middleware,
  ModalField,
  RouteRegistry,
  SnowflakeBase62,
  SubcommandGroup,
  UpdateResponder,
} from "../../src/index.ts";
import { bench, benchAsync, defineSuite } from "../harness.ts";

const decodeInteraction = Schema.decodeUnknownSync(Interaction);

class TraceTag extends Context.Service<TraceTag, { readonly id: string }>()("bench/TraceTag") {}

const preAckMw = Middleware.make<TraceTag>({
  name: "bench-pre",
  phase: "pre-ack",
  scope: "all",
  run: (_inv, next) => next.pipe(Effect.provideService(TraceTag, { id: "t1" })),
});

const postAckMw = Middleware.make<never>({
  name: "bench-post",
  phase: "post-ack",
  scope: "execute",
  run: (_inv, next) => next,
});

const pingCmd = Command.slash({
  name: "ping",
  description: "Simple ping",
  handler: () => Effect.flatMap(InitialResponder, (r) => r.reply("Pong!")),
});

const multiOptCmd = Command.slash({
  name: "search",
  description: "Search with 5 options",
  options: {
    query: CommandOption.string({ description: "Query", autocomplete: true }),
    limit: CommandOption.integer({ description: "Limit", required: false }),
    exact: CommandOption.boolean({ description: "Exact match", required: false }),
    category: CommandOption.string({ description: "Category", required: false }),
    tag: CommandOption.string({ description: "Tag", required: false }),
  },
  autocomplete: {
    query: ({ focused }) =>
      Effect.succeed(
        Array.from({ length: 25 }, (_, i) => ({
          name: `${focused || "item"}-${String(i)}`,
          value: `v-${String(i)}`,
        })),
      ),
  },
  handler: ({ options }) => {
    const lim = Option.getOrElse(options.limit, () => 10);
    return Effect.flatMap(InitialResponder, (r) => r.reply(`${options.query}:${String(lim)}`));
  },
});

const guardedCmd = Command.slash({
  name: "admin",
  description: "Guarded command",
  middleware: [preAckMw, Guards.guildOnly(), postAckMw],
  handler: () => Effect.flatMap(InitialResponder, (r) => r.reply("ok")),
});

const addRoleCmd = Command.subcommand({
  name: "add",
  description: "Add role",
  ackPolicy: "Defer",
  middleware: [preAckMw, postAckMw] as const,
  handler: () => Effect.flatMap(DeferredResponder, (r) => r.editReply("Role added")),
});

const deepGroup = CommandGroup.make({
  name: "mod",
  description: "Moderation",
  subcommands: [
    SubcommandGroup.make({
      name: "role",
      description: "Roles",
      subcommands: [addRoleCmd],
    }),
  ],
});

const voteAction = Action.button({
  id: "vote",
  params: [SnowflakeBase62, Schema.FiniteFromString] as const,
  ackPolicy: "Immediate",
  handler: ({ params: [guildId, page] }) =>
    Effect.flatMap(UpdateResponder, (r) => r.update(`${guildId}:${String(page)}`)),
});

const reportModal = Action.modal({
  id: "report",
  fields: {
    summary: ModalField.text(),
    severity: ModalField.text(),
  },
  handler: ({ fields }) =>
    Effect.flatMap(DeferredResponder, (r) => r.editReply(`${fields.summary}:${fields.severity}`)),
});

const voteCustomId = Effect.runSync(voteAction.customId(["1289456123456789012", 3]));
const reportCustomId = Effect.runSync(reportModal.customId([]));

const baseUser = {
  id: "100000000000000001",
  username: "tester",
  discriminator: "0",
  avatar: null,
  global_name: null,
};

const makeSlashInteraction = (
  name: string,
  options?: ReadonlyArray<Record<string, unknown>>,
  guildId?: string,
) =>
  decodeInteraction({
    id: "200000000000000001",
    application_id: "300000000000000001",
    type: 2,
    token: "bench-token",
    version: 1,
    ...(guildId !== undefined ? { guild_id: guildId, channel_id: "400000000000000001" } : {}),
    user: baseUser,
    data: {
      id: "500000000000000001",
      name,
      type: 1,
      ...(options !== undefined ? { options } : {}),
    },
  });

const pingIx = makeSlashInteraction("ping", undefined, "600000000000000001");
const multiOptIx = makeSlashInteraction(
  "search",
  [
    { name: "query", type: 3, value: "effect" },
    { name: "limit", type: 4, value: 15 },
    { name: "exact", type: 5, value: true },
    { name: "category", type: 3, value: "docs" },
    { name: "tag", type: 3, value: "v4" },
  ],
  "600000000000000001",
);
const guardedPassIx = makeSlashInteraction("admin", undefined, "600000000000000001");
const guardedDenyIx = makeSlashInteraction("admin");
const deepSubIx = makeSlashInteraction(
  "mod",
  [
    {
      name: "role",
      type: 2,
      options: [{ name: "add", type: 1, options: [] }],
    },
  ],
  "600000000000000001",
);

const autocompleteIx = decodeInteraction({
  id: "200000000000000002",
  application_id: "300000000000000001",
  type: 4,
  token: "bench-token",
  version: 1,
  guild_id: "600000000000000001",
  user: baseUser,
  data: {
    id: "500000000000000002",
    name: "search",
    type: 1,
    options: [{ name: "query", type: 3, value: "eff", focused: true }],
  },
});

const buttonIx = decodeInteraction({
  id: "200000000000000003",
  application_id: "300000000000000001",
  type: 3,
  token: "bench-token",
  version: 1,
  guild_id: "600000000000000001",
  user: baseUser,
  data: {
    custom_id: voteCustomId,
    component_type: 2,
  },
  message: {
    id: "500000000000000005",
    channel_id: "400000000000000001",
    author: baseUser,
    content: "Poll",
    timestamp: "2026-01-01T00:00:00.000Z",
    edited_timestamp: null,
    tts: false,
    mention_everyone: false,
    mentions: [],
    mention_roles: [],
    attachments: [],
    embeds: [],
    pinned: false,
    type: 0,
  },
});

const modalIx = decodeInteraction({
  id: "200000000000000004",
  application_id: "300000000000000001",
  type: 5,
  token: "bench-token",
  version: 1,
  guild_id: "600000000000000001",
  user: baseUser,
  data: {
    custom_id: reportCustomId,
    components: [
      {
        type: 1,
        components: [{ type: 4, custom_id: "summary", value: "Spike" }],
      },
      {
        type: 1,
        components: [{ type: 4, custom_id: "severity", value: "sev2" }],
      },
    ],
  },
});

const benchMockMessage = Schema.decodeSync(Message)({
  id: "123456789012345678",
  channel_id: "234567890123456789",
  author: {
    id: "345678901234567890",
    username: "conducord",
    discriminator: "0",
    global_name: null,
    avatar: null,
  },
  content: "",
  timestamp: "2026-01-01T00:00:00.000Z",
  edited_timestamp: null,
  tts: false,
  mention_everyone: false,
  mentions: [],
  mention_roles: [],
  attachments: [],
  embeds: [],
  pinned: false,
  type: 0,
});

const noopFollowupAdapter = () => ({
  editReply: () => Effect.succeed(benchMockMessage),
  followup: () => Effect.succeed(benchMockMessage),
});

const largeRoutes = [
  ...Array.from({ length: 50 }, (_, i) =>
    Command.slash({
      name: `cmd${String(i)}` as "cmd0",
      description: `Command ${String(i)}` as "Command 0",
      handler: () => Effect.flatMap(InitialResponder, (r) => r.reply("ok")),
    }),
  ),
  ...Array.from({ length: 80 }, (_, i) =>
    Action.bindPath(
      Action.button({
        ackPolicy: "Immediate",
        handler: () => Effect.flatMap(UpdateResponder, (r) => r.update("ok")),
      }),
      `actions/generated/act-${String(i)}`,
    ),
  ),
] as const;

const benchRoutes = [pingCmd, multiOptCmd, guardedCmd, deepGroup, voteAction, reportModal] as const;

const builtBenchApp = Effect.runSync(
  Conducord.make({
    routes: benchRoutes,
    appLayer: Layer.empty,
  }),
);

const benchDispatcher = InteractionDispatcher.make(builtBenchApp.registry, {
  followupAdapter: noopFollowupAdapter,
});

const dispatchWithFollowup = Option.getOrThrow(
  Option.fromUndefinedOr(benchDispatcher.dispatchWithFollowup),
);

interface DispatchBenchCtx {
  readonly runtime: ManagedRuntime.ManagedRuntime<never, never>;
}

const silentLogLayer = Layer.merge(
  Logger.layer([]),
  Layer.succeed(References.MinimumLogLevel, "None"),
);

export const dispatchCoreSuite = defineSuite<DispatchBenchCtx>({
  name: "dispatch",
  setup: () => ({
    runtime: ManagedRuntime.make(silentLogLayer),
  }),
  teardown: async (ctx) => {
    await ctx.runtime.dispose();
  },
  cases: [
    benchAsync("Slash Immediate (0 opts, 0 mw)", (ctx) =>
      ctx.runtime.runPromise(dispatchWithFollowup(pingIx)),
    ),
    benchAsync("Slash Immediate (5 opts)", (ctx) =>
      ctx.runtime.runPromise(dispatchWithFollowup(multiOptIx)),
    ),
    benchAsync("Slash Immediate (pre-ack + Guard + post-ack pass)", (ctx) =>
      ctx.runtime.runPromise(dispatchWithFollowup(guardedPassIx)),
    ),
    benchAsync("Slash Guard fast-fail deny (DM)", (ctx) =>
      ctx.runtime.runPromise(dispatchWithFollowup(guardedDenyIx)),
    ),
    benchAsync("Deep SubcommandGroup Defer (Phase 1 + Phase 2)", async (ctx) => {
      const result = await ctx.runtime.runPromise(dispatchWithFollowup(deepSubIx));
      if (Option.isSome(result.followup)) {
        await ctx.runtime.runPromise(result.followup.value);
      }
      return result;
    }),
    benchAsync("Action.button Immediate (SnowflakeBase62 + int)", (ctx) =>
      ctx.runtime.runPromise(dispatchWithFollowup(buttonIx)),
    ),
    benchAsync("Action.modal DeferEphemeral (Phase 1 + Phase 2)", async (ctx) => {
      const result = await ctx.runtime.runPromise(dispatchWithFollowup(modalIx));
      if (Option.isSome(result.followup)) {
        await ctx.runtime.runPromise(result.followup.value);
      }
      return result;
    }),
    benchAsync("Autocomplete (25 choices)", (ctx) =>
      ctx.runtime.runPromise(dispatchWithFollowup(autocompleteIx)),
    ),
    bench("RouteRegistry.make cold (50 cmds + 80 hashed actions)", () =>
      Effect.runSync(RouteRegistry.make(largeRoutes))),
  ],
});
