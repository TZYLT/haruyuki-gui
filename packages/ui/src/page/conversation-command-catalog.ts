/**
 * The canonical command catalog: every slash command this build offers, as data.
 *
 * What this file is
 *   The one place a command path is declared. Three consumers read it through the
 *   module beside it -- the candidate list, the help surface and the submit path --
 *   so the table is not copied into any of them and the three cannot disagree.
 *   Nothing here runs, writes or renders; it is a table plus the small helpers
 *   that keep it a table and read its declarations.
 *
 * What a node states
 *   - its canonical word, and the one-line description help and the menu show;
 *   - its argument window: `usage` (the syntax hint), `options` (enumerated values
 *     and flags offered there), `optionSpecs` (the typed reading of a flag's value:
 *     a boolean, a whole number, an enumerated name, an ISO 8601 date or one text
 *     token) and `textArg` (the rest of the line is free text whose spelling the
 *     readers must not rewrite);
 *   - its children, in the order the menu presents them;
 *   - `defaultAction`: what a bare invocation means. `self` runs the node's own
 *     action (open a list, a page, a view), `help` renders the subcommand list,
 *     and `subcommand` runs a declared descendant -- a bare `/dream` is the status
 *     reading, not the hub;
 *   - `hidden`: accepted as input, never offered. Retired spellings and pure
 *     terminal surface live here, because a menu entry teaches a word;
 *   - `barrier`: why a declared path cannot run in this build. The reason is a
 *     code, translated by the layer that shows text.
 *
 * Why retreats and terminal words are in the same table
 *   A retired spelling is not a second command: it names a path that moved, and the
 *   only correct answers to it are "this is where that word goes now" and "this one
 *   is gone". Keeping both the canonical tree and the two retired tables in one
 *   file is what makes "a word is either declared or refused" checkable by reading
 *   one table rather than by trusting a chain of lookups.
 *
 * Scope of the data
 *   The tree follows the frozen terminal application's own command table: the same
 *   canonical words, the same nesting, the same enumerated values and flags, the
 *   same defaults for a bare family. Where this product has no user task for a word
 *   -- terminal appearance, tab chrome, a cloud-only logout -- the word stays
 *   declared and carries a barrier, because an input nobody can explain is worse
 *   than an input that explains itself. The GUI-specific decisions (which words a
 *   bare family opens, the one ambiguous rename, the hidden clear command) are
 *   stated on the nodes below rather than left to the reader to infer.
 */

/** Why a declared path cannot run, when the reason is a property of this build. */
export type ConversationCommandBarrier =
  "not-wired" | "shell-only" | "host-native" | "backend-only" | "unproven-backend";

/** What a bare invocation of a node means. */
export type ConversationCommandDefaultAction =
  | { readonly kind: "self" }
  | { readonly kind: "help" }
  | { readonly kind: "subcommand"; readonly path: string };

/**
 * How one declared flag reads the word after it.
 *
 * A `boolean` consumes nothing; every other kind consumes exactly one token and
 * judges it here, so a malformed value is refused at the same edge that names
 * the flag instead of being forwarded for an action to reinterpret.
 */
export type ConversationCommandOptionValue =
  | { readonly kind: "boolean" }
  | { readonly kind: "integer"; readonly minimum?: number; readonly maximum?: number }
  | { readonly kind: "enum"; readonly values: readonly string[] }
  | { readonly kind: "date" }
  | { readonly kind: "text" };

/**
 * One flag a command node declares, with the typed value it consumes.
 *
 * This is the declaration both the menu and the action layer read; the node's
 * plain `options` list is derived from these specs rather than written twice, so
 * a flag cannot be offered by one reader and unknown to the other.
 */
export interface ConversationCommandOptionSpec {
  /** The accepted spelling, leading dashes included. */
  readonly flag: string;
  /** What follows the flag, and how it is judged. */
  readonly value: ConversationCommandOptionValue;
}

/** The positional window of a node that declares typed flags. */
export interface ConversationCommandPositionalSpec {
  /** Words that must be present before the path means anything. */
  readonly required?: number;
  /** Most non-flag words accepted; absent means the rest of the line is text. */
  readonly maximum?: number;
}

