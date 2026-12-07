/**
 * The one table a panel's command channel carries, and which host channel answers
 * each row.
 *
 * Why the table lives here
 *   The panel is a browser context, so the set of actions it may ask the host to
 *   run is a closed list. That list used to be a hand-written array inside
 *   `panel-command-messages.ts`, while the chain that dispatches it named its
 *   owners in a second place and each owner spelled its own paths in a third.
 *   Adding an action therefore meant editing three files that had to agree, and
 *   the failure mode when they did not was a refusal nobody could explain. This
 *   module is the one place: the whitelist, the owner lookup and the typed kind
 *   are all read from the rows below.
 *
 * What a row says
 *   A typed name (`domain` + `action`), the canonical path the channel carries,
 *   the gate the action passes (`read`, `write` or `open-page`) and the host
 *   channel that answers it. The typed shape and every check on it belong to the
 *   shared page contract; this file only states this shell's rows.
 *
 * How a domain adds one
 *   A new row, plus the domain's own dispatcher and its registration in the
 *   chain. The whitelist, the kind table and the routing are derived from the row,
 *   so nothing in `panel-command-messages.ts` or `panel-command-chain.ts` moves.
 *
 * Why the base set is declared here rather than read from the dispatchers
 *   Two of the three dispatchers export their path table, but the controller's
 *   paths are branches inside one `run`, not a table. Reading the whitelist from
 *   the dispatchers would make the list as complete as the least factored owner;
 *   declaring it once beside the message family keeps one readable answer to "may
 *   this channel carry this path", and the test beside this file compares each
 *   owner's rows against the dispatcher that answers them.
 */

import {
  createDomainActionCatalog,
  type DomainActionCatalog,
  type DomainActionEntry,
  type DomainActionKind,
} from "@haruyuki/ui";

/**
 * Which host channel answers one action.
 *
 * - `agent`, `session` and `maintenance` are the three owners the command chain
 *   joins;
 * - `controller` is the shell's own pair of paths, answered beside the chain;
 * - `recall` is a domain owner the activation registers, because its verbs read
 *   the live connection the same way the maintenance verbs do;
 * - `topic` is the second such owner: its verbs rebuild one marker's span through
 *   the shared topic action and write an export through the host's own flow;
 * - `feedback` is the third: its one verb writes a local diagnostics report under
 *   this extension's own storage, so it is composed with the activation's storage
 *   root and revealed by the editor's own command.
 * - `config` is the display-preference owner: each of its two rows toggles a value
 *   the editor persists for this shell, so it needs no engine connection and no
 *   binding the page could name.
 * - `settings` is the MCP and hooks owner: its two rows are the settings page's
 *   own verbs, carried by the extension host under the live connection.
 * - `search` is the message-search word: it sends one query on the panel's own
 *   confirmed pair and opens no page, so it is its own owner rather than a branch
 *   of a family that navigates.
 * - `memory` is the memory store's two words: the same lifecycle verbs the memory
 *   page mounts, carried under the panel's confirmed pair, so the store has one
 *   route in this shell and no second reading of it.
 * - `memory-config` is the sleep-time reflection record: a bare word reads it and a
 *   keyed word writes one value, over the panel's live command route rather than a
 *   page's lifecycle, so it is its own owner.
 * - `dream-config` is the dream record: the same shape of word, but for the two
 *   dream settings capabilities the dream page's own route cannot express.
 */
export type PanelCommandOwner =
  | "agent"
  | "session"
  | "maintenance"
  | "controller"
  | "recall"
  | "topic"
  | "feedback"
  | "dream"
  | "schedule"
  | "autostart"
  | "config"
  | "settings"
  | "search"
  | "memory"
  | "memory-config"
  | "dream-config";

/** One row of the channel's table. */
export interface PanelCommandAction extends DomainActionEntry {
  /** The host channel that answers this path. */
  readonly owner: PanelCommandOwner;
}

/** One domain's rows: the id stated once, then the actions it contributes. */
export interface PanelCommandDomain {
  /** The domain id, the first half of every row's typed name. */
  readonly domain: string;
  /** The actions this domain contributes to the channel. */
  readonly actions: readonly PanelCommandAction[];
}

/**
 * Every action this channel may carry.
 *
 * Canonical paths only, so a migrated spelling never reaches a dispatcher under
 * its old name. A row whose dispatcher is absent is still refused by the host,
 * which is why the table may name one it cannot run yet: the refusal is a
 * sentence the page can show, not silence.
 */
