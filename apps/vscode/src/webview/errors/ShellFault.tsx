/**
 * The shell's fault page: the panel is alive, the engine is not.
 *
 * Why this is a module of its own rather than a banner
 *
 *   The frame's banner is a layout notification: it says a document could not be
 *   read, or that tabs are hidden, and the page behind it stays usable. This is
 *   the other thing -- the shell cannot run at all -- and it owns the status area
 *   for as long as it lasts. The two are composed side by side by `main.tsx`, and
 *   the frame is *kept* underneath: a fault covers the state area and never
 *   replaces the frame or resets the layout, so a reconnect finds the user's
 *   arrangement exactly as it was.
 *
 * Why the action row is here rather than in a banner
 *
 *   The four situations offer different answers, and the banner's slot holds one.
 *   Collapsing them to one would mean the page asked the user to pick the right
 *   button before reading what went wrong.
 *
 * Where the copy lives
 *
 *   Here, as `t()` calls with literal keys. The i18n gate counts a key as used
 *   only when its literal appears in a `t(...)` call or a `key:`/`labelKey=`
 *   position, and it deliberately rejects a second message table -- a catalogue
 *   key that nothing spells out is exactly the dead weight it exists to catch. So
 *   the sentences are resolved at the point of rendering, and `model.ts` decides
 *   only which situation and which answers.
 */

import { useState, type ReactElement } from "react";

import { Button, ErrorState, useT } from "@haruyuki/ui";

import "./ShellFault.css";
import { toShellFault, type FaultInput, type HomeOwner, type ShellFaultAction } from "./model.js";

/** Props of {@link ShellFault}. */
export interface ShellFaultProps {
  /** The failure the host reported. */
  readonly failure: FaultInput;
  /** Send one answer to the host. The panel owns the wire, not this page. */
  readonly onAction: (action: ShellFaultAction) => void;
}

/**
 * The two answers that are asked twice.
 *
 * `home` is the degradation into the home directory; `takeOver` stops another
 * window's engine. Both change something the user cannot undo from this page, so
 * both are held here until the second answer arrives.
 */
type Confirmation = "home" | "takeOver" | null;

/**
 * Render the fault page.
 *
 * @param props the failure and the way back to the host
 * @returns the page
 */
export function ShellFault({ failure, onAction }: ShellFaultProps): ReactElement {
  const t = useT();
  const view = toShellFault(failure);

  // The two answers that need a second decision. A single click that starts
  // writing into somebody's home directory, or that stops another window's
  // engine, is the failure these states exist for.
  const [confirming, setConfirming] = useState<Confirmation>(null);

  const facts = factsOf(view.situation, failure, t);

  /** The answer a button stands for, once the page has decided it may be sent. */
  const press = (action: ShellFaultAction): void => {
    if (action === "useHomeDir") {
      setConfirming("home");

      return;
    }

    if (action === "takeOverHome") {
      setConfirming("takeOver");

      return;
    }

    onAction(action);
  };

  return (
    <div className="shell-fault" role="region" aria-live="polite" data-testid="shell-fault">
      {/*
        No `detail`. The host's sentence is a diagnostic -- it names resolver
        rungs and internal reasons -- so it belongs in the log, where the "open
        logs" answer points. It is also English: rendering it under a translated
        heading puts one untranslatable paragraph in the middle of a localized
        page. What a user can act on is the heading, the structured facts below
        and the answers under them.
      */}
      <ErrorState title={titleOf(view.situation, t)} />

      {facts.length === 0 ? null : (
        <ul className="shell-fault__facts" data-testid="shell-fault-facts">
          {facts.map((fact) => (
            <li key={fact.label} className="shell-fault__fact" data-testid="shell-fault-fact">
              {fact.text}
            </li>
          ))}
        </ul>
      )}

      {confirming === "home" ? (
        <div className="shell-fault__confirm" data-testid="shell-fault-confirm">
          <p className="shell-fault__risk">
            {t("error.workspaceMissingRisk", { homeDir: failure.homeDir ?? "" })}
          </p>
          <div className="shell-fault__actions">
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setConfirming(null);
                onAction("useHomeDir");
              }}
            >
              {t("common.action.confirm")}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setConfirming(null)}>
              {t("common.action.cancel")}
            </Button>
          </div>
        </div>
      ) : confirming === "takeOver" ? (
        takeoverConfirm(enginePidOf(failure), setConfirming, onAction, t)
      ) : (
        <div className="shell-fault__actions" data-testid="shell-fault-actions">
          {view.actions.map((action) => (
            <Button
              key={action}
              variant={action === view.actions[0] ? "primary" : "secondary"}
              size="sm"
              disabled={isDisabled(action, view.takeOverBlock)}
              onClick={() => press(action)}
            >
              {labelOf(action, t)}
            </Button>
          ))}
        </div>
      )}

      {view.takeOverBlock === null ? null : (
        <p className="shell-fault__risk" data-testid="shell-fault-takeover-blocked">
          {t(blockReasonKeyOf(view.takeOverBlock))}
        </p>
      )}
    </div>
  );
}