/** One word of the command tree. */
export interface ConversationCommandNode {
  /** The canonical word typed at this level, without a slash. */
  readonly segment: string;
  /** One-line description, shown by the menu and by help. */
  readonly detail: string;
  /** Presentation order among siblings; absent sorts last. */
  readonly order?: number;
  /** Syntax hint for the argument window, without the path in front of it. */
  readonly usage?: string;
  /** Enumerated values and flags offered at the argument window. */
  readonly options?: readonly string[];
  /** The typed reading of those flags; absent keeps `options` a plain word set. */
  readonly optionSpecs?: readonly ConversationCommandOptionSpec[];
  /** The positional window those specs are read against. */
  readonly positionals?: ConversationCommandPositionalSpec;
  /** The rest of the line is free text, so no further word is completed. */
  readonly textArg?: boolean;
  /** The fixed words that may follow, in menu order. */
  readonly children?: readonly ConversationCommandNode[];
  /** What a bare invocation means; required for every node with children. */
  readonly defaultAction?: ConversationCommandDefaultAction;
  /** Accepted as input, never offered by a menu, help or a usage line. */
  readonly hidden?: boolean;
  /** Why this node cannot run in this build. */
  readonly barrier?: ConversationCommandBarrier;
  /** The surviving path a hidden compatibility word points at. */
  readonly replacement?: string;
}

/** Build one node, so the table below stays a table. */
function command(
  segment: string,
  detail: string,
  extra: Omit<ConversationCommandNode, "segment" | "detail"> = {},
): ConversationCommandNode {
  return { segment, detail, ...extra };
}

/** Present roots in menu order, leaving ties where they were declared. */
function sortRoots(nodes: readonly ConversationCommandNode[]): readonly ConversationCommandNode[] {
  return [...nodes].sort((left, right) => (left.order ?? 100) - (right.order ?? 100));
}

/** The flat word list a menu offers, derived from the typed declarations. */
function optionFlags(specs: readonly ConversationCommandOptionSpec[]): readonly string[] {
  return specs.map(({ flag }) => flag);
}

/** The tuning keys `/recall config` accepts, in the order the parser lists them. */
const RECALL_CONFIG_KEYS = [
  "timeout",
  "dedup",
  "limit",
  "excerpt",
  "chars",
  "ratio",
  "diversity",
  "display",
  "weight",
  "depth",
] as const;

/** The build keys `/recall embedding config` accepts. */
const EMBEDDING_CONFIG_KEYS = [
  "chunk-target",
  "chunk-max",
  "chunk-overlap",
  "max-chunks",
  "threads",
  "gpu",
] as const;

/** The words below `/recall embedding`. */
const EMBEDDING_CHILDREN: readonly ConversationCommandNode[] = [
  command("on", "Enable vector recall; unconfigured opens the connect step"),
  command("off", "Disable vector recall; stored vectors stay on disk"),
  command("status", "Backend, space, coverage, device, calibration and build state"),
  command("connect", "Connect a vector source: model, endpoint, precision, build"),
  command("model", "Choose, delete or pin a stored model", {
    usage: "[--select|--delete|--pin|--unpin <n>] [--confirm] [--json]",
    options: ["--select", "--delete", "--pin", "--unpin", "--confirm", "--json"],
    textArg: true,
  }),
  command("build", "Build or refresh the vector index; --cancel stops it", {
    usage: "[--full] [--keep-after-exit] [--cancel]",
    options: ["--full", "--keep-after-exit", "--cancel"],
  }),
  command("config", "Build keys: chunk-target, chunk-max, chunk-overlap, max-chunks, threads", {
    usage: "[<key> [value]]",
    options: EMBEDDING_CONFIG_KEYS,
    textArg: true,
  }),
  command("device", "Show the build device, or measure it read-only", {
    usage: "[--test]",
    options: ["--test"],
  }),
];

/**
 * The words below `/recall`, which `/memory recall` mirrors.
 * `status`, `on`, `off` and `build` run through the typed recall actions the
 * settings page already mounts. The other three keep their own reason: `now` needs
 * a retrieval read this build does not expose, `config` names lexical tuning keys
 * with no control here, and `embedding` is not carried either.
 */
const RECALL_CHILDREN: readonly ConversationCommandNode[] = [
  command("status", "What passive recall is doing right now"),
  command("on", "Switch passive recall on, which also clears the breaker"),
  command("off", "Switch passive recall off"),
  command("build", "Build the transcript index", {
    usage: "[--cancel]",
    options: ["--cancel"],
    positionals: { maximum: 0 },
  }),
  command("now", "Run a search and show the passages", {
    usage: "<query>",
    textArg: true,
    barrier: "not-wired",
  }),
  command("config", "Tuning keys: timeout, dedup, limit, excerpt, chars, ratio, diversity", {
    usage: "[<key> [value]]",
    options: RECALL_CONFIG_KEYS,
    textArg: true,
    barrier: "not-wired",
  }),
  command("embedding", "Vector recall: status, on, off, connect, model, build, config, device", {
    usage: "[command]",
    defaultAction: { kind: "help" },
    children: EMBEDDING_CHILDREN,
    barrier: "not-wired",
  }),
];

