/**
 * Frozen slash-command expectations for the shared conversation input.
 *
 * Test-only by design: this module is not re-exported from the package entry
 * point and imports no production module. A later implementation can consume
 * these shapes as an executable reference; the companion test is the only
 * reader today.
 *
 * This half pins the tree: the eight hubs, their subcommands and defaults, the
 * top-level commands, the scope declarations and the staged deeper vocabulary.
 * Retired names and the completion samples live in the migration fixture.
 *
 * Each row carries the source line it was transcribed from so a drift check can
 * point at the row rather than the file.
 */

import { MOVED_COMMANDS } from "./conversation-command-migration.fixture.js";

export type CommandAvailability =
  /** The shared surface can run or open the command in this batch. */
  | "available"
  /** The host owns the action (tabs, close, exit); no command runs. */
  | "host-native"
  /** The word stays reserved and the local candidate explains why it cannot run. */
  | "local-unavailable"
  /** Terminal-only surface; the shared command list must not offer it. */
  | "tui-only"
  /** Canonical path stays visible; its action is delivered by a later batch. */
  | "deferred";

/** What a bare hub invocation does. `null` on a leaf that has no bare form. */
export type BareAction =
  "open-list" | "show-self" | "show-help" | "open-selector" | "run-in-place" | null;

export interface ParityNode {
  /** Canonical path joined with dots, for example `agent.profile`. */
  readonly id: string;
  readonly kind: "hub" | "leaf";
  /** Canonical words, without the leading slash. */
  readonly path: readonly string[];
  /** Retired spellings that resolve here, including their slash. */
  readonly aliases: readonly string[];
  /** Child node ids, in the frozen order. Empty on a leaf. */
  readonly children: readonly string[];
  /** Syntax hint for the words after the path, as the terminal prints it. */
  readonly args: string | null;
  /** Discrete values the terminal offers at the next position. */
  readonly options: readonly string[];
  /** Flags named in the syntax hint. */
  readonly flags: readonly string[];
  readonly availability: CommandAvailability;
  readonly bareAction: BareAction;
  /** Transcribed location in the frozen terminal build. */
  readonly source: string;
}

export interface SpecRow {
  readonly name: string;
  readonly args: string | null;
  readonly options: readonly string[];
  /** The row takes free text as its last argument; text is never offered. */
  readonly textArg: boolean;
  readonly children: readonly SpecRow[];
}

export interface SpecGroup {
  /** Canonical command path the group hangs from. */
  readonly command: readonly string[];
  readonly rows: readonly SpecRow[];
  readonly source: string;
}

/** Flags named in a syntax hint, de-duplicated in reading order. */
export function flagsIn(args: string | null): readonly string[] {
  if (args === null) return [];
  const found = [...args.matchAll(/--[a-z][a-z-]*/g)].flatMap((match) => {
    const flag = match[0];
    return flag === undefined ? [] : [flag];
  });
  return [...new Set(found)];
}

function aliasesFor(path: readonly string[]): readonly string[] {
  const key = path.join(".");
  return MOVED_COMMANDS.filter((moved) => moved.path.join(".") === key).map(
    (moved) => moved.oldName,
  );
}

// ── Hub tree (8 roots, 46 subcommands) ──────────────────────────────

interface HubChildSeed {
  readonly name: string;
  readonly source: string;
  readonly args?: string;
  readonly options?: readonly string[];
  readonly availability?: CommandAvailability;
}

interface HubSeed {
  readonly name: string;
  readonly source: string;
  readonly bareAction: BareAction;
  readonly availability?: CommandAvailability;
  readonly children: readonly HubChildSeed[];
}

