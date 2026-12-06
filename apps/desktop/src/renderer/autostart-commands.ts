/**
 * The desktop pane's `/schedule autostart` words: the same login item the
 * settings page's autostart switch drives, reached over the same route.
 *
 * ## Why this is a section of its own rather than part of `/schedule`
 *
 * The task words need a confirmed engine binding and the pane's claim, because
 * they read the engine's own task list. A login item is a fact about this
 * machine and the home the runtime published, not about one conversation: the
 * route the settings page mounts already resolves that home in the main process
 * (`publishedHomePathForAutostart`), so the command passes no home, no claim and
 * no binding -- exactly like the settings switch, which is why the two surfaces
 * can never disagree about which home's task they are reporting.
 *
 * ## Why the transport is the settings module rather than a second wire
 *
 * `createAutostartTransport` is the one place that turns an autostart request
 * into the channel payload and an answer back into a reading. The settings page
 * builds it over the window's bridge; this section builds the same module over
 * the pane's bridge. A second copy would be a second spelling of the channel and
 * a second classification of its refusals.
 *
 * ## Why a write can answer unknown
 *
 * The read-back is the answer, so the receipt is only a success when the machine
 * states the state that was asked for. A transport timeout, a lost bridge or a
 * request stamped under an activation this window no longer serves cannot
 * exclude a write that happened after the page stopped hearing answers, so those
 * are reported as unknown -- kept distinct from a refusal, which proves nothing
 * was written and keeps the reader's line.
 */

import {
  autostartStatusOutcome,
  autostartWriteOutcome,
  createDomainActionCatalog,
  readScheduleAutostartPlan,
  SCHEDULE_AUTOSTART_PATH,
  type DomainAction,
  type DomainActionCatalog,
  type DomainActionGroup,
  type ReloadCommandResult,
  type ScheduleAutostartOutcome,
} from "@haruyuki/ui";

import { AutostartTransportError, createAutostartTransport } from "./autostart-transport.js";
import {
  domainActionSection,
  type PaneCommandSection,
} from "./conversation-command-composition.js";

/** The words this section advertises, in the tree's spellings. */
const AUTOSTART_ACTIONS: DomainActionGroup = {
  domain: "schedule",
  actions: [{ action: "autostart", kind: "write", path: SCHEDULE_AUTOSTART_PATH }],
};

/** The typed table this section advertises. */
export const DESKTOP_AUTOSTART_COMMAND_CATALOG: DomainActionCatalog =
  createDomainActionCatalog(AUTOSTART_ACTIONS);

/** The one member of the preload bridge this section uses. */
export interface AutostartCommandBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** What the window supplies to build one pane's section. */
export interface AutostartCommandSectionInput {
  /** The preload bridge, or `null` when the page has none. */
  readonly bridge: AutostartCommandBridge | null;
}

/** The route codes that cannot exclude a write that already left the page. */
const UNANSWERED_CODES: ReadonlySet<string> = new Set(["timeout", "disconnected", "stale"]);

/** Human-readable text for a caught value, without rewriting it. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** @param outcome the shared vocabulary's receipt @returns the run's arm */
function resultOf(outcome: ScheduleAutostartOutcome): ReloadCommandResult {
  return outcome.kind === "answered"
    ? { kind: "completed", output: outcome.text }
    : { kind: "refused", reason: outcome.reason };
}

/**
 * Build the autostart section one pane contributes to its command slot.
 *
 * @param input the window's bridge
 * @returns the section, or `undefined` when this window has no bridge to ask on
 */
export function buildAutostartCommandSection(
  input: AutostartCommandSectionInput,
): PaneCommandSection | undefined {
  const bridge = input.bridge;

  if (bridge === null) return undefined;

  // The settings page's own transport module, over this pane's bridge: one
  // channel, one payload spelling, one classification. A read and a write both
  // reach the main-process route, which resolves the published home itself.
  const actions = createAutostartTransport({
    invoke: (channel, payload) => bridge.invoke(channel, payload),
  });

  /** Read the machine's state and answer with the status receipt. */
  const status = async (): Promise<ReloadCommandResult> => {
    try {
      return resultOf(autostartStatusOutcome(await actions.readAutostartState()));
    } catch (error) {
      // A read that never reached the machine changed nothing, so the line stays.
      return { kind: "refused", reason: messageOf(error) };
    }
  };

  /** Ask for one state and answer with the state the machine holds afterwards. */
  const change = async (asked: boolean): Promise<ReloadCommandResult> => {
    try {
      return resultOf(autostartWriteOutcome(asked, await actions.setAutostart(asked)));
    } catch (error) {
      const code = error instanceof AutostartTransportError ? error.code : "refused";

      return UNANSWERED_CODES.has(code)
        ? { kind: "unknown" }
        : { kind: "refused", reason: messageOf(error) };
    }
  };

  /** Run one declared action for this pane. */
  const runAction = (action: DomainAction, args: string): Promise<ReloadCommandResult> => {
    if (action.path !== SCHEDULE_AUTOSTART_PATH) {
      return Promise.resolve({ kind: "refused", reason: "this word is not wired in this build." });
    }

    const plan = readScheduleAutostartPlan(args);

    if (!plan.ok) return Promise.resolve({ kind: "refused", reason: plan.reason });

    if (plan.word === "status") return status();

    return change(plan.word === "on");
  };

  return domainActionSection({ catalog: DESKTOP_AUTOSTART_COMMAND_CATALOG, run: runAction });
}
