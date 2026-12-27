# `conducord/command-tree`: Deep Command Trees Beyond Discord's 3-Level Cap (RFC)

- **Author:** Darkie
- **Date:** 2026-12-28
- **Status:** Draft RFC
- **Target Subpath:** `conducord/command-tree`

## 1. Overview & Motivation

Discord's Application Command API enforces three hard structural ceilings:

1. **Maximum depth of 3 levels:** `/root group subcommand`.
2. **Maximum 25 children per level:** 25 subcommand groups per root, 25 subcommands per group.
3. **Maximum 25 options per command.**

Large moderation, administration, and organization bots naturally exceed 3 levels (e.g. `/mod user connections get`, `/mod user cases add`, `/mod channels slowmode add`). Silently rewriting depth-4+ `Command.subcommand` routes inside core `CommandGroup` would break Conducord's compile-time honesty—slash options, responders, `Invocation` types, and Discord's native Integrations permission UI do not carry across component/modal boundaries.

`conducord/command-tree` solves this as an **explicit, opt-in plugin** built on Conducord's existing primitives (`CommandGroup`, `Action.select`, `Action.modal`, `Action.button`, dynamic `ackPolicy`, `Guards`, `SnowflakeBase62`, and `conducord/ui` Modal V2 widgets). Every branch past depth 3 declares an explicit `paramMode`, and every Discord API limit is enforced at compile time via `ConducordTypeError` and Effect `R`-channel propagation.

## 2. Design Principles (Type-Driven / EGM Model)

1. **Explicit per-branch `paramMode`:** Depth-3 virtual branches require `paramMode: "positional" | "autocomplete" | "modal"`. No silent fallback between incompatible interaction models.
2. **Zero manual string parsing for users:** Even when Discord wire options are optional `String`s (Modes `a` and `b`), developers declare typed `TreeParam.*` definitions and receive decoded, narrowed types in `handler({ params })`.
3. **ADT-first error modeling:** Parameter decode failures are represented as a `Data.TaggedEnum` (`TreeParamError`) with a sensible ephemeral default and an `onParamError` hook accepting any `InteractionResponseInput` (plain `content`, `Embed`, or Components V2 `<Container>`).
4. **Compile-time enforcement of Discord limits:** Unsupported param types (e.g. `attachment` outside `"modal"`), param count caps (`24` vs `5` vs `25`), duplicate sibling names, and multi-modal draft-store dependencies (`CommandTreeDraftStore` in `R`) are checked statically.
5. **Zero overhead for depth 1–3 leaves:** Standard `Command.subcommand` leaves placed at depth 2 or 3 compile directly to native Discord subcommands with no wrapper components.

## 3. Tree Topology & Compilation Model

Given a tree like:

```text
root
└─ mod                          (Depth 1 — Top-level slash command)
   ├─ user                      (Depth 2 — Subcommand group)
   │  ├─ connections            (Depth 3 — CommandTree.branch, paramMode: "autocomplete")
   │  │  ├─ get                 (Depth 4 — CommandTree.leaf, 1 param: id)
   │  │  └─ get-all             (Depth 4 — CommandTree.leaf, 0 params)
   │  └─ cases                  (Depth 3 — CommandTree.branch, paramMode: "modal")
   │     ├─ get                 (Depth 4 — CommandTree.leaf, 0 params)
   │     ├─ add                 (Depth 4 — CommandTree.leaf, 2 params: reason, evidence)
   │     └─ hide                (Depth 4 — CommandTree.leaf, 1 param: caseId)
   ├─ channels                  (Depth 2 — Subcommand group)
   │  └─ slowmode               (Depth 3 — CommandTree.branch, paramMode: "modal")
   │     ├─ get
   │     └─ add
   └─ posts                     (Depth 2 — Subcommand group)
      ├─ schedule               (Depth 3 — Native Command.subcommand)
      └─ get-all-schedule       (Depth 3 — Native Command.subcommand)
```

Compilation output fed into `Conducord.make`:

| Tree Node | Compiles To |
| :--- | :--- |
| Depth 1–2 (`root`, `group`) | Standard `CommandGroup` / `SubcommandGroup` |
| Depth 3 native leaf (`posts/schedule`) | Standard `Command.subcommand` (zero overhead) |
| Depth 3 branch (`paramMode: "positional" \| "autocomplete"`) | Generated `Command.subcommand` with `action` option + `param1..paramN` optional `String` options |
| Depth 3 branch (`paramMode: "modal"`) | Generated `Command.subcommand` (renders `StringSelect` menu) + generated `Action.select` + generated `Action.modal` / `Action.button` routes |

## 4. Per-Branch Parameter Modes

### Mode (a): `paramMode: "positional"`

Compiles the depth-3 branch to a single Discord slash subcommand:

```text
/mod user connections action:<choice|autocomplete> param1:<string?> param2:<string?> ...
```