/**
 * The takeover's second question, with everything it would change.
 *
 * Rendered here rather than inside the action map because it replaces the action
 * row: the user is answering one question, and leaving the other two buttons on
 * screen beside it invites a click that answers a different one.
 *
 * @param enginePid the process the takeover would stop, when the claim named one
 * @param setConfirming clears the question
 * @param onAction sends the answer the host acts on
 * @param t the translator
 * @returns the confirmation block
 */
function takeoverConfirm(
  enginePid: number | undefined,
  setConfirming: (value: Confirmation) => void,
  onAction: (action: ShellFaultAction) => void,
  t: ReturnType<typeof useT>,
): ReactElement {
  return (
    <div className="shell-fault__confirm" data-testid="shell-fault-takeover-confirm">
      <p className="shell-fault__risk">{t("error.runtimeHomeTakeOverTitle")}</p>
      {/* What the answer costs, in the same breath as the question. */}
      <p className="shell-fault__risk">{t("error.runtimeHomeTakeOverImpact")}</p>
      {enginePid === undefined ? null : (
        <p className="shell-fault__risk">
          {t("common.takeover.confirmMessage", { enginePid: String(enginePid) })}
        </p>
      )}
      <div className="shell-fault__actions">
        <Button
          variant="danger"
          size="sm"
          onClick={() => {
            setConfirming(null);
            onAction("takeOverHome");
          }}
        >
          {t("error.runtimeHomeTakeOverConfirm")}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setConfirming(null)}>
          {t("error.runtimeHomeTakeOverCancel")}
        </Button>
      </div>
    </div>
  );
}

/**
 * Whether an answer is shown but refuses to act.
 *
 * Only the takeover has this state, and only because the claim it acts on can be
 * one the host would refuse. The button stays on screen so the user can see the
 * answer exists; the reason below the row says why it cannot be used.
 *
 * @param action the answer the button would send
 * @param block why a takeover is not offered
 * @returns whether the button must be disabled
 */
function isDisabled(
  action: ShellFaultAction,
  block: ReturnType<typeof toShellFault>["takeOverBlock"],
): boolean {
  return action === "takeOverHome" && block !== null;
}

/**
 * The catalogue key that states one refusal.
 *
 * @param block the refusal the claim produced
 * @returns the key the page shows
 */
function blockReasonKeyOf(
  block: NonNullable<ReturnType<typeof toShellFault>["takeOverBlock"]>,
): "error.runtimeHomeTakeOverNoEngine" | "error.runtimeHomeTakeOverEngineIsHost" {
  return block === "noEnginePid"
    ? "error.runtimeHomeTakeOverNoEngine"
    : "error.runtimeHomeTakeOverEngineIsHost";
}

/**
 * The engine the takeover would stop.
 *
 * @param failure the failure that carried the claim
 * @returns the pid, when one was recorded and is not the holder's own host
 */
function enginePidOf(failure: FaultInput): number | undefined {
  const owner = failure.homeInUse;

  if (owner?.enginePid === undefined || owner.enginePid === owner.hostPid) return undefined;

  return owner.enginePid;
}

/** One rendered fact: the sentence it shows, and the label it is keyed by. */
interface RenderedFact {
  readonly label: string;
  readonly text: string;
}

/**
 * The supporting facts for one situation.
 *
 * A fact is emitted only when the host supplied it. An empty row would be a label
 * with nothing after it, which reads as a rendering bug rather than as a missing
 * fact -- so the absence of the field is what removes the row.
 *
 * @param situation the situation, which decides which facts apply
 * @param failure the failure that carried them
 * @param t the translator
 * @returns the rows to render, in reading order
 */
