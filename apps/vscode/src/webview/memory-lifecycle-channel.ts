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
 * ## What a shell without one operation gets
 *
 * The host answers the operations it mounts. This build's editor panel mounts
 * every lifecycle verb except a reset, because a reset needs a host-owned backup
 * directory the panel is not handed. The verbs object therefore carries no
 * `reset`, and the shared page draws no reset control — no disabled button
 * pretending the operation exists.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type {
  MemoryLifecycleActions,
  MemoryLifecycleFailure,
  MemoryLifecycleFacts,
  MemoryLifecycleOutcome,
  MemoryLifecycleResult,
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

/** The verbs this channel carries. A reset is deliberately absent. */
export const MEMORY_LIFECYCLE_CHANNEL_ACTIONS = [
  "enable",
  "disable",
  "sync",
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

/** The value a pending request settles to. */
type Settled =
  | { readonly ok: true; readonly outcome: MemoryLifecycleOutcome }
  | { readonly ok: false; readonly failure: MemoryLifecycleFailure };

/** One request this document is waiting on. */
interface Pending {
  readonly resolve: (settled: Settled) => void;
  readonly scopeKey: string;
}

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Read the remote facts the host forwards. */
function readOutcome(raw: unknown): MemoryLifecycleOutcome | null {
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

/** @param value any value @returns a string or `null` */
function textOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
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
    (action: MemoryLifecycleChannelAction, url?: string): Promise<Settled> => {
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
          ...(url === undefined ? {} : { url }),
        });
      });
    },
    [log],
  );

  // One remote read per scope, so the page can state the configured remote
  // before the reader asks. A refusal leaves it unstated rather than invented.
  useEffect(() => {
    // A scope change settles every request still out with a failure instead of
    // leaving its promise hanging: the page must be able to draw an answer, and
    // the answer is that the request is no longer about what is on screen. The
    // late answer itself is then dropped by the scope check below.
    for (const entry of pending.current.values()) {
      entry.resolve({
        ok: false,
        failure: {
          code: "refused",
          message: "The memory page changed scope while the request was out, so it was dropped.",
        },
      });
    }
    pending.current.clear();
    setFacts(null);

    if (scope === null) return;

    void request("remote-status").then((settled) => {
      if (scopeRef.current === null) return;
      if (memoryScopeKeyOf(scopeRef.current) !== scopeKey) return;
      setFacts(
        settled.ok
          ? {
              memoryDirectory:
                settled.outcome.kind === "enabled" || settled.outcome.kind === "disabled"
                  ? settled.outcome.memoryDirectory
                  : null,
              filesKept: null,
              gitHistoryKept: null,
              commitsKept: null,
              unavailable: [],
              remote:
                settled.outcome.kind === "remote"
                  ? {
                      configured: settled.outcome.configured,
                      url: settled.outcome.url,
                      pushLog: settled.outcome.pushLog,
                      repoPresent: settled.outcome.repoPresent,
                    }
                  : null,
              lastBackupPath: null,
            }
          : null,
      );
    });
  }, [scopeKey, scope, request]);

  // The host's answers, matched by request id and checked against the scope they
  // were read under.
  useEffect(() => {
    return portRef.current.subscribe((message) => {
      if (!isRecord(message)) return;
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
            code: "refused",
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
          failure: { code: "unknown", message: "The memory store answer could not be read." },
        });

        return;
      }

      const outcome = readOutcome(message["outcome"]);

      if (outcome === null) {
        log("memory.lifecycle.unreadable-answer");
        entry.resolve({
          ok: false,
          failure: { code: "unknown", message: "The memory store answer could not be read." },
        });

        return;
      }

      entry.resolve({ ok: true, outcome });
      setFacts((previous) => factsAfter(outcome, previous));
    });
    // The channel is read through the ref: the subscription is for this
    // document's lifetime, and an inline channel object changes identity on every
    // render without that meaning a new channel.
  }, [log]);

  const actions = useMemo<MemoryLifecycleActions | undefined>(() => {
    if (scope === null) return undefined;

    return {
      enable: async (): Promise<MemoryLifecycleResult> => toResult(await request("enable")),
      disable: async (): Promise<MemoryLifecycleResult> => toResult(await request("disable")),
      sync: async (): Promise<MemoryLifecycleResult> => toResult(await request("sync")),
      remoteStatus: async (): Promise<MemoryLifecycleResult> =>
        toResult(await request("remote-status")),
      remoteSet: async (url: string): Promise<MemoryLifecycleResult> =>
        toResult(await request("remote-set", url)),
      remoteUnset: async (): Promise<MemoryLifecycleResult> =>
        toResult(await request("remote-unset")),
      remotePush: async (): Promise<MemoryLifecycleResult> =>
        toResult(await request("remote-push")),
    };
  }, [request, scope]);

  return { actions, facts };
}

/** Turn one settled request into the page's result arm. */
function toResult(settled: Settled): MemoryLifecycleResult {
  return settled.ok
    ? { ok: true, outcome: settled.outcome }
    : { ok: false, failure: settled.failure };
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
    default:
      return base;
  }
}