- **Option allocation:** `action` consumes 1 option slot (static `choices` when flattened leaf count `<= 25`, automatic `autocomplete: true` when `> 25`). Remaining slots register `max(leaf.paramCount)` optional `String` options (`param1`..`paramN`).
- **Automatic Schema decoding:** Developers declare typed `TreeParam.*` definitions (`string`, `integer`, `number`, `boolean`, `user`, `role`, `channel`, `mentionable`, `choices`). At runtime, Conducord resolves the target leaf from `action` and decodes positional strings via Effect `Schema`:
  - Entity params accept both raw snowflakes (`"123456789012345678"`) and Discord mention syntax (`<@123...>`, `<@!123...>`, `<#123...>`, `<@&123...>`).
  - Boolean params accept `"true" | "false" | "1" | "0" | "yes" | "no"` (case-insensitive).
  - Missing optional params decode to `Option.none()`; missing required params produce `TreeParamError.MissingRequired`.
- **Compile-time caps:**
  - `> 24` params on any leaf → `ConducordTypeError` (1 of 25 Discord option slots is reserved for `action`).
  - `TreeParam.attachment` → `ConducordTypeError` (Discord only supports file uploads on native `ATTACHMENT` or Modal `FileUpload` inputs).

### Mode (b): `paramMode: "autocomplete"`

Uses the exact same wire shape and Schema decoder as Mode (a), but enables `autocomplete: true` on `param1..paramN` to give live, schema-aware guidance per selected `action`.

- **Discord API constraint:** Discord's `APPLICATION_COMMAND_AUTOCOMPLETE_RESULT` choices (`{ name, value }`) **do not support a `disabled` property**—every returned choice is selectable.
- **Protocol-safe guidance strategy:** The autocomplete handler inspects the already-populated `action` option to resolve the exact leaf and parameter at slot `k`:
  1. **Leaf has fewer than `k` parameters (e.g. `param1` on `get-all`):** returns `[{ name: "(get-all takes no parameters)", value: "__unused__" }]` (ignored during decode).
  2. **Empty input (`focused === ""`) on `boolean` or `choices`:** returns the real valid choices directly.
  3. **Empty input (`focused === ""`) on freeform types:** returns a sentinel hint choice `{ name: "↳ id (required · User ID or @mention)", value: "__hint__" }`. If the user clicks the hint instead of typing, the decoder treats `"__hint__"` as empty → `TreeParamError.MissingRequired`.
  4. **Non-empty input (`focused !== ""`):** runs live Effect `Schema` validation against the leaf's parameter schema and echoes `{ name: "✓ id: <input>", value: focused }` when valid or `{ name: "✗ id expects integer (1–100): <input>", value: focused }` when invalid.
- **Compile-time caps:** Same as Mode (a) (`<= 24` params, no `TreeParam.attachment`).

### Mode (c): `paramMode: "modal"`

Compiles the depth-3 branch to a Components V2 interactive menu (`StringSelect`) that dispatches directly to zero-arg leaves or pops auto-generated **Modal V2** forms for parameterized leaves.

#### Native Widget Mapping (`conducord/ui` `#ui/modal`)

Every `TreeParam` maps directly to its native Modal V2 widget inside `<Label>`:

| `TreeParam` | Modal V2 Component | Notes |
| :--- | :--- | :--- |
| `string` | `ShortInput` / `ParagraphInput` | `multiline?: boolean` selects `ParagraphInput` |
| `integer` / `number` | `ShortInput` | Validated by Effect `Schema` on submit |
| `choices` | `ModalStringSelect` | Supports `minValues` / `maxValues` |
| `boolean` | `RadioGroup` (`True` / `False`) or `Checkbox` | `RadioGroup` for explicit choice; `Checkbox` for toggle |
| `user` | `ModalUserSelect` | Native Discord user picker |
| `role` | `ModalRoleSelect` | Native Discord role picker |
| `channel` | `ModalChannelSelect` | Respects `channelTypes` filter |
| `mentionable` | `ModalMentionableSelect` | Native user/role picker |
| `attachment` | `FileUpload` | Supported exclusively in `"modal"` mode |
| `color` *(modal-only)* | `ColorPicker` | Optional modal-exclusive param |
| `multiChoice` *(modal-only)* | `CheckboxGroup` | Optional modal-exclusive param |

#### Mixed Zero-Arg + Modal Leaves via Dynamic `ackPolicy`

A single generated `Action.select` handles both zero-param leaves (`get`) and modal leaves (`add`, `hide`) using Conducord's dynamic `ackPolicy`:

