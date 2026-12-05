/**
 * Task-reference resolution for every `/schedule` subcommand that names a task.
 *
 * The order is the engine's own: exact id, then the 8-character short id every
 * row prints, then the exact name. Names are not unique in the store, so a name
 * that matches more than one task is refused rather than guessed; the same holds
 * for the unlikely short-id collision. Full ids are the unambiguous handle, and
 * matching is exact and case-sensitive.
 *
 * This module is pure: it reads no clock, sends nothing, and the list it resolves
 * against is the agent-scoped list the engine already returned. A reference the
 * page could draw must be resolvable here, or `show`/`run`/`pause`/`resume`/
 * `delete`/`logs` would ask the engine for an id the user never saw.
 */

import type { ScheduleTaskView } from "./schedule-codec.js";

/** Hex length of the short id every schedule surface prints. */
export const SCHEDULE_SHORT_ID_LENGTH = 8;

/** The short form of one task id, as every schedule row prints it. */
export function scheduleShortId(id: string): string {
  return id.length > SCHEDULE_SHORT_ID_LENGTH ? id.slice(0, SCHEDULE_SHORT_ID_LENGTH) : id;
}

/** How a task reference matched; reported so a page can explain the hit. */
export type ScheduleRefMatch = "id" | "short-id" | "name";

/** The result of resolving a user-typed reference against a task list. */
export type ScheduleRefResolution =
  | {
      readonly kind: "resolved";
      readonly task: ScheduleTaskView;
      readonly matchedBy: ScheduleRefMatch;
    }
  | { readonly kind: "not-found"; readonly ref: string }
  | {
      readonly kind: "ambiguous";
      readonly ref: string;
      readonly matchedBy: "short-id" | "name";
      readonly candidates: readonly ScheduleTaskView[];
    };

/**
 * Resolve a user-typed task reference: exact id, then short id, then exact name.
 *
 * @param tasks the agent-scoped list the reference is resolved against
 * @param ref what the user typed
 * @returns the one task, or why no single task was chosen
 */
export function resolveScheduleTaskRef(
  tasks: readonly ScheduleTaskView[],
  ref: string,
): ScheduleRefResolution {
  const wanted = ref.trim();
  if (wanted === "") {
    return { kind: "not-found", ref };
  }
  const byId = tasks.find((task) => task.id === wanted);
  if (byId !== undefined) {
    return { kind: "resolved", task: byId, matchedBy: "id" };
  }
  const byShortId = tasks.filter((task) => scheduleShortId(task.id) === wanted);
  if (byShortId.length === 1) {
    const task = byShortId[0];
    if (task !== undefined) {
      return { kind: "resolved", task, matchedBy: "short-id" };
    }
  }
  if (byShortId.length > 1) {
    return { kind: "ambiguous", ref: wanted, matchedBy: "short-id", candidates: byShortId };
  }
  const byName = tasks.filter((task) => task.name === wanted);
  if (byName.length === 1) {
    const task = byName[0];
    if (task !== undefined) {
      return { kind: "resolved", task, matchedBy: "name" };
    }
  }
  if (byName.length > 1) {
    return { kind: "ambiguous", ref: wanted, matchedBy: "name", candidates: byName };
  }
  return { kind: "not-found", ref: wanted };
}
