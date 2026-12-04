/**
 * Running one command in one binding, and saying what it came to.
 *
 * Why this is a module of its own
 *   A command that answers later has four states a reader must be able to tell
 *   apart -- still running, succeeded, refused, and "nobody can say" -- and every
 *   command surface needs the same four. `/reload` was the first one wired, so
 *   this file was its private hook; the state machine was never reload's, it was
 *   every later command's, and the same code now serves any command that hands
 *   the page a promise and a receipt.
 *
 * Why the binding is an argument
 *   A late answer belongs to the operation that asked, not to whatever the reader
 *   is looking at when it lands. Deciding which operation that was needs facts
 *   only the host has -- the home, the connection generation, the agent and the
 *   conversation it trusted -- so the host passes them in and this module files
 *   every run, pending or settled, under that key. The page instance owns the
 *   drawing and nothing else: no engine, no draft, no transcript.
 *
 * Why the state survives the instance
 *   Two panes of one conversation are two React trees over one session, and a
 *   command run in one is running in both. The store is keyed by the draft store
 *   the panes already share, so a remount or a mirror sees the run it did not
 *   start. When the host keeps the receipt itself -- two panes in two documents
 *   cannot share a module -- the host's receipt is the shared state instead.
 */
import { useCallback, useRef, useSyncExternalStore } from "react";

import type { CommandSupport } from "../conversation-commands.js";
import type {
  ReloadCommandResult,
  ReloadCommandState,
  ReloadTransport,
} from "../conversation-transport.js";
import type { DraftShare } from "../drafts/index.js";

/**
 * The binding a command belongs to.
 *
 * Four facts, all of them the host's. A home is which engine's data the window
 * is showing, the connection generation is which link the command was issued
 * over, and the agent plus conversation are the target the host trusted -- the
 * conversation id alone is not enough, because every agent owns an implicit
 * conversation called `default`.
 *
 * `null` is the host's explicit "this build cannot name this half", and it is
 * still a distinct binding: it is never a wildcard that matches anything. A host
 * that does not know one fact passes `null` rather than omitting the field, so a
 * scope's shape cannot quietly change under a run that is already in flight.
 */
export interface ConversationCommandScope {
  readonly homeId: string | null;
  readonly connectionGeneration: string | null;
  readonly agentId: string | null;
  readonly conversationId: string | null;
}

/** Separates the encoded parts; no engine id can contain it. */
const SCOPE_SEPARATOR = "\u0000";

/** Marks a named part; no engine id starts with a control character. */
const SCOPE_NAMED = "\u0002";

/** Marks a part the host could not name, which is not the empty string. */
const SCOPE_UNNAMED = "\u0001";

/**
 * The store key for one binding.
 *
 * The four facts are encoded rather than concatenated with a printable
 * separator, because an id that contains the separator would otherwise make two
 * different bindings share a key -- the one failure that is invisible until a
 * receipt lands on the wrong conversation. A `null` part gets its own mark so
 * "unknown home" never collides with an empty home id.
 *
 * A host that already composes its own key passes that string to the hook
 * instead; the two schemes must not be mixed for one binding in one draft share,
 * because two spellings of one binding are two slots.
 *
 * @param scope the four binding facts the host resolved
 * @returns a stable key for this binding
 */
export function conversationCommandScopeKey(scope: ConversationCommandScope): string {
  const parts = [scope.homeId, scope.connectionGeneration, scope.agentId, scope.conversationId];

  return parts
    .map((part) => (part === null ? SCOPE_UNNAMED : `${SCOPE_NAMED}${part}`))
    .join(SCOPE_SEPARATOR);
}

/**
 * One command's reply: it ran, it refused, or nobody can say.
 *
 * The two halves a command can report carry the host's own words, because only
 * the engine can explain a refusal, and a page that invented a sentence would be
 * claiming something nothing measured. `unknown` is not a failure: it is the
 * absence of an answer -- a timeout, a dropped frame, a call that threw -- and
 * the reader is told to read the result back rather than told it worked.
 */
export type ConversationCommandReply = ReloadCommandResult;

/** One command's state in one binding: a reply, or still in flight. */
export type ConversationCommandState = ReloadCommandState;