const HUB_SEEDS: readonly HubSeed[] = [
  {
    name: "/agent",
    source: "hubs.ts:58",
    bareAction: "open-list",
    children: [
      { name: "list", source: "hubs.ts:67" },
      { name: "pin", source: "hubs.ts:68", args: "[name]" },
      { name: "unpin", source: "hubs.ts:69" },
      { name: "pinned", source: "hubs.ts:70" },
      { name: "rename", source: "hubs.ts:72", args: "<name>" },
      { name: "describe", source: "hubs.ts:79", args: "<text>" },
      { name: "system", source: "hubs.ts:84" },
      { name: "personality", source: "hubs.ts:86" },
      { name: "toolset", source: "hubs.ts:90" },
      { name: "subagents", source: "hubs.ts:92" },
      { name: "ade", source: "hubs.ts:97", availability: "local-unavailable" },
      {
        name: "profile",
        source: "hubs.ts:102",
        args: "<save|load|delete|usage> [name]",
        options: ["save", "load", "delete", "usage"],
      },
    ],
  },
  {
    name: "/session",
    source: "hubs.ts:110",
    bareAction: "show-help",
    children: [
      { name: "id", source: "hubs.ts:116" },
      { name: "rename", source: "hubs.ts:121", args: "<name>" },
      { name: "logout", source: "hubs.ts:128", availability: "local-unavailable" },
    ],
  },
  {
    name: "/memory",
    source: "hubs.ts:134",
    bareAction: "show-self",
    availability: "deferred",
    children: [
      {
        name: "recall",
        source: "hubs.ts:141",
        args: "[setting] [value] | embedding <on|off|status|build|cancel|reset|setup>",
        availability: "deferred",
      },
      { name: "init", source: "hubs.ts:149", availability: "deferred" },
      {
        name: "memfs",
        source: "hubs.ts:154",
        args: "[enable|disable|sync|reset]",
        options: ["enable", "disable", "sync", "reset"],
        availability: "deferred",
      },
      {
        name: "remote",
        source: "hubs.ts:161",
        args: "<set|unset|status|push> [url]",
        options: ["set", "unset", "status", "push"],
        availability: "deferred",
      },
      { name: "palace", source: "hubs.ts:168", availability: "deferred" },
      { name: "config", source: "hubs.ts:173", availability: "deferred" },
    ],
  },
  {
    name: "/messages",
    source: "hubs.ts:179",
    bareAction: "show-help",
    children: [
      { name: "history", source: "hubs.ts:185" },
      { name: "clear", source: "hubs.ts:190" },
    ],
  },
  {
    name: "/skill",
    source: "hubs.ts:196",
    bareAction: "open-list",
    children: [
      { name: "list", source: "hubs.ts:205" },
      { name: "skill-creator", source: "hubs.ts:207", args: "[description]" },
    ],
  },
  {
    name: "/context",
    source: "hubs.ts:214",
    bareAction: "show-self",
    children: [
      { name: "limit", source: "hubs.ts:221", args: "[tokens] [--override]" },
      { name: "pending", source: "hubs.ts:227", args: "[full]" },
    ],
  },
  {
    name: "/config",
    source: "hubs.ts:234",
    bareAction: "show-help",
    children: [
      { name: "connect", source: "hubs.ts:240" },
      { name: "mcp", source: "hubs.ts:245", availability: "deferred" },
      { name: "hooks", source: "hubs.ts:249", availability: "deferred" },
      {
        name: "secret",
        source: "hubs.ts:251",
        args: "<set|list|unset> [key] [value]",
        options: ["set", "list", "unset"],
      },
      { name: "experiments", source: "hubs.ts:258" },
      {
        name: "mods",
        source: "hubs.ts:263",
        args: "learn [memory-citations] [options] | generate-env [request]",
        options: ["learn", "generate-env"],
      },
      {
        name: "statusline",
        source: "hubs.ts:270",
        args: "[request]",
        availability: "tui-only",
      },
      { name: "title", source: "hubs.ts:276", availability: "tui-only" },
      { name: "terminal", source: "hubs.ts:281", args: "[--revert]", availability: "tui-only" },
      {
        name: "font-width",
        source: "hubs.ts:287",
        args: "auto|narrow|wide",
        options: ["auto", "narrow", "wide"],
        availability: "tui-only",
      },
      {
        name: "console-font",
        source: "hubs.ts:294",
        args: "auto|off|<face>",
        options: ["auto", "off"],
        availability: "tui-only",
      },
      { name: "stream", source: "hubs.ts:301", availability: "tui-only" },
      {
        name: "reasoning-tab",
        source: "hubs.ts:306",
        args: "[on|off|status]",
        options: ["on", "off", "status"],
        availability: "tui-only",
      },
      {
        name: "system-reminders",
        source: "hubs.ts:313",
        args: "[on|off|status]",
        options: ["on", "off", "status"],
        availability: "deferred",
      },
    ],
  },
  {
    name: "/maintenance",
    source: "hubs.ts:321",
    bareAction: "show-help",
    availability: "deferred",
    children: [
      { name: "feedback", source: "hubs.ts:327", availability: "deferred" },
      { name: "bg", source: "hubs.ts:332", availability: "deferred" },
      { name: "workflows", source: "hubs.ts:337", availability: "deferred" },
      { name: "install-github-app", source: "hubs.ts:342", availability: "deferred" },
      { name: "sessions", source: "hubs.ts:347", availability: "deferred" },
    ],
  },
];