/** The words below `/dream`. `note` reserves one child and still takes text. */
const DREAM_CHILDREN: readonly ConversationCommandNode[] = [
  command("status", "Show dream settings, recent runs and ledger spend"),
  command("run", "Start one dream run now, within the configured budget", {
    usage: "[--budget <tokens>]",
    options: ["--budget"],
    textArg: true,
  }),
  command("config", "Open the dream section of the settings page"),
  command("on", "Enable dream and finish first-run setup"),
  command("off", "Disable dream"),
  command("note", "Queue a note the next dream run reads first", {
    usage: "<text>",
    textArg: true,
    children: [command("remove", "Remove a queued dream note", { usage: "<id>", textArg: true })],
  }),
  command("notes", "List the queued dream notes", { usage: "[clear]", options: ["clear"] }),
];

/** The words below `/schedule`. */
const SCHEDULE_CHILDREN: readonly ConversationCommandNode[] = [
  command("list", "List tasks, the current agent's only by default", {
    usage: "[--all]",
    options: ["--all"],
  }),
  command("show", "Show one task", { usage: "<id|name>", textArg: true }),
  command("add", "Create a task; complete flags create in one step, otherwise the wizard asks", {
    usage: "[options]",
    textArg: true,
  }),
  command("run", "Run once now without consuming the next scheduled trigger", {
    usage: "<id|name>",
    textArg: true,
  }),
  command("pause", "Pause one task", { usage: "<id|name>", textArg: true }),
  command("resume", "Resume one task and reset its failure streak", {
    usage: "<id|name>",
    textArg: true,
  }),
  command("delete", "Delete one task", { usage: "<id|name>", textArg: true }),
  command("logs", "Run history for one task, grouped by run", {
    usage: "<id|name>",
    textArg: true,
  }),
  command("autostart", "Operating-system autostart", {
    usage: "on|off|status",
    options: ["on", "off", "status"],
  }),
];

/**
 * The flags `/search` accepts, in the order the menu offers them.
 *
 * The widening is a flag rather than a default: omitting it can never be read as
 * "every agent". The page-size ceiling belongs to the action that clamps it, so
 * this layer only refuses a value that is not a whole number of at least one.
 */
const SEARCH_OPTIONS: readonly ConversationCommandOptionSpec[] = [
  { flag: "--all-agents", value: { kind: "boolean" } },
  { flag: "--limit", value: { kind: "integer", minimum: 1 } },
  { flag: "--from", value: { kind: "date" } },
  { flag: "--to", value: { kind: "date" } },
  { flag: "--mode", value: { kind: "enum", values: ["fts", "vector", "hybrid"] } },
];

/** The flags `/topic list` accepts. */
const TOPIC_LIST_OPTIONS: readonly ConversationCommandOptionSpec[] = [
  { flag: "--all", value: { kind: "boolean" } },
  { flag: "--context", value: { kind: "boolean" } },
];

/** The flags `/topic show` accepts. */
const TOPIC_SHOW_OPTIONS: readonly ConversationCommandOptionSpec[] = [
  { flag: "--full", value: { kind: "boolean" } },
  { flag: "--out", value: { kind: "text" } },
];

/** The flags `/topic mark` accepts. */
const TOPIC_MARK_OPTIONS: readonly ConversationCommandOptionSpec[] = [
  { flag: "--summary", value: { kind: "boolean" } },
];

/** The flags `/topic export` accepts. */
const TOPIC_EXPORT_OPTIONS: readonly ConversationCommandOptionSpec[] = [
  { flag: "--full", value: { kind: "boolean" } },
  { flag: "--out", value: { kind: "text" } },
];

/** The words below `/topic`. A bare first word is a title, not a subcommand. */
const TOPIC_CHILDREN: readonly ConversationCommandNode[] = [
  command("list", "Open the topic blocks this conversation defines", {
    usage: "[--all|--context]",
    options: optionFlags(TOPIC_LIST_OPTIONS),
    optionSpecs: TOPIC_LIST_OPTIONS,
    positionals: { maximum: 0 },
  }),
  command("search", "Search every topic this agent has recorded", { usage: "<kw>", textArg: true }),
  command("show", "Read one topic back, complete text on request", {
    usage: "<#n|title> [--full] [--out <path>]",
    options: optionFlags(TOPIC_SHOW_OPTIONS),
    optionSpecs: TOPIC_SHOW_OPTIONS,
    textArg: true,
    positionals: { required: 1 },
  }),
  command("mark", "Mark a topic boundary in this conversation", {
    usage: "<title> [--summary]",
    options: optionFlags(TOPIC_MARK_OPTIONS),
    optionSpecs: TOPIC_MARK_OPTIONS,
    textArg: true,
    positionals: { required: 1 },
  }),
  command("export", "Export the topic markers as text", {
    usage: "[--full] [--out <path>]",
    options: optionFlags(TOPIC_EXPORT_OPTIONS),
    optionSpecs: TOPIC_EXPORT_OPTIONS,
    positionals: { maximum: 0 },
  }),
];

