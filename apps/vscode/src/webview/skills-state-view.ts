/**
 * The panel's reading of the skills a runtime declared for the conversation it
 * shows, as its own store.
 *
 * Why this is not a field of the session views
 *   The session views store already carries the tab figures, the approvals, the
 *   queued count, the context reading, the subagent list and the reload
 *   advertisement, and that file is at the repository's size limit. This reading
 *   has its own selector, its own binding record and its own message family, so
 *   it is the one reading that can move out without changing any other reading's
 *   contract: a page that has no skills asked for nothing, and a `skills.state`
 *   message is simply not offered to the other stores.
 *
 * Why the host pushes and this module never subscribes
 *   `view.availableSkills` is answered in the core child, but the binding it is
 *   filed under -- which agent owns the conversation, which engine home it was
 *   read under and which activation of that home the panel is on -- is the
 *   extension host's own fact, and the page cannot restate it. A page that
 *   subscribed itself would have to name a binding it cannot vouch for. The
 *   host's reader is therefore the only subscriber, and it posts one
 *   `skills.state` message per change; this module reads that family and nothing
 *   else. It opens no subscription, sends no request and keeps no second
 *   catalog.
 *
 * What the three answers are
 *   `null` is "the runtime has stated nothing yet"; a declaration whose `skills`
 *   list is empty is the runtime stating it offers none; and a later declaration
 *   replaces the earlier one whole, because the runtime restates the list rather
 *   than amending it. A surface that drew the first two the same way would tell
 *   a reader an agent has no skills when the runtime simply has not answered.
 *   An answer this side cannot read is a third case: it is a skew, not a
 *   withdrawal, so the last good reading stands rather than being cleared by a
 *   value nobody understood.
 *
 * Why every state is filtered twice
 *   A document rebinds while states are in flight: the host answers a released
 *   binding by posting a clear addressed to the binding it just left, and that
 *   clear must not empty the list of the conversation this document now shows.
 *   The pair is therefore checked against the pair this store was told to
 *   follow, and the sequence must be strictly greater than the last accepted
 *   one. The host numbers every state it posts in one monotonic series per
 *   document, so a number that is not larger is always older news, whichever
 *   window it names.
 *
 * Why a changed home or activation replaces rather than merges
 *   The host restates the list after a home switch and after a restarted child:
 *   a larger sequence under a new binding. Replacing the whole declaration is
 *   the only way one engine's rows cannot survive into another activation's
 *   list, so nothing here carries a row across a window -- and a state from an
 *   older window cannot pass the sequence gate to restore one.
 *
 * Why a state can arrive before the document is looking
 *   The host answers a document's announcement by posting the state it already
 *   holds, and the document may not know its pair yet: the announcement is
 *   answered before the binding is published. A store that dropped every state
 *   it could not draw yet would lose the first frame and wait for a change that
 *   may never come. The newest readable state for another pair is therefore
 *   held, and the `watch` that names that pair adopts it whole.
 *
 * Why a released drawing is kept until the pair moves
 *   The consumer that mounts again is a new reader of the same document: it
 *   asks `watch` for the pair it shows, and the host does not state the list
 *   again because nothing changed. Releasing the drawing but remembering the
 *   accepted state lets the rebuilt consumer draw its first frame, while a
 *   watch for a different pair still starts from "nothing stated".
 *
 * What this module deliberately does not do
 *   It does not widen the declaration, word it, or decide whether `/skill` may
 *   run. It holds the host's own statement for one binding and hands it to the
 *   command surface, which is where the sentences and the gates live.
 */

/** The places the runtime discovers skills, as the wire spells them. */
const DECLARED_SKILL_SOURCES = ["bundled", "global", "agent", "project"] as const;

/** Which of the four readings one target is in, as the host spells it. */
const SKILLS_STATE_PHASES = ["unstated", "declared", "withdrawn", "unreadable"] as const;

/** One phase a state message can report. */
export type SkillsStatePhase = (typeof SKILLS_STATE_PHASES)[number];

/** One declared skill, in the shape the shared listing draws. */
export interface SkillsStateRow {
  /** The runtime's stable identifier. It may contain `/`, unlike a mod id. */
  readonly id: string;
  /** The display name the runtime rendered. */
  readonly name: string;
  /** What the skill does; empty is a usable absence. */
  readonly description: string;
  /** Where the skill was discovered, when the wire named a known source. */
  readonly source: string | null;
  /** The file the runtime loaded, when the wire carried a usable path. */
  readonly path: string | null;
}

/** The target a declaration was stated for. */
export interface SkillsStateTarget {
  readonly agentId: string;
  readonly conversationId: string;
}

