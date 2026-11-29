/**
 * Created-agent markers survive a process restart. A new agent has no runtime
 * until first bind, so record the ID before exposing it and remove it only
 * after the starting tier is verified. An unreadable store cannot establish
 * whether an agent still needs initialization.
 */

import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";

/** One agent's marker state as this store can report it. */
export type PendingAgentState = "pending" | "configured" | "unreadable";

export interface PendingAgents {
  read(agentId: string): Promise<PendingAgentState>;
  add(agentId: string): Promise<boolean>;
  clear(agentId: string): Promise<boolean>;
}

/**
 * The send-path question, answered closed on an unreadable store.
 *
 * A store that cannot be read cannot prove an agent is configured. Treating
 * that as "not pending" would let the ordinary Composer bind the agent with no
 * mode and adopt the engine's default, which is the exact state the marker
 * exists to prevent. Only a positive `configured` answer lets a send through.
 *
 * @param pending the process's marker store
 * @returns a predicate that is true for pending and for unreadable markers
 */
export function createAgentPendingProbe(
  pending: PendingAgents,
): (agentId: string) => Promise<boolean> {
  return async (agentId) => (await pending.read(agentId)) !== "configured";
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Build the serialized marker store owned by this process. */
export function createPendingAgents(file: string): PendingAgents {
  let cache: Set<string> | null = null;
  let tail: Promise<void> = Promise.resolve();

  function serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = tail.then(operation);
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async function load(): Promise<Set<string> | null> {
    if (cache !== null) return cache;

    try {
      const raw = JSON.parse(await readFile(file, "utf8")) as unknown;
      const pending = recordOf(raw)?.["pending"];

      if (!Array.isArray(pending) || pending.some((id) => typeof id !== "string")) return null;

      cache = new Set(pending as string[]);
    } catch (error: unknown) {
      if (recordOf(error)?.["code"] !== "ENOENT") return null;
      cache = new Set();
    }

    return cache;
  }

  function update(agentId: string, pending: boolean): Promise<boolean> {
    return serialize(async () => {
      const known = await load();

      if (known === null) return false;
      if (known.has(agentId) === pending) return true;

      const next = new Set(known);
      if (pending) next.add(agentId);
      else next.delete(agentId);

      const temporary = `${file}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify({ pending: [...next].sort() }, null, 2) + "\n", {
          encoding: "utf8",
          flag: "wx",
          flush: true,
        });
        await rename(temporary, file);
      } catch {
        await rm(temporary, { force: true }).catch(() => undefined);
        return false;
      }

      cache = next;
      return true;
    });
  }

  return {
    read: (agentId) =>
      serialize(async (): Promise<PendingAgentState> => {
        const known = await load();
        if (known === null) return "unreadable";
        return known.has(agentId) ? "pending" : "configured";
      }),
    add: (agentId) => update(agentId, true),
    clear: (agentId) => update(agentId, false),
  };
}
