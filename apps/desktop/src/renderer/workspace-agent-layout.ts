/**
 * The workspace layout, keyed by engine home and agent.
 *
 * Why the document keeps one layout and a bag of the others
 *   The layout store persists exactly one `LayoutDoc` per shell, and that is the
 *   shape every other reader of the file needs: the main process validates it,
 *   the frame paints it, and an older build that knows nothing about this module
 *   still reads a complete workspace. So the active agent's layout stays in the
 *   document's root, and the other agents' layouts travel beside it in one
 *   `extras` entry. A build that ignores that entry sees the workspace it would
 *   have written, and a build that reads it can give every agent its own.
 *
 * Why the key is home and agent, not agent alone
 *   Two engine homes each allocate their own agent ids, so the same id can name
 *   two different agents. A layout keyed only by id would be handed to whichever
 *   home happened to open it -- the exact leak the draft store's home dimension
 *   exists to prevent. The home token is the opaque one the main process derives
 *   from the engine's committed directory; this module never sees a path, and
 *   storing an unknown token is harmless because it simply never matches the
 *   home a later run activates.
 *
 * Why the layout is not the preference file
 *   Rail cards, their sides, their collapsed state and the rail widths already
 *   live in the document's `extras` bag (`workspace.rails`), so keeping those
 *   per agent is a property of splitting `extras`, not a second store. Rail
 *   visibility is a preference instead, and the preference channel is keyed by
 *   the same agent in its own module.
 *
 * Why reading is strict about the version
 *   The same rule the rail layout applies: a value this build did not write is
 *   reported read-only rather than replaced, because rewriting it would delete
 *   whatever the other build stored. A version-1 value with a field this build
 *   does not know keeps that field in `extras`, so a newer build's data survives
 *   a round trip through this one.
 *
 * Why a fence carries both ids and a generation
 *   A write produced by the frame for agent A can arrive after the window has
 *   switched to B. Writing it into B's root is the pollution this module exists
 *   to stop, and dropping it silently is safe: A's layout is already in the
 *   bundle from the switch, and the next change A makes starts from there. The
 *   agent and home pair says *what* the write is about; the generation says
 *   *when* it was produced. A write must match both.
 */

import type { LayoutDoc, LayoutNode, LayoutTab } from "@haruyuki/protocol";

/** The `extras` key this module owns; nothing else may read or write it. */
export const WORKSPACE_AGENT_LAYOUT_EXTRAS_KEY = "workspace.agentLayouts";

/** The only bundle version this build writes. */
export const WORKSPACE_AGENT_LAYOUT_VERSION = 1 as const;

/** One conversation an agent's window-following tab last showed. */
export interface WorkspaceConversationPair {
  readonly agentId: string;
  readonly conversationId: string;
}

/** One agent's layout, as it is stored beside the active one. */
export interface WorkspaceAgentLayoutEntry {
  /** The agent's layout tree. */
  readonly root: LayoutNode;
  /** The panel that was active in the agent's workspace. */
  readonly activePanelId?: string;
  /** The agent's extras bag: rail cards, widths and anything else per agent. */
  readonly extras: Record<string, unknown>;
  /**
   * The conversation the agent's derived conversation tabs last showed.
   *
   * A tab that follows the window has its pair stripped before it is saved, so
   * restoring it needs the pair the window held while that agent was active. It
   * is stored here rather than inferred from the environment current at restore
   * time, because by then the window may be bound to another agent.
   */
  readonly lastConversation?: WorkspaceConversationPair;
}

/** A layout document's agent bag: which home/agent is in the root, and the rest. */
export interface WorkspaceAgentLayoutBundle {
  readonly version: typeof WORKSPACE_AGENT_LAYOUT_VERSION;
  /** The home and agent whose layout the document's root holds. */
  readonly active: { readonly home: string; readonly agentId: string } | null;
  /** `layouts[home][agentId]`; the home token is the main process's opaque one. */
  readonly layouts: Record<string, Record<string, WorkspaceAgentLayoutEntry>>;
  /** Fields a newer build wrote beside the ones this one knows. */
  readonly extras: Record<string, unknown>;
}

/** Why a stored bundle could not be read as this build's value. */
export type WorkspaceAgentLayoutReadReason = "unversioned" | "unsupported" | "invalid";

