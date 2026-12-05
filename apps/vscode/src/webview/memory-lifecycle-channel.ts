/**
 * The memory panel's store-lifecycle channel: what the document sends, what it
 * accepts back, and the facts it keeps for the page.
 *
 * ## Why a channel of its own
 *
 * The page's file reads answer under `memory.page.request`; the lifecycle verbs
 * are their own message kind on the same panel channel, because they answer facts
 * about the store rather than a reading of a file. Keeping them apart means a
 * late listing answer can never be drawn as a remote's state, and the container's
 * read state stays what it was.
 *
 * ## Why a promise per request
 *
 * The page's verbs are asynchronous values, not events. This module keeps one
 * pending entry per request id, resolves it with the answer the host posts, and
 * drops an entry when the scope changes: an answer that outlived its scope is not
 * applied to the new one, exactly as a late file read is dropped.
 *
 * ## What it does not send on its own
 *
 * Nothing. A panel opening reads its folder once, under its claim; the remote's
 * state is read when the reader asks, and after a write settles. A read on every
 * open would be a second engine round trip per claim, and the page's existing
 * read contract is one.
 *
 * ## What a shell without one operation gets
 *
 * The host answers the operations it mounts, and announces which optional ones
 * exist. The seven fixed verbs are always carried; the reset verbs are carried
 * only after the host's capability statement says it has a backup location, so a
 * shell that cannot reset this store draws no reset control — no disabled button
 * pretending the operation exists. The announcement is repeated whenever the
 * document announces itself, the same way the binding statement is.
 *
 * ## What a reset plan is
 *
 * A confirmed reset is decided from a plan the host read without touching the
 * store. The plan travels back under the `reset-plan` outcome of the `plan-reset`
 * request, and the confirmed reset sends that plan back so the host can
 * re-validate the store against it. This module relays both; it composes neither.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type {
  MemoryLifecycleActions,
  MemoryLifecycleFailure,
  MemoryLifecycleFailureCode,
  MemoryLifecycleFacts,
  MemoryLifecycleOutcome,
  MemoryLifecycleResult,
  MemoryResetPlanResult,
  MemoryResetPlanView,
  MemoryScope,
} from "@haruyuki/ui";
import { memoryScopeKeyOf } from "@haruyuki/ui";

/** The panel channel this module needs: one post, one subscription. */
export interface MemoryLifecyclePort {
  post(message: unknown): void;
  subscribe(listener: (message: unknown) => void): () => void;
}

/** The message kind the host answers. */
export const MEMORY_LIFECYCLE_MESSAGE_KIND = "memory.page.lifecycle";

/** The message kind the host announces its optional verbs under. */
export const MEMORY_LIFECYCLE_CAPABILITIES_KIND = "memory.page.lifecycle.capabilities";

/** The verbs this channel can carry; the reset pair needs the host's statement. */
export const MEMORY_LIFECYCLE_CHANNEL_ACTIONS = [
  "enable",
  "disable",
  "sync",
  "plan-reset",
  "reset",
  "remote-status",
  "remote-set",
  "remote-unset",
  "remote-push",
] as const;

/** One verb this channel carries. */
export type MemoryLifecycleChannelAction = (typeof MEMORY_LIFECYCLE_CHANNEL_ACTIONS)[number];