/** The words below `/agent`. */
const AGENT_CHILDREN: readonly ConversationCommandNode[] = [
  command("list", "Browse agents: pinned, Haruyuki, all"),
  command("pin", "Pin this agent", { usage: "[name]", textArg: true }),
  command("unpin", "Unpin this agent"),
  command("pinned", "Browse the pinned agents"),
  command("rename", "Rename this agent", { usage: "<name>", textArg: true }),
  command("describe", "Set this agent's description", { usage: "<text>", textArg: true }),
  command("system", "Switch the system prompt; it takes effect after a recompile", {
    usage: "[prompt]",
    textArg: true,
  }),
  command("personality", "Switch the personality"),
  command("toolset", "Switch the toolset", { usage: "[name]", textArg: true }),
  command("subagents", "Manage the custom subagents"),
  command("ade", "Open this agent in the external ADE tool", {
    hidden: true,
    barrier: "backend-only",
  }),
  command("profile", "Save, load or delete a local agent profile", {
    usage: "<save|load|delete|usage> [name]",
    options: ["save", "load", "delete", "usage"],
    textArg: true,
  }),
];

/** The words below `/session`. */
const SESSION_CHILDREN: readonly ConversationCommandNode[] = [
  command("id", "Show this conversation's id"),
  command("rename", "Rename this conversation", { usage: "<name>", textArg: true }),
  command("logout", "Clear the saved cloud credentials and exit", {
    hidden: true,
    barrier: "backend-only",
  }),
];

/**
 * The words below `/memory`.
 *
 * Only the recall child is performed here, by the same actions the recall hub
 * runs; the rest keep their own reason rather than inheriting one from the hub.
 */
const MEMORY_CHILDREN: readonly ConversationCommandNode[] = [
  command("recall", "Configure passive recall of earlier conversations", {
    defaultAction: { kind: "help" },
    children: RECALL_CHILDREN,
  }),
  command("init", "Initialize (or re-initialize) this agent's memory", { barrier: "not-wired" }),
  command("memfs", "Manage the filesystem-backed memory", {
    usage: "[enable|disable|sync|reset]",
    options: ["enable", "disable", "sync", "reset"],
    barrier: "not-wired",
  }),
  command("remote", "Push this agent's memory repo to another git remote", {
    usage: "<set|unset|status|push> [url]",
    options: ["set", "unset", "status", "push"],
    textArg: true,
    barrier: "not-wired",
  }),
  command("palace", "Open the memory graph in the memory page", { barrier: "not-wired" }),
  command("config", "Sleep-time reflection triggers and limits", { barrier: "not-wired" }),
];

/** The words below `/messages`. */
const MESSAGES_CHILDREN: readonly ConversationCommandNode[] = [
  command("history", "Open the message history"),
  command("clear", "Reset all agent messages (destructive)", {
    hidden: true,
    barrier: "unproven-backend",
    replacement: "new",
  }),
];

/** The words below `/skill`. */
const SKILL_CHILDREN: readonly ConversationCommandNode[] = [
  command("list", "List the available skills"),
  command("skill-creator", "Enter skill creation mode", { usage: "[description]", textArg: true }),
];

/** The words below `/context`. */
const CONTEXT_CHILDREN: readonly ConversationCommandNode[] = [
  command("limit", "Set or reset the max context window", {
    usage: "[tokens] [--override]",
    options: ["--override"],
    textArg: true,
  }),
  command("pending", "Show prefix changes registered but not yet applied", {
    usage: "[full]",
    options: ["full"],
  }),
];