/** The result of reading `extras[WORKSPACE_AGENT_LAYOUT_EXTRAS_KEY]`. */
export type WorkspaceAgentLayoutRead =
  | { readonly status: "ok"; readonly bundle: WorkspaceAgentLayoutBundle }
  | { readonly status: "absent" }
  | {
      readonly status: "read-only";
      readonly reason: WorkspaceAgentLayoutReadReason;
      readonly version?: number;
    };

/** The result of writing the bundle back into an `extras` bag. */
export type WorkspaceAgentLayoutWrite =
  | { readonly status: "written"; readonly extras: Record<string, unknown> }
  | { readonly status: "refused"; readonly reason: WorkspaceAgentLayoutReadReason };

/** The fields the bundle reader owns; everything else beside them is an extra. */
const BUNDLE_FIELDS: ReadonlySet<string> = new Set(["version", "active", "layouts"]);

/** @param value any decoded JSON value @returns whether it is a non-array record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value a candidate id @returns its trimmed form, or null when it names nothing */
function readId(value: unknown): string | null {
  if (typeof value !== "string") return null;

  const trimmed = value.trim();

  return trimmed === "" ? null : trimmed;
}

/** @returns a bundle with no layouts, used before the first agent is keyed */
export function emptyWorkspaceAgentLayoutBundle(): WorkspaceAgentLayoutBundle {
  return { version: WORKSPACE_AGENT_LAYOUT_VERSION, active: null, layouts: {}, extras: {} };
}

/** @param root a layout tree @returns whether it has the one shape the dock can paint */
function isLayoutRoot(root: unknown): root is LayoutNode {
  return isRecord(root) && (root["type"] === "panel" || root["type"] === "split");
}

/** @param value a stored pair @returns the pair, or null when it is not one */
function readPair(value: unknown): WorkspaceConversationPair | null {
  if (!isRecord(value)) return null;

  const agentId = readId(value["agentId"]);
  const conversationId = readId(value["conversationId"]);

  return agentId === null || conversationId === null ? null : { agentId, conversationId };
}

/** @param value a stored entry @returns the entry, or null when this build cannot use it */
function readEntry(value: unknown): WorkspaceAgentLayoutEntry | null {
  if (!isRecord(value) || !isLayoutRoot(value["root"])) return null;

  const activePanelId = readId(value["activePanelId"]);
  const extras = isRecord(value["extras"]) ? value["extras"] : {};
  const lastConversation = readPair(value["lastConversation"]);

  return {
    root: value["root"],
    ...(activePanelId === null ? {} : { activePanelId }),
    extras,
    ...(lastConversation === null ? {} : { lastConversation }),
  };
}

/**
 * Read every agent layout from a document's `extras` bag.
 *
 * An absent key is "this document has no per-agent split yet", which the caller
 * treats as a legacy document to adopt. A malformed or newer value is read-only:
 * the caller may still render the root, but must not replace the bytes.
 *
 * @param extras the document's extras bag, or undefined
 * @returns the read result
 */