// ── Top-level commands outside the hubs ─────────────────────────────

interface LeafSeed {
  readonly path: readonly string[];
  readonly source: string;
  readonly args?: string;
  readonly options?: readonly string[];
  readonly availability?: CommandAvailability;
  readonly bareAction?: BareAction;
}

const HUBLESS_SEEDS: readonly LeafSeed[] = [
  { path: ["model"], source: "registry.ts:142", bareAction: "open-selector" },
  { path: ["doctor"], source: "registry.ts:159", args: "[symptom]" },
  {
    path: ["dream"],
    source: "registry.ts:168",
    bareAction: "show-self",
    availability: "deferred",
  },
  { path: ["reflect"], source: "registry.ts:174", args: "[--instruction TEXT]" },
  {
    path: ["search"],
    source: "registry.ts:248",
    bareAction: "open-selector",
    availability: "deferred",
  },
  { path: ["clear"], source: "registry.ts:265" },
  { path: ["cd"], source: "registry.ts:283", args: "<path>" },
  { path: ["new"], source: "registry.ts:294" },
  { path: ["fork"], source: "registry.ts:303" },
  { path: ["btw"], source: "registry.ts:312", args: "<question>" },
  { path: ["reload"], source: "registry.ts:369" },
  {
    path: ["usage"],
    source: "registry.ts:448",
    bareAction: "open-selector",
    availability: "deferred",
  },
  { path: ["tabs"], source: "registry.ts:454", availability: "host-native" },
  { path: ["settings"], source: "registry.ts:478", bareAction: "open-selector" },
  { path: ["recompile"], source: "registry.ts:490" },
  { path: ["help"], source: "registry.ts:516", bareAction: "open-list" },
  { path: ["compact"], source: "registry.ts:675", args: "[n|help]" },
  { path: ["resume"], source: "registry.ts:724", args: "[conversation_id]" },
  { path: ["close"], source: "registry.ts:472", availability: "host-native" },
  { path: ["exit"], source: "registry.ts:630", availability: "host-native" },
  {
    path: ["schedule"],
    source: "registry.ts:567",
    args: "<list|show|add|run|pause|resume|delete|logs|autostart>",
    availability: "deferred",
  },
  {
    path: ["topic"],
    source: "registry.ts:683",
    args: "<title> [summary] | list [--all|--context] | search <kw> | show <#n|title> [--full] [--out <path>]",
    availability: "deferred",
  },
  {
    path: ["recall"],
    source: "registry.ts:715",
    args: "[setting] [value] | embedding <on|off|status|build|cancel|reset|setup>",
    availability: "deferred",
  },
  // A moved target that has no registry row of its own: `/compaction` rewrites
  // to the nested `/compact config` path.
  { path: ["compact", "config"], source: "hubs.ts:393" },
];

function buildHubNodes(): ParityNode[] {
  const nodes: ParityNode[] = [];

  for (const seed of HUB_SEEDS) {
    const root = seed.name.slice(1);
    nodes.push({
      id: root,
      kind: "hub",
      path: [root],
      aliases: aliasesFor([root]),
      children: seed.children.map((child) => `${root}.${child.name}`),
      args: null,
      options: [],
      flags: [],
      availability: seed.availability ?? "available",
      bareAction: seed.bareAction,
      source: seed.source,
    });

    for (const child of seed.children) {
      const path = [root, child.name];
      const args = child.args ?? null;
      nodes.push({
        id: path.join("."),
        kind: "leaf",
        path,
        aliases: aliasesFor(path),
        children: [],
        args,
        options: child.options ?? [],
        flags: flagsIn(args),
        availability: child.availability ?? "available",
        bareAction: null,
        source: child.source,
      });
    }
  }

  return nodes;
}