/** The words below `/config`, including the seven the terminal owns. */
const CONFIG_CHILDREN: readonly ConversationCommandNode[] = [
  command("connect", "Connect your LLM API keys"),
  command("mcp", "Manage MCP servers (add, connect with OAuth)", { barrier: "not-wired" }),
  command("hooks", "Manage the hooks configuration", { barrier: "not-wired" }),
  command("secret", "Manage secrets for shell commands", {
    usage: "<set|list|unset> [key] [value]",
    options: ["set", "list", "unset"],
    textArg: true,
  }),
  command("experiments", "Toggle experiments"),
  command("mods", "List active mod commands or generate a learning environment", {
    usage: "generate-env [request]",
    options: ["generate-env"],
    textArg: true,
  }),
  command("statusline", "Customize the bottom statusline", {
    usage: "[request]",
    textArg: true,
    hidden: true,
    barrier: "shell-only",
  }),
  command("title", "Configure the terminal window title", { hidden: true, barrier: "shell-only" }),
  command("terminal", "Set up terminal keyboard shortcuts", {
    usage: "[--revert]",
    options: ["--revert"],
    hidden: true,
    barrier: "shell-only",
  }),
  command("font-width", "How wide the terminal draws ambiguous characters", {
    usage: "auto|narrow|wide",
    options: ["auto", "narrow", "wide"],
    hidden: true,
    barrier: "shell-only",
  }),
  command("console-font", "Hold the Windows console font at the configured face", {
    usage: "auto|off|<face>",
    options: ["auto", "off"],
    textArg: true,
    hidden: true,
    barrier: "shell-only",
  }),
  command("stream", "Toggle token streaming on and off", { hidden: true, barrier: "shell-only" }),
  command("reasoning-tab", "Toggle the Tab shortcut for reasoning tiers", {
    usage: "[on|off|status]",
    options: ["on", "off", "status"],
    hidden: true,
    barrier: "shell-only",
  }),
  command("system-reminders", "Show or hide the system reminders", {
    usage: "[on|off|status]",
    options: ["on", "off", "status"],
    barrier: "not-wired",
  }),
];

/**
 * The words below `/maintenance`.
 *
 * Two of them have a destination in this build: the background-process list with
 * the stop it enables, and the hidden-record panel, which is a page the setting
 * surface already draws read-only. The other three keep their own reason so the
 * family is not widened by accident:
 *
 * - `feedback` and `workflows` stay visible with their reason, because the rule
 *   for a declared path is that it explains itself when typed;
 * - the GitHub-app word is deferred past this batch, so it keeps the same
 *   explicit answer when typed but is hidden from help and completion: a menu
 *   entry teaches a word, and this is not a word anybody can run yet.
 */
const MAINTENANCE_CHILDREN: readonly ConversationCommandNode[] = [
  command("feedback", "Save a feedback report to the local log", { barrier: "not-wired" }),
  // The free text after the path is the stop form. The action owns what a
  // process id is, so the tree forwards the words instead of judging them.
  command("bg", "Show the background shell processes", {
    usage: "[stop <process id>]",
    textArg: true,
  }),
  command("workflows", "Show workflow runs, their agents and token usage", {
    barrier: "not-wired",
  }),
  command("install-github-app", "Set up the GitHub action in this repository", {
    hidden: true,
    barrier: "not-wired",
  }),
  command("sessions", "Browse the hidden sessions, read-only"),
];

/**
 * The canonical command tree of this build.
 *
 * Roots are declared in menu order. A family entry names its children; a leaf
 * carries its argument window. A root whose action is not connected yet still
 * declares its whole family: a reader can explore the paths and is told why the
 * action does nothing, which is the difference between "not built" and "hidden".
 */