export const PANEL_COMMAND_ACTION_DECLARATIONS: readonly PanelCommandDomain[] = Object.freeze([
  {
    domain: "agent",
    actions: [
      { action: "list", kind: "read", path: "agent list", owner: "agent" },
      { action: "pinned", kind: "read", path: "agent pinned", owner: "agent" },
      { action: "rename", kind: "write", path: "agent rename", owner: "agent" },
      { action: "describe", kind: "write", path: "agent describe", owner: "agent" },
      { action: "pin", kind: "write", path: "agent pin", owner: "agent" },
      { action: "unpin", kind: "write", path: "agent unpin", owner: "agent" },
      { action: "profile", kind: "write", path: "agent profile", owner: "agent" },
      { action: "personality", kind: "write", path: "agent personality", owner: "agent" },
      { action: "system", kind: "write", path: "agent system", owner: "agent" },
      { action: "toolset", kind: "write", path: "agent toolset", owner: "agent" },
      { action: "subagents", kind: "write", path: "agent subagents", owner: "agent" },
    ],
  },
  {
    // The session verbs: the four navigation and create paths plus the rename.
    domain: "session",
    actions: [
      { action: "new", kind: "write", path: "new", owner: "session" },
      {
        action: "resume",
        kind: "open-page",
        path: "resume",
        page: "conversation",
        owner: "session",
      },
      { action: "rename", kind: "write", path: "session rename", owner: "session" },
      { action: "fork", kind: "write", path: "fork", owner: "session" },
      { action: "btw", kind: "write", path: "btw", owner: "session" },
      { action: "id", kind: "read", path: "session id", owner: "controller" },
    ],
  },
  {
    domain: "messages",
    actions: [
      { action: "history", kind: "read", path: "messages history", owner: "controller" },
      // `/clear` is carried but not advertised by this table: the page answers
      // `supports("clear")` from the host's backend proof, and the host re-checks
      // that proof before it acts. Listing it here only decides whether a run the
      // page already allowed may cross.
      { action: "clear", kind: "write", path: "clear", owner: "controller" },
    ],
  },
  {
    domain: "compact",
    actions: [
      { action: "select-topic", kind: "read", path: "compact.select-topic", owner: "controller" },
    ],
  },
  {
    domain: "maintenance",
    actions: [
      { action: "doctor", kind: "read", path: "doctor", owner: "maintenance" },
      { action: "reflect", kind: "write", path: "reflect", owner: "maintenance" },
      // `/memory init` is the one memory word that is an engine slash command:
      // it initializes the agent's memory, so its gate is `write`, and the
      // dispatcher asks the engine for `init` rather than for the tree's word.
      { action: "init", kind: "write", path: "memory init", owner: "maintenance" },
      { action: "recompile", kind: "write", path: "recompile", owner: "maintenance" },
      // The two record paths are the host's own: the list projects a device
      // frame the engine pushes, and the hidden-record entry opens a page this
      // shell already draws rather than reading a record itself.
      { action: "bg", kind: "read", path: "maintenance bg", owner: "maintenance" },
      {
        action: "sessions",
        kind: "open-page",
        path: "maintenance sessions",
        page: "settings",
        owner: "maintenance",
      },
      // The workflow view is a read of the engine's retained runs: it prints the
      // list the conversation footer already mounts, and the engine's workflow
      // family offers no word that would act on a run. Its gate is `read` for
      // that reason, in this shell and in the desktop one.
      { action: "workflows", kind: "read", path: "maintenance workflows", owner: "maintenance" },
      // The local diagnostics export. It is its own owner because it writes a
      // file under this extension's storage and reveals that folder through the
      // editor's own command; the maintenance dispatcher runs engine slash
      // commands and host records, and the export belongs to neither. The gate is
      // `write`, the strongest effect it has, which is also how the desktop shell
      // declares the same path.
      { action: "feedback", kind: "write", path: "maintenance feedback", owner: "feedback" },
    ],
  },
  {
    // The display preferences behind `/config system-reminders` and
    // `/config render-math`. Both are writes because they change what the editor
    // stores; the reading form is the same word's default, not a second row. The
    // owner is this shell's own state, not an engine connection, which is why the
    // rows name a domain of its own.
    domain: "config",
    actions: [
      {
        action: "system-reminders",
        kind: "write",
        path: "config system-reminders",
        owner: "config",
      },
      { action: "render-math", kind: "write", path: "config render-math", owner: "config" },
    ],
  },
  {
    // The MCP and hooks configuration words. The page's own settings verbs back
    // them -- a whole-list save for MCP, a whole-layer save for hooks -- so the
    // gate is `write`, the strongest effect either word has; a listing still passes
    // a write gate, which is the safe direction for a gate to be wrong in.
    domain: "settings",
    actions: [
      { action: "mcp", kind: "write", path: "config mcp", owner: "settings" },
      { action: "hooks", kind: "write", path: "config hooks", owner: "settings" },
    ],
  },
  {
    // The four lexical recall words the engine backs, plus the vector index's own
    // family. The vector words ride the same owner because the panel has one
    // recall slot and the dispatcher delegates a path to the half that carries
    // it. The tree declares each word under the recall hub and mirrors it under
    // the memory hub, and both spellings are rows here: a page may type either,
    // and a row the table omits would be refused before any dispatcher saw it.
    domain: "recall",
    actions: [
      { action: "status", kind: "read", path: "recall status", owner: "recall" },
      { action: "on", kind: "write", path: "recall on", owner: "recall" },
      { action: "off", kind: "write", path: "recall off", owner: "recall" },
      { action: "build", kind: "write", path: "recall build", owner: "recall" },
      { action: "config", kind: "read", path: "recall config", owner: "recall" },
      { action: "now", kind: "read", path: "recall now", owner: "recall" },
      { action: "memory-status", kind: "read", path: "memory recall status", owner: "recall" },
      { action: "memory-on", kind: "write", path: "memory recall on", owner: "recall" },
      { action: "memory-off", kind: "write", path: "memory recall off", owner: "recall" },
      { action: "memory-build", kind: "write", path: "memory recall build", owner: "recall" },
      { action: "memory-config", kind: "read", path: "memory recall config", owner: "recall" },
      { action: "memory-now", kind: "read", path: "memory recall now", owner: "recall" },
      // The vector index's status is a read; everything else it offers can
      // change stored state (the switch, a build, a config value, a connection
      // patch, a selection, a pin, a device measurement), so the gate is
      // `write`, which is the strongest effect any of them has.
      {
        action: "embedding-status",
        kind: "read",
        path: "recall embedding status",
        owner: "recall",
      },
      { action: "embedding-on", kind: "write", path: "recall embedding on", owner: "recall" },
      { action: "embedding-off", kind: "write", path: "recall embedding off", owner: "recall" },
      {
        action: "embedding-build",
        kind: "write",
        path: "recall embedding build",
        owner: "recall",
      },
      {
        action: "embedding-connect",
        kind: "write",
        path: "recall embedding connect",
        owner: "recall",
      },
      {
        action: "embedding-model",
        kind: "write",
        path: "recall embedding model",
        owner: "recall",
      },
      {
        action: "embedding-reset",
        kind: "write",
        path: "recall embedding reset",
        owner: "recall",
      },
      {
        action: "embedding-config",
        kind: "write",
        path: "recall embedding config",
        owner: "recall",
      },
      {
        action: "embedding-device",
        kind: "write",
        path: "recall embedding device",
        owner: "recall",
      },
      {
        action: "memory-embedding-status",
        kind: "read",
        path: "memory recall embedding status",
        owner: "recall",
      },
      {
        action: "memory-embedding-on",
        kind: "write",
        path: "memory recall embedding on",
        owner: "recall",
      },
      {
        action: "memory-embedding-off",
        kind: "write",
        path: "memory recall embedding off",
        owner: "recall",
      },
      {
        action: "memory-embedding-build",
        kind: "write",
        path: "memory recall embedding build",
        owner: "recall",
      },
      {
        action: "memory-embedding-connect",
        kind: "write",
        path: "memory recall embedding connect",
        owner: "recall",
      },
      {
        action: "memory-embedding-model",
        kind: "write",
        path: "memory recall embedding model",
        owner: "recall",
      },
      {
        action: "memory-embedding-reset",
        kind: "write",
        path: "memory recall embedding reset",
        owner: "recall",
      },
      {
        action: "memory-embedding-config",
        kind: "write",
        path: "memory recall embedding config",
        owner: "recall",
      },
      {
        action: "memory-embedding-device",
        kind: "write",
        path: "memory recall embedding device",
        owner: "recall",
      },
    ],
  },
  {
    // The dream words the panel runs. The page verbs are the ones already wired
    // over the dream route; `status`, `notes` and the two queue mutations read
    // the same route, and the hub is a usage answer.
    domain: "dream",
    actions: [
      { action: "status", kind: "read", path: "dream status", owner: "dream" },
      { action: "run", kind: "write", path: "dream run", owner: "dream" },
      { action: "on", kind: "write", path: "dream on", owner: "dream" },
      { action: "off", kind: "write", path: "dream off", owner: "dream" },
      { action: "note", kind: "write", path: "dream note", owner: "dream" },
      { action: "note-remove", kind: "write", path: "dream note remove", owner: "dream" },
      { action: "notes", kind: "read", path: "dream notes", owner: "dream" },
      // The record read and the one-knob write, over the settings capabilities
      // rather than the page route: `kind` is the stricter of the two because the
      // bare spelling only reads.
      { action: "config", kind: "write", path: "dream config", owner: "dream-config" },
    ],
  },
  {
    // The schedule words. `logs` reads the history of one run, the four writes
    // change one task, and the hub is a usage answer.
    domain: "schedule",
    actions: [
      { action: "hub", kind: "read", path: "schedule", owner: "schedule" },
      { action: "list", kind: "read", path: "schedule list", owner: "schedule" },
      { action: "show", kind: "read", path: "schedule show", owner: "schedule" },
      { action: "add", kind: "write", path: "schedule add", owner: "schedule" },
      { action: "run", kind: "write", path: "schedule run", owner: "schedule" },
      { action: "pause", kind: "write", path: "schedule pause", owner: "schedule" },
      { action: "resume", kind: "write", path: "schedule resume", owner: "schedule" },
      { action: "delete", kind: "write", path: "schedule delete", owner: "schedule" },
      { action: "logs", kind: "read", path: "schedule logs", owner: "schedule" },
      // The Windows login item is a fact about this machine, not about the
      // engine connection the rest of the family needs, so it has its own owner.
      // `on` and `off` register or remove a scheduled task, which is the stronger
      // effect of the two branches; the gate names that, not every branch.
      { action: "autostart", kind: "write", path: "schedule autostart", owner: "autostart" },
    ],
  },
  {
    // The topic words this build runs. `show` is declared as a write because its
    // `--out` form writes a file; the gate is the strongest effect an action can
    // have, not a description of every branch. `mark` and the hub -- the bare
    // title form -- are writes for the same reason. `list` and `search` read.
    domain: "topic",
    actions: [
      { action: "show", kind: "write", path: "topic show", owner: "topic" },
      { action: "mark", kind: "write", path: "topic mark", owner: "topic" },
      { action: "list", kind: "read", path: "topic list", owner: "topic" },
      { action: "search", kind: "read", path: "topic search", owner: "topic" },
      { action: "hub", kind: "write", path: "topic", owner: "topic" },
    ],
  },
  {
    // The message-search word. Its gate is `read`: a search asks the index a
    // question and writes nothing, in either shell. The dispatcher sends the pair
    // the host verified for this panel and refuses a request that would widen
    // beyond it, so the row carries no widening of its own.
    domain: "search",
    actions: [{ action: "run", kind: "read", path: "search", owner: "search" }],
  },
  {
    // The memory store's two words, each a verb window of its own: `memfs` can
    // enable, disable, validate or replace the store, and `remote` can store,
    // clear, read or push a remote. The gate is the strongest effect either word
    // can have -- a replaced store, a push -- so a read through the same path
    // passes it, which is the safe direction.
    domain: "memory",
    actions: [
      { action: "memfs", kind: "write", path: "memory memfs", owner: "memory" },
      { action: "remote", kind: "write", path: "memory remote", owner: "memory" },
      // The sleep-time reflection record: the bare word reads it and a keyed word
      // writes one value, so the gate is `write`. Its owner is its own row rather
      // than the store's, because it drives two command-layer capabilities rather
      // than the memory page's lifecycle.
      { action: "config", kind: "write", path: "memory config", owner: "memory-config" },
    ],
  },
] as const satisfies readonly PanelCommandDomain[]);

