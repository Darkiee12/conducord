import { type Cause, Data, Match } from "effect";
import type { DevTarget } from "../dev.ts";
import type { RouteCodegenResult } from "../generate.ts";
import type { ProjectInitResult } from "../init.ts";
import type { SkillsSyncResult } from "../skills.ts";
import type { CommandSyncReport } from "../sync.ts";

export type CliStreamChannel = "stdout" | "stderr";

export type CliEvent = Data.TaggedEnum<{
  readonly InitCompleted: {
    readonly result: ProjectInitResult;
  };
  readonly GenerateCompleted: {
    readonly result: RouteCodegenResult;
    readonly regenerated: boolean;
  };
  readonly WatchStarted: {
    readonly routesDir: string;
  };
  readonly DevStarted: {
    readonly target: DevTarget;
    readonly mode: "hmr" | "watch";
    readonly detail: string;
  };
  readonly SyncCompleted: {
    readonly report: CommandSyncReport;
    readonly context: "cli" | "startup" | "hmr";
  };
  readonly SkillsSynced: {
    readonly result: SkillsSyncResult;
  };
  readonly CliWarning: {
    readonly code: string;
    readonly message: string;
  };
  readonly CliFailed: {
    readonly cause: Cause.Cause<unknown>;
    readonly context?: string;
  };
}>;

export const CliEvent = Data.taggedEnum<CliEvent>();

export const channelOfEvent = (event: CliEvent): CliStreamChannel =>
  Match.value(event).pipe(
    Match.withReturnType<CliStreamChannel>(),
    Match.tagsExhaustive({
      InitCompleted: () => "stdout",
      GenerateCompleted: () => "stdout",
      WatchStarted: () => "stdout",
      DevStarted: () => "stdout",
      SyncCompleted: () => "stdout",
      SkillsSynced: () => "stdout",
      CliWarning: () => "stderr",
      CliFailed: () => "stderr",
    }),
  );