export const CONVERSATION_COMMAND_TREE: readonly ConversationCommandNode[] = sortRoots([
  command("agent", "Agent: browse, pin, rename, describe, system, personality, tools", {
    order: 10,
    defaultAction: { kind: "subcommand", path: "agent list" },
    children: AGENT_CHILDREN,
  }),
  command("model", "Switch the model", { order: 11 }),
  command("doctor", "Investigate an agent issue in this conversation", {
    order: 12.1,
    usage: "[symptom]",
    textArg: true,
  }),
  command("memory", "Memory: view, initialize, filesystem backend, remote, palace, recall", {
    order: 15,
    defaultAction: { kind: "self" },
    children: MEMORY_CHILDREN,
  }),
  command("search", "Search messages across every agent", {
    order: 15.1,
    usage:
      "[query] [--all-agents] [--limit <n>] [--from <iso>] [--to <iso>] [--mode <fts|vector|hybrid>]",
    options: optionFlags(SEARCH_OPTIONS),
    optionSpecs: SEARCH_OPTIONS,
    textArg: true,
    barrier: "not-wired",
  }),
  command("recall", "Configure passive recall of earlier conversations and memory", {
    order: 15.4,
    defaultAction: { kind: "help" },
    children: RECALL_CHILDREN,
  }),
  command("clear", "Clear the in-context messages", {
    order: 18,
    hidden: true,
    barrier: "unproven-backend",
    replacement: "new",
  }),
  command("cd", "Change the working directory", { order: 18.5, usage: "<path>", textArg: true }),
  command("resume", "Resume a previous conversation", {
    order: 19,
    usage: "[conversation_id]",
    textArg: true,
  }),
  command("new", "Start a new conversation, keeping agent memory", { order: 20 }),
  command("session", "Session: show the conversation id, rename this conversation, log out", {
    order: 20.5,
    defaultAction: { kind: "help" },
    children: SESSION_CHILDREN,
  }),
  command("fork", "Fork the current conversation", { order: 20.5 }),
  command("btw", "Fork the conversation and ask a side question", {
    order: 20.6,
    usage: "<question>",
    textArg: true,
  }),
  command("reload", "Reload the settings and the local mods", { order: 27.2 }),
  command("skill", "Skill: list the available skills, or create a new one", {
    order: 28.5,
    defaultAction: { kind: "self" },
    children: SKILL_CHILDREN,
  }),
  command("config", "Config: providers, MCP, hooks, secrets, experiments, mods, appearance", {
    order: 32.6,
    defaultAction: { kind: "help" },
    children: CONFIG_CHILDREN,
  }),
  command("settings", "Open the settings page", { order: 32.7 }),
  command("close", "Close the current view", { order: 32.8, hidden: true, barrier: "host-native" }),
  command("messages", "Messages: history, clear", {
    order: 32.85,
    defaultAction: { kind: "help" },
    children: MESSAGES_CHILDREN,
  }),
  command("tabs", "List the open conversations", {
    order: 32.9,
    hidden: true,
    barrier: "host-native",
  }),
  // The usage reading has a real destination in both shells -- the context page
  // opened at its usage section -- so it carries no barrier of its own.
  command("usage", "Open the usage page, overview and breakdown", { order: 33 }),
  command("context", "Context: usage, limit, pending prefix changes", {
    order: 33.5,
    defaultAction: { kind: "self" },
    children: CONTEXT_CHILDREN,
  }),
  command("recompile", "Recompile the current agent and conversation", { order: 33.6 }),
  command("help", "Show the available commands", { order: 35 }),
  command(
    "maintenance",
    "Maintenance: feedback, background shells, workflows, GitHub app, sessions",
    {
      order: 36,
      defaultAction: { kind: "help" },
      children: MAINTENANCE_CHILDREN,
    },
  ),
  command("schedule", "Scheduled tasks: list, show, add, run, pause, resume, delete, logs", {
    order: 36.2,
    defaultAction: { kind: "help" },
    barrier: "not-wired",
    children: SCHEDULE_CHILDREN,
  }),
  command("exit", "Exit this session", { order: 43, hidden: true, barrier: "host-native" }),
  command("dream", "Dream: run, status, configure, notes", {
    order: 49,
    defaultAction: { kind: "subcommand", path: "dream status" },
    barrier: "not-wired",
    children: DREAM_CHILDREN,
  }),
  command("reflect", "Reflect on this conversation and update the agent's memory", {
    order: 50,
    usage: "[--instruction TEXT]",
    options: ["--instruction"],
    textArg: true,
  }),
  command("compact", "Trim older context at a topic boundary you pick", {
    order: 100,
    usage: "[n] | help",
    textArg: true,
    defaultAction: { kind: "self" },
    children: [command("config", "Configure the compaction settings")],
  }),
  command("topic", "Mark a topic boundary, or list, search or show the topic markers", {
    order: 100,
    usage: "<title> [summary]",
    textArg: true,
    defaultAction: { kind: "help" },
    barrier: "not-wired",
    children: TOPIC_CHILDREN,
  }),
]);

/* ------------------------------------------------------------------------- */
/* Reading a declared argument window                                        */
/* ------------------------------------------------------------------------- */

/** Why a declared argument window refused a line. */
export type ConversationCommandArgumentError =
  | { readonly kind: "unknown-option"; readonly option: string }
  | { readonly kind: "missing-value"; readonly option: string }
  | {
      readonly kind: "invalid-value";
      readonly option: string;
      readonly value: string;
      /** The declared expectation, such as `--mode <fts|vector|hybrid>`. */
      readonly expected: string;
    }
  | { readonly kind: "duplicate-option"; readonly option: string }
  | { readonly kind: "missing-argument"; readonly expected: string }
  | { readonly kind: "unexpected-argument"; readonly argument: string };

/**
 * What a declared argument window made of one line.
 *
 * `not-declared` is not an error: most nodes state only a word set, and the
 * submit path already judges their window. It tells a caller that this reader has
 * nothing to add for that path. A boolean flag contributes `true`; an integer
 * contributes a number; every other kind contributes the token as typed.
 */
export type ConversationCommandArguments =
  | {
      readonly kind: "parsed";
      readonly positionals: readonly string[];
      readonly options: Readonly<Record<string, string | number | true>>;
    }
  | { readonly kind: "error"; readonly error: ConversationCommandArgumentError }
  | { readonly kind: "not-declared" };