/** The declaration the command surface takes: the value `/skill list` draws. */
export interface SkillsDeclaration {
  /** The target the runtime stated the list for; the page compares it. */
  readonly target: SkillsStateTarget;
  /** The rows, in the runtime's own order. */
  readonly skills: readonly SkillsStateRow[];
  /** Ids the runtime stated more than once; the later declaration is shown. */
  readonly repeated: readonly string[];
}

/** The binding one state belongs to: the pair, and the activation behind it. */
export interface SkillsStateBinding extends SkillsStateTarget {
  /** The engine home the document was opened against, or `null` when unnamed. */
  readonly homeId: string | null;
  /** Which activation of that home the document is on, or `null` when unnamed. */
  readonly connectionGeneration: string | null;
}

/** One drawing's worth of state: what the runtime stated, or what is known instead. */
export interface SkillsStateSnapshot {
  /** The binding this snapshot was stated for, or `null` before any was accepted. */
  readonly binding: SkillsStateBinding | null;
  /** Which reading this is; `unstated` before the host has said anything. */
  readonly phase: SkillsStatePhase;
  /** The declaration to draw, or `null` for every reading that is not `declared`. */
  readonly declaration: SkillsDeclaration | null;
}

/** Before any state was accepted. */
export const UNSTATED_SKILLS_STATE: SkillsStateSnapshot = Object.freeze({
  binding: null,
  phase: "unstated",
  declaration: null,
});

/** The store the panel composition root owns and the transport host reads. */
export interface SkillsStateView {
  /** The current drawing; the same object until something it shows changes. */
  getSnapshot(): SkillsStateSnapshot;
  /** Watch for changes; the current snapshot is not re-delivered. */
  subscribe(listener: () => void): () => void;
  /** Read one host message; anything that is not this family is ignored. */
  receive(message: unknown): void;
  /**
   * Follow one pair's declarations.
   *
   * A different pair starts from "nothing stated": the list on screen belonged
   * to the conversation this document left.
   *
   * @param agentId the agent whose runtime declares skills
   * @param conversationId the conversation the declaration was scoped to
   */
  watch(agentId: string, conversationId: string): void;
  /** Stop following the watched pair; the snapshot returns to "nothing stated". */
  unwatch(): void;
}

/** One message body, as the host's reader posts it. */
interface SkillsStateBody {
  readonly agentId?: unknown;
  readonly conversationId?: unknown;
  readonly homeId?: unknown;
  readonly connectionGeneration?: unknown;
  readonly seq?: unknown;
  readonly reading?: unknown;
  readonly availableSkills?: unknown;
}

/** One accepted state, already narrowed. */
interface AcceptedState {
  readonly binding: SkillsStateBinding;
  readonly seq: number;
  readonly phase: SkillsStatePhase;
  readonly declaration: SkillsDeclaration | null;
}

/**
 * Read one optional string-or-null field.
 *
 * @param value the wire value
 * @returns the string, `null` for an explicit or absent absence, or `undefined`
 *   when the value is some other type
 */
function readOptionalText(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;

  return undefined;
}

/**
 * Read one binding.
 *
 * @param value the wire value
 * @returns the binding, or `undefined` when it is not one
 */
function readBinding(value: unknown): SkillsStateBinding | undefined {
  if (typeof value !== "object" || value === null) return undefined;

  const row = value as Record<string, unknown>;
  const agentId = row["agentId"];
  const conversationId = row["conversationId"];
  const homeId = readOptionalText(row["homeId"]);
  const connectionGeneration = readOptionalText(row["connectionGeneration"]);

  if (typeof agentId !== "string" || agentId === "") return undefined;
  if (typeof conversationId !== "string" || conversationId === "") return undefined;
  if (homeId === undefined || connectionGeneration === undefined) return undefined;

  return { agentId, conversationId, homeId, connectionGeneration };
}

/**
 * Read one declared row.
 *
 * @param value the wire value
 * @returns the row, or `undefined` when one field is not the type the wire names
 */
function readRow(value: unknown): SkillsStateRow | undefined {
  if (typeof value !== "object" || value === null) return undefined;

  const row = value as Record<string, unknown>;
  const id = row["id"];
  const name = row["name"];
  const description = row["description"];
  const source = readOptionalText(row["source"]);
  const path = readOptionalText(row["path"]);

  if (typeof id !== "string" || id === "") return undefined;
  if (typeof name !== "string") return undefined;
  if (typeof description !== "string") return undefined;
  if (source === undefined || path === undefined) return undefined;
  if (source !== null && !(DECLARED_SKILL_SOURCES as readonly string[]).includes(source)) {
    return undefined;
  }

  return { id, name, description, source, path };
}

/**
 * Read the declaration the command surface takes.
 *
 * @param value the wire value
 * @returns the declaration, `null` for "the runtime stated no list", or
 *   `undefined` when the value cannot be read as one
 */