function factsOf(
  situation: ReturnType<typeof toShellFault>["situation"],
  failure: FaultInput,
  t: ReturnType<typeof useT>,
): readonly RenderedFact[] {
  const facts: RenderedFact[] = [];

  switch (situation) {
    case "engineMissing": {
      // Where the search looked, as one sentence: the separator belongs to the
      // catalogue's phrasing, so the paths arrive joined and are never re-split.
      if (failure.searchedPaths !== undefined && failure.searchedPaths.length > 0) {
        facts.push({
          label: "error.runtimeSearchedPaths",
          text: t("error.runtimeSearchedPaths", { paths: failure.searchedPaths.join(", ") }),
        });
      }

      break;
    }

    case "invalidEngineDir": {
      if (failure.missingEntries !== undefined && failure.missingEntries.length > 0) {
        facts.push({
          label: "error.runtimeInvalidMissing",
          text: t("error.runtimeInvalidMissing", { entries: failure.missingEntries.join(", ") }),
        });
      }

      if (failure.candidateDir !== undefined) {
        facts.push({
          label: "error.runtimePath",
          text: `${t("error.runtimePath")}: ${failure.candidateDir}`,
        });
      }

      break;
    }

    case "untestedEngine": {
      // One row, not two: the pair is the fact, and splitting it would let a
      // translation move the two halves apart or lose one of them.
      if (failure.expectedVersion !== undefined && failure.actualVersion !== undefined) {
        facts.push({
          label: "error.runtimeUntestedVersions",
          text: t("error.runtimeUntestedVersions", {
            expected: failure.expectedVersion,
            actual: failure.actualVersion,
          }),
        });
      }

      if (failure.candidateDir !== undefined) {
        facts.push({
          label: "error.runtimePath",
          text: `${t("error.runtimePath")}: ${failure.candidateDir}`,
        });
      }

      break;
    }

    case "noWorkspace": {
      // The risk sentence is rendered by the confirmation step instead, so that
      // it sits beside the button the user is about to press rather than above
      // two answers, one of which does not carry the risk at all.
      break;
    }

    case "homeInUse": {
      // The directory the other process holds, then who holds it. The rows are
      // the claim's own fields: a page that re-derived `alive` from a pid, or
      // read a sentence to find a process, would be a second lock rule.
      const owner = failure.homeInUse;

      if (owner !== undefined) facts.push(...holderFacts(owner, t));

      break;
    }
  }

  // The log location applies to all four: it is what every answer above is
  // ultimately diagnosed from, and it is a path rather than prose.
  if (failure.logPath !== undefined) {
    facts.push({
      label: "error.runtimeLogPath",
      text: `${t("error.runtimeLogPath")}: ${failure.logPath}`,
    });
  }

  return facts;
}

/**
 * The rows that describe who holds a refused home.
 *
 * A field the claim does not carry is drawn as "not recorded" only where its
 * absence is itself the answer -- the engine process, which is what a takeover
 * would stop, and the heartbeat, which is how liveness is read. The other rows
 * are dropped: an absent start time says nothing a reader can act on, and a
 * blank row would look like a rendering fault.
 *
 * The three state sentences are mutually exclusive, because they answer the same
 * question: is the holder still there? A legacy record answers it with "unknown",
 * which is why it leads -- it also explains why the takeover beside it is
 * disabled.
 *
 * @param owner the claim the host read
 * @param t the translator
 * @returns the rows, in reading order
 */
function holderFacts(owner: HomeOwner, t: ReturnType<typeof useT>): readonly RenderedFact[] {
  const facts: RenderedFact[] = [
    {
      label: "common.takeover.home",
      text: `${t("common.takeover.home")}: ${owner.homeDir}`,
    },
  ];

  if (owner.shell !== undefined) {
    facts.push({
      label: "common.takeover.holderShell",
      text: `${t("common.takeover.holderShell")}: ${shellNameOf(owner, t)}`,
    });
  }

  if (owner.hostPid !== undefined) {
    facts.push({
      label: "common.takeover.holderHostPid",
      text: `${t("common.takeover.holderHostPid")}: ${owner.hostPid}`,
    });
  }

  if (owner.enginePid !== undefined || owner.legacy === true) {
    facts.push({
      label: "common.takeover.holderEnginePid",
      text: `${t("common.takeover.holderEnginePid")}: ${
        owner.enginePid === undefined ? t("common.takeover.notRecorded") : String(owner.enginePid)
      }`,
    });
  }

  if (owner.startedAt !== undefined) {
    facts.push({
      label: "common.takeover.holderStartedAt",
      text: `${t("common.takeover.holderStartedAt")}: ${instantText(owner.startedAt, t)}`,
    });
  }

  if (owner.heartbeatAt !== undefined) {
    facts.push({
      label: "common.takeover.holderHeartbeatAt",
      text: `${t("common.takeover.holderHeartbeatAt")}: ${
        owner.heartbeatAt === null
          ? t("common.takeover.notRecorded")
          : instantText(owner.heartbeatAt, t)
      }`,
    });
  }

  // One state sentence: a legacy record cannot say whether the holder is alive,
  // so it says what that means for the user instead of guessing.
  if (owner.legacy === true) {
    facts.push({
      label: "common.takeover.legacyNoTakeOver",
      text: t("common.takeover.legacyNoTakeOver"),
    });
  } else if (owner.stale === true) {
    facts.push({ label: "common.takeover.holderStale", text: t("common.takeover.holderStale") });
  } else if (owner.alive === true) {
    facts.push({ label: "common.takeover.holderAlive", text: t("common.takeover.holderAlive") });
  } else if (owner.alive === false) {
    facts.push({ label: "common.takeover.holderGone", text: t("common.takeover.holderGone") });
  }

  return facts;
}

