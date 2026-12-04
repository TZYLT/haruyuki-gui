/**
 * The window's reading of the skills a runtime stated for the conversation it
 * shows.
 *
 * Why this is a projection of the real selector
 *   The declarations arrive on the runtime's device frames and are folded by the
 *   session store into `view.availableSkills`, scoped to one agent and one
 *   conversation. That selector is the only source this module reads. A catalog
 *   folded here from raw frames would be a second answer to "what did this
 *   runtime state", and the two would disagree the first time a reload moved one
 *   of them. So this module submits the same `session.subscribe` a page submits,
 *   keeps the newest answer it has applied, and republishes what the selector
 *   answered.
 *
 * Why the binding is the window's and not the page's
 *   A page can only say which conversation it draws. It cannot say which engine
 *   home that conversation was read under, which activation of it the window is
 *   on, or which agent owns it: those are facts the composition root settled when
 *   it bound the runtime. The page shows a list, so it may name a target, but a
 *   target it names is compared with the binding this window confirmed before
 *   anything is drawn, and a reading for another pair is not this window's.
 *
 * The four answers a surface must tell apart
 *   `unstated` is "nothing has been stated for this target yet"; `declared` is
 *   the runtime's own list; `withdrawn` is a reading this window held that was
 *   taken away (a reload, or a connection boundary); `unreadable` is a value that
 *   cannot be read at all. They are kept apart because a surface that drew them
 *   the same way would tell a reader the agent has no skills when it may simply
 *   not have answered -- and an empty `declared` list is a fifth reading, "this
 *   runtime stated none", which only the runtime's own empty list means.
 *
 * When a reading is cleared
 *   A reload, a home switch, a bind to another target and a reconnect all end the
 *   reading that belonged to the old moment. The window calls {@link clear} or
 *   {@link watch} at that instant; both empty the list synchronously rather than
 *   waiting for a frame that may never come, so no skill from the previous
 *   connection is drawn on the new one. The core's own connection boundary also
 *   withdraws the catalog and re-answers every live subscription with `null`,
 *   which this module reads as `withdrawn`; the two paths agree instead of
 *   competing.
 *
 * What this module deliberately does not own
 *   No socket, no channel literal for a command, no timer, no retry, no poll and
 *   no second catalog. A frame for another instance, another selector, an older
 *   revision or another target is ignored, and a broken value is not a
 *   withdrawal: the last good reading stands.
 */

import { BRIDGE_CHANNEL_NAMES } from "../shared/bridge.js";

/** The selector this module subscribes to, as the protocol spells it. */
const AVAILABLE_SKILLS_SELECTOR = "view.availableSkills";

/** The four places the runtime discovers skills, as the wire spells them. */
export const DECLARED_SKILL_SOURCES = ["bundled", "global", "agent", "project"] as const;

/** One discovery source a declaration can name. */
export type DeclaredSkillSource = (typeof DECLARED_SKILL_SOURCES)[number];

/** One declared skill, as this window is willing to draw it. */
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

/** One target, as the page names it. */
export interface AvailableSkillsTarget {
  readonly agentId: string;
  readonly conversationId: string;
}

/**
 * The confirmed binding a reading is filed under.
 *
 * Every field is the host's own fact. The pair is what the selector is scoped by;
 * the home and its activation are what the window settled when it bound the
 * runtime. They are carried rather than recomputed: a reader that derived them
 * from the ids would be inventing a second answer to "which engine is this".
 *
 * The shape is structurally the shell's session command binding, so the
 * composition root can pass the binding it already holds without a translation.
 */
export interface AvailableSkillsBinding extends AvailableSkillsTarget {
  /** The engine home the window reads, or `null` when this build cannot name it. */
  readonly homeId: string | null;
  /** Which activation of that home the window is serving, or `null`. */
  readonly connectionGeneration: string | null;
}

/**
 * Which of the four readings one target is in.
 *
 * `declared` with an empty list is the runtime's own statement that it offers
 * none; it is not interchangeable with `unstated`.
 */
export type AvailableSkillsPhase = "unstated" | "declared" | "withdrawn" | "unreadable";