/**
 * The same table as the shared typed catalogue.
 *
 * Built once at module load so a declaration mistake is a loud failure in the
 * build's own test run rather than a silent "that command does nothing".
 */
export const PANEL_COMMAND_CATALOG: DomainActionCatalog = createDomainActionCatalog(
  ...PANEL_COMMAND_ACTION_DECLARATIONS.map((domain) => ({
    domain: domain.domain,
    actions: domain.actions.map(({ owner: _owner, ...entry }) => entry),
  })),
);

/**
 * The paths this transport may carry, in table order.
 *
 * Derived rather than written twice: the whitelist and the table cannot disagree
 * about which paths a click can reach.
 */
export const PANEL_COMMAND_ACTIONS: readonly string[] = Object.freeze(
  PANEL_COMMAND_CATALOG.actions.map((action) => action.path),
);

/** The owner of every declared path, built once because a run asks once. */
const OWNERS_BY_PATH: ReadonlyMap<string, PanelCommandOwner> = new Map(
  PANEL_COMMAND_ACTION_DECLARATIONS.flatMap((domain) =>
    domain.actions.map((action): [string, PanelCommandOwner] => [action.path, action.owner]),
  ),
);

/**
 * @param path a canonical path
 * @returns the host channel that answers it, or `undefined` when no row declares it
 */
export function panelCommandOwnerOf(path: string): PanelCommandOwner | undefined {
  return OWNERS_BY_PATH.get(path);
}

/**
 * @param path a canonical path
 * @returns the gate the action passes, or `undefined` when no row declares it
 */
export function panelCommandKindOf(path: string): DomainActionKind | undefined {
  return PANEL_COMMAND_CATALOG.get(path)?.kind;
}
