import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface BenchOptions {
  readonly warmupMs: number;
  readonly timeMs: number;
  readonly minSamples: number;
  readonly suites?: ReadonlyArray<string>;
  readonly filter?: RegExp;
  readonly json: boolean;
  readonly outPath?: string;
}

export interface BenchCase<Ctx> {
  readonly name: string;
  readonly kind: "sync" | "async";
  readonly run: (ctx: Ctx) => unknown;
}

export interface BenchSuite<Ctx = void> {
  readonly name: string;
  readonly setup?: () => Ctx | Promise<Ctx>;
  readonly teardown?: (ctx: Ctx) => void | Promise<void>;
  readonly cases: ReadonlyArray<BenchCase<Ctx>>;
}

export interface RunnableSuite {
  readonly name: string;
  readonly setup?: () => unknown;
  readonly teardown?: (ctx: unknown) => void | Promise<void>;
  readonly cases: ReadonlyArray<BenchCase<unknown>>;
}

export interface BenchResult {
  readonly suite: string;
  readonly name: string;
  readonly samples: number;
  readonly batchSize: number;
  readonly opsPerSec: number;
  readonly meanNs: number;
  readonly p50Ns: number;
  readonly p75Ns: number;
  readonly p95Ns: number;
  readonly p99Ns: number;
  readonly rmePct: number;
}

export interface BenchReport {
  readonly meta: {
    readonly bun: string;
    readonly platform: string;
    readonly arch: string;
    readonly timestamp: string;
    readonly warmupMs: number;
    readonly timeMs: number;
  };
  readonly results: ReadonlyArray<BenchResult>;
}

let blackholeSink: object | string | number | boolean | bigint | undefined = undefined;

export const consume = (value: unknown): void => {
  if (
    typeof value === "object" ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  ) {
    blackholeSink = value ?? undefined;
  }
};

export const readBlackhole = (): object | string | number | boolean | bigint | undefined =>
  blackholeSink;

export const defineSuite = <Ctx = void>(suite: BenchSuite<Ctx>): RunnableSuite => ({
  name: suite.name,
  ...(suite.setup !== undefined ? { setup: () => suite.setup?.() } : {}),
  ...(suite.teardown !== undefined
    ? { teardown: (ctx: unknown) => suite.teardown?.(ctx as Ctx) }
    : {}),
  cases: suite.cases.map((c) => ({
    name: c.name,
    kind: c.kind,
    run: (ctx: unknown) => c.run(ctx as Ctx),
  })),
});

export const bench = <Ctx>(name: string, run: (ctx: Ctx) => unknown): BenchCase<Ctx> => ({
  name,
  kind: "sync",
  run,
});

export const benchAsync = <Ctx>(
  name: string,
  run: (ctx: Ctx) => Promise<unknown>,
): BenchCase<Ctx> => ({
  name,
  kind: "async",
  run,
});

const percentile = (sorted: ReadonlyArray<number>, p: number): number => {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx] ?? 0;
};

const computeStats = (
  suite: string,
  name: string,
  samplesNs: ReadonlyArray<number>,
  batchSize: number,
): BenchResult => {
  const sorted = [...samplesNs].sort((a, b) => a - b);
  const n = sorted.length;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += sorted[i] ?? 0;
  }
  const meanNs = n > 0 ? sum / n : 0;
  let varianceSum = 0;
  for (let i = 0; i < n; i++) {
    const diff = (sorted[i] ?? 0) - meanNs;
    varianceSum += diff * diff;
  }
  const stdDev = n > 1 ? Math.sqrt(varianceSum / (n - 1)) : 0;
  const sem = n > 0 ? stdDev / Math.sqrt(n) : 0;
  const rmePct = meanNs > 0 ? (sem * 1.96 * 100) / meanNs : 0;
  const opsPerSec = meanNs > 0 ? 1_000_000_000 / meanNs : 0;

  return {
    suite,
    name,
    samples: n,
    batchSize,
    opsPerSec,
    meanNs,
    p50Ns: percentile(sorted, 50),
    p75Ns: percentile(sorted, 75),
    p95Ns: percentile(sorted, 95),
    p99Ns: percentile(sorted, 99),
    rmePct,
  };
};

const calibrateSyncBatch = <Ctx>(run: (ctx: Ctx) => unknown, ctx: Ctx): number => {
  let batch = 1;
  while (batch < 16_384) {
    const start = Bun.nanoseconds();
    for (let i = 0; i < batch; i++) {
      consume(run(ctx));
    }
    const elapsed = Bun.nanoseconds() - start;
    if (elapsed >= 50_000) {
      return batch;
    }
    batch *= 2;
  }
  return batch;
};