/** What the channel needs. */
export interface MemoryLifecycleChannelOptions {
  readonly port: MemoryLifecyclePort;
  /** The scope the panel is drawing, or `null` before the host states one. */
  readonly scope: MemoryScope | null;
  /** Diagnostic sink; codes only. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The channel's own state: the verbs and the facts they last reported. */
export interface MemoryLifecycleChannel {
  /** The verbs the page may offer, or `undefined` when no scope is drawn. */
  readonly actions: MemoryLifecycleActions | undefined;
  /** The facts the last read or settled request reported. */
  readonly facts: MemoryLifecycleFacts | null;
}

/** The outcome an answer can carry: a settled verb's facts, or a reset plan. */
type ChannelOutcome =
  MemoryLifecycleOutcome | { readonly kind: "reset-plan"; readonly plan: MemoryResetPlanView };

/** The value a pending request settles to. */
type Settled =
  | { readonly ok: true; readonly outcome: ChannelOutcome }
  | { readonly ok: false; readonly failure: MemoryLifecycleFailure };

/** One request this document is waiting on. */
interface Pending {
  readonly resolve: (settled: Settled) => void;
  readonly scopeKey: string;
}

/** The sentence a request the page could not read is drawn with. */
const UNREADABLE_ANSWER_TEXT = "The memory store answer could not be read.";

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns a string or `null` */
function textOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** Read one failure code the host forwarded, or the generic refusal. */
function failureCodeOf(value: unknown): MemoryLifecycleFailureCode {
  switch (value) {
    case "invalid-request":
    case "refused":
    case "permission-denied":
    case "unsupported":
    case "transport":
    case "backup-failed":
    case "backup-unreadable":
    case "target-changed":
    case "unknown":
      return value;
    default:
      return "refused";
  }
}

/** Read the plan a host's `reset-plan` outcome carries. */
function readResetPlan(raw: unknown): MemoryResetPlanView | null {
  if (!isRecord(raw)) return null;

  const agentId = raw["agentId"];
  const backupRoot = raw["backupRoot"];
  const repoPresent = raw["repoPresent"];
  const files = raw["files"];
  const storeEnabled = raw["storeEnabled"];

  if (typeof agentId !== "string" || agentId === "") return null;
  if (typeof backupRoot !== "string" || backupRoot === "") return null;
  if (typeof repoPresent !== "boolean") return null;
  if (files !== null && (typeof files !== "number" || !Number.isSafeInteger(files) || files < 0)) {
    return null;
  }
  if (storeEnabled !== null && typeof storeEnabled !== "boolean") return null;

  return { agentId, repoPresent, files, storeEnabled, backupRoot };
}

/** Read the outcome facts the host forwards. */
function readOutcome(raw: unknown): ChannelOutcome | null {
  if (!isRecord(raw)) return null;
  const kind = raw["kind"];

  switch (kind) {
    case "enabled":
      return { kind: "enabled", memoryDirectory: textOrNull(raw["memoryDirectory"]) };
    case "disabled": {
      const filesKept = raw["filesKept"];
      const gitHistoryKept = raw["gitHistoryKept"];
      const unavailable = raw["unavailable"];
      if (typeof filesKept !== "number" || typeof gitHistoryKept !== "boolean") return null;
      if (!Array.isArray(unavailable)) return null;
      const features: { feature: "reflection" | "memory_sync"; reason: string }[] = [];
      for (const entry of unavailable) {
        if (!isRecord(entry)) return null;
        const feature = entry["feature"];
        const reason = entry["reason"];
        if ((feature !== "reflection" && feature !== "memory_sync") || typeof reason !== "string") {
          return null;
        }
        features.push({ feature, reason });
      }
      const commitsKept = raw["commitsKept"];
      return {
        kind: "disabled",
        memoryDirectory: textOrNull(raw["memoryDirectory"]),
        filesKept,
        gitHistoryKept,
        commitsKept: typeof commitsKept === "number" ? commitsKept : null,
        unavailable: features,
      };
    }
    case "synced": {
      const repoPresent = raw["repoPresent"];
      const initialized = raw["initialized"];
      const dirtyFiles = raw["dirtyFiles"];
      const commits = raw["commits"];
      const problems = raw["problems"];
      if (
        typeof repoPresent !== "boolean" ||
        typeof initialized !== "boolean" ||
        typeof dirtyFiles !== "number" ||
        typeof commits !== "number" ||
        !Array.isArray(problems)
      ) {
        return null;
      }
      return {
        kind: "synced",
        memoryDirectory: textOrNull(raw["memoryDirectory"]),
        repoPresent,
        initialized,
        head: textOrNull(raw["head"]),
        branch: textOrNull(raw["branch"]),
        dirtyFiles,
        commits,
        problems: problems.filter((item): item is string => typeof item === "string"),
      };
    }
    case "reset-plan": {
      const plan = readResetPlan(raw["plan"]);
      return plan === null ? null : { kind: "reset-plan", plan };
    }
    case "reset": {
      const backupPath = raw["backupPath"];
      const filesRemoved = raw["filesRemoved"];
      const initialized = raw["initialized"];
      const filesCopied = raw["filesCopied"];
      if (backupPath !== null && typeof backupPath !== "string") return null;
      if (
        typeof filesRemoved !== "number" ||
        typeof initialized !== "boolean" ||
        typeof filesCopied !== "number"
      ) {
        return null;
      }
      return {
        kind: "reset",
        memoryDirectory: textOrNull(raw["memoryDirectory"]),
        backupPath,
        filesRemoved,
        initialized,
        engineBackupPath: textOrNull(raw["engineBackupPath"]),
        filesCopied,
      };
    }
    case "remote": {
      const configured = raw["configured"];
      const repoPresent = raw["repoPresent"];
      const pushLog = raw["pushLog"];
      if (typeof configured !== "boolean" || typeof repoPresent !== "boolean") return null;
      return {
        kind: "remote",
        configured,
        url: textOrNull(raw["url"]),
        pushLog: typeof pushLog === "string" ? pushLog : "",
        repoPresent,
      };
    }
    case "remote-set":
      return { kind: "remote-set", url: textOrNull(raw["url"]) };
    case "remote-unset": {
      const cleared = raw["cleared"];
      return typeof cleared === "boolean"
        ? { kind: "remote-unset", cleared, previousUrl: textOrNull(raw["previousUrl"]) }
        : null;
    }
    case "remote-push": {
      const ok = raw["ok"];
      const output = raw["output"];
      return typeof ok === "boolean" && typeof output === "string"
        ? {
            kind: "remote-push",
            ok,
            branch: textOrNull(raw["branch"]),
            url: textOrNull(raw["url"]),
            output,
          }
        : null;
    }
    default:
      return null;
  }
}

/**
 * Drive the panel's lifecycle requests over the page's channel.
 *
 * @param options the channel, the drawn scope and an optional sink
 * @returns the verbs and the facts they reported
 */
export function useMemoryLifecycleChannel(
  options: MemoryLifecycleChannelOptions,
): MemoryLifecycleChannel {
  const { port, scope } = options;
  const [facts, setFacts] = useState<MemoryLifecycleFacts | null>(null);
  const [resetAvailable, setResetAvailable] = useState(false);
  const pending = useRef(new Map<string, Pending>());
  const sequence = useRef(0);
  const scopeRef = useRef<MemoryScope | null>(scope);
  // The channel and the sink are values a caller may spell inline. Keeping the
  // latest one in a ref means an inline object cannot re-run the requests effect
  // (and therefore cannot post the same read again on every render).
  const portRef = useRef(port);
  const logRef = useRef(options.log);

  portRef.current = port;
  logRef.current = options.log;

  const log = useCallback((code: string, detail?: Record<string, unknown>): void => {
    logRef.current?.(code, detail);
  }, []);

  scopeRef.current = scope;
  const scopeKey = scope === null ? "" : memoryScopeKeyOf(scope);

  /** Send one request and settle with the host's answer, or a transport failure. */
  const request = useCallback(
    (
      action: MemoryLifecycleChannelAction,
      payload?: { readonly url?: string; readonly plan?: MemoryResetPlanView },
    ): Promise<Settled> => {
      const current = scopeRef.current;

      if (current === null) {
        log("memory.lifecycle.no-scope");

        return Promise.resolve({
          ok: false as const,
          failure: {
            code: "transport" as const,
            message: "The memory page has no confirmed scope, so nothing was sent.",
          },
        });
      }

      sequence.current += 1;
      const requestId = `${action}-${String(sequence.current)}`;
      const key = memoryScopeKeyOf(current);

      return new Promise<Settled>((resolve) => {
        pending.current.set(requestId, { resolve, scopeKey: key });

        portRef.current.post({
          kind: MEMORY_LIFECYCLE_MESSAGE_KIND,
          requestId,
          action,
          ...(payload?.url === undefined ? {} : { url: payload.url }),
          ...(payload?.plan === undefined ? {} : { plan: payload.plan }),
        });
      });
    },
    [log],
  );

  // A scope change settles every request still out with a failure instead of
  // leaving its promise hanging: the page must be able to draw an answer, and the
  // answer is that the request is no longer about what is on screen. The late
  // answer itself is then dropped by the scope check in the subscription.
  useEffect(() => {
    const previous = pending.current;
    pending.current = new Map();

    for (const entry of previous.values()) {
      entry.resolve({
        ok: false,
        failure: {
          code: "refused",
          message: "The memory page changed scope while the request was out, so it was dropped.",
        },
      });
    }

    setFacts(null);
  }, [scopeKey]);

  // The host's answers, matched by request id and checked against the scope they
  // were read under. The capability statement is not tied to a request: it says
  // what this build mounts, so it is kept as its own state.
  useEffect(() => {
    return portRef.current.subscribe((message) => {
      if (!isRecord(message)) return;

      if (message["kind"] === MEMORY_LIFECYCLE_CAPABILITIES_KIND) {
        const available = message["reset"];
        if (typeof available === "boolean") setResetAvailable(available);

        return;
      }

      const requestId = message["requestId"];
      if (typeof requestId !== "string") return;
      const entry = pending.current.get(requestId);
      if (entry === undefined) return;

      const answerScope = message["scope"];

      if (
        !isRecord(answerScope) ||
        memoryScopeKeyOf(answerScope as unknown as MemoryScope) !== entry.scopeKey
      ) {
        log("memory.lifecycle.late-answer");
        return;
      }

      pending.current.delete(requestId);

      if (message["kind"] === "memory.page.failed") {
        const failure = message["failure"];
        entry.resolve({
          ok: false,
          failure: {
            code: failureCodeOf(isRecord(failure) ? failure["code"] : undefined),
            message:
              isRecord(failure) && typeof failure["message"] === "string"
                ? failure["message"]
                : "The memory store request was refused.",
          },
        });

        return;
      }

      if (message["kind"] !== MEMORY_LIFECYCLE_MESSAGE_KIND) {
        entry.resolve({
          ok: false,
          failure: { code: "unknown", message: UNREADABLE_ANSWER_TEXT },
        });

        return;
      }

      const outcome = readOutcome(message["outcome"]);

      if (outcome === null) {
        log("memory.lifecycle.unreadable-answer");
        entry.resolve({
          ok: false,
          failure: { code: "unknown", message: UNREADABLE_ANSWER_TEXT },
        });

        return;
      }

      entry.resolve({ ok: true, outcome });

      // A plan is about a confirmation, not about the store's drawn facts.
      if (outcome.kind !== "reset-plan") {
        setFacts((previous) => factsAfter(outcome, previous));
      }
    });
    // The channel is read through the ref: the subscription is for this
    // document's lifetime, and an inline channel object changes identity on every
    // render without that meaning a new channel.
  }, [log]);

  const actions = useMemo<MemoryLifecycleActions | undefined>(() => {
    if (scope === null) return undefined;

    type MutableActions = {
      -readonly [K in keyof MemoryLifecycleActions]: MemoryLifecycleActions[K];
    };

    const verbs: MutableActions = {
      enable: async (): Promise<MemoryLifecycleResult> => toResult(await request("enable")),
      disable: async (): Promise<MemoryLifecycleResult> => toResult(await request("disable")),
      sync: async (): Promise<MemoryLifecycleResult> => toResult(await request("sync")),
      remoteStatus: async (): Promise<MemoryLifecycleResult> =>
        toResult(await request("remote-status")),
      remoteSet: async (url: string): Promise<MemoryLifecycleResult> =>
        toResult(await request("remote-set", { url })),
      remoteUnset: async (): Promise<MemoryLifecycleResult> =>
        toResult(await request("remote-unset")),
      remotePush: async (): Promise<MemoryLifecycleResult> =>
        toResult(await request("remote-push")),
    };

    // Only a host that announced a backup location gets the reset pair, so the
    // page draws no control for an operation this build cannot perform.
    if (resetAvailable) {
      verbs.planReset = async (): Promise<MemoryResetPlanResult> =>
        toPlan(await request("plan-reset"));
      verbs.reset = async (plan: MemoryResetPlanView): Promise<MemoryLifecycleResult> =>
        toResult(await request("reset", { plan }));
    }

    return verbs;
  }, [request, resetAvailable, scope]);

  return { actions, facts };
}

/** Turn one settled request into the page's result arm. */
function toResult(settled: Settled): MemoryLifecycleResult {
  if (!settled.ok) return { ok: false, failure: settled.failure };

  return settled.outcome.kind === "reset-plan"
    ? { ok: false, failure: { code: "unknown", message: UNREADABLE_ANSWER_TEXT } }
    : { ok: true, outcome: settled.outcome };
}

/** Turn one settled plan request into the page's plan result arm. */
function toPlan(settled: Settled): MemoryResetPlanResult {
  if (!settled.ok) return { ok: false, failure: settled.failure };
  if (settled.outcome.kind !== "reset-plan") {
    return { ok: false, failure: { code: "unknown", message: UNREADABLE_ANSWER_TEXT } };
  }

  return { ok: true, plan: settled.outcome.plan };
}

/** Merge one settled outcome into the facts the page draws. */
function factsAfter(
  outcome: MemoryLifecycleOutcome,
  facts: MemoryLifecycleFacts | null,
): MemoryLifecycleFacts {
  const base: MemoryLifecycleFacts = facts ?? {
    memoryDirectory: null,
    filesKept: null,
    gitHistoryKept: null,
    commitsKept: null,
    unavailable: [],
    remote: null,
    lastBackupPath: null,
  };

  switch (outcome.kind) {
    case "enabled":
      return { ...base, memoryDirectory: outcome.memoryDirectory };
    case "disabled":
      return {
        ...base,
        memoryDirectory: outcome.memoryDirectory,
        filesKept: outcome.filesKept,
        gitHistoryKept: outcome.gitHistoryKept,
        commitsKept: outcome.commitsKept,
        unavailable: outcome.unavailable,
      };
    case "synced":
      return { ...base, memoryDirectory: outcome.memoryDirectory };
    case "reset":
      return {
        ...base,
        memoryDirectory: outcome.memoryDirectory,
        lastBackupPath: outcome.backupPath,
      };
    case "remote":
      return {
        ...base,
        remote: {
          configured: outcome.configured,
          url: outcome.url,
          pushLog: outcome.pushLog,
          repoPresent: outcome.repoPresent,
        },
      };
    case "remote-set":
      return {
        ...base,
        remote: {
          configured: outcome.url !== null,
          url: outcome.url,
          pushLog: base.remote?.pushLog ?? "",
          repoPresent: base.remote?.repoPresent ?? false,
        },
      };
    case "remote-unset":
      return {
        ...base,
        remote: {
          configured: false,
          url: null,
          pushLog: base.remote?.pushLog ?? "",
          repoPresent: base.remote?.repoPresent ?? false,
        },
      };
    case "remote-push":
      return {
        ...base,
        remote: {
          configured: base.remote?.configured ?? true,
          url: outcome.url,
          pushLog: outcome.output,
          repoPresent: base.remote?.repoPresent ?? true,
        },
      };
  }
}