function readDeclaration(value: unknown): SkillsDeclaration | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object") return undefined;

  const body = value as Record<string, unknown>;
  const target = readBinding(body["target"]);
  const skills = body["skills"];
  const repeated = body["repeated"];

  if (target === undefined) return undefined;
  if (!Array.isArray(skills)) return undefined;
  if (!Array.isArray(repeated)) return undefined;
  if (!repeated.every((id: unknown): id is string => typeof id === "string")) return undefined;

  const rows: SkillsStateRow[] = [];

  for (const entry of skills) {
    const row = readRow(entry);

    if (row === undefined) return undefined;

    rows.push(row);
  }

  return {
    target: { agentId: target.agentId, conversationId: target.conversationId },
    skills: rows,
    repeated: [...repeated],
  };
}

/**
 * Whether one declaration states the same rows as another.
 *
 * Compared by content because the runtime restates the whole list: an identity
 * check would make every message a change.
 *
 * @param left the newer declaration
 * @param right the accepted declaration
 * @returns whether they say the same thing
 */
function sameDeclaration(left: SkillsDeclaration | null, right: SkillsDeclaration | null): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  if (left.target.agentId !== right.target.agentId) return false;
  if (left.target.conversationId !== right.target.conversationId) return false;
  if (left.repeated.length !== right.repeated.length) return false;
  if (!left.repeated.every((id, index) => id === right.repeated[index])) return false;
  if (left.skills.length !== right.skills.length) return false;

  return left.skills.every((row, index) => {
    const other = right.skills[index];

    return (
      other !== undefined &&
      row.id === other.id &&
      row.name === other.name &&
      row.description === other.description &&
      row.source === other.source &&
      row.path === other.path
    );
  });
}

/**
 * Whether two snapshots state the same drawing.
 *
 * @param left the newer snapshot
 * @param right the accepted snapshot
 * @returns whether they say the same thing
 */
function sameSnapshot(left: SkillsStateSnapshot, right: SkillsStateSnapshot): boolean {
  if (left.phase !== right.phase) return false;
  if (left.binding === null || right.binding === null) return left.binding === right.binding;
  if (left.binding.agentId !== right.binding.agentId) return false;
  if (left.binding.conversationId !== right.binding.conversationId) return false;
  if (left.binding.homeId !== right.binding.homeId) return false;
  if (left.binding.connectionGeneration !== right.binding.connectionGeneration) return false;

  return sameDeclaration(left.declaration, right.declaration);
}

/**
 * Read one `skills.state` message.
 *
 * The two halves of one message are written by one function in the host's
 * reader, and they agree: a `declared` reading carries a declaration and every
 * other phase carries `null`. A message where they do not agree was not built by
 * that reader, so it is a skew rather than a state this side may draw.
 *
 * @param message the host message, as it arrived
 * @returns the state, or `undefined` when the message is not one this side reads
 */
function readState(message: unknown): AcceptedState | undefined {
  if (typeof message !== "object" || message === null) return undefined;

  const body = message as SkillsStateBody & Record<string, unknown>;

  if (body["kind"] !== "skills.state") return undefined;

  const binding = readBinding(body);
  const seq = body["seq"];
  const reading = body["reading"];
  const declaration = readDeclaration(body["availableSkills"]);

  if (binding === undefined) return undefined;
  if (typeof seq !== "number" || !Number.isInteger(seq) || seq < 0) return undefined;
  if (declaration === undefined) return undefined;
  if (typeof reading !== "object" || reading === null) return undefined;

  const phase = (reading as Record<string, unknown>)["phase"];

  if (typeof phase !== "string") return undefined;
  if (!(SKILLS_STATE_PHASES as readonly string[]).includes(phase)) return undefined;

  const stated = phase === "declared";

  if (stated !== (declaration !== null)) return undefined;

  // The reading is filed under the same binding the message names, or under
  // none when the host has just released it; any other pairing is a half-frame.
  const filed = (reading as Record<string, unknown>)["binding"];

  if (filed !== null && filed !== undefined) {
    const inner = readBinding(filed);

    if (inner === undefined) return undefined;
    if (inner.agentId !== binding.agentId) return undefined;
    if (inner.conversationId !== binding.conversationId) return undefined;
    if (inner.homeId !== binding.homeId) return undefined;
    if (inner.connectionGeneration !== binding.connectionGeneration) return undefined;
  }

  return { binding, seq, phase: phase as SkillsStatePhase, declaration };
}

/** The pair a document follows: the two fields that scope its declarations. */
interface WatchedPair {
  readonly agentId: string;
  readonly conversationId: string;
}

/** One accepted state, kept as the value a rebuilt consumer draws again. */
interface HeldState {
  readonly binding: SkillsStateBinding;
  readonly seq: number;
  readonly phase: SkillsStatePhase;
  readonly declaration: SkillsDeclaration | null;
}