export function readWorkspaceAgentLayouts(
  extras: Record<string, unknown> | undefined,
): WorkspaceAgentLayoutRead {
  if (extras === undefined) return { status: "absent" };
  if (!isRecord(extras)) return { status: "read-only", reason: "invalid" };
  if (!(WORKSPACE_AGENT_LAYOUT_EXTRAS_KEY in extras)) return { status: "absent" };

  const value = extras[WORKSPACE_AGENT_LAYOUT_EXTRAS_KEY];
  if (value === undefined) return { status: "absent" };
  if (!isRecord(value)) return { status: "read-only", reason: "invalid" };

  const version = value["version"];

  if (version === undefined) return { status: "read-only", reason: "unversioned" };
  if (typeof version !== "number" || !Number.isInteger(version)) {
    return { status: "read-only", reason: "invalid" };
  }
  if (version > WORKSPACE_AGENT_LAYOUT_VERSION) {
    return { status: "read-only", reason: "unsupported", version };
  }
  if (version !== WORKSPACE_AGENT_LAYOUT_VERSION) {
    return { status: "read-only", reason: "invalid" };
  }

  const activeValue = value["active"];
  let active: WorkspaceAgentLayoutBundle["active"] = null;

  if (activeValue !== null && activeValue !== undefined) {
    if (!isRecord(activeValue)) return { status: "read-only", reason: "invalid" };

    const home = readId(activeValue["home"]);
    const agentId = readId(activeValue["agentId"]);

    if (home === null || agentId === null) return { status: "read-only", reason: "invalid" };

    active = { home, agentId };
  }

  const layoutsValue = value["layouts"];

  if (!isRecord(layoutsValue)) return { status: "read-only", reason: "invalid" };

  const layouts: Record<string, Record<string, WorkspaceAgentLayoutEntry>> = {};

  for (const [home, byAgent] of Object.entries(layoutsValue)) {
    if (!isRecord(byAgent)) return { status: "read-only", reason: "invalid" };

    const agents: Record<string, WorkspaceAgentLayoutEntry> = {};

    for (const [agentId, rawEntry] of Object.entries(byAgent)) {
      const entry = readEntry(rawEntry);

      if (entry === null) return { status: "read-only", reason: "invalid" };

      agents[agentId] = entry;
    }

    layouts[home] = agents;
  }

  return {
    status: "ok",
    bundle: {
      version: WORKSPACE_AGENT_LAYOUT_VERSION,
      active,
      layouts,
      extras: sanitizeBundleExtras(unknownFields(value, BUNDLE_FIELDS)),
    },
  };
}

/**
 * Return whether `value` is an object containing only nested `extras` keys or
 * empty objects (e.g. a corrupted `extras.extras...` chain).
 */
function isEmptyExtrasChain(value: unknown): boolean {
  let current: unknown = value;
  const seen = new Set<object>();

  while (isRecord(current)) {
    if (seen.has(current)) return true;
    seen.add(current);

    const keys = Object.keys(current);
    if (keys.length === 0) return true;
    if (keys.length === 1 && keys[0] === "extras") {
      current = current["extras"];
      continue;
    }

    return false;
  }

  return false;
}

/**
 * Strip any recursive empty `extras` key inside `bundle.extras` so a corrupted
 * nested `extras` chain heals automatically and never re-nests.
 */
function sanitizeBundleExtras(raw: Record<string, unknown>): Record<string, unknown> {
  if (!("extras" in raw)) return raw;
  if (!isEmptyExtrasChain(raw["extras"])) return raw;

  const { extras: _dropped, ...rest } = raw;

  return rest;
}

/** @param record a decoded record @param known the fields the reader owns @returns everything else */
function unknownFields(
  record: Record<string, unknown>,
  known: ReadonlySet<string>,
): Record<string, unknown> {
  const extras: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(record)) {
    if (!known.has(key)) extras[key] = value;
  }

  return extras;
}

/** @param entry one entry @returns its stored shape, without fields this build does not own */
function serializeEntry(entry: WorkspaceAgentLayoutEntry): Record<string, unknown> {
  return {
    root: entry.root,
    ...(entry.activePanelId === undefined ? {} : { activePanelId: entry.activePanelId }),
    extras: entry.extras,
    ...(entry.lastConversation === undefined ? {} : { lastConversation: entry.lastConversation }),
  };
}

/** @param bundle a bundle @returns the stored shape under the extras key */
function serializeBundle(bundle: WorkspaceAgentLayoutBundle): Record<string, unknown> {
  const layouts: Record<string, Record<string, unknown>> = {};

  for (const [home, byAgent] of Object.entries(bundle.layouts)) {
    const agents: Record<string, unknown> = {};

    for (const [agentId, entry] of Object.entries(byAgent)) {
      agents[agentId] = serializeEntry(entry);
    }

    layouts[home] = agents;
  }

  return {
    ...sanitizeBundleExtras(bundle.extras),
    version: WORKSPACE_AGENT_LAYOUT_VERSION,
    active: bundle.active,
    layouts,
  };
}

/**
 * Write the bundle back into a document's `extras` bag.
 *
 * Every other key in the bag is kept. A value this build did not write is
 * refused rather than replaced, the same rule the rail layout follows.
 *
 * @param extras the document's extras bag, or undefined
 * @param bundle the bundle to store
 * @returns the written bag, or the refusal
 */
