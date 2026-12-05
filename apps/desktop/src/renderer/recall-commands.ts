/**
 * The recall family's command section: the four words the engine already backs,
 * their receipts, and the one route both the settings page and this section use.
 *
 * Why one route and not a second one
 *   The settings page already mounts the shared recall actions over the settings
 *   channel, and that channel carries the claim, the scope and the connection
 *   generation the main process re-checks. A command that reached the engine by
 *   another path would be a second answer to the same question, and the first one
 *   to disagree would be the one on screen. This section therefore composes the
 *   page's own `recall` adapter over the pane's bridge; it adds no main-process
 *   verb, no channel and no cached status.
 *
 * Why the receipt is composed here and not translated
 *   The shared toolbar draws a receipt verbatim, and the maintenance section
 *   already sets the rule: a machine receipt is English ASCII so a log and a page
 *   read the same text. These sentences name the engine's own reading and never a
 *   state this side inferred.
 *
 * Why a write always ends in a read
 *   The engine's answer to a switch, a build or a cancel says what the request
 *   did, never what the index looks like afterwards. A cancel in particular is
 *   answered before the build stops, so the switch receipt and the build receipt
 *   each end with a status read, and a failed read is reported as such instead of
 *   being folded into "done". Nothing here ever says an index is ready or indexed:
 *   only the engine's status rows say that.
 *
 * Why a refusal is not a completed run
 *   The page clears the submitted line only for `completed`, so a refusal keeps
 *   the reader's words in front of them. A request whose answer may have been
 *   lost is `unknown` rather than refused, because claiming it did not happen is
 *   the one claim a reader would act on by retrying.
 */

import {
  createDomainActionCatalog,
  type DomainAction,
  type DomainActionCatalog,
  type DomainActionGroup,
  type RecallAck,
  type RecallActions,
  type RecallReadResult,
  type RecallScope,
  type RecallStatusView,
  type ReloadCommandResult,
} from "@haruyuki/ui";

import { createDesktopSettingsActions, type SettingsActionsBridge } from "./settings-actions.js";
import {
  domainActionSection,
  type PaneCommandSection,
} from "./conversation-command-composition.js";

/** The canonical paths, in the spellings the command tree declares. */
export const RECALL_COMMAND_PATHS = Object.freeze({
  status: "recall status",
  on: "recall on",
  off: "recall off",
  build: "recall build",
  memoryStatus: "memory recall status",
  memoryOn: "memory recall on",
  memoryOff: "memory recall off",
  memoryBuild: "memory recall build",
} as const);

/** The one action id each path carries. */
type RecallCommandVerb = "status" | "on" | "off" | "build";

/** The words the engine backs, in both spellings the tree declares. */
const RECALL_ACTIONS: DomainActionGroup = {
  domain: "recall",
  actions: [
    { action: "status", kind: "read", path: RECALL_COMMAND_PATHS.status },
    { action: "on", kind: "write", path: RECALL_COMMAND_PATHS.on },
    { action: "off", kind: "write", path: RECALL_COMMAND_PATHS.off },
    { action: "build", kind: "write", path: RECALL_COMMAND_PATHS.build },
  ],
};

/**
 * The same four words under the memory hub.
 *
 * The tree declares them as one family under two spellings, so the section
 * advertises both rather than leaving a reader's `/memory recall` refused by a
 * transport that only knows the shorter name.
 */
const MEMORY_RECALL_ACTIONS: DomainActionGroup = {
  domain: "memory-recall",
  actions: [
    { action: "status", kind: "read", path: RECALL_COMMAND_PATHS.memoryStatus },
    { action: "on", kind: "write", path: RECALL_COMMAND_PATHS.memoryOn },
    { action: "off", kind: "write", path: RECALL_COMMAND_PATHS.memoryOff },
    { action: "build", kind: "write", path: RECALL_COMMAND_PATHS.memoryBuild },
  ],
};

/** The typed table this section advertises. */
export const RECALL_COMMAND_CATALOG: DomainActionCatalog = createDomainActionCatalog(
  RECALL_ACTIONS,
  MEMORY_RECALL_ACTIONS,
);