/** The canonical node a path names, or `undefined` when the table has no such path. */
function nodeAtPath(path: string): ConversationCommandNode | undefined {
  let nodes: readonly ConversationCommandNode[] = CONVERSATION_COMMAND_TREE;
  let found: ConversationCommandNode | undefined;

  for (const segment of path.split(" ")) {
    found = nodes.find((node) => node.segment === segment);
    if (found === undefined) return undefined;
    nodes = found.children ?? [];
  }

  return found;
}

/**
 * The typed flags a canonical path declares, in menu order.
 *
 * Exported so the action layer parses with the same declaration the menu and the
 * help surface read, instead of keeping a second flag table that can disagree
 * about a spelling or a value kind.
 *
 * @param path canonical path without the leading slash
 * @returns the specs, or `undefined` when the path declares only plain words
 */
export function conversationCommandOptionSpecs(
  path: string,
): readonly ConversationCommandOptionSpec[] | undefined {
  return nodeAtPath(path)?.optionSpecs;
}

/** The expectation a refusal prints for one flag. */
function expectedValue(spec: ConversationCommandOptionSpec): string {
  switch (spec.value.kind) {
    case "boolean":
      return spec.flag;
    case "integer":
      return `${spec.flag} <n>`;
    case "enum":
      return `${spec.flag} <${spec.value.values.join("|")}>`;
    case "date":
      return `${spec.flag} <iso-date>`;
    case "text":
      return `${spec.flag} <value>`;
  }
}

/** The longest date or instant spelling this reader forwards. */
const MAX_DATE_CHARS = 64;

/** The ISO 8601 shapes a date bound may take: a calendar date, optionally timed. */
const ISO_DATE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/**
 * Whether a spelling is an ISO 8601 calendar date or instant this runtime reads.
 *
 * The shape check keeps `Date.parse` from accepting loose spellings such as
 * `2024` or `next week`, and the calendar check keeps a rolled-over date such as
 * `2026-02-30` from becoming a different day silently. The value is returned as
 * typed; converting it is the action's decision.
 */
function isIsoDate(raw: string): boolean {
  if (raw.length > MAX_DATE_CHARS || !ISO_DATE.test(raw)) return false;
  if (!Number.isFinite(Date.parse(raw))) return false;

  const [year, month, day] = raw
    .slice(0, 10)
    .split("-")
    .map((part) => Number.parseInt(part, 10));
  if (year === undefined || month === undefined || day === undefined) return false;

  const calendar = new Date(Date.UTC(year, month - 1, day));

  return (
    calendar.getUTCFullYear() === year &&
    calendar.getUTCMonth() === month - 1 &&
    calendar.getUTCDate() === day
  );
}

/** Read one flag's value, or `undefined` when it does not satisfy the declaration. */
function readOptionValue(
  spec: ConversationCommandOptionSpec,
  raw: string,
): string | number | undefined {
  switch (spec.value.kind) {
    case "boolean":
      return raw;
    case "integer": {
      if (!/^-?\d+$/.test(raw)) return undefined;
      const parsed = Number.parseInt(raw, 10);
      if (!Number.isSafeInteger(parsed)) return undefined;
      if (spec.value.minimum !== undefined && parsed < spec.value.minimum) return undefined;
      if (spec.value.maximum !== undefined && parsed > spec.value.maximum) return undefined;
      return parsed;
    }
    case "enum":
      return spec.value.values.includes(raw) ? raw : undefined;
    case "date":
      return isIsoDate(raw) ? raw : undefined;
    case "text":
      return raw;
  }
}

/**
 * Read one argument list against a path's typed declaration.
 *
 * The grammar is the one the declaration states: a declared flag is recognised
 * until a bare `--` ends the option region, and after that every token is text,
 * so a query or a title can carry a literal flag-shaped word. A word that starts
 * with `--` and is not declared is a refusal rather than text, because a menu
 * that offered the flag would otherwise be a menu whose typo becomes content.
 * Flags may follow the positionals; repeating one is refused, matching the
 * submit path's own window.
 *
 * @param path canonical path without the leading slash
 * @param args the tokens after that path, exactly as split by the reader
 * @returns the parsed values, the first refusal, or `not-declared`
 */
