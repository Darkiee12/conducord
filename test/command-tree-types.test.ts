import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");
const TSC_BIN = join(REPO_ROOT, "node_modules", ".bin", "tsc");
const SRC_INDEX = join(REPO_ROOT, "src", "index.ts");
const SRC_COMMAND_TREE = join(REPO_ROOT, "src", "command-tree", "index.ts");

const runTypeDiagnostics = (
  fixtures: ReadonlyArray<readonly [name: string, source: string]>,
): ReadonlyMap<string, string> => {
  const cacheDir = join(REPO_ROOT, "node_modules", ".cache");
  mkdirSync(cacheDir, { recursive: true });
  const dir = mkdtempSync(join(cacheDir, "conducord-ct-types-"));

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

describe("command-tree compile-time type invariants", () => {
  it("enforces all positive and negative compile-time guarantees", () => {
    const diagnostics = runTypeDiagnostics([
      [
        "positive-modal-and-inline.ts",
        `
import { Context, Effect, Layer, Option } from "effect";
import { Conducord, Guards } from "${SRC_INDEX}";
import {
  CommandTree,
  CommandTreePlugin,
  TreeParam,
  TreeShared,
} from "${SRC_COMMAND_TREE}";

class Db extends Context.Service<Db, { readonly ping: Effect.Effect<void> }>()("test/Db") {}

const modalTree = CommandTree.root("admin", {
  description: "Admin tools",
  children: [
    CommandTree.branch("manage", {
      description: "Manage resources",
      paramMode: "modal",
      sharedOptions: [
        TreeShared.user("target", { description: "Target user", required: true }),
        TreeShared.boolean("silent", { description: "Silent mode", defaultValue: false }),
      ],
      children: [
        CommandTree.leaf("ban", {
          description: "Ban a user",
          middleware: [Guards.guildOnly()],
          params: [
            TreeParam.string("reason", { description: "Reason", required: true }),
            TreeParam.integer("days", { description: "Days", defaultValue: 7 }),
            TreeParam.boolean("notify", { description: "Notify" }),
          ],
          handler: ({ params }) =>
            Effect.gen(function* () {
              const db = yield* Db;
              const _r: string = params.reason;
              const _d: number = params.days;
              const _n: Option.Option<boolean> = params.notify;
              yield* db.ping;
            }),
        }),
      ],
    }),
  ],
});

const inlineTree = CommandTree.root("ops", {
  description: "Ops tools",
  children: [
    CommandTree.branch("run", {
      description: "Run ops",
      paramMode: "autocomplete",
      children: [
        CommandTree.leaf("scale", {
          description: "Scale replicas",
          params: [
            TreeParam.string("service", { description: "Service", required: true }),
            TreeParam.integer("count", { description: "Count", required: true }),
          ],
          handler: ({ params }) => {
            const _svc: string = params.service;
            const _cnt: number = params.count;
            return Effect.void;
          },
        }),
      ],
    }),
  ],
});

const plugin = CommandTreePlugin.make({ trees: [modalTree, inlineTree] });
const _bot = Conducord.make({ routes: [], plugins: [plugin], appLayer: Layer.empty });
`,
      ],
      [
        "neg-attachment-in-inline.ts",
        `
import { Effect } from "effect";
import { CommandTree, TreeParam } from "${SRC_COMMAND_TREE}";

CommandTree.branch("files", {
  description: "File ops",
  paramMode: "autocomplete",
  children: [
    CommandTree.leaf("upload", {
      description: "Upload file",
      params: [TreeParam.attachment("file", { description: "File", required: true })],
      handler: () => Effect.void,
    }),
  ],
});
`,
      ],
      [
        "neg-color-in-positional.ts",
        `
import { Effect } from "effect";
import { CommandTree, TreeParam } from "${SRC_COMMAND_TREE}";

CommandTree.branch("theme", {
  description: "Theme ops",
  paramMode: "positional",
  children: [
    CommandTree.leaf("set", {
      description: "Set color",
      params: [TreeParam.color("accent", { description: "Color", required: true })],
      handler: () => Effect.void,
    }),
  ],
});
`,
      ],
      [
        "neg-multichoice-in-inline.ts",
        `
import { Effect } from "effect";
import { CommandTree, TreeParam } from "${SRC_COMMAND_TREE}";

CommandTree.branch("tags", {
  description: "Tag ops",
  paramMode: "autocomplete",
  children: [
    CommandTree.leaf("apply", {
      description: "Apply tags",
      params: [
        TreeParam.multiChoice("tags", {
          description: "Tags",
          choices: [{ name: "A", value: "a" }],
        }),
      ],
      handler: () => Effect.void,
    }),
  ],
});
`,
      ],
      [
        "neg-shared-string-in-modal.ts",
        `
import { Effect } from "effect";
import { CommandTree, TreeShared } from "${SRC_COMMAND_TREE}";

CommandTree.branch("bad", {
  description: "Bad shared option",
  paramMode: "modal",
  sharedOptions: [TreeShared.string("note", { description: "Free text" })],
  children: [
    CommandTree.leaf("go", {
      description: "Go",
      handler: () => Effect.void,
    }),
  ],
});
`,
      ],
      [
        "neg-inline-over-25-options.ts",
        `
import { Effect } from "effect";
import { CommandTree, TreeParam, TreeShared } from "${SRC_COMMAND_TREE}";

CommandTree.branch("overflow", {
  description: "Too many inline options",
  paramMode: "positional",
  sharedOptions: [
    TreeShared.integer("s1", { description: "s1" }),
    TreeShared.integer("s2", { description: "s2" }),
    TreeShared.integer("s3", { description: "s3" }),
    TreeShared.integer("s4", { description: "s4" }),
    TreeShared.integer("s5", { description: "s5" }),
    TreeShared.integer("s6", { description: "s6" }),
    TreeShared.integer("s7", { description: "s7" }),
    TreeShared.integer("s8", { description: "s8" }),
    TreeShared.integer("s9", { description: "s9" }),
    TreeShared.integer("s10", { description: "s10" }),
    TreeShared.integer("s11", { description: "s11" }),
    TreeShared.integer("s12", { description: "s12" }),
    TreeShared.integer("s13", { description: "s13" }),
    TreeShared.integer("s14", { description: "s14" }),
    TreeShared.integer("s15", { description: "s15" }),
    TreeShared.integer("s16", { description: "s16" }),
    TreeShared.integer("s17", { description: "s17" }),
    TreeShared.integer("s18", { description: "s18" }),
    TreeShared.integer("s19", { description: "s19" }),
    TreeShared.integer("s20", { description: "s20" }),
  ],
  children: [
    CommandTree.leaf("run", {
      description: "Run",
      params: [
        TreeParam.string("p1", { description: "p1" }),
        TreeParam.string("p2", { description: "p2" }),
        TreeParam.string("p3", { description: "p3" }),
        TreeParam.string("p4", { description: "p4" }),
        TreeParam.string("p5", { description: "p5" }),
      ],
      handler: () => Effect.void,
    }),
  ],
});
`,
      ],
      [
        "neg-modal-wizard-requires-draft-store.ts",
        `
import { Effect } from "effect";
import { CommandTree, CommandTreeDraftStore, TreeParam, type RootRequirementsOf } from "${SRC_COMMAND_TREE}";

const wizardTree = CommandTree.root("wiz", {
  description: "Wizard",
  children: [
    CommandTree.branch("form", {
      description: "Big form",
      paramMode: "modal",
      children: [
        CommandTree.leaf("create", {
          description: "Create",
          params: [
            TreeParam.string("p1", { description: "p1", required: true }),
            TreeParam.string("p2", { description: "p2" }),
            TreeParam.string("p3", { description: "p3" }),
            TreeParam.string("p4", { description: "p4" }),
            TreeParam.string("p5", { description: "p5" }),
            TreeParam.string("p6", { description: "p6" }),
          ],
          handler: () => Effect.void,
        }),
      ],
    }),
  ],
});

type WizardR = RootRequirementsOf<typeof wizardTree>;
const _check: [CommandTreeDraftStore] extends [WizardR] ? true : false = true;
const _negCheck: [WizardR] extends [never] ? true : false = true;
`,
      ],
      [
        "neg-branch-inside-branch.ts",
        `
import { Effect } from "effect";
import { CommandTree } from "${SRC_COMMAND_TREE}";

CommandTree.branch("outer", {
  description: "Outer",
  paramMode: "modal",
  children: [
    CommandTree.branch("inner", {
      description: "Inner",
      paramMode: "autocomplete",
      children: [
        CommandTree.leaf("x", { description: "x", handler: () => Effect.void }),
      ],
    }),
  ],
});
`,
      ],
      [
        "neg-duplicate-sibling-names.ts",
        `
import { Effect } from "effect";
import { CommandTree } from "${SRC_COMMAND_TREE}";

CommandTree.branch("dup", {
  description: "Dup",
  children: [
    CommandTree.leaf("same", { description: "first", handler: () => Effect.void }),
    CommandTree.leaf("same", { description: "second", handler: () => Effect.void }),
  ],
});
`,
      ],
      [
        "positive-heterogeneous-and-responders.ts",
        `
import { Context, Data, Effect, Layer } from "effect";
import {
  type AckPolicyViolationError,
  Conducord,
  DeferredResponder,
  InitialResponder,
  type ResponderError,
} from "${SRC_INDEX}";
import {
  CommandTree,
  CommandTreePlugin,
  compileCommandTreeBranch,
  type RootErrorOf,
  type RootRequirementsOf,
} from "${SRC_COMMAND_TREE}";

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assertTrue = <T extends true>(_v: T): void => {};

class ServiceA extends Context.Service<ServiceA, { readonly a: Effect.Effect<void> }>()(
  "test/ServiceA",
) {}
class ServiceB extends Context.Service<ServiceB, { readonly b: Effect.Effect<void> }>()(
  "test/ServiceB",
) {}
class ServiceC extends Context.Service<ServiceC, { readonly c: Effect.Effect<void> }>()(
  "test/ServiceC",
) {}

class ErrorA extends Data.TaggedError("ErrorA")<{}> {}
class ErrorB extends Data.TaggedError("ErrorB")<{}> {}
class ErrorC extends Data.TaggedError("ErrorC")<{}> {}

const branchHandle = CommandTree.defineBranch({
  description: "Platform tools",
  paramMode: "autocomplete",
});

const subHandle = CommandTree.defineSubBranch({
  description: "Nested ops",
});

const deferredLeaf = branchHandle.leaf({
  description: "Deferred leaf requiring ServiceA and DeferredResponder",
  ackPolicy: "DeferEphemeral",
  handler: () =>
    Effect.gen(function* () {
      const svc = yield* ServiceA;
      yield* svc.a;
      const responder = yield* DeferredResponder;
      yield* responder.editReply({ content: "done" });
      return yield* new ErrorA();
    }),
});

const immediateLeaf = branchHandle.leaf({
  description: "Immediate leaf requiring ServiceB and InitialResponder",
  ackPolicy: "Immediate",
  handler: () =>
    Effect.gen(function* () {
      const svc = yield* ServiceB;
      yield* svc.b;
      const responder = yield* InitialResponder;
      yield* responder.reply({ content: "ok" });
      return yield* new ErrorB();
    }),
});

const subLeaf = branchHandle.leaf({
  description: "Sub-branch leaf requiring ServiceC and DeferredResponder",
  ackPolicy: "Defer",
  handler: () =>
    Effect.gen(function* () {
      const svc = yield* ServiceC;
      yield* svc.c;
      const responder = yield* DeferredResponder;
      yield* responder.editReply({ content: "sub" });
      return yield* new ErrorC();
    }),
});

const boundLeafA = deferredLeaf.bind("alpha");
assertTrue<Equal<RootRequirementsOf<typeof boundLeafA>, ServiceA>>(true);
assertTrue<Equal<RootErrorOf<typeof boundLeafA>, ErrorA | ResponderError>>(true);

const boundSub = subHandle.bind("nested", [subLeaf.bind("gamma")]);
const boundBranch = branchHandle.bind("platform", [
  boundLeafA,
  immediateLeaf.bind("beta"),
  boundSub,
]);

assertTrue<Equal<RootRequirementsOf<typeof boundBranch>, ServiceA | ServiceB | ServiceC>>(true);
assertTrue<
  Equal<
    RootErrorOf<typeof boundBranch>,
    ErrorA | ErrorB | ErrorC | ResponderError | AckPolicyViolationError
  >
>(true);

const compiled = compileCommandTreeBranch("genesis", "platform", boundBranch);
const directLeafA = CommandTree.leaf("a", {
  description: "A",
  ackPolicy: "DeferEphemeral",
  handler: () =>
    Effect.gen(function* () {
      const svc = yield* ServiceA;
      yield* svc.a;
      const responder = yield* DeferredResponder;
      yield* responder.editReply({ content: "a" });
      return yield* new ErrorA();
    }),
});
const directLeafB = CommandTree.leaf("b", {
  description: "B",
  ackPolicy: "Immediate",
  handler: () =>
    Effect.gen(function* () {
      const svc = yield* ServiceB;
      yield* svc.b;
      const responder = yield* InitialResponder;
      yield* responder.reply({ content: "b" });
      return yield* new ErrorB();
    }),
});

const directRoot = CommandTree.root("genesis", {
  description: "Genesis",
  children: [
    CommandTree.group("ops", {
      description: "Ops",
      children: [
        CommandTree.branch("direct", {
          description: "Direct",
          paramMode: "autocomplete",
          children: [directLeafA, directLeafB],
        }),
      ],
    }),
  ],
});

assertTrue<Equal<RootRequirementsOf<typeof directRoot>, ServiceA | ServiceB>>(true);
assertTrue<
  Equal<RootErrorOf<typeof directRoot>, ErrorA | ErrorB | ResponderError | AckPolicyViolationError>
>(true);

const appLayer = Layer.mergeAll(
  Layer.succeed(ServiceA, { a: Effect.void }),
  Layer.succeed(ServiceB, { b: Effect.void }),
  Layer.succeed(ServiceC, { c: Effect.void }),
);

const app = Conducord.make({
  routes: [compiled.subcommand, ...compiled.actions],
  plugins: [CommandTreePlugin.make({ trees: [directRoot] })],
  appLayer,
});

void app;
`,
      ],
      [
        "positive-literal-choices.ts",
        `
import { Effect, Option } from "effect";
import { CommandTree, TreeParam, TreeShared } from "${SRC_COMMAND_TREE}";

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assertTrue = <T extends true>(_v: T): void => {};

const PRECOMPILED_CHOICES = [
  { name: "Alpha", value: "alpha" },
  { name: "Beta", value: "beta" },
] as const;

const branch = CommandTree.defineBranch({
  description: "Choice narrowing",
  paramMode: "modal",
  sharedOptions: [
    TreeShared.choices("env", {
      description: "Environment",
      required: true,
      choices: [
        { name: "Prod", value: "prod" },
        { name: "Staging", value: "staging" },
      ],
    }),
    TreeShared.choices("region", {
      description: "Region",
      choices: PRECOMPILED_CHOICES,
    }),
  ],
});

const leaf = branch.leaf({
  description: "Test choices",
  params: [
    TreeParam.choices("inlineReq", {
      description: "Inline required",
      required: true,
      choices: [
        { name: "A", value: "a" },
        { name: "B", value: "b" },
      ],
    }),
    TreeParam.choices("inlineOpt", {
      description: "Inline optional",
      choices: [
        { name: "A", value: "a" },
        { name: "B", value: "b" },
      ],
    }),
    TreeParam.choices("constDef", {
      description: "Const with default",
      defaultValue: "alpha",
      choices: PRECOMPILED_CHOICES,
    }),
    TreeParam.multiChoice("multiInline", {
      description: "Multi inline",
      required: true,
      choices: [
        { name: "X", value: "x" },
        { name: "Y", value: "y" },
      ],
    }),
    TreeParam.multiChoice("multiConst", {
      description: "Multi const optional",
      choices: PRECOMPILED_CHOICES,
    }),
  ],
  handler: ({ parent, params }) => {
    assertTrue<Equal<typeof parent.env, "prod" | "staging">>(true);
    assertTrue<Equal<typeof parent.region, Option.Option<"alpha" | "beta">>>(true);
    assertTrue<Equal<typeof params.inlineReq, "a" | "b">>(true);
    assertTrue<Equal<typeof params.inlineOpt, Option.Option<"a" | "b">>>(true);
    assertTrue<Equal<typeof params.constDef, "alpha" | "beta">>(true);
    assertTrue<Equal<typeof params.multiInline, ReadonlyArray<"x" | "y">>>(true);
    assertTrue<Equal<typeof params.multiConst, Option.Option<ReadonlyArray<"alpha" | "beta">>>>(
      true,
    );

    return Effect.void;
  },
});

void leaf;
`,
      ],
    ]);

    expect(diagnostics.get("positive-modal-and-inline.ts")).toBe("");
    expect(diagnostics.get("positive-heterogeneous-and-responders.ts")).toBe("");
    expect(diagnostics.get("positive-literal-choices.ts")).toBe("");
    expect(diagnostics.get("neg-attachment-in-inline.ts")).toContain("modal");
    expect(diagnostics.get("neg-color-in-positional.ts")).toContain("modal");
    expect(diagnostics.get("neg-multichoice-in-inline.ts")).toContain("modal");
    expect(diagnostics.get("neg-shared-string-in-modal.ts")).toContain("compact");
    expect(diagnostics.get("neg-inline-over-25-options.ts")).toContain("25");
    expect(diagnostics.get("neg-modal-wizard-requires-draft-store.ts")).toContain(
      "Type 'true' is not assignable to type 'false'",
    );
    expect(diagnostics.get("neg-branch-inside-branch.ts")).not.toBe("");
    expect(diagnostics.get("neg-duplicate-sibling-names.ts")).toContain("Duplicate");
  }, 30_000);

  it("exports formatTreeParamErrorMessage and ErrorFormatterFallback sentinel/guard publicly", async () => {
    const ct = await import("../src/command-tree/index.ts");
    const root = await import("../src/index.ts");
    const testing = await import("../src/testing/index.ts");

    const msg = ct.formatTreeParamErrorMessage(
      ct.TreeParamError.MissingRequired({
        action: "platform/sync",
        param: "env",
        expected: "choices",
      }),
    );

    expect(msg).toContain("env");
    expect(msg).toContain("platform/sync");

    expect(root.ERROR_FORMATTER_FALLBACK).toBe(testing.ERROR_FORMATTER_FALLBACK);
    expect(root.ErrorFormatterFallbackSymbol).toBe(testing.ErrorFormatterFallbackSymbol);
    expect(root.isErrorFormatterFallback(root.ERROR_FORMATTER_FALLBACK)).toBe(true);
    expect(testing.isErrorFormatterFallback(testing.ERROR_FORMATTER_FALLBACK)).toBe(true);
    expect(root.isErrorFormatterFallback({ content: "not fallback" })).toBe(false);
  });

  it("emits valid dist/command-tree/index.d.ts under skipLibCheck: false", () => {
    const dtsPath = resolve(REPO_ROOT, "dist/command-tree/index.d.ts");

    const proc = Bun.spawnSync(
      [
        resolve(REPO_ROOT, "node_modules/.bin/tsc"),
        "--ignoreConfig",
        "--noEmit",
        "--skipLibCheck",
        "false",
        "--module",
        "ESNext",
        "--moduleResolution",
        "Bundler",
        "--target",
        "ES2022",
        "--strict",
        dtsPath,
      ],
      { cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" },
    );

    const output = `${proc.stdout.toString()}${proc.stderr.toString()}`;
    expect(proc.exitCode, output).toBe(0);
  }, 30_000);
});