export function writeWorkspaceAgentLayouts(
  extras: Record<string, unknown> | undefined,
  bundle: WorkspaceAgentLayoutBundle,
): WorkspaceAgentLayoutWrite {
  const read = readWorkspaceAgentLayouts(extras);

  if (read.status === "read-only") return { status: "refused", reason: read.reason };

  const bag = extras !== undefined && isRecord(extras) ? extras : {};

  return {
    status: "written",
    extras: { ...bag, [WORKSPACE_AGENT_LAYOUT_EXTRAS_KEY]: serializeBundle(bundle) },
  };
}

/**
 * The entry a document describes, with this document's own bundle taken out.
 *
 * @param doc the document whose root and extras are the entry
 * @param lastConversation the pair a window-following tab should be restored to
 * @returns the entry to store under the active home and agent
 */
export function workspaceAgentLayoutEntry(
  doc: LayoutDoc,
  lastConversation?: WorkspaceConversationPair,
): WorkspaceAgentLayoutEntry {
  const extras: Record<string, unknown> = { ...(doc.extras ?? {}) };

  delete extras[WORKSPACE_AGENT_LAYOUT_EXTRAS_KEY];

  return {
    root: doc.root,
    ...(doc.activePanelId === undefined ? {} : { activePanelId: doc.activePanelId }),
    extras,
    ...(lastConversation === undefined ? {} : { lastConversation }),
  };
}

/**
 * Fill one agent's derived conversation tabs with a pair.
 *
 * Only a tab that names no conversation is touched: an explicit pair belongs to
 * whoever opened the tab and is never overwritten. The marker keeps the tab
 * distinguishable from a pinned one, so the save path still strips the pair.
 *
 * @param node the layout tree to fill
 * @param pair the conversation the agent's window was bound to
 * @returns the filled tree, or the same node when nothing was missing
 */
function fillAgentConversationTabs(node: LayoutNode, pair: WorkspaceConversationPair): LayoutNode {
  const fillTab = (tab: LayoutTab): LayoutTab => {
    if (tab.pageId !== "conversation") return tab;

    const existing = tab.props?.["conversationId"];

    if (typeof existing === "string" && existing !== "") return tab;

    return {
      ...tab,
      props: {
        ...(tab.props ?? {}),
        conversationId: pair.conversationId,
        agentId: pair.agentId,
        followsWindow: true,
      },
    };
  };

  if (node.type === "panel") {
    const tabs = node.tabs.map(fillTab);

    return tabs.some((tab, index) => tab !== node.tabs[index]) ? { ...node, tabs } : node;
  }

  const children = node.children.map((child) => fillAgentConversationTabs(child, pair));

  return children.some((child, index) => child !== node.children[index])
    ? { ...node, children }
    : node;
}

/**
 * The document one agent's workspace is painted from.
 *
 * A home/agent with no entry gets the shell's default document, which is the
 * empty main panel: a new agent has no layout, and showing another agent's
 * layout because this one has none would be the pollution the split prevents.
 *
 * @param bundle the bundle the document should carry
 * @param home the canonical home token
 * @param agentId the agent to draw
 * @param defaultDoc the document a fresh workspace starts from
 * @param pair the conversation this agent's derived tabs should show, when known
 * @returns the agent's document
 */
export function workspaceAgentLayoutDocument(
  bundle: WorkspaceAgentLayoutBundle,
  home: string,
  agentId: string,
  defaultDoc: LayoutDoc,
  pair?: WorkspaceConversationPair,
): LayoutDoc {
  const entry = bundle.layouts[home]?.[agentId];
  const conversation = pair ?? entry?.lastConversation;

  return {
    version: defaultDoc.version,
    root:
      entry === undefined || conversation === undefined
        ? (entry?.root ?? defaultDoc.root)
        : fillAgentConversationTabs(entry.root, conversation),
    ...(entry?.activePanelId === undefined
      ? defaultDoc.activePanelId === undefined
        ? {}
        : { activePanelId: defaultDoc.activePanelId }
      : { activePanelId: entry.activePanelId }),
    extras: {
      ...(entry?.extras ?? {}),
      [WORKSPACE_AGENT_LAYOUT_EXTRAS_KEY]: bundle,
    },
  };
}

