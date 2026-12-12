import { Cause, Data, Effect, Option, Schema } from "effect";
import type { RouteCodegenResult } from "./generate.js";
import type { ProjectInitResult } from "./init.js";
import type { SkillsSyncResult } from "./skills.js";
import type { CommandSyncReport } from "./sync.js";
import { formatRouteTree } from "./tree.js";

export const CliActor = Schema.Literals(["human", "ai"]);

export type CliActor = typeof CliActor.Type;

export class ActorCliError extends Data.TaggedError("ActorCliError")<{
  readonly reason: string;
}> {}

export const parseCliActor = (raw: string): Effect.Effect<CliActor, ActorCliError> =>
  Schema.decodeUnknownEffect(CliActor)(raw.trim().toLowerCase()).pipe(
    Effect.mapError(
      () =>
        new ActorCliError({
          reason: `Invalid --actor "${raw}". Expected "human" or "ai".`,
        }),
    ),
  );

export const resolveCliActor = (
  flag: Option.Option<string>,
  envValue: string | undefined = process.env["CONDUCORD_ACTOR"],
): Effect.Effect<CliActor, ActorCliError> => {
  if (Option.isSome(flag)) {
    return parseCliActor(flag.value);
  }

  if (envValue !== undefined && envValue.trim().length > 0) {
    return parseCliActor(envValue);
  }

  return Effect.succeed<CliActor>("human");
};

export const detectActorFromArgv = (
  argv: ReadonlyArray<string>,
  envValue: string | undefined = process.env["CONDUCORD_ACTOR"],
): CliActor => {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === "--actor") {
      const next = argv[index + 1];

      if (next !== undefined && next.trim().toLowerCase() === "ai") {
        return "ai";
      }
    } else if (arg !== undefined && arg.startsWith("--actor=")) {
      if (arg.slice("--actor=".length).trim().toLowerCase() === "ai") {
        return "ai";
      }
    }
  }

  return envValue !== undefined && envValue.trim().toLowerCase() === "ai" ? "ai" : "human";
};

export const supportsAnsi = (
  actor: CliActor,
  isTty: boolean = process.stdout.isTTY === true,
  noColor: boolean = process.env["NO_COLOR"] !== undefined,
): boolean => actor === "human" && isTty && !noColor;

const wrapAnsi = (code: string, text: string, enabled: boolean): string =>
  enabled ? `\u001b[${code}m${text}\u001b[0m` : text;

const bold = (text: string, ansi: boolean): string => wrapAnsi("1", text, ansi);
const dim = (text: string, ansi: boolean): string => wrapAnsi("2", text, ansi);
const green = (text: string, ansi: boolean): string => wrapAnsi("32", text, ansi);
const cyan = (text: string, ansi: boolean): string => wrapAnsi("36", text, ansi);
const red = (text: string, ansi: boolean): string => wrapAnsi("31", text, ansi);

export const formatInitOutput = (
  result: ProjectInitResult,
  actor: CliActor,
  ansi: boolean = supportsAnsi(actor),
): string => {
  if (actor === "ai") {
    return `ok init template=${result.template} name=${result.projectName} dir=${result.targetDir} files=${String(result.filesWritten.length)}`;
  }

  const header = `${green("✓", ansi)} Initialized Conducord (${cyan(result.template, ansi)}) project ${bold(`"${result.projectName}"`, ansi)} in ${result.targetDir}`;
  const detail = `Created ${String(result.filesWritten.length)} file(s) and emitted route manifests.`;
  const next = dim("Next: bun install && bun run dev", ansi);

  return [header, detail, next].join("\n");
};

export const formatGenerateOutput = (
  result: RouteCodegenResult,
  actor: CliActor,
  ansi: boolean = supportsAnsi(actor),
): string => {
  if (actor === "ai") {
    const routes = [
      ...result.botRoutes.map((route) => `bot/${route.normalizedPath}`),
      ...result.apiRoutes.map((route) => `api/${route.normalizedPath}`),
    ];

    const routeSummary = routes.length > 0 ? routes.join(",") : "none";

    return `ok generate bot=${String(result.botRoutes.length)} api=${String(result.apiRoutes.length)} routes=${routeSummary}`;
  }

  const botLine = `${green("✓", ansi)} Generated ${bold(String(result.botRoutes.length), ansi)} bot route(s) -> ${cyan(result.botManifestPath, ansi)}`;
  const apiLine = `${green("✓", ansi)} Generated ${bold(String(result.apiRoutes.length), ansi)} api route(s) -> ${cyan(result.apiManifestPath, ansi)}`;

  return [botLine, apiLine, formatRouteTree(result)].join("\n");
};

export const formatSyncOutput = (
  report: CommandSyncReport,
  actor: CliActor,
  ansi: boolean = supportsAnsi(actor),
): string => {
  if (actor === "ai") {
    const compactSummary = report.summary
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .join(" ");

    const suffix = compactSummary.length > 0 ? ` ${compactSummary}` : "";

    return `ok sync scope=${report.scope} count=${String(report.commandCount)} updated=${String(report.updated)} dryRun=${String(report.dryRun)}${suffix}`;
  }

  const header = `${green("✓", ansi)} Sync [${cyan(report.scope, ansi)}] (${bold(String(report.commandCount), ansi)} command(s), updated=${String(report.updated)}):`;

  return [header, report.summary].join("\n");
};

export const formatSkillsSyncOutput = (
  result: SkillsSyncResult,
  actor: CliActor,
  ansi: boolean = supportsAnsi(actor),
): string => {
  if (actor === "ai") {
    return `ok skills-sync dir=${result.targetDir} files=${result.filesWritten.join(",")}`;
  }

  const header = `${green("✓", ansi)} Synced ${bold(String(result.filesWritten.length), ansi)} Conducord skill file(s) -> ${cyan(result.targetDir, ansi)}`;
  const list = result.filesWritten.map((file) => dim(`  - ${file}`, ansi)).join("\n");

  return [header, list].join("\n");
};

export const formatCliError = (
  cause: Cause.Cause<unknown>,
  actor: CliActor,
  ansi: boolean = supportsAnsi(actor),
): string => {
  const pretty = Cause.pretty(cause);

  if (actor === "ai") {
    const firstLine =
      pretty
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0) ?? "unknown";

    return `err ${firstLine}`;
  }

  return `${red("✗", ansi)} ${pretty}`;
};
