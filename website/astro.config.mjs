import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import starlightLlmsTxt from "starlight-llms-txt";

export default defineConfig({
  site: "https://darkiee12.github.io",
  base: "/conducord",
  integrations: [
    starlight({
      title: "Conducord",
      description:
        "Effect v4-native, full-stack Discord framework for Cloudflare Workers and Bun/Node VPS deployments.",
      favicon: "/favicon.svg",
      logo: {
        src: "./src/assets/conducord-logo.svg",
      },
      customCss: ["./src/styles/custom.css"],
      social: [
        {
          icon: "github",
          label: "GitHub",
          href: "https://github.com/Darkiee12/conducord",
        },
      ],
      plugins: [starlightLlmsTxt()],
      sidebar: [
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
            { label: "Actions & ActionLinks", slug: "core/actions" },
            { label: "Middleware & Guards", slug: "core/middleware" },
            { label: "Responders & AckPolicy", slug: "core/responders" },
            { label: "Events & Error Handling", slug: "core/events" },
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
          label: "Plugins",
          items: [
            { label: "Cache (Memory & Redis)", slug: "plugins/cache" },
            { label: "Rate Limiting", slug: "plugins/rate-limit" },
            { label: "Background Tasks & BullMQ", slug: "plugins/tasks" },
            { label: "Prefix Commands", slug: "plugins/prefix" },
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
    }),
  ],
});
