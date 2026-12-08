/**
 * Tracks the latest TurnEntity for the conversation shown in the side rail
 * using one-shot `entity.turns` pulls via `session.select`.
 */

import type { TurnEntity, UsageSnapshot } from "@haruyuki/protocol";

import { createSelectReader, type SelectReader } from "./session-select.js";

export const TURNS_SELECTOR = "entity.turns";

export interface LatestTurnBridgeSurface {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

export interface LatestTurnStoreOptions {
  readonly bridge: LatestTurnBridgeSurface | null;
  readonly instanceId: string;
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

export interface LatestTurnStore {
  get(): TurnEntity | null;
  subscribe(listener: () => void): () => void;
  receive(payload: string): void;
  watch(conversationId: string): void;
  refresh(): void;
  clear(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOptionalCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function readLatestTurn(value: unknown): TurnEntity | null {
  if (!Array.isArray(value)) return null;

  for (let index = value.length - 1; index >= 0; index -= 1) {
    const raw = value[index];
    if (!isRecord(raw)) continue;

    const turnRef = raw["turnRef"];
    const conversationId = raw["conversationId"];
    const open = raw["open"];
    const startedAt = raw["startedAt"];
    const incomplete = raw["incomplete"];
    if (
      typeof turnRef !== "string" ||
      turnRef === "" ||
      typeof conversationId !== "string" ||
      typeof open !== "boolean" ||
      typeof startedAt !== "number" ||
      !Number.isFinite(startedAt) ||
      typeof incomplete !== "boolean"
    ) {
      continue;
    }

    const turnId = typeof raw["turnId"] === "string" ? raw["turnId"] : null;
    const runId = typeof raw["runId"] === "string" ? raw["runId"] : null;
    const stopReason = typeof raw["stopReason"] === "string" ? raw["stopReason"] : null;
    const finishedAt =
      typeof raw["finishedAt"] === "number" && Number.isFinite(raw["finishedAt"])
        ? raw["finishedAt"]
        : null;
    const blocks = Array.isArray(raw["blocks"])
      ? raw["blocks"].filter((b): b is string => typeof b === "string")
      : [];
    const usage = isRecord(raw["usage"]) ? (raw["usage"] as UsageSnapshot) : null;
    const steps = readOptionalCount(raw["steps"]);
    const inputTokens = readOptionalCount(raw["inputTokens"]);
    const outputTokens = readOptionalCount(raw["outputTokens"]);
    const reasoningTokens = readOptionalCount(raw["reasoningTokens"]);

    return Object.freeze({
      turnRef,
      turnId,
      runId,
      conversationId,
      stopReason,
      open,
      blocks,
      usage,
      ...(steps === undefined ? {} : { steps }),
      ...(inputTokens === undefined ? {} : { inputTokens }),
      ...(outputTokens === undefined ? {} : { outputTokens }),
      ...(reasoningTokens === undefined ? {} : { reasoningTokens }),
      incomplete,
      startedAt,
      finishedAt,
    });
  }

  return null;
}

function sameTurn(left: TurnEntity | null, right: TurnEntity | null): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return (
    left.turnRef === right.turnRef &&
    left.open === right.open &&
    left.startedAt === right.startedAt &&
    left.finishedAt === right.finishedAt &&
    left.steps === right.steps &&
    left.inputTokens === right.inputTokens &&
    left.outputTokens === right.outputTokens &&
    left.reasoningTokens === right.reasoningTokens &&
    left.blocks.length === right.blocks.length &&
    left.usage === right.usage
  );
}

export function createLatestTurnStore(options: LatestTurnStoreOptions): LatestTurnStore {
  const log = options.log ?? ((): void => undefined);
  let held: TurnEntity | null = null;
  let watched: string | null = null;
  const listeners = new Set<() => void>();

  const reader: SelectReader = createSelectReader({
    bridge: options.bridge,
    instanceId: options.instanceId,
    tag: "rail-turns",
    ...(options.log === undefined ? {} : { log: options.log }),
  });

  function commit(next: TurnEntity | null): void {
    if (sameTurn(next, held)) return;
    held = next;
    for (const listener of [...listeners]) listener();
  }

  function askFor(conversationId: string): void {
    reader.ask(TURNS_SELECTOR, { conversationId }, (answer) => {
      if (watched !== conversationId) return;
      if (!answer.ok) {
        log("RAIL_TURNS_REFUSED", { code: answer.code });
        return;
      }
      commit(readLatestTurn(answer.value));
    });
  }

  return {
    get(): TurnEntity | null {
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
        reader.cancel();
        commit(null);
      }
      askFor(conversationId);
    },
    refresh(): void {
      if (watched === null) return;
      askFor(watched);
    },
    clear(): void {
      if (watched === null) return;
      watched = null;
      reader.cancel();
      commit(null);
    },
  };
}