- Selected leaf has **0 params** → `ackPolicy` returns `"DeferUpdate"` (or leaf's configured policy) and runs the handler immediately.
- Selected leaf has **1–5 params** → `ackPolicy` returns `"Immediate"` and responds with `InitialResponder.modalUi(...)` (required by Discord since modals cannot be opened after deferring).

#### Multi-Modal Wizard (6–25 Parameters)

Discord caps each Modal V2 at **5** top-level `Label` components. For leaves declaring **6–25 parameters**:

1. Selecting the leaf updates the menu message into a Components V2 **Wizard Card** displaying up to **5 section buttons** (`[1–5]`, `[6–10]`, ..., `[21–25]`, max 5 modals × 5 fields = **25 params**) plus a `Submit` button (enabled once all required groups are filled) and a `Cancel` button.
2. Each section button is a fresh component interaction, so clicking it opens its corresponding 5-field Modal V2 via `InitialResponder.modalUi`.
3. **Draft state (`CommandTreeDraftStore`):** Because 6–25 user inputs cannot fit in Discord's 100-byte `custom_id`, intermediate modal submissions are stored in a `CommandTreeDraftStore` service (default adapter backed by `conducord/cache`—Memory on VPS, Redis/KV on Workers—with a 15-minute TTL matching Discord's interaction token lifetime).
4. **Compile-time `R` gating:**
   - Leaves with `<= 5` params are completely stateless (`CommandTreeDraftStore` is **not** added to `R`).
   - Any leaf with `6–25` params automatically adds `CommandTreeDraftStore` to the branch's Effect `R` channel, so omitting the draft-store layer fails at `Conducord.make`.
   - `> 25` params → `ConducordTypeError`.

## 5. Depth 5+, >25 Siblings & Shared Parent Options

### Arbitrary Depth (Depth 5+)

- **`paramMode: "modal"`:** Nesting `CommandTree.branch` inside a depth-3 branch works to arbitrary depth. Selecting a sub-branch updates the message via `UpdateResponder.updateUi` with the child `StringSelect`, a breadcrumb (`mod › user › cases`), and a `Back` button. Any level with `> 25` siblings paginates automatically (25 options/page with `Prev`/`Next` buttons).
- **`paramMode: "positional" | "autocomplete"`:** Nested sub-branches flatten into slash-separated `action` keys (e.g. `notifications/email/set`). When total flattened leaves exceed 25, `action` automatically switches from static `choices` to `autocomplete: true` with fuzzy path filtering.

### Shared Parent Options (`sharedOptions`)

Moderation and admin branches frequently share a primary target across siblings (`user` for `/mod user cases`, `channel` for `/mod channels slowmode`).

- A depth-3 branch may declare `sharedOptions` using standard `CommandOption.*` builders so users select targets with Discord's native slash pickers (`/mod user cases user:@alice`).
- In `"modal"` mode, resolved `sharedOptions` snowflakes are compactly packed into generated `customId`s using `SnowflakeBase62` (~11 bytes per snowflake) alongside a compact integer node index (`ct:<nodeIdx>:<encodedParent>`), staying well under Discord's 100-byte `custom_id` limit.
- In `"positional"` / `"autocomplete"` modes, `sharedOptions` count toward Discord's 25-option cap: `maxLeafParams <= 24 - sharedOptionsCount` (enforced at compile time).

## 6. Typed Parameter Errors & Custom Formatting

```ts
import { Data } from "effect";

export type TreeParamError = Data.TaggedEnum<{
  readonly UnknownAction: {
    readonly input: string;
    readonly validActions: ReadonlyArray<string>;
  };
  readonly MissingRequired: {
    readonly action: string;
    readonly param: string;
    readonly expected: string;
  };
  readonly InvalidValue: {
    readonly action: string;
    readonly param: string;
    readonly input: string;
    readonly expected: string;
  };
  readonly OutOfRange: {
    readonly action: string;
    readonly param: string;
    readonly min?: number;
    readonly max?: number;
  };
  readonly InvalidChoice: {
    readonly action: string;
    readonly param: string;
    readonly choices: ReadonlyArray<string>;
  };
}>;
```

Every branch accepts an optional `onParamError: (error: TreeParamError) => Effect.Effect<InteractionResponseInput, E, R>`. Teams can return `{ content: "..." }`, classic `Embed`s, or Components V2 `<Message><Container accentColor={0xef4444}>...</Container></Message>`.

## 7. Middleware & Per-User Guard Filtering

- **Pre-ack `Guards` filtering (`"modal"` mode):** Before rendering a branch's `StringSelect`, Conducord evaluates each child's `pre-ack` guards against the invoking user and omits unauthorized children from the dropdown. Guards are still re-evaluated on execution to prevent forged component payloads.
- **Phase boundary preservation:** `pre-ack` middleware runs before `ackPolicy` resolution and exits before Phase 2 deferred handlers; `Effect.onExit` / cleanup middleware around deferred leaves lives in `phase: "post-ack"` just like core Conducord routes.

## 8. Compile-Time Invariant Matrix