export function readConversationCommandArguments(
  path: string,
  args: readonly string[],
): ConversationCommandArguments {
  const node = nodeAtPath(path);
  const specs = node?.optionSpecs;

  if (node === undefined || specs === undefined) return { kind: "not-declared" };

  const options: Record<string, string | number | true> = {};
  const positionals: string[] = [];
  const seen = new Set<string>();
  const maximum = node.positionals?.maximum ?? (node.textArg === true ? undefined : 0);

  let positionalOnly = false;
  let index = 0;

  while (index < args.length) {
    const token = args[index];
    if (token === undefined) break;
    index += 1;

    if (!positionalOnly && token === "--") {
      positionalOnly = true;
      continue;
    }

    if (!positionalOnly && token.startsWith("--")) {
      const spec = specs.find(({ flag }) => flag === token);

      if (spec === undefined) {
        return { kind: "error", error: { kind: "unknown-option", option: token } };
      }

      if (seen.has(token)) {
        return { kind: "error", error: { kind: "duplicate-option", option: token } };
      }
      seen.add(token);

      if (spec.value.kind === "boolean") {
        options[token] = true;
        continue;
      }

      const raw = args[index];
      if (raw === undefined || raw.startsWith("--")) {
        return { kind: "error", error: { kind: "missing-value", option: token } };
      }
      index += 1;

      const value = readOptionValue(spec, raw);
      if (value === undefined) {
        return {
          kind: "error",
          error: {
            kind: "invalid-value",
            option: token,
            value: raw,
            expected: expectedValue(spec),
          },
        };
      }
      options[token] = value;
      continue;
    }

    if (maximum !== undefined && positionals.length >= maximum) {
      return { kind: "error", error: { kind: "unexpected-argument", argument: token } };
    }
    positionals.push(token);
  }

  const required = node.positionals?.required ?? 0;

  if (positionals.length < required) {
    return {
      kind: "error",
      error: { kind: "missing-argument", expected: node.usage ?? "<argument>" },
    };
  }

  return { kind: "parsed", positionals, options };
}

/**
 * Retired spellings that still run, and the canonical path each one names.
 *
 * Accepted as input and never offered: a menu entry teaches a word, and these are
 * words this build retired. The value is a path without arguments, so the
 * arguments the reader typed survive the migration untouched. The one retired word
 * whose target is a question rather than a path -- `/rename` -- is answered by the
 * reader instead, because it has to pick between two things to rename.
 */
export const LEGACY_COMMAND_PATHS: Readonly<Record<string, string>> = {
  agents: "agent list",
  pin: "agent pin",
  unpin: "agent unpin",
  pinned: "agent pinned",
  description: "agent describe",
  system: "agent system",
  personality: "agent personality",
  toolset: "agent toolset",
  subagents: "agent subagents",
  ade: "agent ade",
  profile: "agent profile",
  logout: "session logout",
  memfs: "memory memfs",
  "memory-repository": "memory remote",
  palace: "memory palace",
  init: "memory init",
  sleeptime: "memory config",
  "message-history": "messages history",
  "clear-messages": "messages clear",
  skills: "skill list",
  "skill-creator": "skill skill-creator",
  "context-limit": "context limit",
  "context-pending": "context pending",
  compaction: "compact config",
  experiments: "config experiments",
  mods: "config mods",
  statusline: "config statusline",
  title: "config title",
  terminal: "config terminal",
  "font-width": "config font-width",
  "console-font": "config console-font",
  stream: "config stream",
  "reasoning-tab": "config reasoning-tab",
  "system-reminders": "config system-reminders",
  mcp: "config mcp",
  hooks: "config hooks",
  secret: "config secret",
  connect: "config connect",
  feedback: "maintenance feedback",
  bg: "maintenance bg",
  workflows: "maintenance workflows",
  "install-github-app": "maintenance install-github-app",
  topics: "topic list",
};

/**
 * Retired spellings that no longer run, and the path that does the job.
 *
 * The answer is a migration note, not a redirect: `replacement` says where to go
 * and the reader's own text is left where they typed it.
 */
export const REMOVED_COMMAND_PATHS: Readonly<Record<string, string>> = {
  chdir: "cd",
  reflection: "reflect",
  "set-max-context": "context limit",
  profiles: "agent pinned",
  link: "agent toolset",
  unlink: "agent toolset",
  conversations: "resume",
};

/**
 * Internal routing spellings, and the canonical path each one means.
 *
 * These are not user words: they stay reserved so a runtime-declared command
 * cannot take them, and resolving one to its canonical path costs the reader
 * nothing if they learned it from another surface.
 */
export const INTERNAL_COMMAND_PATHS: Readonly<Record<string, string>> = {
  "session-id": "session id",
  "hidden-sessions": "maintenance sessions",
};

const RESERVED_COMMAND_ROOTS = new Set([
  "rename",
  ...CONVERSATION_COMMAND_TREE.map(({ segment }) => segment),
  ...Object.keys(LEGACY_COMMAND_PATHS),
  ...Object.keys(REMOVED_COMMAND_PATHS),
  ...Object.keys(INTERNAL_COMMAND_PATHS),
]);

/** Identify a root spelling reserved by the shared command catalog. */
export function isReservedConversationCommandName(word: string): boolean {
  return RESERVED_COMMAND_ROOTS.has(word.toLowerCase());
}
