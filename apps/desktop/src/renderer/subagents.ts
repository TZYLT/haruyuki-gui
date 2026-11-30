/**
 * The subagent runs of the conversation on screen: a reading, pulled by name.
 *
 * Why this is a pull and NOT a subscription
 *   `entity.subagents` is one of the three selectors the protocol declares as on
 *   demand (`ON_DEMAND_SELECTORS` in the core's session wiring, next to the
 *   `emitView` early return): its value grows with what the engine has written
 *   rather than with what the reader has on screen, so a subscription to it is
 *   recorded and then **never pushed**. A reader that subscribed here would look
 *   exactly like the queued-count reader and would silently never update. The
 *   value is asked for with `session.select` and answered once on
 *   `session.result`.
 *
 *   **Do not "fix" this into a subscription.** If the selector ever leaves
 *   `ON_DEMAND_SELECTORS`, a `session.view` arm can be added beside the answer
 *   path below -- but the pull stays, because the first reading of a conversation
 *   is not pushed either way.
 *
 * Why the answer is correlated and not just received
 *   A one-shot answer carries no instance id and no watcher, so nothing will ever
 *   correct it. Two reads can be outstanding at once -- a conversation switch and
 *   a turn that just ended -- and the engine is free to answer them in either
 *   order. Only the answer to the newest question may be applied; anything else
 *   is a reply to a question the reader has moved on from, and applying it would
 *   put one conversation's delegation on another's page. `session-select.ts` owns
 *   that rule; this module owns the reading.
 *
 * Why "no answer yet" is `null` and not `[]`
 *   An empty list is the engine saying nothing was delegated, which is a real
 *   answer the anchor draws nothing for. Before the first answer there is no
 *   answer at all, and a store that started at `[]` would be handing the page a
 *   claim nobody made -- which is why the host omits the prop for it.
 *
 * Why a conversation change clears the reading
 *   The selector is scoped by conversation, and a window outlives the conversation
 *   it first named. Keeping the previous runs while the new question is in flight
 *   would show this reader delegation from a conversation they can no longer see,
 *   and a stale line looks exactly like a right one. Asking again about the *same*
 *   conversation is the opposite case: the reading stays on screen and is
 *   replaced when the answer lands, so a turn that ends does not make the line
 *   blink.
 *
 * Why a refusal and an unreadable value both leave the reading absent
 *   `ok: false` is a selector refusal (an unknown selector, bad params, an
 *   unavailable store), not a delegation that did not happen. A value this side
 *   cannot read is a version skew. Both are recorded, and neither becomes `[]`.
 */

import type { SubagentEntity } from "@haruyuki/protocol";

import { createSelectReader, type SelectReader } from "./session-select.js";

/** The selector this module asks for, as the protocol spells it. */
export const SUBAGENTS_SELECTOR = "entity.subagents";

/**
 * The instance id the window's subagent reads are made under.
 *
 * One per window, like the other session readers: a select does not need an
 * instance to be answered, but naming the window keeps every request this shell
 * sends spelled the same way, so a support log reads one vocabulary.
 */
export const SUBAGENTS_INSTANCE_ID = "window-subagents";

/** The four statuses the entity declares; anything else is not one. */
const SUBAGENT_STATUSES: ReadonlySet<string> = new Set([
  "pending",
  "running",
  "completed",
  "error",
]);

/** The runs of one conversation, or `null` while the engine has not answered. */
export type SubagentsReading = readonly SubagentEntity[] | null;

