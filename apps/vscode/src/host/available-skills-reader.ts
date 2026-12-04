/**
 * The panel's reading of the skills a runtime stated for the conversation it
 * shows, held by the extension host.
 *
 * Why the host holds it and the page does not
 *   The device frames are folded in the core child, so `view.availableSkills` is
 *   answered there and reaches this process as an ordinary `session.view` frame.
 *   The confirmed binding -- which agent owns the conversation, which engine home
 *   it was read under, and which activation of that home the panel is on -- is a
 *   fact this process settled, and the page cannot restate it. A page that
 *   trusted its own copy of the pair could draw one agent's skills under another;
 *   the host is the only side that can vouch for the target.
 *
 * Why it is a per-document sync object
 *   Two documents can show one conversation, and each needs its own subscription
 *   key and its own copy of the answer. The object is built per document, handed
 *   the document's own poster, and released with the document -- the same shape
 *   the reload receipt and the model sync already use.
 *
 * Where the frames come from
 *   From the document's existing frame forwarder, which already receives every
 *   control frame the child sends. This module never subscribes to the child's
 *   frame stream a second time: a second listener would feed the same frame to
 *   two places and make the ordering between them an accident. The shell hands
 *   the raw payload in through {@link AvailableSkillsReader.receive}.
 *
 * When a reading is cleared
 *   A reload, a home switch, a rebind to another target, a restarted child and a
 *   disposed document all end the reading that belonged to the old moment. Each
 *   of those entries empties the list synchronously and posts the empty state,
 *   rather than waiting for a frame that may never come. A `null` frame after a
 *   held list is the core's own withdrawal on a connection boundary; it is read
 *   as `withdrawn` and is a different answer from `unstated`.
 *
 * What this module does not own
 *   No socket, no engine call, no timer, no poll, no second catalog, and no
 *   window: it reads the selector the shell already owns and posts what it read.
 *   A frame for another instance, another selector, an older epoch/revision or
 *   another target is ignored, and a value that cannot be read is not a
 *   withdrawal: the last good reading stands.
 */

import { sessionRequestFrame } from "../shared/session-request.js";

/** The selector this reader subscribes to, as the protocol spells it. */
const AVAILABLE_SKILLS_SELECTOR = "view.availableSkills";

/** The four places the runtime discovers skills, as the wire spells them. */
export const DECLARED_SKILL_SOURCES = ["bundled", "global", "agent", "project"] as const;

/** One discovery source a declaration can name. */
export type DeclaredSkillSource = (typeof DECLARED_SKILL_SOURCES)[number];

/** One declared skill, as this panel is willing to draw it. */
export interface DeclaredSkillRow {
  /** The runtime's stable identifier, without a leading slash. May contain `/`. */
  readonly id: string;
  /** The display name; the runtime derives one when the file does not name it. */
  readonly name: string;
  /** What the skill does, as the runtime rendered it; empty is a usable absence. */
  readonly description: string;
  /** Where the skill was found, when the frame named one of the four sources. */
  readonly source: DeclaredSkillSource | null;
  /** The file the runtime loaded, when the frame carried a usable path. */
  readonly path: string | null;
}

/** One target, as the panel names it. */
export interface AvailableSkillsTarget {
  readonly agentId: string;
  readonly conversationId: string;
}

/**
 * The binding a document's reading is filed under.
 *
 * The pair scopes the selector; the home and its activation are this process's
 * own record of which engine the document was opened against. A change to either
 * of the last two makes every earlier reading a statement about a different
 * connection, so it is cleared with the same call that clears a target change.
 */
export interface AvailableSkillsIdentity extends AvailableSkillsTarget {
  /** The engine home the document was opened against, or `null` when unnamed. */
  readonly homeId: string | null;
  /** Which activation of that home the document is on, or `null` when unnamed. */
  readonly connectionGeneration: string | null;
}

/**
 * Which of the four readings one target is in.
 *
 * `declared` with an empty list is the runtime's own statement that it offers
 * none; it is not interchangeable with `unstated`.
 */
export type AvailableSkillsPhase = "unstated" | "declared" | "withdrawn" | "unreadable";

