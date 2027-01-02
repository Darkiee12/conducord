import { Match } from "effect";
import { formatRouteTree } from "#cli/tree";
import { extractCauseMessage } from "#cli/output/error";
import type { CliEvent } from "#cli/output/events";
import type { AnsiStyle } from "#cli/output/style";

const plural = (count: number, singular: string, pluralForm = `${singular}s`): string =>
  `${String(count)} ${count === 1 ? singular : pluralForm}`;

export const renderHumanEvent = (event: CliEvent, style: AnsiStyle): string =>
  Match.value(event).pipe(
    Match.tagsExhaustive({
      InitCompleted: ({ result }) => {
        const header = `${style.green("✓")} Initialized Conducord (${style.cyan(result.template)}) project ${style.bold(`"${result.projectName}"`)} in ${result.targetDir}`;
        const detail = `Created ${plural(result.filesWritten.length, "file")} and emitted route manifests.`;
        const next = style.dim("Next: bun install && bun run dev");

        return [header, detail, next].join("\n");
      },
      GenerateCompleted: ({ result, regenerated }) => {
        const botCount = result.botRoutes.length + (result.pluginNodes?.length ?? 0);

        if (regenerated) {
          const header = `${style.green("✓")} Regenerated ${style.bold(plural(botCount, "bot route"))}, ${style.bold(plural(result.apiRoutes.length, "API route"))}`;

          return [header, formatRouteTree(result)].join("\n");
        }

        const botLine = `${style.green("✓")} Generated ${style.bold(plural(botCount, "bot route"))} -> ${style.cyan(result.botManifestPath)}`;
        const apiLine = `${style.green("✓")} Generated ${style.bold(plural(result.apiRoutes.length, "API route"))} -> ${style.cyan(result.apiManifestPath)}`;

        return [botLine, apiLine, formatRouteTree(result)].join("\n");
      },
      GenerateChecked: ({ result }) => {
        const botCount = result.botRoutes.length + (result.pluginNodes?.length ?? 0);

        return `${style.green("✓")} Route manifests are up to date (${style.bold(plural(botCount, "bot route"))}, ${style.bold(plural(result.apiRoutes.length, "API route"))})`;
      },
      WatchStarted: ({ routesDir }) => style.dim(`Watching ${routesDir} for route changes`),
      DevStarted: ({ target, mode, detail }) => {
        const modeLabel = mode === "hmr" ? `${target}, vite hmr` : target;

        return `${style.green("✓")} Starting conducord dev (${style.cyan(modeLabel)}): ${detail}`;
      },
      SyncCompleted: ({ report, context }) => {
        const prefix = context === "startup" ? "Startup sync" : "Sync";
        const status = report.updated ? "updated" : "unchanged";
        const header = `${style.green("✓")} ${prefix} (${style.cyan(report.scope)}): ${style.bold(plural(report.commandCount, "command"))} ${status}`;

        return [header, report.summary].join("\n");
      },
      SkillsSynced: ({ result }) => {
        const header = `${style.green("✓")} Synced ${style.bold(plural(result.filesWritten.length, "Conducord skill file"))} -> ${style.cyan(result.targetDir)}`;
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
