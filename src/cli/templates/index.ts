import { Match } from "effect";
import { InitTemplate, type TemplateFile } from "./shared.ts";
import { buildVpsTemplate } from "./vps.ts";
import { buildWorkerTemplate } from "./worker.ts";

export { InitTemplate, type TemplateFile } from "./shared.ts";

export const renderTemplateFiles = (
  template: InitTemplate,
  projectName: string,
): ReadonlyArray<TemplateFile> =>
  Match.value(template).pipe(
    Match.when("vps", () => buildVpsTemplate(projectName)),
    Match.when("worker", () => buildWorkerTemplate(projectName)),
    Match.exhaustive,
  );