/** The one member of the preload bridge this section uses. */
export interface RecallCommandBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** The confirmed binding a request is filed under. */
export interface RecallCommandBinding {
  readonly agentId: string;
  readonly conversationId: string;
  /** The activation of the home the pane is serving. */
  readonly generation: number;
}

/** What the window supplies to build one pane's section. */
export interface RecallCommandSectionInput {
  /** The preload bridge, or `null` when the page has none. */
  readonly bridge: RecallCommandBridge | null;
  /** The pane's confirmed binding, or `null` before one is settled. */
  readonly binding: RecallCommandBinding | null;
  /** The pane claim, read at press time: a re-bind replaces the token. */
  readonly claim: () => string | null;
}

/** The unchanged bridge sentence for a read this side could not fold. */
function readFailureText(result: Extract<RecallReadResult, { readonly ok: false }>): string {
  return result.error.message;
}

/**
 * The engine's own reading, in one line per fact it reported.
 *
 * @param status the decoded status the settings channel returned
 * @returns the receipt body, always stating what the read found
 */
export function recallStatusLine(status: RecallStatusView): string {
  const switchState = status.enabled ? "on" : "off";
  const readiness = status.ready ? "ready for queries" : "not ready for queries";
  const lines = [
    `vector recall is ${switchState}; ${readiness}; backend ${status.backend}, model ${status.model}`,
  ];

  if (status.space === null) {
    lines.push("index space: none reported for this agent");
  } else {
    const space = status.space;
    const counts =
      space.chunks === null || space.conversations === null
        ? "counts not reported"
        : `${String(space.chunks)} chunks from ${String(space.conversations)} conversations`;
    const coverage =
      space.coverage === null ? "coverage not reported" : `coverage ${String(space.coverage)}`;
    lines.push(
      `index space: ${space.model}, ${counts}, ${coverage}, built ${
        space.builtAt ?? "at an unreported time"
      }`,
    );
  }

  if (status.build === null) {
    lines.push("build: none reported for this agent");
  } else {
    const build = status.build;
    const failure = build.phase === "failed" && build.failure !== null ? `: ${build.failure}` : "";

    lines.push(
      `build: ${build.phase}, ${String(build.processedChunks)}/${String(
        build.totalChunks,
      )} chunks${failure}`,
    );
  }

  if (status.failure !== null) lines.push(`engine failure: ${status.failure}`);
  if (status.egress) lines.push("query text leaves this machine: the endpoint is not local");

  return lines.join("\n");
}

/**
 * The receipt for `/recall status`.
 *
 * @param status the decoded status
 * @param scope the agent and conversation the read was filed under
 * @returns the receipt the input area draws
 */
export function recallStatusReceipt(status: RecallStatusView, scope: string): string {
  return `recall status for ${scope}\n${recallStatusLine(status)}`;
}

/**
 * The receipt for `/recall on` and `/recall off`.
 *
 * The first line is the engine's answer to the request; the second is the status
 * read that follows it, because the answer is a receipt and not the switch.
 *
 * @param path the canonical path the reader typed
 * @param ack what the request itself reported
 * @param reread the status read after the write
 * @param scope the agent and conversation the write was filed under
 * @returns the receipt the input area draws
 */
export function recallSwitchReceipt(
  path: string,
  ack: RecallAck,
  reread: RecallReadResult,
  scope: string,
): string {
  const firstBuild =
    ack.started === true
      ? ", and the engine started a first build"
      : ack.reason === null || ack.reason === undefined
        ? ""
        : `; no first build started: ${ack.reason}`;
  const lines = [`${path} for ${scope}: the engine accepted the switch${firstBuild}`];

  lines.push(
    reread.ok
      ? `status after the write:\n${recallStatusLine(reread.status)}`
      : `the status could not be read back after the write: ${readFailureText(
          reread,
        )}\nRun /recall status to read it again.`,
  );

  return lines.join("\n");
}

