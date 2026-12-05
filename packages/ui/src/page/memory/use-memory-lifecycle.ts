/**
 * The memory page's lifecycle controls: which confirmation is open, which
 * request is in flight, and the sentence the last request left behind.
 *
 * ## Why confirmation lives here rather than in the host
 *
 * A reset replaces the store and a remote write changes where the agent pushes.
 * Both are confirmed in place before anything is sent; the confirmation belongs
 * to the page because it is a decision the reader makes about what is drawn.
 * The hook keeps one armed verb and one in-flight request at a time, so a double
 * click cannot become two resets, and a cancelled confirmation sends nothing.
 *
 * ## Why a reset is planned before it is confirmed
 *
 * The confirmation states the agent, what the reset replaces and where the copy
 * goes. Those are facts about the store, so they come from the host's plan read,
 * not from the page's guess. Arming the reset therefore reads the plan first; a
 * plan failure is drawn as a failure and leaves nothing armed.
 *
 * ## Why a settled answer can be dropped
 *
 * A host may switch the home, the agent or the connection while a request is in
 * flight. The answer then describes a store the page no longer draws, so it is
 * dropped exactly as a late read is dropped: the notice would otherwise name one
 * agent's backup path under another agent's page. The guard compares the scope
 * key the request was sent under with the key on screen when it settles.
 *
 * ## Why a settled answer still asks the host to re-read
 *
 * The answer says what the request reported, not what the folder now holds. The
 * hook draws those facts and asks the host to re-read the list, so a re-enabled
 * store's files come from a read rather than from the enable receipt. A shell
 * with no reload verb keeps the receipt's own facts, which is what keeps a
 * disabled store from being drawn as an empty folder.
 */

import { useRef, useState } from "react";

import type {
  MemoryLifecycleActions,
  MemoryLifecycleFacts,
  MemoryLifecycleNotice,
  MemoryLifecycleOutcome,
  MemoryLifecycleResult,
  MemoryLifecycleState,
  MemoryLifecycleArmedVerb,
  MemoryLifecycleVerb,
  MemoryResetPlanResult,
  MemoryResetPlanView,
} from "./lifecycle.js";
import { memoryScopeKeyOf } from "./memory-state.js";
import type { MemoryScope } from "./types.js";

/** The page state the hook reads. */
export interface MemoryLifecycleHookInput {
  readonly scope: MemoryScope;
  readonly actions: MemoryLifecycleActions | undefined;
  /**
   * Re-read the folder listing, when the host has a reload verb.
   *
   * A settled enable, disable or reset changes what the folder means, so the
   * page asks for a fresh read instead of trusting the receipt: a re-enabled
   * store shows its original files because they were read, not because the
   * enable answer said so.
   */
  readonly reload?: () => void;
}

/** The state the panel draws. */
interface LifecycleLocalState {
  /** The confirmation that is open, or `null`. */
  readonly armed: MemoryLifecycleArmedVerb | null;
  /** The request that is in flight, or `null`. */
  readonly busy: MemoryLifecycleVerb | null;
  /** Whether the reset's plan is being read. */
  readonly planning: boolean;
  /** The plan the reset confirmation is decided from, or `null`. */
  readonly plan: MemoryResetPlanView | null;
  /** The scope key the notice belongs to. */
  readonly noticeScope: string;
  /** The sentence the last request left behind, or `null`. */
  readonly notice: MemoryLifecycleNotice | null;
  /** The facts the last settled request reported, or `null`. */
  readonly outcome: MemoryLifecycleOutcome | null;
  /** The facts a silent read-back reported after a settled request, or `null`. */
  readonly factsOutcome: MemoryLifecycleOutcome | null;
}

const IDLE: LifecycleLocalState = {
  armed: null,
  busy: null,
  planning: false,
  plan: null,
  noticeScope: "",
  notice: null,
  outcome: null,
  factsOutcome: null,
};

/** What the panel draws for the lifecycle controls. */
export interface MemoryLifecycleController {
  /** The confirmation that is open, or `null`. */
  readonly armed: MemoryLifecycleArmedVerb | null;
  /** The request in flight, or `null`. */
  readonly busy: MemoryLifecycleVerb | null;
  /** Whether the reset's plan is being read. */
  readonly planning: boolean;
  /** The plan the open reset confirmation states, or `null`. */
  readonly plan: MemoryResetPlanView | null;
  /** The sentence the last request left behind, or `null`. */
  readonly notice: MemoryLifecycleNotice | null;
  /** The facts the last settled request reported, or `null`. */
  readonly outcome: MemoryLifecycleOutcome | null;
  /**
   * The facts the store currently stands at.
   *
   * A remote write is followed by a silent status read, so the remote drawn after
   * it comes from the same source that accepted the write rather than from the
   * write's own receipt. That read reports facts, not a notice, so it lands here
   * and the receipt stays on screen.
   */
  readonly factsOutcome: MemoryLifecycleOutcome | null;
  /** The URL the remote field holds. */
  readonly remoteUrl: string;
  /** Replace the URL the remote field holds. */
  readonly setRemoteUrl: (value: string) => void;
  /** Open the confirmation for one verb, or read the reset's plan first. */
  readonly arm: (verb: MemoryLifecycleArmedVerb) => void;
  /** Close the open confirmation without sending anything. */
  readonly keep: () => void;
  /** Send the armed verb exactly once. */
  readonly confirm: () => void;
  /** Read the remote status from the same source that writes it. */
  readonly readRemote: () => void;
  /** Re-read the store's position without changing it. */
  readonly sync: () => void;
  /** Enable the store. */
  readonly enable: () => void;
  /** Dismiss the notice. */
  readonly dismissNotice: () => void;
}