/**
 * Whether one binding belongs to the pair a document follows.
 *
 * @param binding the state's own binding
 * @param pair the pair the document follows
 * @returns whether they name the same agent and conversation
 */
function statedFor(
  binding: { readonly agentId: string; readonly conversationId: string },
  pair: WatchedPair,
): boolean {
  return binding.agentId === pair.agentId && binding.conversationId === pair.conversationId;
}

/**
 * The drawing one accepted state stands for.
 *
 * @param state the accepted state
 * @returns the snapshot the store hands out
 */
function drawingOf(state: HeldState): SkillsStateSnapshot {
  return { binding: state.binding, phase: state.phase, declaration: state.declaration };
}

/**
 * Build one panel's skill reading.
 *
 * @returns the store the composition root hands to the transport host
 */
export function createSkillsStateView(): SkillsStateView {
  let watching: WatchedPair | null = null;
  let accepted = UNSTATED_SKILLS_STATE;
  /** The newest sequence accepted for the watched pair; older states are news. */
  let acceptedSeq = -1;
  /** The last accepted state for the watched pair, kept across a release. */
  let retained: HeldState | null = null;
  /** The newest readable state for a pair this document is not drawing yet. */
  let early: HeldState | null = null;
  const listeners = new Set<() => void>();

  /** Replace the drawing, but only when it changed; then tell the readers. */
  function commit(next: SkillsStateSnapshot): void {
    if (sameSnapshot(next, accepted)) return;

    accepted = next;

    for (const listener of [...listeners]) listener();
  }

  /**
   * Adopt one state as the drawing, and remember it for a rebuilt consumer.
   *
   * @param state the state this document accepts
   */
  function accept(state: HeldState): void {
    acceptedSeq = state.seq;
    retained = state;

    // The whole drawing is replaced. A newer window -- a home switch, or a
    // restarted child -- restates the list, and nothing of the old window's
    // rows is carried into it.
    commit(drawingOf(state));
  }

  /**
   * Hold one state for a pair this document may be asked to draw.
   *
   * Only the newest is kept: the producer numbers its states in one series, so
   * an older arrival cannot be news about the pair the newest one names.
   *
   * @param state the state to hold
   */
  function hold(state: HeldState): void {
    if (early !== null && state.seq <= early.seq) return;

    early = state;
  }

  return {
    getSnapshot(): SkillsStateSnapshot {
      return accepted;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    receive(message: unknown): void {
      const state = readState(message);

      // An unreadable message proves nothing about the runtime: the last good
      // reading stands rather than being cleared by a value nobody understood.
      if (state === undefined) return;

      const held: HeldState = {
        binding: state.binding,
        seq: state.seq,
        phase: state.phase,
        declaration: state.declaration,
      };

      // A binding this document is not drawing is not news about the list on
      // screen. It is held rather than dropped: the host answers an announcement
      // before it publishes the pair, so the state a document most needs can
      // arrive first, and a document cannot ask for it again without making a
      // second request nobody wants. The host clears a released binding by
      // addressing the *previous* pair, so a clear for a pair this document does
      // not show can never empty the new one either.
      if (watching === null || !statedFor(state.binding, watching)) {
        hold(held);

        return;
      }

      // One monotonic series per document: a number that is not larger is older
      // news, whichever window or phase it names.
      if (state.seq <= acceptedSeq) return;

      accept(held);
    },

    watch(agentId: string, conversationId: string): void {
      const pair: WatchedPair = { agentId, conversationId };

      // Following the pair already drawn is not a reset. A consumer that mounts
      // again over the same conversation is a new reader of the same document,
      // and the host will not state the list again because nothing changed.
      if (watching !== null && statedFor(watching, pair)) return;

      watching = pair;
      acceptedSeq = -1;

      const kept = retained !== null && statedFor(retained.binding, pair) ? retained : null;
      const arrived = early !== null && statedFor(early.binding, pair) ? early : null;
      const candidate =
        arrived === null ? kept : kept === null || arrived.seq >= kept.seq ? arrived : kept;

      // The rows on screen belonged to the conversation this document left, so
      // nothing of the previous pair's state is carried across.
      retained = kept;

      if (candidate === null) {
        commit(UNSTATED_SKILLS_STATE);

        return;
      }

      if (candidate === arrived) early = null;

      accept(candidate);
    },

    unwatch(): void {
      watching = null;
      acceptedSeq = -1;

      // The drawing is released because the consumer that asked for it is gone,
      // but the accepted state is kept: the next consumer is a new reader of the
      // same document, and the host still holds the same list.
      commit(UNSTATED_SKILLS_STATE);
    },
  };
}
