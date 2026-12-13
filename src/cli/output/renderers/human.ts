import { Match } from "effect";
import { formatRouteTree } from "#cli/tree";
import { extractCauseMessage } from "#cli/output/error";
import type { CliEvent } from "#cli/output/events";
import type { AnsiStyle } from "#cli/output/style";

export const renderHumanEvent = (event: CliEvent, style: AnsiStyle): string =>
  Match.value(event).pipe(
    Match.tagsExhaustive({
      InitCompleted: ({ result }) => {
        const header = `${style.green("✓")} Initialized Conducord (${style.cyan(result.template)}) project ${style.bold(`"${result.projectName}"`)} in ${result.targetDir}`;
        const detail = `Created ${String(result.filesWritten.length)} file(s) and emitted route manifests.`;
        const next = style.dim("Next: bun install && bun run dev");

        return [header, detail, next].join("\n");
      },
      GenerateCompleted: ({ result, regenerated }) => {
        if (regenerated) {
          const header = `${style.green("✓")} Regenerated ${style.bold(String(result.botRoutes.length))} bot / ${style.bold(String(result.apiRoutes.length))} api route(s)`;

          return [header, formatRouteTree(result)].join("\n");
        }

        const botLine = `${style.green("✓")} Generated ${style.bold(String(result.botRoutes.length))} bot route(s) -> ${style.cyan(result.botManifestPath)}`;
        const apiLine = `${style.green("✓")} Generated ${style.bold(String(result.apiRoutes.length))} api route(s) -> ${style.cyan(result.apiManifestPath)}`;

        return [botLine, apiLine, formatRouteTree(result)].join("\n");
      },
      WatchStarted: ({ routesDir }) => style.dim(`Watching ${routesDir} for route changes...`),
      DevStarted: ({ target, mode, detail }) => {
        const modeLabel = mode === "hmr" ? `${target}, vite hmr` : target;

        return `${style.green("✓")} Starting conducord dev (${style.cyan(modeLabel)}): ${detail}`;
      },
      SyncCompleted: ({ report, context }) => {
        const prefix = context === "startup" ? "Startup sync" : "Sync";
        const header = `${style.green("✓")} ${prefix} [${style.cyan(report.scope)}] (${style.bold(String(report.commandCount))} command(s), updated=${String(report.updated)}):`;

        return [header, report.summary].join("\n");
      },
      SkillsSynced: ({ result }) => {
        const header = `${style.green("✓")} Synced ${style.bold(String(result.filesWritten.length))} Conducord skill file(s) -> ${style.cyan(result.targetDir)}`;
        const list = result.filesWritten.map((file) => style.dim(`  - ${file}`)).join("\n");

        return [header, list].join("\n");
      },
      CliWarning: ({ message }) => `${style.yellow("!")} ${message}`,
      CliFailed: ({ cause, context }) => {
        const message = extractCauseMessage(cause);
        const prefix = context !== undefined ? `${context}: ` : "";

        return `${style.red("✗")} ${prefix}${message}`;
      },
    }),
  );
