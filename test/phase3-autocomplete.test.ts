import { describe, expect, it } from "bun:test";
import { Context, Data, Duration, Effect, Layer, Logger, Option, Predicate, Schema } from "effect";
import {
  ApplicationCommandOptionType,
  ApplicationCommandType,
  Interaction,
  InteractionCallbackType,
  InteractionType,
  type ApplicationCommandInteractionDataOptionEncoded,
} from "effecord/model/interaction";
import {
  Command,
  CommandGroup,
  CommandOption,
  Conducord,
  InitialResponder,
  InteractionDispatcher,
  Middleware,
  Plugin,
  RouteRegistry,
  SubcommandGroup,
  WorkerHandler,
} from "../src/index";

const decodeInteraction = Schema.decodeSync(Interaction);

const makeTopLevelAutocomplete = (
  commandName: string,
  options: ReadonlyArray<ApplicationCommandInteractionDataOptionEncoded>,
): Interaction =>
  decodeInteraction({
    id: "100000000000000301",
    application_id: "200000000000000002",
    type: InteractionType.enums.ApplicationCommandAutocomplete,
    token: "test-auto-token",
    version: 1,
    data: {
      id: "300000000000000003",
      name: commandName,
      type: ApplicationCommandType.enums.ChatInput,
      options: [...options],
    },
  });

const makeSubcommandAutocomplete = (
  rootName: string,
  subcommandName: string,
  options: ReadonlyArray<ApplicationCommandInteractionDataOptionEncoded>,
): Interaction =>
  decodeInteraction({
    id: "100000000000000302",
    application_id: "200000000000000002",
    type: InteractionType.enums.ApplicationCommandAutocomplete,
    token: "test-auto-sub-token",
    version: 1,
    data: {
      id: "300000000000000003",
      name: rootName,
      type: ApplicationCommandType.enums.ChatInput,
      options: [
        {
          name: subcommandName,
          type: ApplicationCommandOptionType.enums.SubCommand,
          options: [...options],
        },
      ],
    },
  });

const makeSubcommandGroupAutocomplete = (
  rootName: string,
  groupName: string,
  subcommandName: string,
  options: ReadonlyArray<ApplicationCommandInteractionDataOptionEncoded>,
): Interaction =>
  decodeInteraction({
    id: "100000000000000303",
    application_id: "200000000000000002",
    type: InteractionType.enums.ApplicationCommandAutocomplete,
    token: "test-auto-group-token",
    version: 1,
    data: {
      id: "300000000000000003",
      name: rootName,
      type: ApplicationCommandType.enums.ChatInput,
      options: [
        {
          name: groupName,
          type: ApplicationCommandOptionType.enums.SubCommandGroup,
          options: [
            {
              name: subcommandName,
              type: ApplicationCommandOptionType.enums.SubCommand,
              options: [...options],
            },
          ],
        },
      ],
    },
  });

interface TenantConfigService {
  readonly prefix: string;
}

class TenantConfig extends Context.Service<TenantConfig, TenantConfigService>()("TenantConfig") {}

interface AuditOnlyService {
  readonly tag: string;
}

class AuditOnly extends Context.Service<AuditOnly, AuditOnlyService>()("AuditOnly") {}

class AutocompleteBoomError extends Data.TaggedError("AutocompleteBoomError")<{
  readonly reason: string;
}> {}

