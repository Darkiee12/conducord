import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import starlightSidebarTopics from "starlight-sidebar-topics";
import starlightTypeDoc, { typeDocSidebarGroup } from "starlight-typedoc";
import llmsTxtIntegration from "./llms-txt-integration.mjs";

const SITE_URL = "https://darkiee12.github.io";
const BASE_PATH = "/conducord";
const SITE_DESCRIPTION =
  "Effect v4-native, full-stack Discord framework for Cloudflare Workers and Bun/Node VPS deployments.";

export default defineConfig({
  site: SITE_URL,
  base: BASE_PATH,
  integrations: [
    starlight({
      title: "Conducord",
      description: SITE_DESCRIPTION,
      favicon: "/favicon.svg",
      logo: {
        src: "./src/assets/conducord-logo.svg",
      },
      customCss: ["./src/styles/custom.css"],
      components: {
        Banner: "./src/components/Banner.astro",
        Header: "./src/components/Header.astro",
        Search: "./src/components/Search.astro",
        ThemeSelect: "./src/components/ThemeSelect.astro",
      },
      head: [
        { tag: "meta", attrs: { name: "theme-color", content: "#0b0d14" } },
        {
          tag: "meta",
          attrs: {
            property: "og:title",
            content: "Conducord — Full-Stack Effect v4 Discord Framework",
          },
        },
        {
          tag: "meta",
          attrs: {
            property: "og:description",
            content: SITE_DESCRIPTION,
          },
        },
      ],
      social: [
        {
          icon: "github",
          label: "GitHub",
          href: "https://github.com/Darkiee12/conducord",
        },
      ],
      plugins: [
        starlightSidebarTopics(
          [
            {
              label: "Guides",
              id: "guides",
              icon: "open-book",
              link: "/getting-started/installation/",
              items: [
                {
                  label: "Getting Started",
                  items: [
                    { label: "Installation", slug: "getting-started/installation" },
                    { label: "Quickstart", slug: "getting-started/quickstart" },
                    { label: "File-Based Routing", slug: "getting-started/routing" },
                    { label: "Runtimes (Workers vs VPS)", slug: "getting-started/runtimes" },
                  ],
                },
                {
                  label: "Core",
                  items: [
                    { label: "Commands & Groups", slug: "core/commands" },
                    { label: "Command Trees (conducord/command-tree)", slug: "core/command-tree" },
                    { label: "Actions & ActionLinks", slug: "core/actions" },
                    { label: "Middleware & Guards", slug: "core/middleware" },
                    { label: "Responders & AckPolicy", slug: "core/responders" },
                    { label: "Events & Error Handling", slug: "core/events" },
                    { label: "Testing (conducord/testing)", slug: "core/testing" },
                  ],
                },
                {
                  label: "UI Kit",
                  items: [
                    { label: "JSX Components & Modals", slug: "ui/components" },
                    { label: "Static Linting (Oxlint)", slug: "ui/linting" },
                  ],
                },
                {
                  label: "Activities",
                  items: [
                    { label: "Discord Activities (conducord/activity)", slug: "activities/overview" },
                  ],
                },
                {
                  label: "Plugins",
                  items: [
                    { label: "Cache (Memory & Redis)", slug: "plugins/cache" },
                    { label: "Rate Limiting", slug: "plugins/rate-limit" },
                    { label: "Background Tasks & BullMQ", slug: "plugins/tasks" },
                    { label: "Prefix Commands", slug: "plugins/prefix" },
                    { label: "Analytics", slug: "plugins/analytics" },
                    { label: "Custom Plugins & HttpEdge", slug: "plugins/custom-plugins" },
                  ],
                },
                {
                  label: "Operations",
                  items: [
                    { label: "CLI Reference", slug: "operations/cli" },
                    { label: "Observability", slug: "operations/observability" },
                    { label: "Deployment", slug: "operations/deployment" },
                    { label: "AI Agents & llms.txt", slug: "operations/ai-agents" },
                  ],
                },
              ],
            },
            {
              label: "Reference",
              id: "reference",
              icon: "seti:json",
              link: "/api/",
              items: [typeDocSidebarGroup],
            },
          ],
          {
            topics: {
              reference: ["/api", "/api/**"],
            },
          },
        ),
        starlightTypeDoc({
          entryPoints: [
            "../src/index.ts",
            "../src/ui/index.ts",
            "../src/lint/index.ts",
            "../src/http/index.ts",
            "../src/client/index.ts",
            "../src/observability/index.ts",
            "../src/cache/index.ts",
            "../src/rate-limit/index.ts",
            "../src/tasks/index.ts",
            "../src/tasks/drivers/bullmq.ts",
            "../src/prefix/index.ts",
            "../src/analytics/index.ts",
            "../src/testing/index.ts",
            "../src/activity/index.ts",
            "../src/command-tree/index.ts",
          ],
          tsconfig: "../tsconfig.json",
          output: "api",
          sidebar: {
            label: "API Reference",
            collapsed: false,
          },
          typeDoc: {
            excludePrivate: true,
            excludeProtected: true,
            excludeInternal: true,
            excludeExternals: true,
            skipErrorChecking: true,
            readme: "none",
            entryFileName: "index",
            useCodeBlocks: true,
            expandObjects: true,
            parametersFormat: "table",
            propertiesFormat: "table",
            enumMembersFormat: "table",
            indexFormat: "table",
            plugin: ["./typedoc-effect-cleanup.mjs"],
            tableColumnSettings: {
              hideDefaults: true,
              hideInherited: true,
              hideOverrides: true,
              hideSources: true,
            },
            sort: ["source-order"],
          },
        }),
      ],
    }),
    llmsTxtIntegration({
      siteUrl: SITE_URL,
      basePath: BASE_PATH,
      title: "Conducord",
      description: SITE_DESCRIPTION,
    }),
  ],
});
