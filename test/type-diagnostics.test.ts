import { describe, expect, it } from "bun:test";
import { Context, Effect, Layer } from "effect";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  Action,
  Command,
  Conducord,
  Guards,
  Middleware,
  Plugin,
  UpdateResponder,
} from "../src/index.ts";
import { CloudflareEnv, HttpEdge } from "../src/http/index.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const TSC_BIN = join(REPO_ROOT, "node_modules", ".bin", "tsc");
const SRC_INDEX = join(REPO_ROOT, "src", "index.ts");
const SRC_HTTP = join(REPO_ROOT, "src", "http", "index.ts");

const runTypeDiagnostics = (
  fixtures: ReadonlyArray<readonly [name: string, source: string]>,
): ReadonlyMap<string, string> => {
  const cacheDir = join(REPO_ROOT, "node_modules", ".cache");
  mkdirSync(cacheDir, { recursive: true });
  const dir = mkdtempSync(join(cacheDir, "conducord-type-diag-"));

  try {
    const files: Array<string> = [];

    for (const [name, source] of fixtures) {
      const filePath = join(dir, name);
      writeFileSync(filePath, source, "utf8");
      files.push(filePath);
    }

    const tsconfigPath = join(dir, "tsconfig.json");
    writeFileSync(
      tsconfigPath,
      JSON.stringify(
        {
          extends: join(REPO_ROOT, "tsconfig.json"),
          compilerOptions: {
            noUnusedLocals: false,
            noUnusedParameters: false,
          },
          include: files,
          exclude: [],
        },
        null,
        2,
      ),
      "utf8",
    );

    const proc = Bun.spawnSync([TSC_BIN, "-p", tsconfigPath, "--noEmit", "--pretty", "false"], {
      cwd: REPO_ROOT,
      stdout: "pipe",
      stderr: "pipe",
    });

    const combined = `${proc.stdout.toString("utf8")}\n${proc.stderr.toString("utf8")}`;
    const names = fixtures.map(([name]) => name);
    const byFile = new Map<string, Array<string>>(names.map((name) => [name, []]));

    let currentFile: string | undefined;

    for (const line of combined.split("\n")) {
      const matchedName = names.find((name) => line.includes(`/${name}(`));

      if (matchedName !== undefined) {
        currentFile = matchedName;
        byFile.get(matchedName)?.push(line);
      } else if (currentFile !== undefined && line.startsWith("  ")) {
        byFile.get(currentFile)?.push(line);
      } else {
        currentFile = undefined;
      }
    }

    return new Map(
      Array.from(byFile.entries(), ([name, lines]) => [name, lines.join("\n")] as const),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

describe("Track 3 & v0.5.0-rc compile-time diagnostics", () => {
  const longDesc =
    "This command description is intentionally longer than one hundred characters so Discord rejects it cleanly!";

  const diagnostics = runTypeDiagnostics([
    [
      "long-description.ts",
      `
      import { Effect } from "effect";
      import { Command } from ${JSON.stringify(SRC_INDEX)};

      export const cmd = Command.slash({
        name: "help",
        description: ${JSON.stringify(longDesc)},
        handler: () => Effect.void,
      });
    `,
    ],
    [
      "invalid-slash-name.ts",
      `
      import { Effect } from "effect";
      import { Command } from ${JSON.stringify(SRC_INDEX)};

      export const cmd = Command.slash({
        name: "Bad Name",
        description: "Valid description",
        handler: () => Effect.void,
      });
    `,
    ],
    [
      "invalid-option-name.ts",
      `
      import { Effect } from "effect";
      import { Action,
  Command, CommandOption } from ${JSON.stringify(SRC_INDEX)};

      export const cmd = Command.slash({
        name: "search",
        description: "Search items",
        options: {
          BadOption: CommandOption.string({ description: "Query" }),
        },
        handler: () => Effect.void,
      });
    `,
    ],
    [
      "invalid-autocomplete-choices.ts",
      `
      import { CommandOption } from ${JSON.stringify(SRC_INDEX)};

      export const opt = CommandOption.string({
        description: "Query",
        autocomplete: true,
        choices: [{ name: "One", value: "one" }],
      });
    `,
    ],
    [
      "invalid-guild-user-install.ts",
      `
      import { Effect } from "effect";
      import { Command } from ${JSON.stringify(SRC_INDEX)};

      export const cmd = Command.slash({
        name: "hybrid",
        description: "Invalid guild + user install",
        integrationTypes: ["user"],
        registration: "guild",
        handler: () => Effect.void,
      });
    `,
    ],
    [
      "invalid-mw-pre-ack-responder.ts",
      `
      import { Effect } from "effect";
      import { InitialResponder,
  UpdateResponder, Middleware, type AckPolicyViolationError } from ${JSON.stringify(SRC_INDEX)};

      export const mw = Middleware.make<never, AckPolicyViolationError, InitialResponder>({
        name: "bad-pre-ack",
        phase: "pre-ack",
        scope: "execute",
        run: (_inv, next) =>
          Effect.gen(function* () {
            const responder = yield* InitialResponder;
            yield* responder.reply("nope");
            yield* next;
          }),
      });
    `,
    ],
    [
      "invalid-mw-all-scope-responder.ts",
      `
      import { Effect } from "effect";
      import { InitialResponder, Middleware, type AckPolicyViolationError } from ${JSON.stringify(SRC_INDEX)};

      export const mw = Middleware.make<never, AckPolicyViolationError, InitialResponder>({
        name: "bad-all-scope",
        scope: "all",
        run: (_inv, next) =>
          Effect.gen(function* () {
            const responder = yield* InitialResponder;
            yield* responder.reply("nope");
            yield* next;
          }),
      });
    `,
    ],
    [
      "invalid-global-mw-responder.ts",
      `
      import { Effect, Layer } from "effect";
      import { Conducord, InitialResponder, Middleware, type AckPolicyViolationError } from ${JSON.stringify(SRC_INDEX)};

      const responderMw = Middleware.make<never, AckPolicyViolationError, InitialResponder>({
        name: "exec-responder",
        scope: "execute",
        run: (_inv, next) =>
          Effect.gen(function* () {
            const responder = yield* InitialResponder;
            yield* responder.reply("nope");
            yield* next;
          }),
      });

      export const app = Conducord.make({
        routes: [],
        appLayer: Layer.empty,
        middleware: [responderMw],
      });
    `,
    ],
    [
      "invalid-any-stack-responder-bypass.ts",
      `
      import { Effect, Layer } from "effect";
      import {
        Conducord,
        InitialResponder,
        Middleware,
        RouteRegistry,
        type AckPolicyViolationError,
        type AnyMiddlewareStack,
        type Invocation,
      } from ${JSON.stringify(SRC_INDEX)};

      const responderMw = Middleware.make<never, AckPolicyViolationError, InitialResponder>({
        name: "exec-responder",
        scope: "execute",
        run: (_inv, next) =>
          Effect.gen(function* () {
            const responder = yield* InitialResponder;
            yield* responder.reply("nope");
            yield* next;
          }),
      });

      const widenedStack: AnyMiddlewareStack<
        Invocation,
        AckPolicyViolationError,
        InitialResponder
      > = Middleware.from(responderMw);

      export const app = Conducord.make({
        routes: [],
        appLayer: Layer.empty,
        middleware: widenedStack,
      });

      export const registry = RouteRegistry.make([], {
        middleware: widenedStack,
      });
    `,
    ],
    [
      "valid-responder-free-default-scope.ts",
      `
      import { Context, Effect, Layer } from "effect";
      import {
        Command,
        CommandOption,
        Conducord,
        Middleware,
        WorkerHandler,
      } from ${JSON.stringify(SRC_INDEX)};

      class TenantConfig extends Context.Service<TenantConfig, { readonly prefix: string }>()(
        "test/TenantConfig",
      ) {}

      const defaultScopeMw = Middleware.make<TenantConfig>({
        name: "provide-tenant",
        run: (_inv, next) => next.pipe(Effect.provideService(TenantConfig, { prefix: "ok" })),
      });

      const autoCmd = Command.slash({
        name: "lookup",
        description: "Lookup with autocomplete",
        options: {
          q: CommandOption.string({ description: "Query", autocomplete: true }),
        },
        autocomplete: {
          q: () =>
            Effect.gen(function* () {
              const cfg = yield* TenantConfig;
              return [{ name: cfg.prefix, value: cfg.prefix }];
            }),
        },
        handler: () => Effect.void,
      });

      export const appEffect = Conducord.make({
        routes: [autoCmd],
        appLayer: Layer.empty,
        middleware: [defaultScopeMw],
      });

      export const workerEffect = Effect.map(appEffect, (app) =>
        WorkerHandler.make(app, { publicKey: "00".repeat(32) }),
      );
    `,
    ],
    [
      "invalid-group-meta-widening.ts",
      `
      import { Context } from "effect";
      import { CommandGroup, type CommandGroupMeta } from ${JSON.stringify(SRC_INDEX)};

      class FakeService extends Context.Service<FakeService, { readonly id: string }>()("FakeService") {}

      const emptyMeta = CommandGroup.meta({
        description: "Moderation commands",
      });

      export const widened: CommandGroupMeta<never, never, FakeService, never, never> = emptyMeta;
    `,
    ],
    [
      "invalid-group-guild-user-install.ts",
      `
      import { Effect } from "effect";
      import { Command, CommandGroup } from ${JSON.stringify(SRC_INDEX)};

      const ban = Command.subcommand({
        name: "ban",
        description: "Ban a user",
        handler: () => Effect.void,
      });

      export const group = CommandGroup.make({
        name: "mod",
        description: "Moderation commands",
        integrationTypes: ["user"],
        registration: "guild",
        subcommands: [ban],
      });
    `,
    ],
    [
      "invalid-group-meta-guild-user-install.ts",
      `
      import { CommandGroup } from ${JSON.stringify(SRC_INDEX)};

      export const meta = CommandGroup.meta({
        description: "Moderation commands",
        integrationTypes: ["user"],
        registration: "guild",
      });
    `,
    ],
    [
      "invalid-subcommand-nsfw.ts",
      `
      import { Effect } from "effect";
      import { Command } from ${JSON.stringify(SRC_INDEX)};

      export const sub = Command.subcommand({
        description: "Ban a user",
        nsfw: true,
        handler: () => Effect.void,
      });
    `,
    ],
    [
      "invalid-user-menu-description.ts",
      `
      import { Effect } from "effect";
      import { Command } from ${JSON.stringify(SRC_INDEX)};

      export const menu = Command.userMenu({
        name: "Inspect User",
        description: "Context menus have no description",
        handler: () => Effect.void,
      });
    `,
    ],
    [
      "invalid-bind-named-command.ts",
      `
      import { Effect } from "effect";
      import { Command } from ${JSON.stringify(SRC_INDEX)};

      const named = Command.slash({
        name: "ping",
        description: "Ping",
        handler: () => Effect.void,
      });

      export const rebound = Command.bindName(named, "pong");
    `,
    ],
    [
      "invalid-wrong-context-menu-export-kind.ts",
      `
      import { Effect } from "effect";
      import { Command } from ${JSON.stringify(SRC_INDEX)};

      const wrongUserMod = {
        userMenu: Command.messageMenu({
          name: "Quote Message",
          handler: () => Effect.void,
        }),
      };

      const wrongMessageMod = {
        messageMenu: Command.userMenu({
          name: "Inspect User",
          handler: () => Effect.void,
        }),
      };

      export const collectedUser = Command.collectRouteModule(wrongUserMod, "wrong-user");
      export const collectedMessage = Command.collectRouteModule(wrongMessageMod, "wrong-msg");
    `,
    ],
    [
      "invalid-empty-route-module.ts",
      `
      import { Command } from ${JSON.stringify(SRC_INDEX)};

      export const collected = Command.collectRouteModule({}, "empty");
    `,
    ],
    [
      "invalid-leaf-pre-ack-erased-by-outer-post-ack.ts",
      `
      import { Context, Effect, Layer } from "effect";
      import { Command, Conducord, Middleware, WorkerHandler } from ${JSON.stringify(SRC_INDEX)};

      class PreAckSecret extends Context.Service<PreAckSecret, { readonly token: string }>()(
        "test/PreAckSecret",
      ) {}

      const leafPreAck = Middleware.make<never, never, PreAckSecret>({
        name: "leaf-pre-ack",
        phase: "pre-ack",
        scope: "execute",
        run: (_inv, next) =>
          Effect.gen(function* () {
            yield* PreAckSecret;
            return yield* next;
          }),
      });

      const outerPostAckProvider = Middleware.make<PreAckSecret>({
        name: "outer-post-ack",
        phase: "post-ack",
        scope: "execute",
        run: (_inv, next) => next.pipe(Effect.provideService(PreAckSecret, { token: "late" })),
      });

      const cmd = Command.slash({
        name: "secret",
        description: "Needs pre-ack secret",
        middleware: [leafPreAck],
        handler: () => Effect.void,
      });

      export const appEffect = Conducord.make({
        routes: [cmd],
        appLayer: Layer.empty,
        middleware: [outerPostAckProvider],
      });

      export const workerEffect = Effect.map(appEffect, (app) =>
        WorkerHandler.make(app, { publicKey: "00".repeat(32) }),
      );
    `,
    ],
    [
      "valid-ordered-middleware-stack.ts",
      `
      import { Context, Effect, Layer } from "effect";
      import { Command, Conducord, InitialResponder, Middleware, WorkerHandler } from ${JSON.stringify(SRC_INDEX)};

      class AuthContext extends Context.Service<AuthContext, { readonly userId: string }>()(
        "test/AuthContext",
      ) {}

      class AuditContext extends Context.Service<AuditContext, { readonly actor: string }>()(
        "test/AuditContext",
      ) {}

      const provideAuth = Middleware.make<AuthContext>({
        name: "provide-auth",
        run: (_inv, next) => next.pipe(Effect.provideService(AuthContext, { userId: "u1" })),
      });

      const requireAuthProvideAudit = Middleware.make<AuditContext, never, AuthContext>({
        name: "audit",
        run: (_inv, next) =>
          Effect.gen(function* () {
            const auth = yield* AuthContext;
            return yield* next.pipe(Effect.provideService(AuditContext, { actor: auth.userId }));
          }),
      });

      const stack = Middleware.empty.pipe(
        Middleware.andThen(provideAuth),
        Middleware.andThen(requireAuthProvideAudit),
      );

      const cmd = Command.slash({
        name: "secure",
        description: "Secure command",
        middleware: stack,
        handler: () =>
          Effect.gen(function* () {
            const audit = yield* AuditContext;
            const responder = yield* InitialResponder;
            yield* responder.reply(audit.actor);
          }),
      });

      export const appEffect = Conducord.make({
        routes: [cmd],
        appLayer: Layer.empty,
      });

      export const workerEffect = Effect.map(appEffect, (app) =>
        WorkerHandler.make(app, { publicKey: "00".repeat(32) }),
      );
    `,
    ],
    [
      "invalid-reversed-middleware-stack.ts",
      `
      import { Context, Effect, Layer } from "effect";
      import { Command, Conducord, Middleware, WorkerHandler } from ${JSON.stringify(SRC_INDEX)};

      class AuthContext extends Context.Service<AuthContext, { readonly userId: string }>()(
        "test/AuthContext",
      ) {}

      const provideAuth = Middleware.make<AuthContext>({
        name: "provide-auth",
        run: (_inv, next) => next.pipe(Effect.provideService(AuthContext, { userId: "u1" })),
      });

      const requireAuth = Middleware.make<never, never, AuthContext>({
        name: "require-auth",
        run: (_inv, next) =>
          Effect.gen(function* () {
            yield* AuthContext;
            return yield* next;
          }),
      });

      const reversedStack = Middleware.empty.pipe(
        Middleware.andThen(requireAuth),
        Middleware.andThen(provideAuth),
      );

      const cmd = Command.slash({
        name: "broken",
        description: "Reversed middleware",
        middleware: reversedStack,
        handler: () => Effect.void,
      });

      export const appEffect = Conducord.make({
        routes: [cmd],
        appLayer: Layer.empty,
      });

      export const workerEffect = Effect.map(appEffect, (app) =>
        WorkerHandler.make(app, { publicKey: "00".repeat(32) }),
      );
    `,
    ],
    [
      "valid-ordered-plugin-layers.ts",
      `
      import { Context, Effect, Layer } from "effect";
      import { Conducord, Plugin } from ${JSON.stringify(SRC_INDEX)};

      class ServiceA extends Context.Service<ServiceA, { readonly id: string }>()("test/ServiceA") {}

      class ServiceB extends Context.Service<ServiceB, { readonly label: string }>()("test/ServiceB") {}

      const pluginA = Plugin.make({
        name: "plugin-a",
        layer: Layer.succeed(ServiceA, { id: "a1" }),
      });

      const pluginB = Plugin.make({
        name: "plugin-b",
        layer: Layer.effect(
          ServiceB,
          Effect.map(ServiceA, (a) => ({ label: a.id })),
        ),
      });

      export const appEffect = Conducord.make({
        routes: [],
        plugins: [pluginA, pluginB],
        appLayer: Layer.empty,
      });
    `,
    ],
    [
      "invalid-reversed-plugin-layers.ts",
      `
      import { Context, Effect, Layer } from "effect";
      import { Conducord, Plugin } from ${JSON.stringify(SRC_INDEX)};

      class ServiceA extends Context.Service<ServiceA, { readonly id: string }>()("test/ServiceA") {}

      class ServiceB extends Context.Service<ServiceB, { readonly label: string }>()("test/ServiceB") {}

      const pluginA = Plugin.make({
        name: "plugin-a",
        layer: Layer.succeed(ServiceA, { id: "a1" }),
      });

      const pluginB = Plugin.make({
        name: "plugin-b",
        layer: Layer.effect(
          ServiceB,
          Effect.map(ServiceA, (a) => ({ label: a.id })),
        ),
      });

      export const appEffect = Conducord.make({
        routes: [],
        plugins: [pluginB, pluginA],
        appLayer: Layer.empty,
      });
    `,
    ],
    [
      "invalid-http-edge-middleware-missing-service.ts",
      `
      import { Context, Effect, Layer } from "effect";
      import { Conducord } from ${JSON.stringify(SRC_INDEX)};
      import { HttpEdge } from ${JSON.stringify(SRC_HTTP)};

      class MissingHttpService extends Context.Service<
        MissingHttpService,
        { readonly ok: boolean }
      >()("diag/MissingHttpService") {}

      export const invalidEffect = Effect.gen(function* () {
        const app = yield* Conducord.make({
          routes: [],
          appLayer: Layer.empty,
        });

        return HttpEdge.httpFromApp(app, {
          middleware: (httpEffect) => Effect.andThen(MissingHttpService, httpEffect),
        });
      });
    `,
    ],
    [
      "valid-choices-narrowing.ts",
      `
      import { Effect, Option } from "effect";
      import { Command, CommandOption } from ${JSON.stringify(SRC_INDEX)};

      export const cmd = Command.slash({
        name: "choices-ok",
        description: "Valid choices narrowing",
        options: {
          mode: CommandOption.string({
            description: "Mode",
            required: true,
            choices: [
              { name: "Fast", value: "fast" },
              { name: "Slow", value: "slow" },
            ],
          }),
          level: CommandOption.integer({
            description: "Level",
            required: false,
            choices: [
              { name: "One", value: 1 },
              { name: "Two", value: 2 },
            ],
          }),
          scale: CommandOption.number({
            description: "Scale",
            required: true,
            choices: [{ name: "Half", value: 0.5 }],
          }),
          empty: CommandOption.string({
            description: "Empty",
            required: true,
            choices: [],
          }),
        },
        handler: ({ options }) => {
          const mode: "fast" | "slow" = options.mode;
          const level: Option.Option<1 | 2> = options.level;
          const scale: 0.5 = options.scale;
          const empty: string = options.empty;
          return Effect.log(mode, level, scale, empty);
        },
      });
    `,
    ],
    [
      "invalid-choices-narrowing.ts",
      `
      import { Effect } from "effect";
      import { Command, CommandOption } from ${JSON.stringify(SRC_INDEX)};

      export const cmd = Command.slash({
        name: "choices-bad",
        description: "Invalid choices assignment",
        options: {
          mode: CommandOption.string({
            description: "Mode",
            required: true,
            choices: [
              { name: "Fast", value: "fast" },
              { name: "Slow", value: "slow" },
            ],
          }),
        },
        handler: ({ options }) => {
          const wrong: "turbo" = options.mode;
          return Effect.log(wrong);
        },
      });
    `,
    ],
  ]);

  it("reports ConducordTypeError for overlong description without overload fallthrough on name", () => {
    const output = diagnostics.get("long-description.ts") ?? "";

    expect(output).toContain("ConducordTypeError");
    expect(output).toContain("at most 100 characters");
    expect(output).not.toContain("Type '\"help\"' is not assignable to type 'undefined'");
    expect(output).not.toContain("Type '\"help\"' is not assignable to type 'never'");
  });

  it("reports ConducordTypeError for invalid slash command name", () => {
    const output = diagnostics.get("invalid-slash-name.ts") ?? "";

    expect(output).toContain("ConducordTypeError");
    expect(output).toContain("must not contain whitespace");
  });

  it("reports ConducordTypeError for invalid option name in ValidOptionsMap", () => {
    const output = diagnostics.get("invalid-option-name.ts") ?? "";

    expect(output).toContain("ConducordTypeError");
    expect(output).toContain("Option name must be lowercase");
  });

  it("reports ConducordTypeError for autocomplete + choices conflict", () => {
    const output = diagnostics.get("invalid-autocomplete-choices.ts") ?? "";

    expect(output).toContain("ConducordTypeError");
    expect(output).toContain("cannot specify both 'autocomplete: true' and 'choices'");
  });

  it("rejects guild registration combined with user install on Command.slash", () => {
    const output = diagnostics.get("invalid-guild-user-install.ts") ?? "";

    expect(output).toContain(
      "Type '\"user\"' is not assignable to type 'GuildOnlyIntegrationTypeInput'",
    );
  });

  it("reports ConducordTypeError for responder in pre-ack middleware", () => {
    const output = diagnostics.get("invalid-mw-pre-ack-responder.ts") ?? "";

    expect(output).toContain("ConducordTypeError");
    expect(output).toContain("Pre-ack middleware");
  });

  it("reports ConducordTypeError for responder in scope: all middleware", () => {
    const output = diagnostics.get("invalid-mw-all-scope-responder.ts") ?? "";

    expect(output).toContain("ConducordTypeError");
    expect(output).toContain("scope: 'execute'");
  });

  it("reports ConducordTypeError for responder in global Conducord.make middleware", () => {
    const output = diagnostics.get("invalid-global-mw-responder.ts") ?? "";

    expect(output).toContain("ConducordTypeError");
    expect(output).toContain(
      "Global, plugin, and group middleware cannot require responder services",
    );
  });

  it("reports ConducordTypeError when AnyMiddlewareStack carries a responder requirement into Conducord.make or RouteRegistry.make", () => {
    const output = diagnostics.get("invalid-any-stack-responder-bypass.ts") ?? "";

    expect(output).toContain("ConducordTypeError");
    expect(output).toContain(
      "Global, plugin, and group middleware cannot require responder services",
    );
  });

  it("keeps responder-free Middleware.make without scope defaulting to all and propagating services to autocomplete", () => {
    const output = diagnostics.get("valid-responder-free-default-scope.ts") ?? "";

    expect(output).toBe("");
  });

  it("rejects widening an empty CommandGroupMeta to fabricate provided services", () => {
    const output = diagnostics.get("invalid-group-meta-widening.ts") ?? "";

    expect(output).toContain("preMwProvides");
    expect(output).toContain("Type 'FakeService' is not assignable to type 'never'");
  });

  it("rejects CommandGroup.make with guild registration and user install", () => {
    const output = diagnostics.get("invalid-group-guild-user-install.ts") ?? "";

    expect(output).toContain(
      "Type '\"user\"' is not assignable to type 'GuildOnlyIntegrationTypeInput'",
    );
  });

  it("rejects CommandGroup.meta with guild registration and user install", () => {
    const output = diagnostics.get("invalid-group-meta-guild-user-install.ts") ?? "";

    expect(output).toContain(
      "Type '\"user\"' is not assignable to type 'GuildOnlyIntegrationTypeInput'",
    );
  });

  it("rejects top-level-only metadata (nsfw) on Command.subcommand at authoring site", () => {
    const output = diagnostics.get("invalid-subcommand-nsfw.ts") ?? "";

    expect(output).toContain("'nsfw' does not exist in type");
  });

  it("rejects description on Command.userMenu at authoring site", () => {
    const output = diagnostics.get("invalid-user-menu-description.ts") ?? "";

    expect(output).toContain("'description' does not exist in type");
  });

  it("rejects Command.bindName on already-named commands", () => {
    const output = diagnostics.get("invalid-bind-named-command.ts") ?? "";

    expect(output).toContain("UnboundCommandRouteDefinition");
  });

  it("rejects mismatched userMenu/messageMenu export kinds in Command.collectRouteModule", () => {
    const output = diagnostics.get("invalid-wrong-context-menu-export-kind.ts") ?? "";

    expect(output).toContain("Named 'userMenu' export must be created with Command.userMenu");
    expect(output).toContain("Named 'messageMenu' export must be created with Command.messageMenu");
  });

  it("rejects empty module in Command.collectRouteModule", () => {
    const output = diagnostics.get("invalid-empty-route-module.ts") ?? "";

    expect(output).toContain(
      "Command route module must export at least one of 'default', 'userMenu', or 'messageMenu'",
    );
  });

  it("preserves leaf pre-ack middleware requirements in AckR so outer post-ack middleware cannot erase them", () => {
    const output = diagnostics.get("invalid-leaf-pre-ack-erased-by-outer-post-ack.ts") ?? "";

    expect(output).toContain("PreAckSecret");
  });

  it("satisfies downstream middleware requirements in ordered left-to-right MiddlewareStack", () => {
    const output = diagnostics.get("valid-ordered-middleware-stack.ts") ?? "";

    expect(output).toBe("");
  });

  it("rejects reversed MiddlewareStack where required service is only provided later", () => {
    const output = diagnostics.get("invalid-reversed-middleware-stack.ts") ?? "";

    expect(output).toContain("AuthContext");
  });

  it("accepts left-to-right ordered plugin layers and rejects reversed plugin layers", () => {
    const validOutput = diagnostics.get("valid-ordered-plugin-layers.ts") ?? "";
    const invalidOutput = diagnostics.get("invalid-reversed-plugin-layers.ts") ?? "";

    expect(validOutput).toBe("");
    expect(invalidOutput).toContain("ConducordTypeError");
    expect(invalidOutput).toContain("earlier plugin");

    class ServiceA extends Context.Service<ServiceA, { readonly id: string }>()("diag/ServiceA") {}

    class ServiceB extends Context.Service<ServiceB, { readonly label: string }>()(
      "diag/ServiceB",
    ) {}

    const pluginA = Plugin.make({
      name: "diag-plugin-a",
      layer: Layer.succeed(ServiceA, { id: "a1" }),
    });

    const pluginB = Plugin.make({
      name: "diag-plugin-b",
      layer: Layer.effect(
        ServiceB,
        Effect.map(ServiceA, (a) => ({ label: a.id })),
      ),
    });

    const checkTypes = () => {
      const valid = Conducord.make({
        routes: [],
        plugins: [pluginA, pluginB],
        appLayer: Layer.empty,
      });

      const invalid = Conducord.make({
        routes: [],
        // @ts-expect-error pluginB requires ServiceA which is only provided by later pluginA
        plugins: [pluginB, pluginA],
        appLayer: Layer.empty,
      });

      return [valid, invalid] as const;
    };

    expect(checkTypes).toBeDefined();
  });

  it("rejects post-ack middleware inside Guards.any at compile time", () => {
    const postAckMw = Middleware.make({
      name: "post-ack-only",
      phase: "post-ack",
      scope: "execute",
      run: (_inv, next) => next,
    });

    const checkTypes = () => {
      // @ts-expect-error Guards.any only accepts pre-ack execute guards
      return Guards.any([postAckMw, Guards.guildOnly()]);
    };

    expect(checkTypes).toBeDefined();
  });

  it("enforces NoInfer<HR> on HttpEdge.httpFromApp and allows CloudflareEnv on HttpEdge.fromApp", () => {
    const invalidOutput = diagnostics.get("invalid-http-edge-middleware-missing-service.ts") ?? "";
    expect(invalidOutput).toContain("MissingHttpService");

    const checkCloudflareEnv = () =>
      Effect.gen(function* () {
        const app = yield* Conducord.make({
          routes: [],
          appLayer: Layer.empty,
        });

        return HttpEdge.fromApp(app, {
          publicKey: "00".repeat(32),
          middleware: (httpEffect) => Effect.andThen(CloudflareEnv, httpEffect),
        });
      });

    expect(checkCloudflareEnv).toBeDefined();
  });

  it("narrows CommandOption choices to literal unions with zero overload regressions", () => {
    const validOutput = diagnostics.get("valid-choices-narrowing.ts") ?? "";
    const invalidOutput = diagnostics.get("invalid-choices-narrowing.ts") ?? "";

    expect(validOutput).toBe("");
    expect(invalidOutput).toContain("is not assignable to type '\"turbo\"'");
  });

  it("accepts empty and daemon-only Plugin.make values in Conducord.make({ plugins }) via split variance", () => {
    const emptyPlugin = Plugin.make({ name: "test" });

    const daemonPlugin = Plugin.make({
      name: "daemons-only",
      daemons: [{ name: "heartbeat", startAfter: "ready", run: Effect.void }],
    });

    const app = Conducord.make({
      routes: [],
      appLayer: Layer.empty,
      plugins: [emptyPlugin, daemonPlugin],
    });

    expect(app).toBeDefined();
  });

  it("rejects DeferUpdate and UpdateResponder on Command.slash and invalid Action.link args at compile time", () => {
    const verify = () => {
      Command.slash({
        name: "bad-defer-update",
        description: "reject DeferUpdate",
        // @ts-expect-error DeferUpdate is not a valid CommandAckPolicy
        ackPolicy: "DeferUpdate",
        handler: () => Effect.void,
      });

      const cmdWithUpdate = Command.slash({
        name: "bad-update-responder",
        description: "reject UpdateResponder on slash",
        ackPolicy: "Immediate",
        handler: () =>
          Effect.gen(function* () {
            const responder = yield* UpdateResponder;
            yield* responder.update({ content: "nope" });
          }),
      });

      // @ts-expect-error UpdateResponder is not stripped from Command.slash R
      const appWithUpdate = Conducord.make({ routes: [cmdWithUpdate] });

      const sampleButton = Action.button({
        id: "confirm",
        handler: () => Effect.void,
      });

      const validLink = Action.link<typeof sampleButton>("actions/confirm", "abc123");
      const validId = validLink();

      const invalidTarget = Action.link<{ readonly notAnAction: true }>(
        "actions/confirm",
        "abc123",
      );

      // @ts-expect-error non-ActionRouteDefinition T produces ConducordTypeError instead of callable
      invalidTarget();

      return [appWithUpdate, validId];
    };

    expect(verify).toBeDefined();
  });
});