/**
 * The receipt for `/recall build`.
 *
 * The build's id is not reported here because the page contract does not carry
 * one; what the engine did report is whether it started and why it did not. The
 * read that follows shows the phase the engine is in, never a finished index.
 *
 * @param ack what the request itself reported
 * @param reread the status read after the request
 * @param scope the agent and conversation the request was filed under
 * @returns the receipt the input area draws
 */
export function recallBuildReceipt(
  ack: RecallAck,
  reread: RecallReadResult,
  scope: string,
): string {
  const lines = [`recall build for ${scope}: the engine accepted the request and started a build`];

  lines.push(
    reread.ok
      ? `status after the request:\n${recallStatusLine(reread.status)}`
      : `the status could not be read back after the request: ${readFailureText(
          reread,
        )}\nRun /recall status to read it again.`,
  );

  return lines.join("\n");
}

/**
 * The receipt for `/recall build --cancel`.
 *
 * The settings channel deliberately reports no outcome for a cancel: the engine
 * answers the request before the build stops. The status read is therefore the
 * only thing that may say whether a build is still live, and a missing read says
 * exactly that.
 *
 * @param reread the status read after the cancel request
 * @param scope the agent and conversation the request was filed under
 * @returns the receipt the input area draws
 */
export function recallCancelReceipt(reread: RecallReadResult, scope: string): string {
  const accepted = `recall build --cancel for ${scope}: the engine accepted the cancel request`;

  if (!reread.ok) {
    return `${accepted}\nthe status could not be read back afterwards: ${readFailureText(
      reread,
    )}\nRun /recall status to see whether a build is still running.`;
  }

  const build = reread.status.build;

  if (build === null) return `${accepted}\nstatus after the request: no build is reported now`;

  if (build.phase === "running") {
    return `${accepted}\nstatus after the request: the build is still running (${String(
      build.processedChunks,
    )}/${String(build.totalChunks)} chunks). Run /recall status to read it again.`;
  }

  return `${accepted}\nstatus after the request: the last build is ${build.phase}`;
}

/**
 * Whether one refused answer proves nothing was sent.
 *
 * The settings route classifies its own failures; the classifications that prove
 * nothing reached the engine are the validation, scope and availability ones. A
 * transport or decode failure may have happened after the write left, so it is
 * not a refusal.
 */
function provenNotSent(code: string): boolean {
  return (
    code === "refused" ||
    code === "invalid-input" ||
    code === "invalid-scope" ||
    code === "scope-mismatch" ||
    code === "runtime-unavailable"
  );
}

/**
 * Turn one failed action answer into the run's arm.
 *
 * @param ack the answer that carried the failure
 * @returns a refusal with the engine's words, or `unknown`
 */
function refusalOf(ack: RecallAck): ReloadCommandResult {
  const error = ack.error;

  if (error === undefined) {
    return { kind: "refused", reason: "the engine declined the recall request" };
  }

  return provenNotSent(error.code)
    ? { kind: "refused", reason: error.message }
    : { kind: "unknown" };
}

/** Whether an acknowledgement reports the engine declined to act. */
function declined(ack: RecallAck): boolean {
  return ack.ok && ack.started === false;
}

/** The sentence a declined build is refused with. */
function declineReason(ack: RecallAck, fallback: string): string {
  return ack.reason === null || ack.reason === undefined ? fallback : ack.reason;
}

/** The usage line one path's argument window is refused with. */
function usageOf(path: string, verb: RecallCommandVerb): string {
  return verb === "build" ? `usage: /${path} [--cancel]` : `usage: /${path}`;
}

/**
 * Build the recall section one pane contributes to its command slot.
 *
 * @param input the window's bridge, the pane's binding and its claim
 * @returns the section, or `undefined` when this pane cannot reach the engine
 */
