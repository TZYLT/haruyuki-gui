/**
 * Shared fixtures for the session-settings action suites.
 *
 * The sender, the change stream and the hand-fired timers are the same three
 * seams every case drives, and the status payload is the same measured shape.
 * Keeping them here, rather than once per suite, is what lets a second suite add
 * one scenario without copying a hundred lines of harness: the cold-channel
 * regression and the action suite must exercise the same request, the same
 * decode and the same clock.
 *
 * This module is not a test file. It is imported by the suites and typechecked
 * with them; a test file imports it exactly as production imports a collaborator.
 */

import type { MergerChange } from "../../merge/types.js";
import { createSessionSettings } from "./conversation-settings.js";
import type { SessionSettingsTimers } from "./conversation-settings.js";
import type { EngineClientErrorCode } from "./errors";
import type { CommandRequest, CommandResult, RuntimeScope } from "./types";

/** The one pair every fixture is bound to. */
export const SCOPE = { agentId: "agent-a", conversationId: "conversation-a" } as const;

/** The same pair in the wire's spelling. */
export const RUNTIME: RuntimeScope = {
  agent_id: SCOPE.agentId,
  conversation_id: SCOPE.conversationId,
};

/** A read of {@link SCOPE} in generation 1. */
export const READ = { scope: SCOPE, generation: 1 } as const;

/** The measured catalogue: five ids, one of them `auto`. */
export const CATALOGUE = [
  { id: "auto", label: "Auto" },
  { id: "letta", label: "Letta" },
  { id: "none", label: "None" },
  { id: "default", label: "Default" },
  { id: "codex", label: "Codex" },
] as const;

/** One device payload with everything readable, unless overridden. */
export function payloadOf(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    current_permission_mode: "standard",
    current_working_directory: "C:\\work",
    cwd_revision: 1,
    permission_rules: [{ rule: "Bash(ls:*)", type: "allow", scope: "project" }],
    available_toolsets: CATALOGUE,
    current_toolset_preference: "auto",
    current_toolset: "default",
    ...overrides,
  };
}

/** A merged device change for {@link SCOPE}, or for `conversationId` when given. */
export function statusChange(
  overrides: Record<string, unknown> = {},
  conversationId: string = SCOPE.conversationId,
): MergerChange {
  return {
    kind: "state.device",
    authorAgentId: SCOPE.agentId,
    runtimeAgentId: SCOPE.agentId,
    subagentId: null,
    conversationId,
    at: 1,
    // The frame's own type name is not spelled here: the decoder branches on the
    // merged change's kind, and this directory's scan rejects wire vocabulary.
    value: {
      device_status: payloadOf(overrides),
      runtime: { agent_id: RUNTIME.agent_id, conversation_id: conversationId },
      event_seq: 9,
      idempotency_key: "status-9",
    },
  };
}

/** One answered reply. */
export function answered(data: unknown): CommandResult {
  return { ok: true, data, raw: data };
}

/** One refused reply, classified by the engine client's own code. */
export function refused(code: EngineClientErrorCode, engineText?: string): CommandResult {
  return {
    ok: false,
    error: {
      code,
      detail: `the channel reported ${code}`,
      ...(engineText === undefined ? {} : { engineText }),
    },
  };
}

interface PendingRequest {
  readonly request: CommandRequest;
  readonly settle: (result: CommandResult) => void;
}

/** A sender whose replies the test decides, one request at a time. */
export function createSender() {
  const requests: CommandRequest[] = [];
  const pending: PendingRequest[] = [];

  return {
    requests,
    sent: (index: number): CommandRequest => {
      const request = requests[index];

      if (request === undefined) {
        throw new Error(`no request was sent at index ${String(index)}`);
      }

      return request;
    },
    send: (request: CommandRequest): Promise<CommandResult> =>
      new Promise<CommandResult>((resolve) => {
        requests.push(request);
        pending.push({ request, settle: resolve });
      }),
    answerNext: (result: CommandResult): void => {
      const entry = pending.shift();

      if (entry === undefined) {
        throw new Error("no request was waiting for an answer");
      }

      entry.settle(result);
    },
    pendingCount: (): number => pending.length,
  };
}

/** The recording sender type the suites pass around. */
export type RecordingSender = ReturnType<typeof createSender>;

/** A change stream the test feeds. */
export function createChanges() {
  const listeners = new Set<(change: MergerChange) => void>();

  return {
    changes: {
      subscribe: (callback: (change: MergerChange) => void): (() => void) => {
        listeners.add(callback);

        return () => {
          listeners.delete(callback);
        };
      },
    },
    emit: (change: MergerChange): void => {
      for (const listener of [...listeners]) {
        listener(change);
      }
    },
    subscribers: (): number => listeners.size,
  };
}

/** The recording change-stream type the suites pass around. */
export type RecordingChanges = ReturnType<typeof createChanges>;

/** Timers the test fires by hand, recording the delay each wait asked for. */
export function createTimers() {
  let next = 1;
  const queued = new Map<number, { readonly fire: () => void; readonly ms: number }>();

  const timers: SessionSettingsTimers = {
    setTimeout: (callback, ms) => {
      const id = next;
      next += 1;
      queued.set(id, { fire: callback, ms });

      return id;
    },
    clearTimeout: (handle) => {
      queued.delete(handle as number);
    },
  };

  return {
    timers,
    fireAll: (): void => {
      for (const [id, entry] of [...queued]) {
        queued.delete(id);
        entry.fire();
      }
    },
    delays: (): readonly number[] => [...queued.values()].map((entry) => entry.ms),
    queued: (): number => queued.size,
  };
}

/** The hand-fired clock type the suites pass around. */
export type TestClock = ReturnType<typeof createTimers>;

/** Let every pending microtask run. */
export async function flush(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

/** A complete harness: a recording sender, a change stream and test timers. */
export function harness() {
  const sender = createSender();
  const stream = createChanges();
  const clock = createTimers();
  const actions = createSessionSettings({
    send: sender.send,
    changes: stream.changes,
    timers: clock.timers,
  });

  return { actions, sender, stream, clock };
}
