import { describe, expect, test } from "bun:test";
import { formatRouteTree } from "../src/cli/tree";

describe("formatRouteTree", () => {
  test("renders empty summary with directory hint when no routes exist", () => {
    expect(formatRouteTree({ botRoutes: [], apiRoutes: [] })).toBe(
      [
        "Conducord Routes (0 bot, 0 api)",
        "└── No routes found. Add files under src/routes/bot/{commands,actions,events} or src/routes/api.",
      ].join("\n"),
    );
  });

  test("renders nested commands, actions, events, and API routes as a box-drawing tree", () => {
    const output = formatRouteTree({
      botRoutes: [
        { normalizedPath: "commands/ping" },
        { normalizedPath: "commands/convert/index" },
        { normalizedPath: "commands/convert/help" },
        { normalizedPath: "commands/mod/role/add" },
        { normalizedPath: "commands/mod/role/remove" },
        { normalizedPath: "actions/gist/commit-button" },
        { normalizedPath: "actions/gist/update-modal" },
        { normalizedPath: "events/ready" },
      ],
      apiRoutes: [{ normalizedPath: "health" }, { normalizedPath: "v1/users" }],
    });

    expect(output).toBe(
      [
        "Conducord Routes (8 bot, 2 api)",
        "├── Commands (5)",
        "│   ├── /convert",
        "│   │   ├── help",
        "│   │   └── index",
        "│   ├── /mod",
        "│   │   └── role",
        "│   │       ├── add",
        "│   │       └── remove",
        "│   └── /ping",
        "├── Actions (2)",
        "│   └── gist",
        "│       ├── commit-button",
        "│       └── update-modal",
        "├── Events (1)",
        "│   └── ready",
        "└── API (2)",
        "    ├── /health",
        "    └── /v1",
        "        └── users",
      ].join("\n"),
    );
  });
});
