import type { CommandReply, ConversationTarget } from "@haruyuki/core";

import { classifyReloadReply } from "../shared/reload-result.js";
import type { ReloadCommandState } from "@haruyuki/ui";

/**
 * One reload state message, as the extension host posts it to a pane.
 *
 * Local to this module, like the draft snapshot beside it: the two sides of the
 * panel channel agree on a small document shape, and giving that shape a home in
 * the shared protocol would make it a public wire a third shell would have to
 * honour.
 *
 * `state: null` is a real message and not an absence: it says "this binding has no
 * receipt", which is what a document opening on a conversation that never reloaded
 * must draw -- an idle command rather than one left over from a previous binding.
 */
interface ReloadStateMessage {
  readonly kind: "reload.state";
  /**
   * The binding the state is about, taken from this host's own record.
   *
   * A document cannot be told to adopt a state for a binding it did not ask
   * about, because both ids here come from the key this host filed the state
   * under rather than from anything a caller passed in.
   */
  readonly agentId: string;
  readonly conversationId: string;
  /**
   * A strictly increasing number, per host lifetime.
   *
   * It exists for one race: a document that rebinds from conversation A to B can
   * still have A's message in flight. Without a number, that message would arrive
   * after B's replay and be drawn as B's state. A document compares it against the
   * highest number it has seen *for the binding it is showing now*, so a frame
   * that belongs to an older moment of that same binding is dropped instead.
   */
  readonly seq: number;
  readonly state: ReloadCommandState | null;
}

/** One pane's document, as far as the sync needs to know it. */
interface ReloadReader {
  /** The conversation this document shows now, or `null` before it settled. */
  readonly target: () => ConversationTarget | null;
  /** Deliver one state message to that document. */
  readonly post: (message: ReloadStateMessage) => void;
}

/** The one state a binding currently has, the attempt that produced it, and its clock. */
interface Entry {
  readonly token: string;
  readonly state: ReloadCommandState;
  readonly seq: number;
}

/**
 * What one attempt to start a reload produced.
 *
 * Two arms and not a nullable token, because they are two different outcomes for
 * the caller: `started` means this caller owns the command and must settle it;
 * `busy` means an attempt on this conversation already exists, this caller owns
 * nothing, and it must not send the command a second time. The attempt that got
 * `busy` cannot be given the running attempt's token -- that would hand it the
 * right to settle a command it never sent.
 */
export type PanelReloadBegin =
  { readonly kind: "started"; readonly token: string } | { readonly kind: "busy" };

/**
 * How many settled bindings are kept for a pane that arrives later.
 *
 * A reload's result is worth keeping after it finishes -- a second document opened
 * on the same conversation should open on "reloaded" rather than on nothing -- but
 * the set is bounded because the number of conversations a window touches is not.
 * Only bindings no open document is looking at are ever evicted, and an in-flight
 * attempt never is, so the bound cannot take away a state a reader could still
 * draw or a command that is still running.
 */
const MAX_SETTLED_ENTRIES = 64;

/** @param target one binding @returns the key its state is filed under */
function keyOf(target: ConversationTarget): string {
  return JSON.stringify([target.agentId, target.conversationId]);
}

/**
 * The extension host's one reload state per conversation binding.
 *
 * Why this exists at all
 *   Each webview document holds its own copy of the page state, so two documents
 *   showing the same conversation cannot see each other's reload: the one that
 *   pressed it shows progress, the other shows an idle command, and pressing there
 *   starts a second command. The host is the only place the two documents meet, so
 *   the state -- and the single-flight rule that goes with it -- lives here.
 *
 * Why the state is keyed by the binding and not by the document
 *   A mirror is a second view of one conversation, not a second conversation. Two
 *   documents showing different conversations must not see each other's progress,
 *   and two documents showing the same one must. The key is exactly the pair that
 *   distinguishes those cases.
 *
 * What this module does not own
 *   It does not send the command and it does not settle the sender's draft. The
 *   caller that gets `started` sends one command through the ordinary command path
 *   and hands the result back; the native reply still settles the draft. A push
 *   from here is a mirror-facing receipt, never a substitute for that reply.
 *
 * @param log diagnostic sink: codes only, never command output
 * @returns the sync the panel wiring connects its documents to
 */