/** The one member of the preload surface this module uses. */
export interface SubagentsBridgeSurface {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** What the store needs; every field is already true before it is built. */
export interface SubagentsStoreOptions {
  /** The preload's bridge, or `null` when it did not load. */
  readonly bridge: SubagentsBridgeSurface | null;
  /** The window's instance name, stated on every request frame. */
  readonly instanceId: string;
  /** Diagnostic sink; codes only. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The store the bridge writes into and the host reads. */
export interface SubagentsStore {
  /** The runs right now, or `null` while the engine has not answered. */
  get(): SubagentsReading;
  /** Called after each change; returns the unsubscribe handle. */
  subscribe(listener: () => void): () => void;
  /** Apply one control-channel payload; anything that is not our answer is ignored. */
  receive(payload: string): void;
  /**
   * Follow one conversation: clear the reading and ask once.
   *
   * A different conversation clears first, because its runs are not this one's.
   * The same conversation keeps what is on screen and asks again, which is what a
   * turn end does.
   */
  watch(conversationId: string): void;
  /** Ask again about the conversation being watched, keeping the reading. */
  refresh(): void;
  /** Release the reading: nothing is being watched. */
  clear(): void;
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns the string, or `null` when it is not one */
function textOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * @param value any value
 * @returns the number, or `null` when it is not one -- never a stand-in zero
 */
function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Read an `entity.subagents` value into the runs a page draws.
 *
 * The value crossed a process boundary as JSON, so it is narrowed rather than
 * trusted. A value that is not an array is not an empty delegation: it is the
 * shape this side could not read, and `null` says so.
 *
 * @param value the answer's `value`
 * @returns the runs, or `null` when the value is not a list of runs
 */
export function readSubagents(value: unknown): SubagentsReading {
  if (!Array.isArray(value)) return null;

  const rows: SubagentEntity[] = [];

  for (const raw of value) {
    if (!isRecord(raw)) return null;

    const subagentId = raw["subagentId"];
    const status = raw["status"];

    // The two fields that identify a run and say what it is doing. Without them
    // the row cannot be filed or drawn, and a guessed status would be a statement
    // about a run nobody made.
    if (typeof subagentId !== "string" || subagentId === "") return null;
    if (typeof status !== "string" || !SUBAGENT_STATUSES.has(status)) return null;

    rows.push({
      subagentId,
      parentAgentId: textOrNull(raw["parentAgentId"]),
      conversationId: textOrNull(raw["conversationId"]),
      type: textOrNull(raw["type"]),
      description: textOrNull(raw["description"]),
      // The set above is the entity's own closed union, so this narrowing is the
      // check that just ran rather than an assertion about it.
      status: status as SubagentEntity["status"],
      totalTokens: numberOrNull(raw["totalTokens"]),
      durationMs: numberOrNull(raw["durationMs"]),
      error: textOrNull(raw["error"]),
    });
  }

  return Object.freeze(rows);
}

/** One run's printable identity, for the "did this change" comparison. */
function runKey(run: SubagentEntity): string {
  return [
    run.subagentId,
    run.parentAgentId ?? "",
    run.conversationId ?? "",
    run.type ?? "",
    run.description ?? "",
    run.status,
    String(run.totalTokens),
    String(run.durationMs),
    run.error ?? "",
  ].join("\u0000");
}

/**
 * Whether two readings say the same thing.
 *
 * Compared field by field because the store's snapshot identity is what re-renders
 * the page: an answer that repeats what is already on screen must not cost a
 * render.
 *
 * @param a one reading
 * @param b the other
 * @returns whether the page would draw the same thing
 */
export function sameSubagents(a: SubagentsReading, b: SubagentsReading): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (a.length !== b.length) return false;

  return a.every((run, index) => {
    const other = b[index];

    return other !== undefined && runKey(run) === runKey(other);
  });
}

/**
 * Build the desktop's subagent store.
 *
 * @param options the bridge, the instance name and the log sink
 * @returns the store, ready to be handed to the session-facts boundary
 */
export function createSubagentsStore(options: SubagentsStoreOptions): SubagentsStore {
  const log = options.log ?? ((): void => undefined);

  let held: SubagentsReading = null;
  let watched: string | null = null;

  const listeners = new Set<() => void>();

  const reader: SelectReader = createSelectReader({
    bridge: options.bridge,
    instanceId: options.instanceId,
    tag: "subagents",
    ...(options.log === undefined ? {} : { log: options.log }),
  });

  /** Publish a new reading, but only when it differs. */
  function commit(next: SubagentsReading): void {
    if (sameSubagents(next, held)) return;

    held = next;

    for (const listener of [...listeners]) listener();
  }

  return {
    get(): SubagentsReading {
      return held;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    receive(payload: string): void {
      reader.receive(payload);
    },

    watch(conversationId: string): void {
      const switched = watched !== conversationId;

      watched = conversationId;

      if (switched) {
        // A different conversation's runs are not this one's, and its answer has
        // not arrived: the reading goes back to unknown rather than keeping a
        // stranger's delegation on screen. The switch also retires every question
        // still in flight, so a late answer cannot land on the new page.
        reader.cancel();
        commit(null);
      }

      reader.ask(SUBAGENTS_SELECTOR, { conversationId }, (answer) => {
        if (watched !== conversationId) return;

        if (!answer.ok) {
          // A refusal is a selector answer, not "no subagents": the last reading
          // stands and the key stays absent while nothing has been read.
          log("SUBAGENTS_REFUSED", { code: answer.code });

          return;
        }

        const next = readSubagents(answer.value);

        if (next === null) {
          log("SUBAGENTS_UNREADABLE", {});

          return;
        }

        commit(next);
      });
    },

    refresh(): void {
      if (watched === null) return;

      const conversationId = watched;

      reader.ask(SUBAGENTS_SELECTOR, { conversationId }, (answer) => {
        if (watched !== conversationId) return;
        if (!answer.ok) {
          log("SUBAGENTS_REFUSED", { code: answer.code });

          return;
        }

        const next = readSubagents(answer.value);

        if (next === null) {
          log("SUBAGENTS_UNREADABLE", {});

          return;
        }

        commit(next);
      });
    },

    clear(): void {
      if (watched === null) return;

      watched = null;
      reader.cancel();

      // Nothing is being watched, so nothing is known.
      commit(null);
    },
  };
}