/**
 * The holder's shell in words.
 *
 * `null` and an absent field both mean the claim does not name one; the shell
 * table's own "unknown shell" is the sentence for that, so the page never draws
 * a blank where a product name belongs.
 *
 * @param owner the claim
 * @param t the translator
 * @returns the product name, or the unknown-shell sentence
 */
function shellNameOf(owner: HomeOwner, t: ReturnType<typeof useT>): string {
  if (owner.shell === "desktop") return t("common.takeover.shellDesktop");
  if (owner.shell === "vscode") return t("common.takeover.shellVscode");

  return t("common.takeover.shellUnknown");
}

/**
 * One epoch instant as text.
 *
 * ISO rather than a locale format: the instant is a diagnostic fact about another
 * process, and every shell that reads a log reads it in the same spelling. An
 * instant a `Date` cannot represent is reported as unrecorded rather than
 * throwing inside the failure page.
 *
 * @param at the instant the claim recorded
 * @param t the translator
 * @returns the text to show
 */
function instantText(at: number, t: ReturnType<typeof useT>): string {
  try {
    return new Date(at).toISOString();
  } catch {
    return t("common.takeover.notRecorded");
  }
}

/**
 * The label of one answer.
 *
 * A `switch` on the action that calls `t()` with a literal, so the i18n gate sees
 * each key used. `./model.ts` decides *which* answers exist; the words are here.
 *
 * @param action the answer the button sends
 * @param t the translator
 * @returns its label
 */
function labelOf(action: ShellFaultAction, t: ReturnType<typeof useT>): string {
  switch (action) {
    case "chooseEngineDir":
      return t("error.runtimeChoose");
    case "openSettings":
      return t("page.topbar.settings");
    case "openLogs":
      return t("error.runtimeOpenLog");
    case "openFolder":
      return t("common.diagnostics.openFolder");
    case "connectAnyway":
      return t("error.runtimeConnectAnyway");
    case "useHomeDir":
      return t("error.workspaceUseHomeDir");
    case "retry":
      return t("page.error.retry");
    case "takeOverHome":
      // The button says what it does to the other window, not what the user
      // gains: the confirmation under it names the process that stops.
      return t("error.runtimeHomeTakeOver");
    case "chooseHomeDir":
      return t("error.runtimeHomeChooseOther");
  }
}

/**
 * The heading for one situation.
 *
 * A `switch` rather than a table, because the i18n gate only counts a key as used
 * when its literal appears in a `t()` call. The same reason the desktop shell's
 * error page uses one.
 *
 * @param situation which of the four this is
 * @param t the translator
 * @returns the heading
 */
function titleOf(
  situation: ReturnType<typeof toShellFault>["situation"],
  t: ReturnType<typeof useT>,
): string {
  switch (situation) {
    case "engineMissing":
      return t("error.runtimeMissingTitle");
    case "invalidEngineDir":
      return t("error.runtimeInvalidTitle");
    case "untestedEngine":
      return t("error.runtimeUntestedTitle");
    case "noWorkspace":
      return t("error.workspaceMissingTitle");
    case "engineStopped":
      // A stopped engine and one that never started read the same to the user
      // -- it is not running -- but the requirement names the crash row
      // separately, so it gets its own sentence.
      return t("error.runtimeSpawn");
    case "engineLost":
      return t("error.runtimeEngineLost");
    case "coreStopped":
      return t("error.runtimeCoreStopped");
    case "homeInUse":
      // The same sentence the desktop shell shows for the same refusal: one
      // product, one name for the one situation a user has to resolve.
      return t("error.runtimeHomeInUse");
  }
}
