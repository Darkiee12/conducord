import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const SECTION_ORDER = [
  { dir: "getting-started", heading: "Getting Started" },
  { dir: "core", heading: "Core" },
  { dir: "ui", heading: "UI Kit" },
  { dir: "activities", heading: "Activities" },
  { dir: "plugins", heading: "Plugins" },
  { dir: "operations", heading: "Operations" },
];

const SKILL_FILES = [
  "SKILL.md",
  "references/ui-and-modals.md",
  "references/plugins-and-observability.md",
];

function parseFrontmatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { title: "", description: "", body: raw };
  const fm = match[1];
  const body = match[2];
  const get = (key) => {
    const m = fm.match(new RegExp(`^${key}:\\s*(.+)$`, "m"));
    if (!m) return "";
    return m[1].trim().replace(/^["']|["']$/g, "");
  };
  return { title: get("title"), description: get("description"), body };
}

function stripLeadingIndent(line, indent) {
  if (indent === 0) return line;
  let count = 0;
  while (count < indent && count < line.length && line[count] === " ") {
    count += 1;
  }
  return line.slice(count);
}

function cleanOutsideFenceBlock(text, siteOrigin, basePath) {
  const escapedBase = basePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const relativeLinkPattern = new RegExp(`\\]\\((${escapedBase}\\/[^)]*)\\)`, "g");

  return text
    .replace(/^import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/<\/?(?:Tabs|FileTree|CardGrid|Card|LinkCard|Aside|Badge)[^>]*>/g, "")
    .replace(/<TabItem\s+label=["']([^"']+)["'][^>]*>/g, "\n**$1**\n")
    .replace(/<\/TabItem>/g, "")
    .replace(relativeLinkPattern, `](${siteOrigin}$1)`);
}

function cleanMdxBody(body, siteOrigin, basePath) {
  const lines = body.split(/\r?\n/);
  const output = [];
  let outsideBuffer = [];
  let inFence = false;
  let fenceMarker = "";
  let fenceIndent = 0;

  const flushOutside = () => {
    if (outsideBuffer.length === 0) return;
    const cleaned = cleanOutsideFenceBlock(outsideBuffer.join("\n"), siteOrigin, basePath)
      .split("\n")
      .map((line) => line.replace(/^\s{2,}(?=\*\*|- |\d+\. |#)/, ""));
    output.push(...cleaned);
    outsideBuffer = [];
  };

  for (const line of lines) {
    if (!inFence) {
      const openMatch = line.match(/^(\s*)(`{3,}|~{3,})(.*)$/);
      if (openMatch) {
        flushOutside();
        inFence = true;
        fenceIndent = openMatch[1].length;
        fenceMarker = openMatch[2];
        const info = openMatch[3].trim().replace(/\s+\S+=\S+/g, "").trim();
        output.push(`${fenceMarker}${info}`);
      } else {
        outsideBuffer.push(line);
      }
    } else {
      const closePattern = new RegExp(`^\\s*${fenceMarker[0]}{${fenceMarker.length},}\\s*$`);
      if (closePattern.test(line)) {
        output.push(fenceMarker);
        inFence = false;
        fenceMarker = "";
        fenceIndent = 0;
      } else {
        output.push(stripLeadingIndent(line, fenceIndent));
      }
    }
  }

  flushOutside();

  return output
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function collectSectionDocs(docsRoot, sectionDir, baseUrl, siteOrigin, basePath) {
  const fullDir = join(docsRoot, sectionDir);
  if (!existsSync(fullDir)) {
    return [];
  }
  const entries = readdirSync(fullDir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && /\.(md|mdx)$/.test(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => {
      const filePath = join(fullDir, entry.name);
      const raw = readFileSync(filePath, "utf8");
      const { title, description, body } = parseFrontmatter(raw);
      const slug = relative(docsRoot, filePath).replace(/\.(md|mdx)$/, "");
      const url = `${baseUrl}/${slug}/`;
      return {
        title: title || slug,
        description,
        url,
        slug,
        body: cleanMdxBody(body, siteOrigin, basePath),
      };
    });
}

function collectSkillReferenceDocs(repoRoot) {
  const skillRoot = join(repoRoot, ".agents", "skills", "conducord");
  const docs = [];
  for (const relPath of SKILL_FILES) {
    const fullPath = join(skillRoot, relPath);
    if (!existsSync(fullPath)) continue;
    const raw = readFileSync(fullPath, "utf8");
    const { body } = parseFrontmatter(raw);
    docs.push({
      relPath,
      body: body.trim(),
    });
  }
  return docs;
}

export default function llmsTxtIntegration({ siteUrl, basePath, title, description }) {
  const siteOrigin = siteUrl.replace(/\/$/, "");
  const normalizedBasePath = basePath.replace(/\/$/, "");
  const baseUrl = `${siteOrigin}${normalizedBasePath}`;

  return {
    name: "conducord-llms-txt",
    hooks: {
      "astro:build:done": ({ dir }) => {
        const outDir = fileURLToPath(dir);
        const docsRoot = fileURLToPath(new URL("./src/content/docs", import.meta.url));
        const repoRoot = fileURLToPath(new URL("..", import.meta.url));

        const sections = SECTION_ORDER.map((section) => ({
          heading: section.heading,
          docs: collectSectionDocs(docsRoot, section.dir, baseUrl, siteOrigin, normalizedBasePath),
        })).filter((section) => section.docs.length > 0);

        const skillDocs = collectSkillReferenceDocs(repoRoot);

        const indexLines = [
          `# ${title}`,
          "",
          `> ${description}`,
          "",
          `- [Full Documentation (llms-full.txt)](${baseUrl}/llms-full.txt): Complete guides, plugin docs, CLI reference, and verified Agent Skill in a single Markdown file.`,
          `- [API Reference](${baseUrl}/api/): Generated TypeDoc reference for every Conducord subpath export.`,
          `- Agent Skill install: \`bunx skills add Darkiee12/conducord\` or offline \`bunx conducord skills sync\``,
          "",
        ];

        const fullChunks = [
          `# ${title} — Complete Documentation`,
          "",
          `> ${description}`,
          `> Source: ${baseUrl}/`,
          "",
        ];

        for (const section of sections) {
          indexLines.push(`## ${section.heading}`, "");
          for (const doc of section.docs) {
            const desc = doc.description ? `: ${doc.description}` : "";
            indexLines.push(`- [${doc.title}](${doc.url})${desc}`);

            fullChunks.push(
              `---`,
              "",
              `# ${doc.title}`,
              "",
              `URL: ${doc.url}`,
              "",
              doc.body,
              "",
            );
          }
          indexLines.push("");
        }

        if (skillDocs.length > 0) {
          fullChunks.push(
            `---`,
            "",
            `# Verified Agent Skill & API Quick Reference`,
            "",
            `Source: .agents/skills/conducord/ (bundled for single-file LLM context)`,
            "",
          );
          for (const skillDoc of skillDocs) {
            fullChunks.push(`<!-- ${skillDoc.relPath} -->`, "", skillDoc.body, "");
          }
        }

        writeFileSync(join(outDir, "llms.txt"), indexLines.join("\n").trimEnd() + "\n", "utf8");
        writeFileSync(
          join(outDir, "llms-full.txt"),
          fullChunks.join("\n").trimEnd() + "\n",
          "utf8",
        );
      },
    },
  };
}
