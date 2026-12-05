/**
 * The store's state, derived from the page's own inputs.
 *
 * This is separate from `./lifecycle` on purpose: that module is a plain table of
 * facts and verbs with no imports, which is what lets `./types` name its
 * lifecycle members without a module cycle. The derivation needs the page's
 * scope, link and readings, so it lives beside them instead.
 */

import { memoryBlockOf } from "./memory-state.js";
import type { MemoryLifecycleFacts, MemoryLifecycleState } from "./lifecycle.js";
import type { MemoryLink, MemoryListState, MemoryReadings, MemoryScope } from "./types.js";

/**
 * Derive the store's state from the page's own inputs.
 *
 * A blocked scope wins over everything: a page with no agent, a cleared scope or
 * a dropped link has no store to describe. Otherwise the list read's own flag
 * decides, and a flag the engine did not report leaves the state unknown.
 *
 * @param input the scope, link, readings and the last lifecycle facts
 * @returns the state the panel draws
 */
export function memoryLifecycleStateOf(input: {
  readonly scope: MemoryScope;
  readonly link: MemoryLink;
  readonly readings: MemoryReadings;
  readonly list: MemoryListState;
  readonly facts: MemoryLifecycleFacts | null;
}): MemoryLifecycleState {
  const block = memoryBlockOf(input.scope, input.link, input.readings);
  if (block.kind === "disconnected") return { kind: "blocked", reason: "disconnected" };
  if (block.kind === "no-agent") return { kind: "blocked", reason: "no-agent" };
  if (block.kind === "cleared") return { kind: "blocked", reason: "cleared" };

  if (input.list.kind !== "ready") return { kind: "unknown" };

  const reading = input.list.reading;
  const directory = input.facts?.memoryDirectory ?? null;
  if (reading.memfsEnabled === true) return { kind: "enabled", memoryDirectory: directory };
  if (reading.memfsEnabled === false) {
    return {
      kind: "disabled",
      memoryDirectory: directory,
      filesKept: input.facts?.filesKept ?? null,
      gitHistoryKept: input.facts?.gitHistoryKept ?? null,
      commitsKept: input.facts?.commitsKept ?? null,
      unavailable: input.facts?.unavailable ?? [],
    };
  }
  return { kind: "unknown" };
}