export function createPanelReloadSync(log: (code: string) => void) {
  const entries = new Map<string, Entry>();
  const readers = new Set<ReloadReader>();
  let attempt = 0;
  let clock = 0;
  let closed = false;

  /** @returns the next strictly increasing sequence number */
  function tick(): number {
    clock += 1;

    return clock;
  }

  /**
   * Drop settled bindings nobody is looking at.
   *
   * Called after a state is recorded rather than on a timer: that is the moment
   * the map can grow, and a state that has been drawn once is not made more useful
   * by being kept longer.
   */
  function trim(): void {
    if (entries.size <= MAX_SETTLED_ENTRIES) return;

    const active = new Set<string>();

    for (const reader of readers) {
      const target = reader.target();

      if (target !== null) active.add(keyOf(target));
    }

    let idle = entries.size - active.size;

    for (const [key, entry] of entries) {
      if (idle <= MAX_SETTLED_ENTRIES) return;
      // An in-flight attempt is never idle: dropping it would let the next press
      // start a second command on a conversation whose first one is still running.
      if (active.has(key) || entry.state.kind === "pending") continue;

      entries.delete(key);
      idle -= 1;
    }
  }

  /** Give one message to every document showing that binding. */
  function publishOne(reader: ReloadReader, message: ReloadStateMessage): void {
    try {
      reader.post(message);
    } catch {
      // A document that cannot take the message is one that will read the state
      // when it next connects; the other documents still get this one.
      log("PANEL_RELOAD_POST_FAILED");
    }
  }

  /** Give one state to every document showing that binding. */
  function publish(target: ConversationTarget, state: ReloadCommandState, seq: number): void {
    const key = keyOf(target);

    for (const reader of readers) {
      const current = reader.target();

      if (current === null || keyOf(current) !== key) continue;

      publishOne(reader, {
        kind: "reload.state",
        agentId: target.agentId,
        conversationId: target.conversationId,
        seq,
        state,
      });
    }
  }

  /** Replace one binding's state and tell the documents showing it. */
  function record(target: ConversationTarget, token: string, state: ReloadCommandState): void {
    const key = keyOf(target);
    const seq = tick();

    // Re-inserted so the map's order stays "least recently written first", which is
    // the order `trim` evicts in.
    entries.delete(key);
    entries.set(key, { token, state, seq });

    publish(target, state, seq);
    trim();
  }

  return {
    /**
     * Attach one document, and replay the state its binding currently has.
     *
     * The replay is what makes a mirror correct on arrival: a document opened while
     * a reload is running -- or after one finished -- draws that state instead of an
     * idle command that is wrong. A binding with no receipt is replayed as `null`
     * rather than skipped, because "no receipt" is a state the reader must be able
     * to tell from "not asked yet".
     *
     * @param reader the document's target and post
     * @returns a disposer that only detaches it; closing a mirror never touches the
     *   state, so a running command and the other mirrors are unaffected
     */
    connect(reader: ReloadReader): () => void {
      if (closed) return (): void => undefined;

      readers.add(reader);

      const target = reader.target();

      if (target !== null) {
        const held = entries.get(keyOf(target));

        publishOne(reader, {
          kind: "reload.state",
          agentId: target.agentId,
          conversationId: target.conversationId,
          seq: held?.seq ?? tick(),
          state: held?.state ?? null,
        });
      }

      return (): void => {
        readers.delete(reader);
      };
    },

    /**
     * Ask to start the one attempt on a binding.
     *
     * A press while an attempt is already running is answered `busy`: it is told
     * there is one, it is not given that attempt's token, and it must not send the
     * command. Handing the token over instead would give a document that sent
     * nothing the right to settle a command -- including settling it with the wrong
     * result.
     *
     * @param target the binding being reloaded
     * @returns the token the caller must present to settle, or `busy`
     */
    begin(target: ConversationTarget): PanelReloadBegin {
      if (closed) return { kind: "busy" };

      const held = entries.get(keyOf(target));

      if (held !== undefined && held.state.kind === "pending") return { kind: "busy" };

      attempt += 1;

      const token = `reload-${String(attempt)}`;

      record(target, token, { kind: "pending" });

      return { kind: "started", token };
    },

    /**
     * Publish the result of the attempt one token names.
     *
     * Only the attempt that began it may settle it: a token that is not the
     * binding's current one belongs to an attempt that has already been answered or
     * superseded, so applying its result would let a late reply overwrite a newer
     * state -- including a state created after the engine was replaced.
     *
     * The result is posted to every document showing the binding, including the one
     * that asked for it. The signature carries no reader identity -- a token names
     * an attempt, not a document -- so the redundant delivery is the honest option:
     * the state is idempotent and a document that already knows it draws the same
     * thing again.
     *
     * @param target the binding that was reloaded
     * @param token the attempt presenting its result
     * @param state what the attempt produced
     */
    settle(target: ConversationTarget, token: string, state: ReloadCommandState): void {
      if (closed) return;

      const held = entries.get(keyOf(target));

      if (held === undefined || held.token !== token || held.state.kind !== "pending") return;

      record(target, token, state);
    },

    /**
     * Mark one attempt as having no answer.
     *
     * Used when the link that carried it is gone: the command may or may not have
     * run, and claiming either would be a claim this side cannot support. The token
     * is required so a link that reconnects and starts a new attempt cannot be
     * failed by the old link's disconnect -- the two attempts have different tokens
     * and only the current one can be failed.
     *
     * A settled state is never rewritten here: a confirmed result is a fact about an
     * engine that already answered, so it belongs to its own moment and stays
     * readable by mirrors still subscribed to that conversation.
     *
     * @param target the binding whose attempt failed
     * @param token the attempt that lost its link
     */
    fail(target: ConversationTarget, token: string): void {
      if (closed) return;

      const held = entries.get(keyOf(target));

      if (held === undefined || held.token !== token) return;
      if (held.state.kind !== "pending") return;

      record(target, token, { kind: "unknown" });
    },

    /**
     * Mark every in-flight attempt as having no answer.
     *
     * The engine went away, so every command waiting on it is in the same position:
     * written, possibly run, and unanswerable by the process that received it. Later
     * attempts are unaffected, and settled results are left alone because they are
     * facts about an engine that already reported.
     */
    failAll(): void {
      if (closed) return;

      const pending: Array<[ConversationTarget, string]> = [];

      for (const [key, entry] of entries) {
        if (entry.state.kind !== "pending") continue;

        const target = targetOf(key);

        if (target !== null) pending.push([target, entry.token]);
      }

      for (const [target, token] of pending) record(target, token, { kind: "unknown" });
    },

    /**
     * Detach every document and forget every state.
     *
     * Final, and idempotent: the shell is being torn down, and a late settle must
     * not publish into a disposed sync.
     */
    dispose(): void {
      closed = true;
      readers.clear();
      entries.clear();
    },
  };
}

/**
 * Read one command reply as the state a receipt carries.
 *
 * Three arms in, three arms out, and the mapping is where this shell's honesty
 * lives: `accepted` means the command was written to the channel and nothing more,
 * so it becomes `unknown` rather than `completed`. A page that drew "done" on
 * `accepted` would be claiming an effect only the reply can prove.
 *
 * @param reply the command layer's answer
 * @returns the state to publish to every document showing the binding
 */
export function reloadStateOf(reply: CommandReply): ReloadCommandState {
  // The same table the page applies to the reply it correlates, so two documents
  // of one conversation cannot publish different meanings for the same answer.
  return classifyReloadReply(reply);
}

/** The binding a key was built from, when it still parses. */ function targetOf(
  key: string,
): ConversationTarget | null {
  try {
    const parsed: unknown = JSON.parse(key);

    if (!Array.isArray(parsed) || parsed.length !== 2) return null;

    const [agentId, conversationId] = parsed as [unknown, unknown];

    if (typeof agentId !== "string" || agentId === "") return null;
    if (typeof conversationId !== "string" || conversationId === "") return null;

    return { agentId, conversationId };
  } catch {
    return null;
  }
}

export type PanelReloadSync = ReturnType<typeof createPanelReloadSync>;