/** Read a thrown value as a failure sentence. */
function failureOf(error: unknown): MemoryLifecycleNotice {
  return {
    kind: "failed",
    failure: { code: "transport", message: error instanceof Error ? error.message : String(error) },
  };
}

/**
 * Drive the memory page's lifecycle controls.
 *
 * @param input the page's scope and the injected verbs
 * @returns the controller the panel draws
 */
export function useMemoryLifecycle(input: MemoryLifecycleHookInput): MemoryLifecycleController {
  const [state, setState] = useState<LifecycleLocalState>(IDLE);
  const [remoteUrl, setRemoteUrl] = useState("");
  const stateRef = useRef(state);
  const inFlight = useRef(false);
  const currentScope = useRef("");
  const reloadRef = useRef(input.reload);

  reloadRef.current = input.reload;

  stateRef.current = state;
  const scopeKey = memoryScopeKeyOf(input.scope);
  currentScope.current = scopeKey;

  /** Whether the scope the request was sent under is still the one on screen. */
  function stillOnScreen(sentUnder: string): boolean {
    return sentUnder === currentScope.current;
  }

  /** Send one verb and record what it reported, unless the scope moved. */
  function send(verb: MemoryLifecycleVerb, request: () => Promise<MemoryLifecycleResult>): void {
    if (inFlight.current) return;
    inFlight.current = true;
    const sentUnder = scopeKey;
    setState((previous) => ({ ...previous, armed: null, plan: null, busy: verb }));

    void (async (): Promise<void> => {
      let notice: MemoryLifecycleNotice;
      try {
        const result = await request();
        notice = result.ok
          ? { kind: "settled", outcome: result.outcome }
          : { kind: "failed", failure: result.failure };
      } catch (error) {
        notice = failureOf(error);
      }

      inFlight.current = false;
      setState((previous) =>
        stillOnScreen(sentUnder)
          ? {
              ...previous,
              busy: null,
              noticeScope: sentUnder,
              notice,
              outcome: notice.kind === "settled" ? notice.outcome : null,
              factsOutcome: notice.kind === "settled" ? notice.outcome : null,
            }
          : // The scope moved while the request was out: the answer is about a
            // store this page no longer draws, so it is dropped.
            { ...previous, busy: null },
      );

      // A state change makes the folder mean something else, so the page reads
      // it again rather than leaving the old listing under the new state.
      if (
        stillOnScreen(sentUnder) &&
        notice.kind === "settled" &&
        (notice.outcome.kind === "enabled" ||
          notice.outcome.kind === "disabled" ||
          notice.outcome.kind === "reset")
      ) {
        reloadRef.current?.();
      }

      // A remote write is followed by the status read, so the remote drawn after
      // it is what the engine now reports rather than the write's own echo.
      if (
        stillOnScreen(sentUnder) &&
        notice.kind === "settled" &&
        (notice.outcome.kind === "remote-set" ||
          notice.outcome.kind === "remote-unset" ||
          notice.outcome.kind === "remote-push") &&
        input.actions?.remoteStatus !== undefined
      ) {
        void input.actions.remoteStatus().then((readBack) => {
          if (!readBack.ok) return;
          setState((previous) =>
            stillOnScreen(sentUnder) ? { ...previous, factsOutcome: readBack.outcome } : previous,
          );
        });
      }
    })();
  }

  /** Open the confirmation for one verb. */
  function arm(verb: MemoryLifecycleArmedVerb): void {
    if (inFlight.current) return;

    if (verb !== "reset") {
      setState((previous) => (previous.armed === null ? { ...previous, armed: verb } : previous));
      return;
    }

    const actions = input.actions;
    if (actions?.planReset === undefined || actions.reset === undefined) return;

    const sentUnder = scopeKey;
    inFlight.current = true;
    setState((previous) => ({ ...previous, planning: true, armed: null, plan: null }));

    void (async (): Promise<void> => {
      let answered: MemoryResetPlanResult;
      try {
        answered = await actions.planReset!();
      } catch (error) {
        inFlight.current = false;
        setState((previous) =>
          stillOnScreen(sentUnder)
            ? { ...previous, planning: false, noticeScope: sentUnder, notice: failureOf(error) }
            : { ...previous, planning: false },
        );
        return;
      }

      inFlight.current = false;
      setState((previous) => {
        if (!stillOnScreen(sentUnder)) return { ...previous, planning: false };
        return answered.ok
          ? { ...previous, planning: false, armed: "reset", plan: answered.plan }
          : {
              ...previous,
              planning: false,
              noticeScope: sentUnder,
              notice: { kind: "failed", failure: answered.failure },
            };
      });
    })();
  }

  /** Close the open confirmation without sending anything. */
  function keep(): void {
    setState((previous) => ({ ...previous, armed: null, plan: null }));
  }

  /** Send the armed verb exactly once. */
  function confirm(): void {
    const actions = input.actions;
    const armed = stateRef.current.armed;
    if (actions === undefined || armed === null || inFlight.current) return;

    switch (armed) {
      case "reset": {
        const reset = actions.reset;
        const plan = stateRef.current.plan;
        if (reset !== undefined && plan !== null) send("reset", () => reset(plan));
        return;
      }
      case "remote-set": {
        const url = remoteUrl.trim();
        const remoteSet = actions.remoteSet;
        if (remoteSet !== undefined && url !== "") send("remote-set", () => remoteSet(url));
        return;
      }
      case "remote-unset": {
        const remoteUnset = actions.remoteUnset;
        if (remoteUnset !== undefined) send("remote-unset", remoteUnset);
        return;
      }
      case "remote-push": {
        const remotePush = actions.remotePush;
        if (remotePush !== undefined) send("remote-push", remotePush);
        return;
      }
      case "disable": {
        const disable = actions.disable;
        if (disable !== undefined) send("disable", disable);
        return;
      }
    }
  }

  /** Read the remote status: a read, so it is sent without a confirmation. */
  function readRemote(): void {
    const actions = input.actions;
    if (actions?.remoteStatus === undefined || inFlight.current) return;
    send("remote-status", actions.remoteStatus);
  }

  /** Re-read the store's position without changing it. */
  function sync(): void {
    const actions = input.actions;
    if (actions?.sync === undefined || inFlight.current) return;
    send("sync", actions.sync);
  }

  /** Enable the store. */
  function enable(): void {
    const actions = input.actions;
    if (actions?.enable === undefined || inFlight.current) return;
    send("enable", actions.enable);
  }

  /** Dismiss the notice. */
  function dismissNotice(): void {
    setState((previous) => ({ ...previous, notice: null }));
  }

  return {
    armed: state.armed,
    busy: state.busy,
    planning: state.planning,
    plan: state.plan,
    notice: state.noticeScope === scopeKey ? state.notice : null,
    outcome: state.noticeScope === scopeKey ? state.outcome : null,
    factsOutcome: state.noticeScope === scopeKey ? state.factsOutcome : null,
    remoteUrl,
    setRemoteUrl,
    arm,
    keep,
    confirm,
    readRemote,
    sync,
    enable,
    dismissNotice,
  };
}