/** One document's reading: what the runtime stated, or what is known instead. */
export interface AvailableSkillsReading {
  /** The binding the reading was filed under, or `null` before one is known. */
  readonly binding: AvailableSkillsIdentity | null;
  /** Which of the four readings this is. */
  readonly phase: AvailableSkillsPhase;
  /** The connection generation the snapshot was stated on, when there is one. */
  readonly connection: number | null;
  /** The target the selector's snapshot restated, once one was accepted. */
  readonly target: AvailableSkillsTarget | null;
  /** Declarations the surface may draw, in the runtime's own order. */
  readonly skills: readonly DeclaredSkillRow[];
  /** Ids the runtime stated more than once; the later declaration is the one shown. */
  readonly repeated: readonly string[];
}

/** Before anything is known about a document's binding. */
export const EMPTY_AVAILABLE_SKILLS_READING: AvailableSkillsReading = Object.freeze({
  binding: null,
  phase: "unstated",
  connection: null,
  target: null,
  skills: Object.freeze([]),
  repeated: Object.freeze([]),
});

/**
 * The reading the shared skill listing consumes, or `null` when there is none.
 *
 * Only a `declared` reading is a declaration. The other three are absences the
 * surface words itself, so none of them is handed on as if the runtime had
 * stated zero.
 *
 * @param reading the reading being drawn
 * @returns the target, rows and repeated ids, when the runtime stated them
 */
export function availableSkillsOf(reading: AvailableSkillsReading): {
  readonly target: AvailableSkillsTarget;
  readonly skills: readonly DeclaredSkillRow[];
  readonly repeated: readonly string[];
} | null {
  if (reading.phase !== "declared" || reading.target === null) {
    return null;
  }

  return { target: reading.target, skills: reading.skills, repeated: reading.repeated };
}

/** The transport-shaped value a document's command surface reads for `/skill ...`. */
export interface AvailableSkillsDeclaration {
  /** The target the runtime stated the list for; the document compares it. */
  readonly target: AvailableSkillsTarget;
  /** Declarations the surface may draw, in the runtime's own order. */
  readonly skills: readonly DeclaredSkillRow[];
  /** Ids the runtime stated more than once; the later declaration is the one shown. */
  readonly repeated: readonly string[];
}

/**
 * One state message, as this reader posts it to its document.
 *
 * `availableSkills` is the value the shared command surface takes directly: it is
 * `{target, skills, repeated}` when the runtime stated a list and `null` when it
 * did not, so the document neither widens the four phases itself nor invents a
 * declaration. The reading beside it is the same fact with the phase and the
 * connection kept, for a surface that has to word "not stated yet" differently
 * from "stated none".
 *
 * `seq` exists for the same race the reload receipt names: a document that
 * rebinds from conversation A to B can still have A's message in flight, and the
 * number is what lets it drop the older one.
 */
export interface SkillsStateMessage {
  readonly kind: "skills.state";
  /** The binding the state is about, taken from this process's own record. */
  readonly agentId: string;
  readonly conversationId: string;
  /** The engine home and activation the state belongs to, or `null` when unnamed. */
  readonly homeId: string | null;
  readonly connectionGeneration: string | null;
  /** A strictly increasing number, per reader lifetime. */
  readonly seq: number;
  /** The reading, never `null`: a cleared reading is a phase, not an absence. */
  readonly reading: AvailableSkillsReading;
  /** The command surface's own value: a declared list, or `null` for every absence. */
  readonly availableSkills: AvailableSkillsDeclaration | null;
}