export function buildRecallCommandSection(
  input: RecallCommandSectionInput,
): PaneCommandSection | undefined {
  const bridge = input.bridge;
  const binding = input.binding;

  if (bridge === null || binding === null) return undefined;

  const scope: RecallScope = {
    agentId: binding.agentId,
    conversationId: binding.conversationId,
  };
  const scopeText = `${binding.agentId}/${binding.conversationId}`;

  /**
   * The settings bridge the page's own recall adapter reads.
   *
   * The claim and the scope are getters, so the token presented is the one this
   * pane holds when the press happens rather than the one it held at build time.
   */
  const settingsBridge: SettingsActionsBridge = {
    invoke: (channel, payload) => bridge.invoke(channel, payload),
    on: () => () => undefined,
    get scopeClaim() {
      const token = input.claim();

      return token === null ? undefined : { token, agentId: scope.agentId };
    },
  };
  const recall: RecallActions = createDesktopSettingsActions(
    settingsBridge,
    () => undefined,
  ).recall;

  /** The one refusal no request may pass: a pane without a verified claim. */
  const claim = (): ReloadCommandResult | null =>
    input.claim() === null
      ? {
          kind: "refused",
          reason: "this pane has no verified claim yet, so the recall request was not sent.",
        }
      : null;

  const read = async (): Promise<RecallReadResult> => recall.read(scope, binding.generation);

  const status = async (args: string, path: string): Promise<ReloadCommandResult> => {
    if (args.trim() !== "") return { kind: "refused", reason: usageOf(path, "status") };

    const blocked = claim();
    if (blocked !== null) return blocked;

    const reading = await read();

    if (reading.ok) {
      return { kind: "completed", output: recallStatusReceipt(reading.status, scopeText) };
    }

    // The same rule the writes follow: only an answer that proves nothing was
    // sent is a refusal, and a read that could not be classified is reported as
    // one that may have reached the engine rather than as a denial.
    return provenNotSent(reading.error.code)
      ? { kind: "refused", reason: reading.error.message }
      : { kind: "unknown" };
  };

  const switchTo = async (
    enabled: boolean,
    args: string,
    path: string,
  ): Promise<ReloadCommandResult> => {
    if (args.trim() !== "")
      return { kind: "refused", reason: usageOf(path, enabled ? "on" : "off") };

    const blocked = claim();
    if (blocked !== null) return blocked;

    const ack = await recall.setEnabled(scope, enabled, binding.generation);

    if (!ack.ok) return refusalOf(ack);

    // The engine's answer to a switch is a receipt, so the status read is what
    // says the switch moved; it is read here, not derived from the answer.
    return {
      kind: "completed",
      output: recallSwitchReceipt(path, ack, await read(), scopeText),
    };
  };

  const build = async (args: string, path: string): Promise<ReloadCommandResult> => {
    const words = args.trim() === "" ? [] : args.trim().split(/\s+/);
    const cancel = words.length === 1 && words[0] === "--cancel";

    if (words.length > 1 || (words.length === 1 && !cancel)) {
      return { kind: "refused", reason: usageOf(path, "build") };
    }

    const blocked = claim();
    if (blocked !== null) return blocked;

    if (cancel) {
      const ack = await recall.cancel(scope, binding.generation);

      return ack.ok
        ? { kind: "completed", output: recallCancelReceipt(await read(), scopeText) }
        : refusalOf(ack);
    }

    const ack = await recall.build(scope, { full: false }, binding.generation);

    if (!ack.ok) return refusalOf(ack);
    if (declined(ack)) {
      return {
        kind: "refused",
        reason: declineReason(ack, "the engine declined to start the recall build"),
      };
    }

    return { kind: "completed", output: recallBuildReceipt(ack, await read(), scopeText) };
  };

  /**
   * Run one declared action for this pane.
   *
   * The verb is read off the typed action rather than the raw path, so a
   * declaration and its handler cannot disagree about which word was declared.
   */
  const run = (action: DomainAction, args: string): Promise<ReloadCommandResult> => {
    const verb = action.action as RecallCommandVerb;

    if (verb === "status") return status(args, action.path);
    if (verb === "on") return switchTo(true, args, action.path);
    if (verb === "off") return switchTo(false, args, action.path);

    return build(args, action.path);
  };

  return domainActionSection({ catalog: RECALL_COMMAND_CATALOG, run });
}