/** One target's projection: what the runtime stated, or what is known instead. */
export interface AvailableSkillsView {
  /** The binding the projection was filed under, or `null` before one is watched. */
  readonly binding: AvailableSkillsBinding | null;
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

/** Before anything is known about a target. */
export const EMPTY_AVAILABLE_SKILLS_VIEW: AvailableSkillsView = Object.freeze({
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
 * Only a `declared` projection is a declaration. `withdrawn` and `unstated` are
 * absences the surface words itself, and `unreadable` proves nothing about the
 * target, so none of the three is handed on as if the runtime had stated zero.
 *
 * @param view the projection being drawn
 * @returns the target, rows and repeated ids, when the runtime stated them
 */
export function availableSkillsOf(view: AvailableSkillsView): {
  readonly target: AvailableSkillsTarget;
  readonly skills: readonly DeclaredSkillRow[];
  readonly repeated: readonly string[];
} | null {
  if (view.phase !== "declared" || view.target === null) {
    return null;
  }

  return { target: view.target, skills: view.skills, repeated: view.repeated };
}

/** What the shell hands this module; every member is the shell's own channel. */
export interface AvailableSkillsWiringOptions {
  /** The preload bridge's `invoke`, or `null` when it did not load. */
  readonly invoke: ((channel: string, payload?: unknown) => Promise<unknown>) | null;
  /** The instance id these subscriptions belong to. */
  readonly instanceId: string;
  /** Diagnostic sink; codes only. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The handle a skill surface holds. */
export interface WorkspaceAvailableSkills {
  /** The current projection for the watched target. */
  view(): AvailableSkillsView;
  /** Watch for projection changes; the current projection is not re-delivered. */
  subscribe(listener: () => void): () => void;
  /** Apply one `session.view` payload; anything else is ignored. */
  receive(payload: string): void;
  /** Follow one binding; a different binding replaces the subscription and clears. */
  watch(binding: AvailableSkillsBinding): void;
  /** Empty the projection synchronously, keeping the subscription and the binding. */
  clear(): void;
  /** Release the subscription, keeping the last projection. */
  unwatch(): void;
}

/** One `session.view` body, as the core sends it. */
interface SessionViewBody {
  readonly instanceId?: unknown;
  readonly selector?: unknown;
  readonly revision?: unknown;
  readonly value?: unknown;
}

/** A correlation id; the core does not answer a subscription on it. */
let nextRequest = 0;

/** @returns a fresh id for one request frame */
function nextRequestId(): string {
  nextRequest += 1;

  return `available-skills-${String(nextRequest)}`;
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
 * Read one declared skill, or `null` when it is not a row this window can draw.
 *
 * The session store normalizes these already; this is the renderer's own defence
 * against a value that crossed a process boundary and may not be what the store
 * promised. A row without an id and a name is not a skill, and showing it would
 * put a name the runtime never stated in front of the reader.
 *
 * @param raw one element of the snapshot's `skills`
 * @returns the declaration, or `null`
 */
function readSkillRow(raw: unknown): DeclaredSkillRow | null {
  const record = asRecord(raw);

  if (record === null) {
    return null;
  }

  const id = record["id"];
  const name = record["name"];
  const description = record["description"];

  if (!isText(id) || !isText(name) || typeof description !== "string") {
    return null;
  }

  const source = record["source"];
  const path = record["path"];

  if (source !== null && !isSource(source)) {
    return null;
  }

  if (path !== null && typeof path !== "string") {
    return null;
  }

  return { id, name, description, source: source === null ? null : source, path };
}

/** One target's projection, or "could not read it". */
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
 * A `null` value is the runtime's "nothing stated for this target", which is a
 * fact about the target. An unreadable value proves nothing and is reported
 * separately, because clearing the rows on it would revoke declarations the
 * runtime may still hold.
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

  if (!isText(agentId) || !isText(conversationId)) {
    return { kind: "unreadable" };
  }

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

/** @param a one binding @param b another @returns whether they name the same moment */
function sameBinding(a: AvailableSkillsBinding, b: AvailableSkillsBinding): boolean {
  return (
    a.agentId === b.agentId &&
    a.conversationId === b.conversationId &&
    a.homeId === b.homeId &&
    a.connectionGeneration === b.connectionGeneration
  );
}

/** @param a one projection @param b another @returns whether they draw the same */
function sameView(a: AvailableSkillsView, b: AvailableSkillsView): boolean {
  if (a.phase !== b.phase || a.connection !== b.connection) return false;

  if (a.target === null || b.target === null) {
    if (a.target !== b.target) return false;
  } else if (
    a.target.agentId !== b.target.agentId ||
    a.target.conversationId !== b.target.conversationId
  ) {
    return false;
  }

  if (a.binding !== null && b.binding !== null && !sameBinding(a.binding, b.binding)) return false;
  if ((a.binding === null) !== (b.binding === null)) return false;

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
 * Build the workspace's available-skill surface.
 *
 * @param options the bridge, the instance id and the log sink
 * @returns the handle, ready to be handed to the skill surface
 */
export function createWorkspaceAvailableSkills(
  options: AvailableSkillsWiringOptions,
): WorkspaceAvailableSkills {
  const log = options.log ?? ((): void => undefined);

  let watched: AvailableSkillsBinding | null = null;
  let held: AvailableSkillsView = EMPTY_AVAILABLE_SKILLS_VIEW;
  /** The highest revision applied, so a late frame cannot go back. */
  let seen = -1;

  const listeners = new Set<() => void>();

  /** Publish a new projection, but only when it differs. */
  function commit(next: AvailableSkillsView): void {
    if (sameView(next, held)) return;

    held = next;

    for (const listener of [...listeners]) listener();
  }

  /** Send one request frame, or report that there was nowhere to send it. */
  function submit(frame: string): void {
    if (options.invoke === null) {
      log("availableSkills.noBridge", {});
      return;
    }

    void options.invoke(BRIDGE_CHANNEL_NAMES.frameSubmit, frame).catch(() => {
      // A subscription that did not leave leaves the projection unstated, and the
      // next binding change re-sends it. There is nothing to show: "no skills"
      // and "the request did not go" draw the same list, and a notice for the
      // second would cry wolf after a reload.
      log("availableSkills.submitFailed", {});
    });
  }

  /** Build the frame text for one subscribe/unsubscribe pair. */
  function frameOf(
    type: "session.subscribe" | "session.unsubscribe",
    binding: AvailableSkillsBinding | null,
  ): string {
    return JSON.stringify({
      v: 1,
      ch: "control",
      seq: 0,
      t: type,
      body: {
        instanceId: options.instanceId,
        selector: AVAILABLE_SKILLS_SELECTOR,
        params:
          binding === null
            ? {}
            : { agentId: binding.agentId, conversationId: binding.conversationId },
      },
      reqId: nextRequestId(),
    });
  }

  /** The projection with the rows emptied, keeping the binding it was filed under. */
  function emptied(
    binding: AvailableSkillsBinding | null,
    phase: AvailableSkillsPhase,
  ): AvailableSkillsView {
    return {
      binding,
      phase,
      connection: null,
      target: null,
      skills: Object.freeze([]),
      repeated: Object.freeze([]),
    };
  }

  return {
    view(): AvailableSkillsView {
      return held;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    receive(payload: string): void {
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
      if (view.instanceId !== options.instanceId) return;

      const revision = view.revision;

      if (typeof revision !== "number") return;

      // A frame older than one already applied is a reordering, not news:
      // applying it would put a withdrawn declaration back.
      if (revision < seen) return;

      const reading = readSnapshot(view.value);

      if (reading.kind === "unreadable") {
        // A broken value is a version skew, not a statement of zero. The last
        // good reading stands; only a window that never had one says so.
        log("availableSkills.unreadable", {});

        if (held.phase === "unstated") {
          commit(emptied(watched, "unreadable"));
        }

        return;
      }

      seen = revision;

      if (reading.kind === "none") {
        // The core withdraws the catalog on a connection boundary and re-answers
        // every live subscription; a `null` after a held list is that
        // withdrawal, not a target that never stated anything.
        commit(emptied(watched, held.phase === "declared" ? "withdrawn" : "unstated"));

        return;
      }

      // The selector restates the target it was scoped to. A reading for another
      // pair is not this window's and must not replace what it is drawing.
      if (
        watched === null ||
        reading.target.agentId !== watched.agentId ||
        reading.target.conversationId !== watched.conversationId
      ) {
        return;
      }

      commit({
        binding: watched,
        phase: "declared",
        connection: reading.connection,
        target: reading.target,
        skills: reading.skills,
        repeated: reading.repeated,
      });
    },

    watch(binding: AvailableSkillsBinding): void {
      if (watched !== null && sameBinding(watched, binding)) {
        return;
      }

      if (watched !== null) {
        submit(frameOf("session.unsubscribe", null));
      }

      watched = {
        agentId: binding.agentId,
        conversationId: binding.conversationId,
        homeId: binding.homeId,
        connectionGeneration: binding.connectionGeneration,
      };
      seen = -1;

      // The previous binding's list is not this binding's, so it goes before the
      // new subscription is sent rather than when the first answer arrives.
      commit(emptied(watched, "unstated"));

      submit(frameOf("session.subscribe", watched));
    },

    clear(): void {
      // The subscription stays open: the shell calls this when the moment the
      // reading belonged to has ended (a reload or a rebuilt document), and the
      // core's next answer refills it. Clearing without waiting for a frame is
      // what keeps a skill from the old moment off the new one.
      if (held.phase === "unstated" && held.skills.length === 0) return;

      seen = -1;
      commit(emptied(watched, "unstated"));
    },

    unwatch(): void {
      if (watched === null) return;

      submit(frameOf("session.unsubscribe", null));
      watched = null;
    },
  };
}
