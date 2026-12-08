import { Match } from "effect";
import { InitTemplate, type TemplateFile } from "./shared";
import { buildVpsTemplate } from "./vps";
import { buildWorkerTemplate } from "./worker";

export { InitTemplate, type TemplateFile } from "./shared";

export const renderTemplateFiles = (
  template: InitTemplate,
  projectName: string,
): ReadonlyArray<TemplateFile> =>
  Match.value(template).pipe(
    Match.when("vps", () => buildVpsTemplate(projectName)),
    Match.when("worker", () => buildWorkerTemplate(projectName)),
    Match.exhaustive,
  );