/** What the shell hands one document's reader. */
export interface AvailableSkillsReaderOptions {
  /**
   * Carry one session request to the child.
   *
   * @returns whether the child was there to receive it
   */
  readonly send: (payload: string) => boolean;
  /**
   * The binding this document drew when it announced itself, or `null` while the
   * host has not confirmed one.
   *
   * Re-read on every {@link AvailableSkillsReader.bind}, so a document that
   * adopts a new conversation or a restarted home is re-scoped from the host's
   * own record instead of from anything the page said.
   */
  readonly identity: () => AvailableSkillsIdentity | null;
  /** Post one state message to this document; absent in a headless build. */
  readonly post?: (message: SkillsStateMessage) => void;
  /** Diagnostic sink: codes and counts only, never a payload. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The handle one document keeps. */
export interface AvailableSkillsReader {
  /** The current reading, or `null` before any binding was confirmed. */
  reading(): AvailableSkillsReading | null;
  /** Watch for reading changes; the current reading is not re-delivered. */
  subscribe(listener: () => void): () => void;
  /** Apply one `session.view` payload the document received; anything else is ignored. */
  receive(payload: string): void;
  /** Re-read the host's binding; a moved binding clears and re-subscribes. */
  bind(): void;
  /** A restarted child lost this document's subscription: clear and ask again. */
  replay(): void;
  /** Release the subscription and stop posting. Idempotent. */
  dispose(): void;
}

/** One `session.view` body, as the core sends it. */
interface SessionViewBody {
  readonly instanceId?: unknown;
  readonly selector?: unknown;
  readonly epoch?: unknown;
  readonly revision?: unknown;
  readonly value?: unknown;
}

/** The next number any reader of this module is named with. */
let readerSequence = 0;

/** The next number any request of this module is named with. */
let requestSequence = 0;

/**
 * A short stable token for one home.
 *
 * The home path would travel back in every pushed frame's instance id, so the id
 * carries a 32-bit hash instead: two homes in one window differ, and the id stays
 * short.
 *
 * @param home the home token the shell resolved
 * @returns eight hexadecimal digits
 */
function homeTag(home: string | null): string {
  if (home === null) return "none";

  let hash = 0x811c9dc5;

  for (let index = 0; index < home.length; index += 1) {
    hash ^= home.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }

  return hash.toString(16).padStart(8, "0");
}

/** @param value any value @returns whether it is a plain record */
function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** @param value any value @returns whether it is a non-blank string */
function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** @param value any value @returns whether it is a non-negative integer */
function isGeneration(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** @param value any value @returns whether it is one of the four sources */
function isSource(value: unknown): value is DeclaredSkillSource {
  return typeof value === "string" && (DECLARED_SKILL_SOURCES as readonly string[]).includes(value);
}

/**
 * Read one declared skill, or `null` when it is not a row this panel can draw.
 *
 * The session store normalizes these already; this is the host's own defence for
 * a value that crossed a process boundary. A row without an id and a name is not
 * a skill, and drawing it would put a name the runtime never stated in front of
 * the reader.
 *
 * @param raw one element of the snapshot's `skills`
 * @returns the declaration, or `null`
 */
function readSkillRow(raw: unknown): DeclaredSkillRow | null {
  const record = asRecord(raw);

  if (record === null) return null;

  const id = record["id"];
  const name = record["name"];
  const description = record["description"];
  const source = record["source"];
  const path = record["path"];

  if (!isText(id) || !isText(name) || typeof description !== "string") return null;
  if (source !== null && !isSource(source)) return null;
  if (path !== null && typeof path !== "string") return null;

  return { id, name, description, source: source === null ? null : source, path };
}

/** One target's reading, or "could not read it". */
type SnapshotReading =
  | { readonly kind: "none" }
  | {
      readonly kind: "snapshot";
      readonly connection: number;
      readonly target: AvailableSkillsTarget;
      readonly skills: readonly DeclaredSkillRow[];
      readonly repeated: readonly string[];
    }
  | { readonly kind: "unreadable" };

/**
 * Read one selector answer.
 *
 * @param value whatever the selector answered
 * @returns the reading
 */
function readSnapshot(value: unknown): SnapshotReading {
  if (value === null) return { kind: "none" };

  const record = asRecord(value);

  if (record === null) return { kind: "unreadable" };

  const connection = record["connection"];
  const skills = record["skills"];
  const repeated = record["repeated"];
  const target = asRecord(record["target"]);

  if (!isGeneration(connection) || !Array.isArray(skills) || !Array.isArray(repeated)) {
    return { kind: "unreadable" };
  }

  if (target === null) return { kind: "unreadable" };

  const agentId = target["agentId"];
  const conversationId = target["conversationId"];

  if (!isText(agentId) || !isText(conversationId)) return { kind: "unreadable" };

  const rows: DeclaredSkillRow[] = [];

  for (const raw of skills) {
    const row = readSkillRow(raw);

    if (row === null) return { kind: "unreadable" };

    rows.push(row);
  }

  const ids: string[] = [];

  for (const raw of repeated) {
    if (!isText(raw)) return { kind: "unreadable" };

    ids.push(raw);
  }

  return {
    kind: "snapshot",
    connection,
    target: { agentId, conversationId },
    skills: rows,
    repeated: ids,
  };
}

/** @param a one identity @param b another @returns whether they name the same moment */
function sameIdentity(a: AvailableSkillsIdentity, b: AvailableSkillsIdentity): boolean {
  return (
    a.agentId === b.agentId &&
    a.conversationId === b.conversationId &&
    a.homeId === b.homeId &&
    a.connectionGeneration === b.connectionGeneration
  );
}

/** @param a one reading @param b another @returns whether they draw the same */
function sameReading(a: AvailableSkillsReading, b: AvailableSkillsReading): boolean {
  if (a.phase !== b.phase || a.connection !== b.connection) return false;

  if (a.target === null || b.target === null) {
    if (a.target !== b.target) return false;
  } else if (
    a.target.agentId !== b.target.agentId ||
    a.target.conversationId !== b.target.conversationId
  ) {
    return false;
  }

  if ((a.binding === null) !== (b.binding === null)) return false;
  if (a.binding !== null && b.binding !== null && !sameIdentity(a.binding, b.binding)) return false;

  if (a.skills.length !== b.skills.length) return false;

  for (let index = 0; index < a.skills.length; index += 1) {
    const left = a.skills[index];
    const right = b.skills[index];

    if (
      left === undefined ||
      right === undefined ||
      left.id !== right.id ||
      left.name !== right.name ||
      left.description !== right.description ||
      left.source !== right.source ||
      left.path !== right.path
    ) {
      return false;
    }
  }

  if (a.repeated.length !== b.repeated.length) return false;

  return a.repeated.every((id, index) => b.repeated[index] === id);
}

/**
 * Build one document's available-skill reader.
 *
 * @param options the child seam, the host's binding, the document's poster and
 *   the log sink
 * @returns the handle the document's link keeps
 */
export function createAvailableSkillsReader(
  options: AvailableSkillsReaderOptions,
): AvailableSkillsReader {
  const log = options.log ?? ((): void => undefined);

  readerSequence += 1;

  /** This reader's own name, so two documents never share a subscription key. */
  const tag = `available-skills-${String(readerSequence)}`;

  let binding: AvailableSkillsIdentity | null = null;
  /** The instance id this reader's current subscription is filed under, or `null`. */
  let instanceId: string | null = null;

  let held: AvailableSkillsReading | null = null;
  /** The newest epoch/revision applied for the current subscription. */
  let seenEpoch = -1;
  let seenRevision = -1;

  let seq = 0;
  let disposed = false;

  const listeners = new Set<() => void>();

  /**
   * Publish a new reading, but only when it differs; then post it.
   *
   * @param next the reading to publish
   * @param forBinding the document binding the message is addressed to; the
   *   current one by default, and the one just released when it is gone
   */
  function commit(
    next: AvailableSkillsReading,
    forBinding: AvailableSkillsIdentity | null = binding,
  ): void {
    const changed = held === null || !sameReading(next, held);

    held = next;

    if (changed) {
      for (const listener of [...listeners]) {
        try {
          listener();
        } catch {
          // One document's listener must not stop the reader; the next accepted
          // frame is another chance to correct it.
        }
      }
    }

    // Posted even when the drawing did not change: the document may have just
    // mounted, and its copy of the state is not this object's memory.
    postOf(next, forBinding);
  }

  /** Post one state message for one document binding. */
  function postOf(
    reading: AvailableSkillsReading,
    forBinding: AvailableSkillsIdentity | null,
  ): void {
    if (options.post === undefined || forBinding === null) return;

    seq += 1;

    try {
      options.post({
        kind: "skills.state",
        agentId: forBinding.agentId,
        conversationId: forBinding.conversationId,
        homeId: forBinding.homeId,
        connectionGeneration: forBinding.connectionGeneration,
        seq,
        reading,
        availableSkills: availableSkillsOf(reading),
      });
    } catch {
      // A document that cannot take the message costs its own drawing, not the
      // reader's state.
      log("availableSkills.postFailed", {});
    }
  }

  /** The reading with the rows emptied, filed under the current binding. */
  function emptied(phase: AvailableSkillsPhase): AvailableSkillsReading {
    return {
      binding,
      phase,
      connection: null,
      target: null,
      skills: Object.freeze([]),
      repeated: Object.freeze([]),
    };
  }

  /** Send one frame, logging a child that was not there. */
  function submit(
    type: "session.subscribe" | "session.unsubscribe",
    id: string,
    target: AvailableSkillsTarget | null,
  ): void {
    requestSequence += 1;

    const payload = sessionRequestFrame(type, {
      instanceId: id,
      selector: AVAILABLE_SKILLS_SELECTOR,
      params:
        target === null ? {} : { agentId: target.agentId, conversationId: target.conversationId },
      reqId: `${tag}-request-${String(requestSequence)}`,
    });

    if (!options.send(payload)) {
      log("availableSkills.requestNotSent", { type });
    }
  }

  /** Drop the subscription this reader holds, if any. */
  function release(): void {
    if (instanceId === null) return;

    submit("session.unsubscribe", instanceId, null);
    instanceId = null;
  }

  /** Start a fresh subscription under a new instance id. */
  function subscribe(): void {
    if (binding === null) return;

    // A new instance id rather than the old one: the child keys subscriptions by
    // it, so reusing it would replace the previous handle while its frames were
    // still queued.
    instanceId = `${tag}-${homeTag(binding.homeId)}-${binding.connectionGeneration ?? "none"}-${String(requestSequence + 1)}`;
    seenEpoch = -1;
    seenRevision = -1;

    submit("session.subscribe", instanceId, binding);
  }

  return {
    reading(): AvailableSkillsReading | null {
      return held;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    receive(payload: string): void {
      if (disposed || binding === null || instanceId === null) return;

      let parsed: unknown;

      try {
        parsed = JSON.parse(payload);
      } catch {
        return;
      }

      const frame = asRecord(parsed);

      if (frame === null || frame["t"] !== "session.view") return;

      const body = asRecord(frame["body"]);

      if (body === null) return;

      const view = body as SessionViewBody;

      if (view.selector !== AVAILABLE_SKILLS_SELECTOR) return;
      if (view.instanceId !== instanceId) return;

      const epoch = view.epoch;
      const revision = view.revision;

      if (!isGeneration(epoch) || !isGeneration(revision)) return;

      // Epoch orders connection generations inside the store, revision orders the
      // store's own snapshots: the pair is what tells "answered again" from "an
      // old frame arrived late". A frame from before a rebase can never be newer.
      if (epoch < seenEpoch || (epoch === seenEpoch && revision < seenRevision)) return;

      const reading = readSnapshot(view.value);

      if (reading.kind === "unreadable") {
        // A broken value is a version skew, not a statement of zero: the last
        // good reading stands, and only a document that never had one says so.
        log("availableSkills.unreadable", {});

        if (held === null || held.phase === "unstated") {
          commit(emptied("unreadable"));
        }

        return;
      }

      seenEpoch = epoch;
      seenRevision = revision;

      if (reading.kind === "none") {
        // The core withdraws the catalog on a connection boundary and re-answers
        // every live subscription; a `null` after a held list is that
        // withdrawal, not a target that never stated anything.
        commit(emptied(held !== null && held.phase === "declared" ? "withdrawn" : "unstated"));

        return;
      }

      if (
        reading.target.agentId !== binding.agentId ||
        reading.target.conversationId !== binding.conversationId
      ) {
        return;
      }

      commit({
        binding,
        phase: "declared",
        connection: reading.connection,
        target: reading.target,
        skills: reading.skills,
        repeated: reading.repeated,
      });
    },

    bind(): void {
      if (disposed) return;

      const next = options.identity();

      if (next === null) {
        // Nothing is confirmed, so nothing may be claimed: release the old
        // subscription and publish the absence rather than a stale list. The
        // clear is addressed to the binding that was just released, because a
        // document can only drop a state it can name; the reading itself keeps
        // no binding, since there is none left to trust.
        const previous = binding;

        release();

        if (previous !== null) {
          binding = null;
          commit(
            {
              binding: null,
              phase: "unstated",
              connection: null,
              target: null,
              skills: Object.freeze([]),
              repeated: Object.freeze([]),
            },
            previous,
          );
        } else if (held === null) {
          commit(emptied("unstated"));
        }

        return;
      }

      if (binding !== null && sameIdentity(binding, next)) {
        // Same moment: the answer this reader holds is still this document's.
        // It is posted again, because a document that just announced itself has
        // no copy of it yet.
        if (held === null) {
          commit(emptied("unstated"));
        } else {
          postOf(held, binding);
        }

        return;
      }

      release();
      binding = {
        agentId: next.agentId,
        conversationId: next.conversationId,
        homeId: next.homeId,
        connectionGeneration: next.connectionGeneration,
      };

      // The previous binding's list is not this binding's, so it goes before the
      // new subscription is sent rather than when the first answer arrives.
      commit(emptied("unstated"));
      subscribe();
    },

    replay(): void {
      if (disposed || binding === null) return;

      // A restarted child has an empty store: the subscription this document
      // held is gone, and every number it carried belongs to the old process.
      release();
      commit(emptied("unstated"));
      subscribe();
    },

    dispose(): void {
      if (disposed) return;

      disposed = true;
      release();
      listeners.clear();
    },
  };
}
