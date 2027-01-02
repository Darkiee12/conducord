import { Match, Option } from "effect";
import { extractCauseMessage } from "#cli/output/error";
import type { CliEvent } from "#cli/output/events";

const compactLines = (text: string): string =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join(" ");

const firstNonEmptyLine = (text: string): string =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0) ?? "unknown";

export const renderAiEvent = (event: CliEvent): string =>
  Match.value(event).pipe(
    Match.tagsExhaustive({
      InitCompleted: ({ result }) =>
        `ok init template=${result.template} name=${result.projectName} dir=${result.targetDir} files=${String(result.filesWritten.length)}`,
      GenerateCompleted: ({ result }) => {
        const pluginNodes = result.pluginNodes ?? [];
        const botCount = result.botRoutes.length + pluginNodes.length;

        const routes = [
          ...result.botRoutes.map((route) => `bot/${route.normalizedPath}`),
          ...pluginNodes.map((mounted) =>
            Option.isSome(mounted.groupSlug)
              ? `bot/commands/${mounted.rootSlug}/${mounted.groupSlug.value}/${mounted.node.label}`
              : `bot/commands/${mounted.rootSlug}/${mounted.node.label}`,
          ),
          ...result.apiRoutes.map((route) => `api/${route.normalizedPath}`),
        ];

        const routeSummary = routes.length > 0 ? routes.join(",") : "none";

        return `ok generate bot=${String(botCount)} api=${String(result.apiRoutes.length)} routes=${routeSummary}`;
      },
      GenerateChecked: ({ result }) => {
        const pluginNodes = result.pluginNodes ?? [];
        const botCount = result.botRoutes.length + pluginNodes.length;

        return `ok generate-check status=up-to-date bot=${String(botCount)} api=${String(result.apiRoutes.length)}`;
      },
      WatchStarted: ({ routesDir }) => `watching routes=${routesDir}`,
      DevStarted: ({ target, mode, detail }) =>
        `ok dev target=${target} mode=${mode} detail=${compactLines(detail)}`,
      SyncCompleted: ({ report }) => {
        const compactSummary = compactLines(report.summary);
        const suffix = compactSummary.length > 0 ? ` ${compactSummary}` : "";

        return `ok sync scope=${report.scope} count=${String(report.commandCount)} updated=${String(report.updated)} dryRun=${String(report.dryRun)}${suffix}`;
      },
      SkillsSynced: ({ result }) =>
        `ok skills-sync dir=${result.targetDir} files=${result.filesWritten.join(",")}`,
      CliWarning: ({ code, message }) => `warn ${code} ${compactLines(message)}`,
      CliFailed: ({ cause, context }) => {
        const firstLine = firstNonEmptyLine(extractCauseMessage(cause));
        const prefix = context !== undefined ? `${context} ` : "";

        return `err ${prefix}${firstLine}`;
      },
    }),
  );