const runCase = async <Ctx>(
  suiteName: string,
  benchCase: BenchCase<Ctx>,
  ctx: Ctx,
  options: BenchOptions,
): Promise<BenchResult> => {
  const warmupNs = options.warmupMs * 1_000_000;
  const targetNs = options.timeMs * 1_000_000;

  if (benchCase.kind === "sync") {
    const warmupStart = Bun.nanoseconds();
    let warmCount = 0;
    while (Bun.nanoseconds() - warmupStart < warmupNs || warmCount < 20) {
      consume(benchCase.run(ctx));
      warmCount++;
    }

    const batchSize = calibrateSyncBatch(benchCase.run, ctx);
    Bun.gc(true);

    const samples: number[] = [];
    const runStart = Bun.nanoseconds();
    while (samples.length < options.minSamples || Bun.nanoseconds() - runStart < targetNs) {
      const t0 = Bun.nanoseconds();
      for (let i = 0; i < batchSize; i++) {
        consume(benchCase.run(ctx));
      }
      const dt = Bun.nanoseconds() - t0;
      samples.push(dt / batchSize);
      if (samples.length >= 20_000) break;
    }

    return computeStats(suiteName, benchCase.name, samples, batchSize);
  }

  const warmupStart = Bun.nanoseconds();
  let warmCount = 0;
  while (Bun.nanoseconds() - warmupStart < warmupNs || warmCount < 10) {
    consume(await benchCase.run(ctx));
    warmCount++;
  }

  Bun.gc(true);

  const samples: number[] = [];
  const runStart = Bun.nanoseconds();
  while (samples.length < options.minSamples || Bun.nanoseconds() - runStart < targetNs) {
    const t0 = Bun.nanoseconds();
    consume(await benchCase.run(ctx));
    const dt = Bun.nanoseconds() - t0;
    samples.push(dt);
    if (samples.length >= 10_000) break;
  }

  return computeStats(suiteName, benchCase.name, samples, 1);
};

export const formatNs = (ns: number): string => {
  if (ns < 1_000) return `${ns.toFixed(0)} ns`;
  if (ns < 1_000_000) return `${(ns / 1_000).toFixed(2)} µs`;
  if (ns < 1_000_000_000) return `${(ns / 1_000_000).toFixed(2)} ms`;
  return `${(ns / 1_000_000_000).toFixed(2)} s`;
};

export const formatOps = (ops: number): string => {
  if (ops >= 1_000_000) return `${(ops / 1_000_000).toFixed(2)}M/s`;
  if (ops >= 1_000) return `${(ops / 1_000).toFixed(1)}k/s`;
  return `${ops.toFixed(1)}/s`;
};

const pad = (value: string, width: number, right = false): string =>
  right ? value.padStart(width) : value.padEnd(width);

const printSuiteTable = (suiteName: string, results: ReadonlyArray<BenchResult>): void => {
  if (results.length === 0) return;
  const nameWidth = Math.max(28, ...results.map((r) => r.name.length));
  const lines = [
    `\n[${suiteName}]`,
    `${pad("Case", nameWidth)}  ${pad("ops/s", 10, true)}  ${pad("p50", 10, true)}  ${pad("p75", 10, true)}  ${pad("p95", 10, true)}  ${pad("p99", 10, true)}  ${pad("±rme", 7, true)}`,
    `${"-".repeat(nameWidth)}  ${"-".repeat(10)}  ${"-".repeat(10)}  ${"-".repeat(10)}  ${"-".repeat(10)}  ${"-".repeat(10)}  ${"-".repeat(7)}`,
  ];

  for (const r of results) {
    lines.push(
      `${pad(r.name, nameWidth)}  ${pad(formatOps(r.opsPerSec), 10, true)}  ${pad(formatNs(r.p50Ns), 10, true)}  ${pad(formatNs(r.p75Ns), 10, true)}  ${pad(formatNs(r.p95Ns), 10, true)}  ${pad(formatNs(r.p99Ns), 10, true)}  ${pad(`${r.rmePct.toFixed(1)}%`, 7, true)}`,
    );
  }

  process.stdout.write(`${lines.join("\n")}\n`);
};

export const runSuites = async (
  suites: ReadonlyArray<RunnableSuite>,
  options: BenchOptions,
): Promise<BenchReport> => {
  const allResults: BenchResult[] = [];
  const suiteFilter =
    options.suites !== undefined && options.suites.length > 0
      ? new Set(options.suites.map((s) => s.toLowerCase()))
      : undefined;

  for (const suite of suites) {
    if (suiteFilter !== undefined && !suiteFilter.has(suite.name.toLowerCase())) {
      continue;
    }

    const matchingCases =
      options.filter !== undefined
        ? suite.cases.filter((c) => options.filter?.test(`${suite.name}/${c.name}`) ?? true)
        : suite.cases;

    if (matchingCases.length === 0) {
      continue;
    }

    const ctx = suite.setup !== undefined ? await suite.setup() : undefined;
    const suiteResults: BenchResult[] = [];
    try {
      for (const benchCase of matchingCases) {
        const result = await runCase(suite.name, benchCase, ctx, options);
        suiteResults.push(result);
        allResults.push(result);
      }
    } finally {
      if (suite.teardown !== undefined) {
        await suite.teardown(ctx);
      }
    }

    if (!options.json) {
      printSuiteTable(suite.name, suiteResults);
    }
  }

  const report: BenchReport = {
    meta: {
      bun: Bun.version,
      platform: process.platform,
      arch: process.arch,
      timestamp: new Date().toISOString(),
      warmupMs: options.warmupMs,
      timeMs: options.timeMs,
    },
    results: allResults,
  };

  if (options.outPath !== undefined) {
    mkdirSync(dirname(options.outPath), { recursive: true });
    writeFileSync(options.outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }

  if (options.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  }

  return report;
};