/** The outcome a settled notice carries, or `null`. */
export function memoryLifecycleOutcomeOf(
  notice: MemoryLifecycleNotice | null,
): MemoryLifecycleOutcome | null {
  return notice?.kind === "settled" ? notice.outcome : null;
}

/**
 * Merge one settled outcome into the facts the panel draws.
 *
 * A settled request answers facts about the store that no list read can
 * reconstruct — what a disable kept, which backup a reset wrote, what the remote
 * now is — so the panel draws them until the host's next read replaces the
 * facts.
 *
 * @param outcome the facts the request reported, or `null`
 * @param facts the facts drawn now
 * @returns the facts to draw
 */
export function memoryLifecycleFactsOf(
  outcome: MemoryLifecycleOutcome | null,
  facts: MemoryLifecycleFacts | null,
): MemoryLifecycleFacts | null {
  const base: MemoryLifecycleFacts = facts ?? {
    memoryDirectory: null,
    filesKept: null,
    gitHistoryKept: null,
    commitsKept: null,
    unavailable: [],
    remote: null,
    lastBackupPath: null,
  };
  if (outcome === null) return facts;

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

/**
 * The state a settled outcome proves, or `null` when it proves none.
 *
 * A reset or an enable that succeeded proves the store is on; a disable proves
 * it is off. A sync, a remote read or a failed request proves nothing about the
 * flag, so the state stays what the last read said.
 *
 * @param outcome the settled request's facts
 * @returns the state to draw, or `null`
 */
export function memoryLifecycleStateOfOutcome(
  outcome: MemoryLifecycleOutcome | null,
): MemoryLifecycleState | null {
  if (outcome === null) return null;

  switch (outcome.kind) {
    case "enabled":
      return { kind: "enabled", memoryDirectory: outcome.memoryDirectory };
    case "disabled":
      return {
        kind: "disabled",
        memoryDirectory: outcome.memoryDirectory,
        filesKept: outcome.filesKept,
        gitHistoryKept: outcome.gitHistoryKept,
        commitsKept: outcome.commitsKept,
        unavailable: outcome.unavailable,
      };
    case "reset":
      return { kind: "enabled", memoryDirectory: outcome.memoryDirectory };
    default:
      return null;
  }
}