| Rule | Enforcement |
| :--- | :--- |
| Depth-3 branch omits `paramMode` | Required discriminated property (compile error) |
| `TreeParam.attachment` in `"positional"` or `"autocomplete"` | `ConducordTypeError` |
| `TreeParam.color` / `TreeParam.multiChoice` outside `"modal"` | `ConducordTypeError` |
| `leafParams + sharedOptions > 24` in `"positional"` / `"autocomplete"` | `ConducordTypeError` |
| `leafParams > 25` in `"modal"` | `ConducordTypeError` |
| `6 <= leafParams <= 25` in `"modal"` | Adds `CommandTreeDraftStore` to branch Effect `R` |
| `leafParams <= 5` in `"modal"` | Zero store dependency (`R` unchanged) |
| Duplicate sibling names at the same tree level | `ConducordTypeError` |
| Depth 1–2 group exceeding 25 Discord children | `ConducordTypeError` |

## 9. End-to-End Authoring Example

```ts
import { Effect } from "effect";
import { Command, CommandOption, Guards, InitialResponder } from "conducord";
import { CommandTree, TreeParam } from "conducord/command-tree";

export const modTree = CommandTree.root("mod", {
  description: "Moderation commands",
  children: [
    CommandTree.group("user", {
      description: "User moderation",
      children: [
        CommandTree.branch("connections", {
          description: "Inspect user connections",
          paramMode: "autocomplete",
          children: [
            CommandTree.leaf("get", {
              description: "Get one connection",
              params: {
                id: TreeParam.string({ description: "Connection ID", required: true }),
              },
              handler: ({ params }) => InitialResponder.reply(`Connection ${params.id}`),
            }),
            CommandTree.leaf("get-all", {
              description: "List all connections",
              handler: () => InitialResponder.reply("All connections"),
            }),
          ],
        }),
        CommandTree.branch("cases", {
          description: "Manage moderation cases",
          paramMode: "modal",
          sharedOptions: {
            user: CommandOption.user({ description: "Target user", required: true }),
          },
          children: [
            CommandTree.leaf("get", {
              description: "View user cases",
              handler: ({ parent }) =>
                InitialResponder.reply(`Cases for <@${String(parent.user.id)}>`),
            }),
            CommandTree.leaf("add", {
              description: "Create a new case",
              params: {
                reason: TreeParam.string({ description: "Reason", required: true }),
                evidence: TreeParam.attachment({ description: "Screenshot", required: false }),
              },
              handler: ({ parent, params }) =>
                InitialResponder.reply(
                  `Added case for <@${String(parent.user.id)}>: ${params.reason}`,
                ),
            }),
            CommandTree.leaf("hide", {
              description: "Hide a case",
              middleware: Guards.requirePermissions(["Administrator"]),
              params: {
                caseId: TreeParam.integer({ description: "Case #", required: true, min: 1 }),
              },
              handler: ({ params }) =>
                InitialResponder.reply(`Hid case #${String(params.caseId)}`),
            }),
          ],
        }),
      ],
    }),
    CommandTree.group("posts", {
      description: "Scheduled posts",
      children: [
        Command.subcommand({
          name: "schedule",
          description: "Schedule a post",
          handler: () => InitialResponder.reply("Scheduled"),
        }),
      ],
    }),
  ],
});
```

## 10. Phased Rollout & Open Questions

### Phase 1 (v0.7.0 — Programmatic `conducord/command-tree`)
- `CommandTree.{root, group, branch, leaf}` + `TreeParam.*` builders and compile-time type tests (`tstyche`).
- All three per-branch `paramMode`s (`"positional"`, `"autocomplete"`, `"modal"` including 1–5 single modal and 6–25 multi-modal wizard via `CommandTreeDraftStore`).
- `TreeParamError` ADT + `onParamError` customization + pre-ack `Guards` option filtering.
- `conducord/command-tree` subpath export and `CommandTreePlugin.make({ trees })` integration.

### Phase 2 (Optional — File-Based Routing via `conducord generate`)
- Allow depth-4+ directories under `src/routes/bot/commands/` when a `_branch.ts` metadata file declares `CommandTree.branchMeta({ description, paramMode, sharedOptions?, onParamError? })`.

### Open Questions
1. **Shared non-snowflake options in `"modal"` mode:** If a branch declares a `CommandOption.string` in `sharedOptions` that could exceed the 100-byte `custom_id` budget, should `"modal"` `sharedOptions` restrict to compact types (`user | role | channel | mentionable | boolean | integer | choices`) at compile time unless `CommandTreeDraftStore` is provided?
2. **Custom menu renderer in `"modal"` mode:** Should `CommandTree.branch` accept an optional `renderMenu: ({ breadcrumb, select, pagination, back }) => UiComponent` hook so bots can brand the drill-down card with their own `<Container accentColor={...}>`?
