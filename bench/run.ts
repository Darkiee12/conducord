import { runSuites, type BenchOptions, type RunnableSuite } from "./harness.ts";
import { cacheSuite } from "./suites/cache.bench.ts";
import { customIdSuite } from "./suites/custom-id.bench.ts";
import { dispatchCoreSuite } from "./suites/dispatch-core.bench.ts";
import { httpTasksObsSuite } from "./suites/http-tasks-obs.bench.ts";
import { prefixSuite } from "./suites/prefix.bench.ts";
import { rateLimitSuite } from "./suites/rate-limit.bench.ts";
import { uiSuite } from "./suites/ui.bench.tsx";

const allSuites: ReadonlyArray<RunnableSuite> = [
  customIdSuite,
  dispatchCoreSuite,
  uiSuite,
  cacheSuite,
  rateLimitSuite,
  prefixSuite,
  httpTasksObsSuite,
];

const parseArgs = (argv: ReadonlyArray<string>): BenchOptions => {
  let warmupMs = 200;
  let timeMs = 600;
  let minSamples = 30;
  let suites: ReadonlyArray<string> | undefined = undefined;
  let filter: RegExp | undefined = undefined;
  let json = false;
  let outPath: string | undefined = undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--quick") {
      warmupMs = 50;
      timeMs = 150;
      minSamples = 15;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--suite" && i + 1 < argv.length) {
      i++;
      const val = argv[i] ?? "";
      suites = val
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
    } else if (arg === "--filter" && i + 1 < argv.length) {
      i++;
      const val = argv[i] ?? "";
      if (val.length > 0) {
        filter = new RegExp(val, "i");
      }
    } else if (arg === "--out" && i + 1 < argv.length) {
      i++;
      outPath = argv[i];
    } else if (arg === "--warmup" && i + 1 < argv.length) {
      i++;
      const parsed = Number(argv[i]);
      if (Number.isFinite(parsed) && parsed >= 0) warmupMs = parsed;
    } else if (arg === "--time" && i + 1 < argv.length) {
      i++;
      const parsed = Number(argv[i]);
      if (Number.isFinite(parsed) && parsed > 0) timeMs = parsed;
    }
  }

  return {
    warmupMs,
    timeMs,
    minSamples,
    ...(suites !== undefined ? { suites } : {}),
    ...(filter !== undefined ? { filter } : {}),
    json,
    ...(outPath !== undefined ? { outPath } : {}),
  };
};

const options = parseArgs(process.argv.slice(2));
if (!options.json) {
  process.stdout.write(
    `Conducord Benchmarks (Bun ${Bun.version}, ${process.platform}/${process.arch}, warmup=${String(options.warmupMs)}ms, time=${String(options.timeMs)}ms)\n`,
  );
}
await runSuites(allSuites, options);
