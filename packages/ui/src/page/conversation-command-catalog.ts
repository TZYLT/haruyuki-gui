/**
 * The canonical command catalog: every slash command this build offers, as data.
 *
 * What this file is
 *   The one place a command path is declared. Three consumers read it through the
 *   module beside it -- the candidate list, the help surface and the submit path --
 *   so the table is not copied into any of them and the three cannot disagree.
 *   Nothing here runs, writes or renders; it is a table plus the two small helpers
 *   that keep it a table.
 *
 * What a node states
 *   - its canonical word, and the one-line description help and the menu show;
 *   - its argument window: `usage` (the syntax hint), `options` (enumerated values
 *     and flags offered there) and `textArg` (the rest of the line is free text
 *     whose spelling the readers must not rewrite);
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

/** The words below `/recall`, which `/memory recall` mirrors. */
const RECALL_CHILDREN: readonly ConversationCommandNode[] = [
  command("status", "What passive recall is doing right now"),
  command("on", "Switch passive recall on, which also clears the breaker"),
  command("off", "Switch passive recall off"),
  command("build", "Build the transcript index"),
  command("now", "Run a search and show the passages", { usage: "<query>", textArg: true }),
  command("config", "Tuning keys: timeout, dedup, limit, excerpt, chars, ratio, diversity", {
    usage: "[<key> [value]]",
    options: RECALL_CONFIG_KEYS,
    textArg: true,
  }),
  command("embedding", "Vector recall: status, on, off, connect, model, build, config, device", {
    usage: "[command]",
    defaultAction: { kind: "help" },
    children: EMBEDDING_CHILDREN,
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

/** The words below `/topic`. A bare first word is a title, not a subcommand. */
const TOPIC_CHILDREN: readonly ConversationCommandNode[] = [
  command("list", "Open the topic blocks this conversation defines", {
    usage: "[--all|--context]",
    options: ["--all", "--context"],
  }),
  command("search", "Search every topic this agent has recorded", { usage: "<kw>", textArg: true }),
  command("show", "Read one topic back, complete text on request", {
    usage: "<#n|title> [--full] [--out <path>]",
    options: ["--full", "--out"],
    textArg: true,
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

/** The words below `/memory`. All of it is declared here; none of it runs yet. */
const MEMORY_CHILDREN: readonly ConversationCommandNode[] = [
  command("recall", "Configure passive recall of earlier conversations", {
    defaultAction: { kind: "help" },
    children: RECALL_CHILDREN,
  }),
  command("init", "Initialize (or re-initialize) this agent's memory"),
  command("memfs", "Manage the filesystem-backed memory", {
    usage: "[enable|disable|sync|reset]",
    options: ["enable", "disable", "sync", "reset"],
  }),
  command("remote", "Push this agent's memory repo to another git remote", {
    usage: "<set|unset|status|push> [url]",
    options: ["set", "unset", "status", "push"],
    textArg: true,
  }),
  command("palace", "Open the memory graph in the memory page"),
  command("config", "Sleep-time reflection triggers and limits"),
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

/** The words below `/maintenance`. */
const MAINTENANCE_CHILDREN: readonly ConversationCommandNode[] = [
  command("feedback", "Save a feedback report to the local log"),
  command("bg", "Show the background shell processes"),
  command("workflows", "Show workflow runs, their agents and token usage"),
  command("install-github-app", "Set up the GitHub action in this repository"),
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
    barrier: "not-wired",
    children: MEMORY_CHILDREN,
  }),
  command("search", "Search messages across every agent", {
    order: 15.1,
    usage: "[query]",
    textArg: true,
    barrier: "not-wired",
  }),
  command("recall", "Configure passive recall of earlier conversations and memory", {
    order: 15.4,
    defaultAction: { kind: "help" },
    barrier: "not-wired",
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
      barrier: "not-wired",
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