/** One write's provenance: what it is about, and when it was produced. */
export interface WorkspaceAgentLayoutFence {
  /** The canonical home the frame was rendered under, or null before one is active. */
  readonly home: string | null;
  /** The agent the frame was rendered for, or null before one is chosen. */
  readonly agentId: string | null;
  /** The activation counter the write was produced under. */
  readonly generation: number;
}

/**
 * The one-shot props a live document may carry but a stored entry never does.
 *
 * A page can be asked for a view through its params -- the context page asks the
 * conversation page for its compaction panel that way -- and the request is spent
 * by the page that answers it. It therefore belongs to the document the frame
 * paints, not to the document that is saved: the controller keeps every stored
 * entry sanitized (see `sanitize`) and re-attaches the request to the live view
 * only. The host names the props, because the layout layer does not interpret
 * them.
 */
export interface WorkspaceAgentLiveTabProps {
  /** Copy the one-shot props `source` carries onto the document being shown. */
  readonly carry: (shown: LayoutDoc, source: LayoutDoc) => LayoutDoc;
  /** Remove the one-shot props still on the document being shown. */
  readonly clear: (shown: LayoutDoc) => LayoutDoc;
}

/** What a controller needs from the shell it lives in. */
export interface WorkspaceAgentLayoutControllerOptions {
  /** The document the shell starts with. */
  readonly initialDoc: LayoutDoc;
  /** The revision that document came with. */
  readonly initialRevision: number;
  /** The document a fresh agent's workspace starts from. */
  readonly defaultDoc: LayoutDoc;
  /** The canonical home the main process has activated, or null before one. */
  readonly home: () => string | null;
  /** The conversation the window is bound to, when it names one. */
  readonly conversation: () => WorkspaceConversationPair | null;
  /** Strip the window's derived tab props before storing one agent's entry. */
  readonly sanitize?: (doc: LayoutDoc) => LayoutDoc;
  /** Keep the one-shot props in the live view while stored entries stay clean. */
  readonly liveTabProps?: WorkspaceAgentLiveTabProps;
  /** Publish one document as the shell's current view. */
  readonly onChange: (doc: LayoutDoc, revision: number) => void;
  /** Persist one document; used by an activation or a migration that must land. */
  readonly onSaveRequest?: (doc: LayoutDoc) => void;
}

/** The seam the stores and the window drive. */
export interface WorkspaceAgentLayoutController {
  /** The current view and its revision. */
  view(): { readonly doc: LayoutDoc; readonly revision: number };
  /** The fence a write produced by this render must carry. */
  fence(): WorkspaceAgentLayoutFence;
  /** The agent whose layout the root holds, or null before one is keyed. */
  activeAgentId(): string | null;
  /** The home the bundle was keyed under, or null before one is active. */
  activeHome(): string | null;
  /** Point the workspace at one agent; returns the new view, or null when nothing moved. */
  activate(agentId: string | null): LayoutDoc | null;
  /**
   * Point the workspace at one agent because the reader chose it.
   *
   * An explicit choice outranks a runtime pair that arrives later for another
   * agent: a ready-status push repeating the conversation the run started with
   * must not drag the reader back after they switched.
   */
  select(agentId: string | null): LayoutDoc | null;
  /** Adopt an activated engine home; returns the new view, or null when nothing moved. */
  setHome(home: string | null): LayoutDoc | null;
  /**
   * Rebuild the active workspace from the conversation it is bound to now.
   *
   * A ready status can name a new pair for an agent whose layout is already
   * active; the key did not move, so no activation runs, but the live view still
   * has to stop showing the pair it held before.
   */
  refresh(): LayoutDoc | null;
  /**
   * Drop the live view's one-shot props.
   *
   * The page that answered the request has spent it. A restored document, a
   * remount or a later frame write must not replay a request nobody made, and
   * the stored entries never carried it in the first place.
   */
  clearLiveTabProps(): LayoutDoc | null;
  /** Merge one in-process write (a settings open) into the active agent's layout. */
  publish(doc: LayoutDoc, revision: number): void;
  /** Adopt an authoritatively loaded document (the initial read, or a push). */
  receive(doc: LayoutDoc, revision: number): void;
  /** Store one frame write, when its fence still describes the active workspace. */
  commit(doc: LayoutDoc, fence: WorkspaceAgentLayoutFence): LayoutDoc | null;
}