/** What one command run needs from the host and the shared draft store. */
export interface ConversationCommandRunOptions {
  /** The draft store the page and its mirrors share; runs are filed inside it. */
  readonly share: DraftShare;
  /**
   * The binding this run belongs to.
   *
   * A string is the key a host already composed for its binding -- the shape the
   * reload transport has always carried, kept so existing callers do not have to
   * move at once. The structured form is the four facts, and the hook composes
   * the key from them. `null` means this page has no host for the command at
   * all: nothing runs and nothing is drawn.
   */
  readonly scope: ConversationCommandScope | string | null;
  /** Whether the host advertised the command for this binding. */
  readonly availability: CommandSupport;
  /**
   * The host's own receipt, when each pane runs in its own document.
   *
   * Present, this instance is a mirror: the host owns the state, and pressing
   * the command asks the host rather than filing a local pending. A receipt the
   * host holds for another binding must not be passed -- it is the host's job to
   * narrow it, because this module cannot tell a receipt about another
   * conversation from one about this one.
   */
  readonly receipt?: { readonly state: ConversationCommandState | null };
  /**
   * The action when every run in this binding uses the same one.
   *
   * Optional because a caller that presses the command from a UI state which can
   * change between renders should hand the action to {@link ConversationCommandRun.run}
   * instead: the closure it built beside this binding's scope is then the one
   * that runs, with no shared mutable slot in between where the two could drift
   * apart.
   */
  readonly command?: () => Promise<ConversationCommandReply>;
}

/** What a page draws from one command, and the one verb it calls. */
export interface ConversationCommandRun {
  /** The state for this binding, or `null` when nothing has run here yet. */
  readonly state: ConversationCommandState | null;
  /**
   * Start one run, unless this binding already has one in flight.
   *
   * Serial by binding: a second press while a run is pending is dropped rather
   * than queued, because the reader asked for the same command twice, not for
   * two commands. A mirror whose host holds a pending receipt is dropped for the
   * same reason.
   *
   * @param command the action for this run, when the caller built it beside the
   * scope it is pressing from. Passing it here is what keeps "which action" and
   * "which binding" one value: a caller that stored the action in a ref first
   * could run one render's action against another render's binding. Omitted, the
   * hook uses the action it was created with.
   * @returns the settled reply, or `null` when nothing was started. The state is
   * filed before the promise settles, so a caller that needs to do something
   * after the answer sees the same transition a mirror sees.
   */
  readonly run: (
    command?: () => Promise<ConversationCommandReply>,
  ) => Promise<ConversationCommandReply> | null;
}

interface CommandSlot {
  state: ConversationCommandState | null;
  readonly listeners: Set<() => void>;
}

/**
 * One module store per shared draft store, so two panes in one document read the
 * same progress. A weak key: the store is only reached through the share the
 * panes already hold, and it goes away with it.
 */
const slotsByShare = new WeakMap<DraftShare, Map<string, CommandSlot>>();

/** How many settled bindings one share keeps before the oldest idle ones go. */
const MAX_RETAINED_RECEIPTS = 64;

/**
 * The slot for one binding, created on first use.
 *
 * Settled receipts are retained so a remounted pane still draws the line the
 * command left; the bound is per share and only ever evicts slots nobody is
 * watching and that are not in flight, so pruning can never drop a run the
 * reader is waiting on.
 *
 * @param share the shared draft store the panes hold
 * @param key the binding key the host supplied
 * @returns the slot for that binding
 */
function slotFor(share: DraftShare, key: string): CommandSlot {
  let slots = slotsByShare.get(share);
  if (slots === undefined) {
    slots = new Map();
    slotsByShare.set(share, slots);
  }

  const held = slots.get(key);
  if (held !== undefined) return held;

  const slot: CommandSlot = { state: null, listeners: new Set() };
  slots.set(key, slot);

  for (const [candidate, row] of slots) {
    if (slots.size <= MAX_RETAINED_RECEIPTS) break;
    if (candidate === key || row.listeners.size > 0 || row.state?.kind === "pending") continue;
    slots.delete(candidate);
  }

  return slot;
}

/**
 * Publish one state to everyone watching this binding.
 *
 * @param slot the binding's slot
 * @param state the state now current
 */
function report(slot: CommandSlot, state: ConversationCommandState): void {
  slot.state = state;
  for (const listener of [...slot.listeners]) listener();
}

/** The binding key for a scope the host handed in. */
function keyOf(scope: ConversationCommandScope | string): string {
  return typeof scope === "string" ? scope : conversationCommandScopeKey(scope);
}

/**
 * Run one reusable command in the binding the host named.
 *
 * The hook reads and writes only UI state: which binding has a run pending, what
 * the last reply in that binding was, and nothing else. It never sends a
 * message, never touches a draft and never writes history -- a machine receipt
 * belongs beside the composer, and only a command that injects a prompt belongs
 * in the conversation stream.
 *
 * @param options the shared store, the binding, the host's verbs and receipt
 * @returns the state for this binding and the serial run verb
 */