describe("Phase 3: Typed Autocomplete Interactions", () => {
  it("compiles autocomplete: true into application command options and dispatches top-level autocomplete", async () => {
    const search = Command.make({
      name: "search",
      description: "Search docs",
      options: {
        category: CommandOption.string({ description: "Category filter" }),
        query: CommandOption.string({ description: "Search query", autocomplete: true }),
      },
      autocomplete: {
        query: ({ focused, options, invocation }) => {
          const cat = Option.getOrElse(options.category, () => "all");

          return Effect.succeed([
            { name: `[${cat}] ${focused} (${invocation.routeKey})`, value: `${cat}:${focused}` },
          ]);
        },
      },
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("done");
        }),
    });

    const registry = await Effect.runPromise(RouteRegistry.make([search]));
    const bodies = registry.toApplicationCommands();
    const firstBody = bodies[0];

    expect(firstBody?.name).toBe("search");
    expect(firstBody?.options?.find((opt) => opt.name === "query")?.autocomplete).toBe(true);
    expect(
      firstBody?.options?.find((opt) => opt.name === "category")?.autocomplete,
    ).toBeUndefined();

    const dispatcher = InteractionDispatcher.make(registry);

    const interaction = makeTopLevelAutocomplete("search", [
      { name: "category", type: 3, value: "guides" },
      { name: "query", type: 3, value: "eff", focused: true },
    ]);

    const response = await Effect.runPromise(dispatcher.dispatch(interaction));

    expect(response.type).toBe(InteractionCallbackType.enums.ApplicationCommandAutocompleteResult);

    if (response.type === InteractionCallbackType.enums.ApplicationCommandAutocompleteResult) {
      expect(response.data.choices).toEqual([
        { name: "[guides] eff (slash:search)", value: "guides:eff" },
      ]);
    }
  });

  it("dispatches depth-2 and depth-3 subcommand autocomplete with route keys and subcommand metadata", async () => {
    const depth2Leaf = Command.make({
      name: "find",
      description: "Find an item",
      options: {
        term: CommandOption.string({ description: "Search term", autocomplete: true }),
      },
      autocomplete: {
        term: ({ focused, invocation }) =>
          Effect.succeed([
            {
              name: `${invocation.routeKey}:${Option.getOrElse(invocation.subcommand, () => "none")}`,
              value: focused,
            },
          ]),
      },
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("found");
        }),
    });

    const depth3Leaf = Command.make({
      name: "add",
      description: "Add a role",
      options: {
        role_name: CommandOption.string({ description: "Role name", autocomplete: true }),
      },
      autocomplete: {
        role_name: ({ focused, invocation }) =>
          Effect.succeed([
            {
              name: `${invocation.routeKey}:${Option.getOrElse(invocation.subcommandGroup, () => "none")}/${Option.getOrElse(invocation.subcommand, () => "none")}`,
              value: focused,
            },
          ]),
      },
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("added");
        }),
    });

    const group = CommandGroup.make({
      name: "admin",
      description: "Admin commands",
      subcommands: [
        depth2Leaf,
        SubcommandGroup.make({
          name: "roles",
          description: "Role management",
          subcommands: [depth3Leaf],
        }),
      ],
    });

    const registry = await Effect.runPromise(RouteRegistry.make([group]));
    const dispatcher = InteractionDispatcher.make(registry);

    const depth2Response = await Effect.runPromise(
      dispatcher.dispatch(
        makeSubcommandAutocomplete("admin", "find", [
          { name: "term", type: 3, value: "sword", focused: true },
        ]),
      ),
    );

    expect(depth2Response.type).toBe(
      InteractionCallbackType.enums.ApplicationCommandAutocompleteResult,
    );

    if (
      depth2Response.type === InteractionCallbackType.enums.ApplicationCommandAutocompleteResult
    ) {
      expect(depth2Response.data.choices).toEqual([
        { name: "slash:admin find:find", value: "sword" },
      ]);
    }

    const depth3Response = await Effect.runPromise(
      dispatcher.dispatch(
        makeSubcommandGroupAutocomplete("admin", "roles", "add", [
          { name: "role_name", type: 3, value: "mod", focused: true },
        ]),
      ),
    );

    expect(depth3Response.type).toBe(
      InteractionCallbackType.enums.ApplicationCommandAutocompleteResult,
    );

    if (
      depth3Response.type === InteractionCallbackType.enums.ApplicationCommandAutocompleteResult
    ) {
      expect(depth3Response.data.choices).toEqual([
        { name: "slash:admin roles add:roles/add", value: "mod" },
      ]);
    }
  });

  it("preserves raw partial numeric focused values and provides best-effort Option sibling values", async () => {
    const seen: Array<{
      readonly focused: string | number;
      readonly tagPresent: boolean;
      readonly countPresent: boolean;
    }> = [];

    const calc = Command.make({
      name: "calc",
      description: "Numeric autocomplete",
      options: {
        amount: CommandOption.number({
          description: "Amount",
          required: true,
          autocomplete: true,
        }),
        tag: CommandOption.string({ description: "Tag", required: true }),
      },
      autocomplete: {
        amount: ({ focused, options }) => {
          seen.push({
            focused,
            tagPresent: Option.isSome(options.tag),
            countPresent: Option.isSome(options.amount),
          });

          return Effect.succeed([
            { name: `Partial: ${String(focused)}`, value: 12.5 },
            { name: "Exact 42", value: 42 },
          ]);
        },
      },
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("ok");
        }),
    });

    const registry = await Effect.runPromise(RouteRegistry.make([calc]));
    const dispatcher = InteractionDispatcher.make(registry);

    const partialEmpty = await Effect.runPromise(
      dispatcher.dispatch(
        makeTopLevelAutocomplete("calc", [{ name: "amount", type: 10, value: "", focused: true }]),
      ),
    );

    const partialDot = await Effect.runPromise(
      dispatcher.dispatch(
        makeTopLevelAutocomplete("calc", [
          { name: "amount", type: 10, value: "12.", focused: true },
          { name: "tag", type: 3, value: "usd" },
        ]),
      ),
    );

    const exactNum = await Effect.runPromise(
      dispatcher.dispatch(
        makeTopLevelAutocomplete("calc", [{ name: "amount", type: 10, value: 42, focused: true }]),
      ),
    );

    expect(partialEmpty.type).toBe(
      InteractionCallbackType.enums.ApplicationCommandAutocompleteResult,
    );
    expect(partialDot.type).toBe(
      InteractionCallbackType.enums.ApplicationCommandAutocompleteResult,
    );
    expect(exactNum.type).toBe(InteractionCallbackType.enums.ApplicationCommandAutocompleteResult);

    expect(seen).toEqual([
      { focused: "", tagPresent: false, countPresent: false },
      { focused: "12.", tagPresent: true, countPresent: false },
      { focused: 42, tagPresent: false, countPresent: true },
    ]);
  });

  it("runs scope: all middleware and skips scope: execute middleware during autocomplete", async () => {
    const trace: Array<string> = [];

    const appAllMw = Middleware.make<TenantConfig>({
      name: "app-all",
      phase: "pre-ack",
      scope: "all",
      run: (_invocation, next) =>
        Effect.sync(() => {
          trace.push("app-all");
        }).pipe(Effect.andThen(next.pipe(Effect.provideService(TenantConfig, { prefix: "acme" })))),
    });

    const executeOnlyMw = Middleware.make<AuditOnly>({
      name: "execute-only",
      phase: "pre-ack",
      scope: "execute",
      run: (_invocation, next) =>
        Effect.sync(() => {
          trace.push("execute-only");
        }).pipe(Effect.andThen(next.pipe(Effect.provideService(AuditOnly, { tag: "audit" })))),
    });

    const routeAllMw = Middleware.make<never>({
      name: "route-all",
      phase: "pre-ack",
      scope: "all",
      run: (_invocation, next) =>
        Effect.sync(() => {
          trace.push("route-all");
        }).pipe(Effect.andThen(next)),
    });

    const lookup = Command.make({
      name: "lookup",
      description: "Lookup tenant item",
      options: {
        item: CommandOption.string({ description: "Item", autocomplete: true }),
      },
      middleware: [routeAllMw],
      autocomplete: {
        item: ({ focused }) =>
          Effect.gen(function* () {
            const tenant = yield* TenantConfig;

            trace.push("autocomplete-handler");

            return [{ name: `${tenant.prefix}:${focused}`, value: focused }];
          }),
      },
      handler: () =>
        Effect.gen(function* () {
          const audit = yield* AuditOnly;
          const responder = yield* InitialResponder;

          yield* responder.reply(audit.tag);
        }),
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [lookup],
        appLayer: Layer.empty,
        middleware: [appAllMw, executeOnlyMw],
      }),
    );

    const worker = WorkerHandler.make(app, { publicKey: "00".repeat(32) });

    expect(worker.fetch).toBeDefined();

    const dispatcher = InteractionDispatcher.make(app.registry);

    const response = await Effect.runPromise(
      dispatcher.dispatch(
        makeTopLevelAutocomplete("lookup", [
          { name: "item", type: 3, value: "widget", focused: true },
        ]),
      ),
    );

    expect(trace).toEqual(["app-all", "route-all", "autocomplete-handler"]);

    if (response.type === InteractionCallbackType.enums.ApplicationCommandAutocompleteResult) {
      expect(response.data.choices).toEqual([{ name: "acme:widget", value: "widget" }]);
    }
  });

  it("supports plugin-provided scope: all middleware for autocomplete requirements", async () => {
    const pluginAllMw = Middleware.make<TenantConfig>({
      name: "plugin-all",
      phase: "pre-ack",
      scope: "all",
      run: (_invocation, next) =>
        next.pipe(Effect.provideService(TenantConfig, { prefix: "plugin" })),
    });

    const pluginCmd = Command.make({
      name: "pfind",
      description: "Plugin autocomplete",
      options: {
        q: CommandOption.string({ description: "Query", autocomplete: true }),
      },
      autocomplete: {
        q: ({ focused }) =>
          Effect.gen(function* () {
            const tenant = yield* TenantConfig;

            return [{ name: `${tenant.prefix}-${focused}`, value: focused }];
          }),
      },
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("ok");
        }),
    });

    const searchPlugin = Plugin.make({
      name: "search-plugin",
      routes: [pluginCmd],
      middleware: [pluginAllMw],
    });

    const app = await Effect.runPromise(
      Conducord.make({
        routes: [],
        plugins: [searchPlugin],
        appLayer: Layer.empty,
      }),
    );

    const dispatcher = InteractionDispatcher.make(app.registry);

    const response = await Effect.runPromise(
      dispatcher.dispatch(
        makeTopLevelAutocomplete("pfind", [{ name: "q", type: 3, value: "abc", focused: true }]),
      ),
    );

    if (response.type === InteractionCallbackType.enums.ApplicationCommandAutocompleteResult) {
      expect(response.data.choices).toEqual([{ name: "plugin-abc", value: "abc" }]);
    }
  });

  it("sanitizes choices: filters empty names and non-finite numbers, truncates >100 chars, clamps >25 with warning", async () => {
    const warnings: Array<string> = [];

    const captureLogger = Logger.make(({ logLevel, message }) => {
      if (logLevel === "Warn") {
        warnings.push(String(message));
      }
    });

    const longName = "N".repeat(140);
    const longValue = "V".repeat(130);

    const noisyString = Command.make({
      name: "noisy",
      description: "Noisy string autocomplete",
      options: {
        q: CommandOption.string({ description: "Query", autocomplete: true }),
      },
      autocomplete: {
        q: () =>
          Effect.succeed([
            { name: "   ", value: "skip-empty" },
            { name: longName, value: longValue },
            ...Array.from({ length: 30 }, (_, idx) => ({
              name: `Item ${String(idx)}`,
              value: `v-${String(idx)}`,
            })),
          ]),
      },
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("ok");
        }),
    });

    const noisyNumber = Command.make({
      name: "noisynum",
      description: "Noisy numeric autocomplete",
      options: {
        n: CommandOption.number({ description: "Num", autocomplete: true }),
      },
      autocomplete: {
        n: () =>
          Effect.succeed([
            { name: "NaN choice", value: Number.NaN },
            { name: "Inf choice", value: Number.POSITIVE_INFINITY },
            { name: "NegInf choice", value: Number.NEGATIVE_INFINITY },
            { name: "Valid choice", value: 3.14 },
          ]),
      },
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("ok");
        }),
    });

    const registry = await Effect.runPromise(RouteRegistry.make([noisyString, noisyNumber]));
    const dispatcher = InteractionDispatcher.make(registry);

    const strResponse = await Effect.runPromise(
      dispatcher
        .dispatch(
          makeTopLevelAutocomplete("noisy", [{ name: "q", type: 3, value: "x", focused: true }]),
        )
        .pipe(Effect.provide(Logger.layer([captureLogger]))),
    );

    if (strResponse.type === InteractionCallbackType.enums.ApplicationCommandAutocompleteResult) {
      const choices = strResponse.data.choices;
      const firstChoice = choices[0];

      expect(choices.length).toBe(25);
      expect(firstChoice?.name.length).toBe(100);
      expect(
        Predicate.isNotUndefined(firstChoice) && Predicate.isString(firstChoice.value)
          ? firstChoice.value.length
          : 0,
      ).toBe(100);
    }

    expect(warnings.some((msg) => msg.includes("clamping to 25"))).toBe(true);

    const numResponse = await Effect.runPromise(
      dispatcher.dispatch(
        makeTopLevelAutocomplete("noisynum", [{ name: "n", type: 10, value: "3", focused: true }]),
      ),
    );

    if (numResponse.type === InteractionCallbackType.enums.ApplicationCommandAutocompleteResult) {
      expect(numResponse.data.choices).toEqual([{ name: "Valid choice", value: 3.14 }]);
    }
  });

  it("gracefully returns empty choices on typed error, defect, timeout, or unknown route", async () => {
    const failing = Command.make({
      name: "failauto",
      description: "Failing autocomplete",
      options: {
        q: CommandOption.string({ description: "Query", autocomplete: true }),
      },
      autocomplete: {
        q: () => Effect.fail(new AutocompleteBoomError({ reason: "boom" })),
      },
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("ok");
        }),
    });

    const defecting = Command.make({
      name: "defectauto",
      description: "Defecting autocomplete",
      options: {
        q: CommandOption.string({ description: "Query", autocomplete: true }),
      },
      autocomplete: {
        q: () => Effect.die("unexpected crash"),
      },
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("ok");
        }),
    });

    const slow = Command.make({
      name: "slowauto",
      description: "Slow autocomplete",
      options: {
        q: CommandOption.string({ description: "Query", autocomplete: true }),
      },
      autocomplete: {
        q: () => Effect.sleep(Duration.millis(200)).pipe(Effect.as([{ name: "Late", value: "x" }])),
      },
      handler: () =>
        Effect.gen(function* () {
          const responder = yield* InitialResponder;

          yield* responder.reply("ok");
        }),
    });

    const registry = await Effect.runPromise(RouteRegistry.make([failing, defecting, slow]));
    const dispatcher = InteractionDispatcher.make(registry, { autocompleteTimeoutMs: 25 });

    const failRes = await Effect.runPromise(
      dispatcher.dispatch(
        makeTopLevelAutocomplete("failauto", [{ name: "q", type: 3, value: "a", focused: true }]),
      ),
    );

    const defectRes = await Effect.runPromise(
      dispatcher.dispatch(
        makeTopLevelAutocomplete("defectauto", [{ name: "q", type: 3, value: "a", focused: true }]),
      ),
    );

    const slowRes = await Effect.runPromise(
      dispatcher.dispatch(
        makeTopLevelAutocomplete("slowauto", [{ name: "q", type: 3, value: "a", focused: true }]),
      ),
    );

    const unknownRes = await Effect.runPromise(
      dispatcher.dispatch(
        makeTopLevelAutocomplete("doesnotexist", [
          { name: "q", type: 3, value: "a", focused: true },
        ]),
      ),
    );

    for (const res of [failRes, defectRes, slowRes, unknownRes]) {
      expect(res.type).toBe(InteractionCallbackType.enums.ApplicationCommandAutocompleteResult);

      if (res.type === InteractionCallbackType.enums.ApplicationCommandAutocompleteResult) {
        expect(res.data.choices).toEqual([]);
      }
    }
  });

  it("enforces compile-time autocomplete contracts", () => {
    // @ts-expect-error choices and autocomplete are mutually exclusive
    CommandOption.string({
      description: "Invalid combo",
      autocomplete: true,
      choices: [{ name: "A", value: "a" }],
    });

    // @ts-expect-error choices and autocomplete are mutually exclusive
    CommandOption.integer({
      description: "Invalid int combo",
      autocomplete: true,
      choices: [{ name: "One", value: 1 }],
    });

    // @ts-expect-error choices and autocomplete are mutually exclusive
    CommandOption.number({
      description: "Invalid num combo",
      autocomplete: true,
      choices: [{ name: "Half", value: 0.5 }],
    });

    Command.make({
      // @ts-expect-error autocomplete handlers are required when an option sets autocomplete: true
      name: "missingauto",
      description: "Missing autocomplete map",
      options: {
        q: CommandOption.string({ description: "Query", autocomplete: true }),
      },
      handler: () => Effect.void,
    });

    Command.make({
      // @ts-expect-error missing handler for option b
      name: "partialauto",
      description: "Missing one autocomplete key",
      options: {
        a: CommandOption.string({ description: "A", autocomplete: true }),
        b: CommandOption.string({ description: "B", autocomplete: true }),
      },
      // @ts-expect-error missing handler for option b
      autocomplete: {
        a: () => Effect.succeed([]),
      },
      handler: () => Effect.void,
    });

    Command.make({
      // @ts-expect-error autocomplete is disallowed when no option sets autocomplete: true
      name: "extraauto",
      description: "Unexpected autocomplete map",
      options: {
        a: CommandOption.string({ description: "A" }),
      },
      // @ts-expect-error autocomplete is disallowed when no option sets autocomplete: true
      autocomplete: {},
      handler: () => Effect.void,
    });

    const executeOnlyMw = Middleware.make<TenantConfig>({
      name: "exec-only",
      phase: "pre-ack",
      scope: "execute",
      run: (_invocation, next) =>
        next.pipe(Effect.provideService(TenantConfig, { prefix: "exec" })),
    });

    const needsTenantInAutocomplete = Command.make({
      name: "scopedcheck",
      description: "Autocomplete needs TenantConfig",
      options: {
        q: CommandOption.string({ description: "Q", autocomplete: true }),
      },
      autocomplete: {
        q: () =>
          Effect.gen(function* () {
            const tenant = yield* TenantConfig;

            return [{ name: tenant.prefix, value: tenant.prefix }];
          }),
      },
      handler: () => Effect.void,
    });

    const appWithExecuteOnly = Conducord.make({
      routes: [needsTenantInAutocomplete],
      appLayer: Layer.empty,
      middleware: [executeOnlyMw],
    });

    void Effect.map(appWithExecuteOnly, (app) =>
      // @ts-expect-error scope: execute middleware does not satisfy autocomplete AutoR (TenantConfig)
      WorkerHandler.make(app, { publicKey: "00".repeat(32) }),
    );

    expect(true).toBe(true);
  });
});