/**
 * Build one controller.
 *
 * The controller owns three facts the rest of the shell should not repeat: which
 * home and agent the root holds, the activation generation, and the last agent
 * the reader pointed at. It never talks to the bridge; every effect is reported
 * through the two callbacks.
 *
 * @param options the shell's defaults, reads and sinks
 * @returns the controller
 */
export function createWorkspaceAgentLayoutController(
  options: WorkspaceAgentLayoutControllerOptions,
): WorkspaceAgentLayoutController {
  const { defaultDoc, home, conversation, onChange, onSaveRequest, liveTabProps } = options;
  const sanitize = options.sanitize ?? ((doc: LayoutDoc): LayoutDoc => doc);

  /** The live view of a document, with the one-shot props the frame just wrote. */
  const carryLive = (shown: LayoutDoc, source: LayoutDoc): LayoutDoc =>
    liveTabProps === undefined ? shown : liveTabProps.carry(shown, source);

  let revision = options.initialRevision;
  let active: { readonly home: string; readonly agentId: string } | null = null;
  let lastAgentId: string | null = null;
  let generation = 0;
  let doc = options.initialDoc;
  /**
   * The agent the reader picked, while that choice still outranks an automatic
   * one. A runtime pair for another agent does not move the workspace while this
   * is set; a home change clears it because the choice was about the old home.
   */
  let explicitAgentId: string | null = null;

  /**
   * The entry a document describes, with its derived tab props removed.
   *
   * The pair is stored only when the window is actually bound to this agent; a
   * write that arrives while the window shows another agent (a save echo of the
   * activation that just happened, a late frame event) says nothing about which
   * conversation this agent last showed. The entry already on record is the only
   * answer to that question, so it is carried forward instead of being erased by
   * a document that cannot speak about it.
   *
   * @param source the document to store
   * @param previous the entry this key already had, when it had one
   * @returns the entry to store
   */
  const entryOf = (
    source: LayoutDoc,
    previous?: WorkspaceAgentLayoutEntry,
  ): WorkspaceAgentLayoutEntry => {
    const pair = conversation();
    const clean = sanitize(source);
    const last =
      pair !== null && pair.agentId === active?.agentId ? pair : previous?.lastConversation;

    return workspaceAgentLayoutEntry(clean, last);
  };

  /** The bundle a document currently carries, or null when it is read-only. */
  const bundleOf = (source: LayoutDoc): WorkspaceAgentLayoutBundle | null => {
    const read = readWorkspaceAgentLayouts(source.extras);

    if (read.status === "ok") return read.bundle;
    if (read.status === "read-only") return null;

    return emptyWorkspaceAgentLayoutBundle();
  };

  /** Rebuild the view from a bundle and the agent it names. */
  const viewOf = (
    bundle: WorkspaceAgentLayoutBundle,
    key: { readonly home: string; readonly agentId: string },
  ): LayoutDoc => {
    const stored = bundle.layouts[key.home]?.[key.agentId];
    const live = conversation();
    const pair = live !== null && live.agentId === key.agentId ? live : stored?.lastConversation;

    return workspaceAgentLayoutDocument(bundle, key.home, key.agentId, defaultDoc, pair);
  };

  /** Store one document under a key, returning a bundle that keeps every other bucket. */
  const store = (
    bundle: WorkspaceAgentLayoutBundle,
    key: { readonly home: string; readonly agentId: string },
    source: LayoutDoc,
  ): WorkspaceAgentLayoutBundle => {
    const previous = bundle.layouts[key.home]?.[key.agentId];

    return {
      ...bundle,
      layouts: {
        ...bundle.layouts,
        [key.home]: {
          ...(bundle.layouts[key.home] ?? {}),
          [key.agentId]: entryOf(source, previous),
        },
      },
      active: key,
    };
  };

  /** Publish one built document and remember it as the view. */
  const show = (next: LayoutDoc, revisionToShow = revision): LayoutDoc => {
    doc = next;
    revision = revisionToShow;
    onChange(doc, revision);

    return doc;
  };

  /**
   * Point the workspace at one agent under a known home.
   *
   * @param key the home and agent to show
   * @returns the new view, or null when nothing moved
   */
  const activateKey = (key: {
    readonly home: string;
    readonly agentId: string;
  }): LayoutDoc | null => {
    const read = readWorkspaceAgentLayouts(doc.extras);

    if (read.status === "read-only") return null;

    let bundle = read.status === "ok" ? read.bundle : emptyWorkspaceAgentLayoutBundle();
    const alreadyThere =
      active !== null && active.home === key.home && active.agentId === key.agentId;

    if (alreadyThere && read.status === "ok") return null;

    if (active !== null) {
      // The document's root belongs to the previous key. Store it before the
      // root is replaced, so a switch never costs the layout it moved away from.
      bundle = store(bundle, active, doc);
    } else if (bundle.layouts[key.home]?.[key.agentId] === undefined) {
      // A document written before this split has no owner. It is given to the
      // first home and agent that is activated, which is the migration: nothing
      // the reader arranged is thrown away to make room for the new key. The
      // entry is only written when the key has none of its own, so a document
      // that already carries this pair's layout is restored rather than replaced
      // by whatever root happened to be showing while none was active.
      bundle = store(bundle, key, doc);
    }

    bundle = {
      ...bundle,
      active: key,
      layouts: bundle.layouts,
    };

    active = key;
    lastAgentId = key.agentId;
    generation += 1;

    return show(viewOf(bundle, key));
  };

  /**
   * Adopt a document that arrived from the layout store.
   *
   * A document carrying a bundle says which key its root belongs to, and that is
   * authoritative for a load or a push. A document without one is either a
   * legacy file or a build that ignored this module: while a key is active it is
   * re-keyed under that key rather than replacing the view with a document whose
   * root belongs to nobody.
   *
   * @param next the document to adopt
   * @param nextRevision its revision
   */
  const adopt = (next: LayoutDoc, nextRevision: number): void => {
    if (nextRevision < revision) return;

    revision = nextRevision;

    const read = readWorkspaceAgentLayouts(next.extras);

    if (read.status === "read-only") {
      active = null;
      show(next, nextRevision);

      return;
    }

    if (read.status === "absent") {
      if (active !== null) {
        const bundle = store(emptyWorkspaceAgentLayoutBundle(), active, next);

        show(viewOf(bundle, active), nextRevision);

        return;
      }

      show(next, nextRevision);

      return;
    }

    const marker = read.bundle.active;

    if (marker === null) {
      active = null;
      show(next, nextRevision);

      return;
    }

    if (active !== null && active.home === marker.home && active.agentId === marker.agentId) {
      // The same key the root already belongs to: the document is the source of
      // truth for its layout (a settings open, or the save echo of one), so its
      // root is stored instead of being replaced by the bundle's older copy.
      const bundle = store(read.bundle, active, next);

      show(viewOf(bundle, active), nextRevision);

      return;
    }

    active = marker;
    lastAgentId = marker.agentId;
    explicitAgentId = marker.agentId;
    show(viewOf(read.bundle, marker), nextRevision);

    // The stored bundle names the home that was active when it was written. A
    // run that has already activated a different home must not paint the old
    // home's workspace: the stored layout is put away under its own home and the
    // active home's bucket (or an empty workspace) is shown instead.
    const currentHome = home();

    if (currentHome !== null && marker.home !== currentHome) {
      explicitAgentId = null;
      const changed = activateKey({ home: currentHome, agentId: marker.agentId });

      if (changed !== null && onSaveRequest !== undefined) onSaveRequest(changed);
    }
  };

  /**
   * Move the workspace to one agent.
   *
   * An automatic activation is refused while an explicit choice stands for a
   * different agent. The pair the runtime reports repeatedly is the same pair the
   * run started with, and following it here is exactly the "dragged back" defect:
   * the reader chose B, the ready status says A again, and the workspace would
   * show B's selection over A's layout.
   *
   * @param agentId the agent to show
   * @param explicit whether the reader chose it
   * @returns the new view, or null when nothing moved
   */
  const activateAgent = (agentId: string | null, explicit: boolean): LayoutDoc | null => {
    const next = readId(agentId);

    if (next === null) return null;
    if (!explicit && explicitAgentId !== null && explicitAgentId !== next) return null;

    if (explicit) explicitAgentId = next;

    lastAgentId = next;
    const currentHome = home();

    if (currentHome === null) return null;

    const changed = activateKey({ home: currentHome, agentId: next });

    if (changed !== null && onSaveRequest !== undefined) onSaveRequest(changed);

    return changed;
  };

  return {
    view: () => ({ doc, revision }),
    fence: () => ({
      home: active?.home ?? null,
      agentId: active?.agentId ?? lastAgentId,
      generation,
    }),
    activeAgentId: () => active?.agentId ?? null,
    activeHome: () => active?.home ?? null,

    activate(agentId: string | null): LayoutDoc | null {
      return activateAgent(agentId, false);
    },

    select(agentId: string | null): LayoutDoc | null {
      return activateAgent(agentId, true);
    },

    setHome(nextHome: string | null): LayoutDoc | null {
      const token = readId(nextHome);

      if (token === null) return null;
      if (active !== null && active.home === token) return null;

      // The reader's choice named an agent of the home that is going away. The
      // new home has its own agents, so the choice is cleared before anything is
      // adopted: keeping it would let the old home's selection outrank the new
      // home's first agent.
      explicitAgentId = null;

      if (lastAgentId !== null) {
        const changed = activateKey({ home: token, agentId: lastAgentId });

        if (changed !== null && onSaveRequest !== undefined) onSaveRequest(changed);

        return changed;
      }

      // No agent has been named yet: the previous home's layout is put away and
      // an empty workspace is shown. The first agent that appears then activates
      // against this home and adopts that document as its own starting point.
      //
      // When no key is active, the document being shown has no owner: it is the
      // legacy arrangement this home is about to inherit, so it is kept as the
      // base. Replacing it with the default here would lose the reader's layout
      // whenever the home activation arrives before the conversation pair does,
      // which is an ordering the shell does not control.
      const read = readWorkspaceAgentLayouts(doc.extras);

      if (read.status === "read-only") return null;

      let bundle = read.status === "ok" ? read.bundle : emptyWorkspaceAgentLayoutBundle();

      const base = active === null ? doc : defaultDoc;

      if (active !== null) bundle = store(bundle, active, doc);

      active = null;
      generation += 1;
      const empty: LayoutDoc = {
        ...base,
        extras: {
          ...(base.extras ?? {}),
          [WORKSPACE_AGENT_LAYOUT_EXTRAS_KEY]: { ...bundle, active: null },
        },
      };

      return show(empty);
    },

    publish(next: LayoutDoc, nextRevision: number): void {
      adopt(next, nextRevision);
    },

    receive(next: LayoutDoc, nextRevision: number): void {
      adopt(next, nextRevision);
    },

    commit(next: LayoutDoc, fence: WorkspaceAgentLayoutFence): LayoutDoc | null {
      if (fence.generation !== generation) return null;

      if (active === null) {
        // Before a home is active there is no key to attribute the write to: an
        // agent may already be selected, but without a canonical home its layout
        // has nowhere to live. Saving it unchanged keeps the first paint's
        // arrangements, and activation adopts that document once the home names
        // its key. A fence that claims a home while none is active is an
        // inconsistency (a write from a scope that has gone) and is dropped.
        if (fence.home !== null) return null;

        return show(carryLive(sanitize(next), next));
      }

      if (fence.home !== active.home || fence.agentId !== active.agentId) return null;

      const bundle = bundleOf(doc);

      if (bundle === null) return null;

      const keyed = store(bundle, active, next);

      // The entry above is sanitized so a one-shot request never reaches the
      // file; the view is the document the frame paints, so the request the
      // frame just wrote has to survive exactly that far.
      return show(carryLive(viewOf(keyed, active), next));
    },

    refresh(): LayoutDoc | null {
      if (active === null) return null;

      const bundle = bundleOf(doc);

      if (bundle === null) return null;

      return show(viewOf(bundle, active));
    },

    clearLiveTabProps(): LayoutDoc | null {
      if (liveTabProps === undefined) return null;

      const cleared = liveTabProps.clear(doc);

      return cleared === doc ? null : show(cleared);
    },
  };
}