export function useConversationCommandRun(
  options: ConversationCommandRunOptions,
): ConversationCommandRun {
  const { availability, command, receipt, scope, share } = options;
  const rawScopeKey = scope === null ? null : keyOf(scope);

  // A mirror's own state is the host's; no local slot is created for it, so two
  // documents cannot end up with two disagreeing in-flight flags.
  const ownKey = receipt === undefined ? rawScopeKey : null;
  const forwarded = useRef(new Set<string>());

  const subscribe = useCallback(
    (listener: () => void): (() => void) => {
      if (ownKey === null) return () => undefined;
      const { listeners } = slotFor(share, ownKey);
      listeners.add(listener);

      return () => void listeners.delete(listener);
    },
    [share, ownKey],
  );

  const read = useCallback(
    () => (ownKey === null ? null : (slotsByShare.get(share)?.get(ownKey)?.state ?? null)),
    [share, ownKey],
  );

  const stored = useSyncExternalStore(subscribe, read, read);
  const state = receipt === undefined ? stored : receipt.state;

  const run = useCallback(
    (
      perRun?: () => Promise<ConversationCommandReply>,
    ): Promise<ConversationCommandReply> | null => {
      const action = perRun ?? command;

      if (availability !== "supported" || rawScopeKey === null || action === undefined) return null;

      const slot = receipt === undefined ? slotFor(share, rawScopeKey) : null;

      if (slot?.state?.kind === "pending" || receipt?.state?.kind === "pending") return null;

      // A mirror has no local pilot light: the host's receipt is the only record,
      // and until it changes a second press would be the same command twice.
      if (slot === null && forwarded.current.has(rawScopeKey)) return null;

      if (slot === null) forwarded.current.add(rawScopeKey);
      else report(slot, { kind: "pending" });

      return (async (): Promise<ConversationCommandReply> => {
        let reply: ConversationCommandReply;

        try {
          reply = await action();
        } catch {
          // A throw is not a refusal: the engine never said anything, and drawing
          // it as a refusal would invent its words.
          reply = { kind: "unknown" };
        }

        if (slot === null) forwarded.current.delete(rawScopeKey);
        else report(slot, reply);

        return reply;
      })();
    },
    [availability, command, rawScopeKey, receipt, share],
  );

  return { state, run };
}

/**
 * Keep one reload receipt for every conversation binding in this draft share.
 *
 * The compatibility surface for the page that has always called this hook: the
 * reload transport carries its own key and verbs, so nothing above this line
 * changes. What the hook adds is a settled answer the reader can see, one run at
 * a time per binding, and a draft cleared only by the reply that says the engine
 * took the line -- and only when the box still holds exactly what was submitted.
 * The clear policy is the caller's: `clearDraft` is handed in, and this wrapper
 * only decides when it may be called; a new command surface decides for itself.
 *
 * @param share the draft store the page and its mirrors share
 * @param draftKey the slot the command line was typed into
 * @param transport the host's reload verbs, when it wired them
 * @param clearDraft empty the box the command was typed into
 * @returns the state for this binding and the verb that starts a run
 */
export function useConversationReload(
  share: DraftShare,
  draftKey: string,
  transport: ReloadTransport | undefined,
  clearDraft: () => void,
): { readonly state: ReloadCommandState | null; readonly run: () => void } {
  const scopeKey = transport?.scopeKey ?? null;
  const runCommand = useConversationCommandRun({
    share,
    scope: scopeKey,
    availability: transport?.availability ?? "unknown",
    ...(transport?.receipt === undefined ? {} : { receipt: transport.receipt }),
  });

  // The binding this render is showing. Assigned on every render rather than in
  // an effect because a settled reply is a microtask: it can run after this
  // render commits but before passive effects do, and the guard below has to see
  // the binding the reader is on now, not the one from the render that started
  // the run. A render that never commits can only make the guard skip a clear,
  // never perform one against a binding the reader is not looking at.
  const shownScopeKey = useRef<string | null>(scopeKey);
  shownScopeKey.current = scopeKey;

  const start = runCommand.run;

  const run = useCallback((): void => {
    if (transport?.availability !== "supported") return;

    // The action and the binding come from the same render, so the command that
    // runs is the one built for the scope this press was read in.
    const startedScopeKey = transport.scopeKey;

    // The line the reader submitted, captured before the engine answers: an
    // acknowledgement names this text, not whatever the box holds when it lands.
    const submitted = share.get(draftKey);
    let edited = false;
    const stopWatching = share.subscribe(draftKey, () => {
      edited = true;
    });

    const settled = start(() => transport.run());

    if (settled === null) {
      stopWatching();

      return;
    }

    void settled.then((reply) => {
      stopWatching();

      if (reply.kind !== "completed") return;

      // A reply that arrived after the reader moved to another binding belongs
      // to the operation that asked. It may still say it completed, but the box
      // in front of the reader is a different box: clearing it would spend a
      // sentence this command never read.
      if (shownScopeKey.current !== startedScopeKey) return;

      // Cleared only by the version that was submitted: a sentence typed while
      // the run was in flight is not the one that was spent.
      if (!edited && share.get(draftKey) === submitted) clearDraft();
    });
  }, [clearDraft, draftKey, share, start, transport]);

  return { state: runCommand.state, run };
}