function buildHublessNodes(): ParityNode[] {
  return HUBLESS_SEEDS.map((seed): ParityNode => {
    const args = seed.args ?? null;
    return {
      id: seed.path.join("."),
      kind: "leaf",
      path: seed.path,
      aliases: aliasesFor(seed.path),
      children: [],
      args,
      options: seed.options ?? [],
      flags: flagsIn(args),
      availability: seed.availability ?? "available",
      bareAction: seed.bareAction ?? null,
      source: seed.source,
    };
  });
}

export const PARITY_NODES: readonly ParityNode[] = [...buildHubNodes(), ...buildHublessNodes()];

const NODE_BY_ID = new Map(PARITY_NODES.map((node) => [node.id, node] as const));

export function findNodeById(id: string): ParityNode | undefined {
  return NODE_BY_ID.get(id);
}

export function findNodeByPath(path: readonly string[]): ParityNode | undefined {
  return NODE_BY_ID.get(path.join("."));
}

/** Canonical top-level spellings, in frozen order (31: 8 hubs + 23 commands). */
export const ROOT_COMMAND_NAMES: readonly string[] = PARITY_NODES.flatMap((node) =>
  node.path.length === 1 && node.path[0] !== undefined ? [`/${node.path[0]}`] : [],
);

/** The subcommand words of a hub, in the frozen order. */
export function childNames(hubName: string): readonly string[] {
  const root = hubName.replace(/^\//, "");
  const hub = findNodeByPath([root]);
  if (hub === undefined) return [];
  return hub.children.map((id) => id.slice(hub.id.length + 1));
}

// ── Scope declarations ──────────────────────────────────────────────

/** The 43 daily acceptance paths, in matrix order. */
export const DAILY_COMMAND_PATHS = [
  ["agent", "list"],
  ["agent", "pin"],
  ["agent", "unpin"],
  ["agent", "pinned"],
  ["agent", "rename"],
  ["agent", "describe"],
  ["agent", "system"],
  ["agent", "personality"],
  ["agent", "toolset"],
  ["agent", "subagents"],
  ["agent", "ade"],
  ["agent", "profile"],
  ["session", "id"],
  ["session", "rename"],
  ["session", "logout"],
  ["messages", "history"],
  ["messages", "clear"],
  ["skill", "list"],
  ["skill", "skill-creator"],
  ["context", "limit"],
  ["context", "pending"],
  ["config", "connect"],
  ["config", "secret"],
  ["config", "experiments"],
  ["config", "mods"],
  ["model"],
  ["doctor"],
  ["reflect"],
  ["clear"],
  ["cd"],
  ["new"],
  ["fork"],
  ["btw"],
  ["reload"],
  ["recompile"],
  ["settings"],
  ["help"],
  ["compact"],
  ["compact", "config"],
  ["resume"],
  ["tabs"],
  ["close"],
  ["exit"],
] as const satisfies readonly (readonly string[])[];

interface TuiOnlySurface {
  readonly path: readonly string[];
  readonly note: string;
}

/** Terminal-only presentation words; the shared command list must not offer them. */
export const TUI_ONLY_SURFACES: readonly TuiOnlySurface[] = [
  { path: ["config", "statusline"], note: "terminal statusline presentation" },
  { path: ["config", "title"], note: "terminal window title presentation" },
  { path: ["config", "terminal"], note: "terminal keyboard shortcuts" },
  { path: ["config", "font-width"], note: "terminal character width" },
  { path: ["config", "console-font"], note: "console font face" },
  { path: ["config", "stream"], note: "terminal token streaming" },
  { path: ["config", "reasoning-tab"], note: "terminal reasoning tab" },
];

export const TUI_ONLY_PATHS: readonly (readonly string[])[] = TUI_ONLY_SURFACES.map(
  (surface) => surface.path,
);

interface DeferredSurface {
  readonly id: string;
  readonly note: string;
  readonly paths: readonly (readonly string[])[];
}

/** Canonical paths whose action is scheduled for a later batch. */
export const DEFERRED_SURFACES: readonly DeferredSurface[] = [
  {
    id: "memory-family",
    note: "the memory family is delivered by a later batch",
    paths: [
      ["memory"],
      ["memory", "recall"],
      ["memory", "init"],
      ["memory", "memfs"],
      ["memory", "remote"],
      ["memory", "palace"],
      ["memory", "config"],
    ],
  },
  {
    id: "maintenance-family",
    note: "maintenance faces are delivered by a later batch",
    paths: [
      ["maintenance"],
      ["maintenance", "feedback"],
      ["maintenance", "bg"],
      ["maintenance", "workflows"],
      ["maintenance", "install-github-app"],
      ["maintenance", "sessions"],
    ],
  },
  {
    id: "config-extras",
    note: "configuration surfaces outside the daily set",
    paths: [
      ["config", "mcp"],
      ["config", "hooks"],
      ["config", "system-reminders"],
    ],
  },
  {
    id: "later-commands",
    note: "standalone commands whose action is scheduled for a later batch",
    paths: [["dream"], ["search"], ["usage"], ["schedule"], ["topic"], ["recall"]],
  },
];

export const DEFERRED_PATHS: readonly (readonly string[])[] = DEFERRED_SURFACES.flatMap(
  (surface) => surface.paths,
);

// ── GUI-level exceptions, declared apart from the terminal rules ────

export interface GuiException {
  readonly id: string;
  /** Paths the exception talks about; empty when it is a global rule. */
  readonly paths: readonly (readonly string[])[];
  readonly rule: string;
  readonly source: string;
}

export const GUI_EXCEPTIONS: readonly GuiException[] = [
  {
    id: "bare-hub-defaults",
    paths: [
      ["agent"],
      ["session"],
      ["memory"],
      ["messages"],
      ["skill"],
      ["context"],
      ["config"],
      ["maintenance"],
    ],
    rule: "A bare hub runs the terminal default when it has one; otherwise it shows the subcommand list.",
    source: "hubs.ts:458-514",
  },
  {
    id: "bare-context-keeps-nested-editing",
    paths: [["context"]],
    rule: "A bare context command opens the current context, and the limit and pending rows stay reachable while editing.",
    source: "hubs.ts:214-232",
  },
  {
    id: "rename-asks-target",
    paths: [
      ["agent", "rename"],
      ["session", "rename"],
    ],
    rule: "The shared rename word asks whether the current agent or the current conversation is meant; cancelling keeps the draft.",
    source: "hubs.ts:368",
  },
  {
    id: "aliases-migrate-silently",
    paths: [],
    rule: "An old name runs the canonical action when the target is unambiguous and is never offered by help or completion.",
    source: "hubs.ts:362-415",
  },
  {
    id: "canonical-only-in-lists",
    paths: [],
    rule: "Help and completion list canonical paths only; old and retired names stay reserved against mod names.",
    source: "hubs.ts:434-437",
  },
  {
    id: "deferred-path-visible-with-reason",
    paths: [
      ["memory"],
      ["maintenance"],
      ["dream"],
      ["search"],
      ["usage"],
      ["schedule"],
      ["topic"],
      ["recall"],
    ],
    rule: "A canonical path outside the batch stays visible with a non-executable reason instead of disappearing.",
    source: "registry.ts:142-724",
  },
  {
    id: "tui-only-explains-scope",
    paths: TUI_ONLY_PATHS,
    rule: "A terminal-only word explains its scope and keeps the draft.",
    source: "hubs.ts:270-318",
  },
  {
    id: "host-native-chrome",
    paths: [["tabs"], ["close"], ["exit"]],
    rule: "Tab switching, closing and exit stay with each host's native controls.",
    source: "registry.ts:454-477",
  },
  {
    id: "native-entry-parity",
    paths: [],
    rule: "Page, settings and native host entry points keep their existing responsibility for the same target.",
    source: "registry.ts:448-490",
  },
];

// ── Structured subcommand vocabulary for later-batch commands ───────

function row(
  name: string,
  extras: {
    args?: string;
    options?: readonly string[];
    textArg?: boolean;
    children?: readonly SpecRow[];
  } = {},
): SpecRow {
  return {
    name,
    args: extras.args ?? null,
    options: extras.options ?? [],
    textArg: extras.textArg ?? false,
    children: extras.children ?? [],
  };
}

function configKeyRows(keys: readonly (readonly [string, string])[]): readonly SpecRow[] {
  return keys.map(([name, args]) => row(name, { args, textArg: true }));
}

const RECALL_CONFIG_ROWS = configKeyRows([
  ["timeout", "<ms>"],
  ["dedup", "<turns>"],
  ["limit", "<n>"],
  ["excerpt", "<±lines>"],
  ["chars", "<per> [total]"],
  ["ratio", "<0..1>"],
  ["diversity", "<mode>"],
  ["display", "<tier>"],
  ["weight", "<0..1>"],
  ["depth", "<n>"],
]);

const EMBEDDING_CONFIG_ROWS = configKeyRows([
  ["chunk-target", "<tokens>"],
  ["chunk-max", "<tokens>"],
  ["chunk-overlap", "<tokens>"],
  ["max-chunks", "<n>"],
  ["threads", "<n>"],
  ["gpu", "<auto|off>"],
]);

const EMBEDDING_ROWS: readonly SpecRow[] = [
  row("on"),
  row("off"),
  row("status"),
  row("connect"),
  row("model", {
    args: "[--select|--delete|--pin|--unpin <n>] [--confirm] [--json]",
    textArg: true,
  }),
  row("build", { args: "[--full] [--keep-after-exit] [--cancel]", textArg: true }),
  row("config", { args: "[<key> [value]]", children: EMBEDDING_CONFIG_ROWS }),
  row("device", { args: "[--test]" }),
];

export const STAGED_SPEC_GROUPS: readonly SpecGroup[] = [
  {
    command: ["dream"],
    source: "subcommand-specs.ts:70",
    rows: [
      row("status"),
      row("run", { args: "[--budget <tokens>]" }),
      row("config"),
      row("on"),
      row("off"),
      row("note", {
        args: "<text>",
        textArg: true,
        children: [row("remove", { args: "<id>", textArg: true })],
      }),
      row("notes", { args: "[clear]", options: ["clear"] }),
    ],
  },
  {
    command: ["schedule"],
    source: "subcommand-specs.ts:110",
    rows: [
      row("list", { args: "[--all]" }),
      row("show", { args: "<id|name>", textArg: true }),
      row("add", { args: "[options]", textArg: true }),
      row("run", { args: "<id|name>", textArg: true }),
      row("pause", { args: "<id|name>", textArg: true }),
      row("resume", { args: "<id|name>", textArg: true }),
      row("delete", { args: "<id|name>", textArg: true }),
      row("logs", { args: "<id|name>", textArg: true }),
      row("autostart", { args: "on|off|status", options: ["on", "off", "status"] }),
    ],
  },
  {
    command: ["topic"],
    source: "subcommand-specs.ts:164",
    rows: [
      row("list", { args: "[--all|--context]" }),
      row("search", { args: "<kw>", textArg: true }),
      row("show", { args: "<#n|title> [--full] [--out <path>]", textArg: true }),
    ],
  },
  {
    command: ["recall"],
    source: "subcommand-specs.ts:306",
    rows: [
      row("status"),
      row("on"),
      row("off"),
      row("build"),
      row("now", { args: "<query>", textArg: true }),
      row("config", { args: "[<key> [value]]", children: RECALL_CONFIG_ROWS }),
      row("embedding", { args: "[command]", children: EMBEDDING_ROWS }),
    ],
  },
];

/** Every row of every staged group, parents before children. */
export function walkSpecRows(rows: readonly SpecRow[]): readonly SpecRow[] {
  const walked: SpecRow[] = [];
  const visit = (list: readonly SpecRow[]): void => {
    for (const spec of list) {
      walked.push(spec);
      visit(spec.children);
    }
  };
  visit(rows);
  return walked;
}

const SPEC_PATHS = new Set<string>();
for (const group of STAGED_SPEC_GROUPS) {
  for (const spec of walkSpecRows(group.rows)) {
    SPEC_PATHS.add([...group.command, spec.name].join(" "));
  }
}

/** Whether a canonical path is a parity node or a staged subcommand row. */
export function resolveCommandPath(path: readonly string[]): "node" | "spec" | "none" {
  if (findNodeByPath(path) !== undefined) return "node";
  return SPEC_PATHS.has(path.join(" ")) ? "spec" : "none";
}
