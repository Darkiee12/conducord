import { Match } from "effect";
import { InitTemplate, type TemplateFile } from "./shared.js";
import { buildVpsTemplate } from "./vps.js";
import { buildWorkerTemplate } from "./worker.js";

export { InitTemplate, type TemplateFile } from "./shared.js";

export const renderTemplateFiles = (
  template: InitTemplate,
  projectName: string,
): ReadonlyArray<TemplateFile> =>
  Match.value(template).pipe(
    Match.when("vps", () => buildVpsTemplate(projectName)),
    Match.when("worker", () => buildWorkerTemplate(projectName)),
    Match.exhaustive,
  );
