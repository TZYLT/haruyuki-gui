/**
 * The conflict screen: another live process owns this engine home, or this window
 * lost its engine to a takeover.
 *
 * It is its own surface rather than one more `start-failed` page, because its
 * answers are its own. A crash page offers to restart and a generic runtime
 * failure offers to pick an engine folder; neither helps here. The two states the
 * page draws are different events with different answers:
 *
 * - **held** is the refusal: another window is using this directory, its holder is
 *   described here, and the answers are what a user can do about that -- take the
 *   directory over (a second confirmation follows), use another directory, or
 *   leave.
 * - **taken-over** is the other side of a takeover: this window's engine is gone
 *   because another window took the directory. It is not a crash, so it says so
 *   and offers to reconnect or to move to another directory instead of a stack
 *   trace and a retry button.
 *
 * The heading and the two basic answers are catalogue sentences; the holder
 * fields, the consequence paragraph and the second confirmation are domain keys
 * with English defaults (see {@link HOME_CONFLICT_EN}), resolved through an
 * injected translator so a shell that has one can supply it and a test can read
 * the same words the page renders.
 *
 * A takeover is offered only when the claim names a child engine. A claim with no
 * engine pid, or one whose engine pid is the host pid, cannot be stopped safely:
 * the only pid left would be the other shell's host, and blind killing it is the
 * accident this screen exists to prevent. The button stays disabled and the
 * reason is printed beside it.
 */

import { useState, type CSSProperties, type ReactElement } from "react";

import { Button, ErrorState, useT } from "@haruyuki/ui";

/** The shell families a claim can name. */
export type HomeConflictShell = "desktop" | "vscode" | null;

/** The facts about the process holding a home, as this page shows them. */
export interface HomeConflictHolder {
  readonly shell: HomeConflictShell;
  /** The process that claimed the home; never a stop target. */
  readonly hostPid: number;
  /** The child engine that host started; absent when the claim records none. */
  readonly enginePid?: number | null;
  /** `Date.now()` when the holder claimed the home. */
  readonly startedAt: number;
  /** The last heartbeat, or `null` when the record carries none. */
  readonly heartbeatAt: number | null;
  /** Whether the holder stopped responding at the moment of the read. */
  readonly stale: boolean;
}

/** Whether this window is looking at another holder, or at its own lost home. */
export type HomeConflictState = "held" | "taken-over";

/** Message keys this screen reads; English defaults live in {@link HOME_CONFLICT_EN}. */
export type HomeConflictKey =
  | "home.conflict.holder.shell"
  | "home.conflict.holder.hostPid"
  | "home.conflict.holder.enginePid"
  | "home.conflict.holder.startedAt"
  | "home.conflict.holder.heartbeatAt"
  | "home.conflict.holder.stale"
  | "home.conflict.shell.desktop"
  | "home.conflict.shell.vscode"
  | "home.conflict.shell.unknown"
  | "home.conflict.notRecorded"
  | "home.conflict.impact.title"
  | "home.conflict.impact.disconnect"
  | "home.conflict.impact.unsaved"
  | "home.conflict.impact.interrupted"
  | "home.conflict.action.takeOver"
  | "home.conflict.action.confirmTakeOver"
  | "home.conflict.action.back"
  | "home.conflict.action.cancel"
  | "home.conflict.action.reconnect"
  | "home.conflict.confirm.title"
  | "home.conflict.confirm.message"
  | "home.conflict.confirm.detail"
  | "home.conflict.blocked.noEnginePid"
  | "home.conflict.blocked.enginePidIsHost"
  | "home.conflict.takenOver.title"
  | "home.conflict.takenOver.detail";

/** English defaults for {@link HomeConflictKey}; a translator may override any. */
export const HOME_CONFLICT_EN: Readonly<Record<HomeConflictKey, string>> = {
  "home.conflict.holder.shell": "Shell",
  "home.conflict.holder.hostPid": "Host process",
  "home.conflict.holder.enginePid": "Engine process",
  "home.conflict.holder.startedAt": "Started",
  "home.conflict.holder.heartbeatAt": "Last heartbeat",
  "home.conflict.holder.stale": "The holder stopped responding; its claim can be reclaimed.",
  "home.conflict.shell.desktop": "Haruyuki for desktop",
  "home.conflict.shell.vscode": "Haruyuki for VS Code",
  "home.conflict.shell.unknown": "Unknown shell",
  "home.conflict.notRecorded": "Not recorded",
  "home.conflict.impact.title": "What taking over will do",
  "home.conflict.impact.disconnect": "The other Haruyuki loses its connection to the engine.",
  "home.conflict.impact.unsaved": "Unsaved input in that window can be lost.",
  "home.conflict.impact.interrupted": "Any answer or tool run in progress will be interrupted.",
  "home.conflict.action.takeOver": "Take over",
  "home.conflict.action.confirmTakeOver": "Stop the engine and take over",
  "home.conflict.action.back": "Back",
  "home.conflict.action.cancel": "Cancel",
  "home.conflict.action.reconnect": "Reconnect",
  "home.conflict.confirm.title": "Take over this directory?",
  "home.conflict.confirm.message": "This stops engine process {enginePid}.",
  "home.conflict.confirm.detail":
    "The other Haruyuki will be disconnected, unsaved input there can be lost, and any answer in progress will be interrupted.",
  "home.conflict.blocked.noEnginePid":
    "The claim records no engine process, so this window has no safe process to stop.",
  "home.conflict.blocked.enginePidIsHost":
    "The claim names its host process as the engine, so a takeover could stop another application.",
  "home.conflict.takenOver.title": "Another Haruyuki took over this directory",
  "home.conflict.takenOver.detail":
    "This window's engine stopped because another window took the directory over. Reconnect, or choose another directory.",
};

/** Resolve one key, preferring the injected translator and falling back to English. */
export type HomeConflictTranslate = (key: HomeConflictKey) => string | undefined;

/** Props of {@link HomeConflictPage}. */
export interface HomeConflictPageProps {
  /** The directory the other process owns, when the failure named one. */
  readonly homeDir?: string;
  /** The holder's facts, when the main process read the claim. */
  readonly holder?: HomeConflictHolder;
  /** Which event this screen describes; defaults to the refusal. */
  readonly state?: HomeConflictState;
  /** Open the directory picker for a home to use instead. */
  readonly onChoose: () => void;
  /** Leave. The engine is not running and nothing owns a half-open window. */
  readonly onQuit: () => void;
  /** Cancel the conflict without leaving, when there is somewhere to go back to. */
  readonly onCancel?: () => void;
  /** Take the directory over; called only after the second confirmation. */
  readonly onTakeOver?: () => void;
  /** Open a new connection after this window was taken over. */
  readonly onReconnect?: () => void;
  /** Optional translator over the domain keys; English defaults otherwise. */
  readonly translate?: HomeConflictTranslate;
}

/** Why the takeover button is disabled. */
export type HomeConflictBlock = "no-engine-pid" | "engine-pid-is-host";

/**
 * Whether the claim names a process a takeover may stop, and why not.
 *
 * @param holder the holder facts, when the main process read them
 * @returns the refusal code, or `null` when a takeover may be offered
 */
export function homeConflictBlockOf(
  holder: HomeConflictHolder | undefined,
): HomeConflictBlock | null {
  if (holder === undefined) return null;

  const enginePid = holder.enginePid;

  if (
    enginePid === undefined ||
    enginePid === null ||
    !Number.isInteger(enginePid) ||
    enginePid <= 0
  ) {
    return "no-engine-pid";
  }

  if (enginePid === holder.hostPid) return "engine-pid-is-host";

  return null;
}

/** One instant as text; an unreadable instant is reported as absent. */
function instantText(at: number | null, notRecorded: string): string {
  if (at === null || !Number.isFinite(at)) return notRecorded;

  try {
    return new Date(at).toISOString();
  } catch {
    return notRecorded;
  }
}

/** The rows the holder block shows, in reading order. */
function holderRowsOf(
  holder: HomeConflictHolder,
  say: (key: HomeConflictKey) => string,
): readonly { readonly label: string; readonly value: string }[] {
  const shell =
    holder.shell === "desktop"
      ? say("home.conflict.shell.desktop")
      : holder.shell === "vscode"
        ? say("home.conflict.shell.vscode")
        : say("home.conflict.shell.unknown");
  const notRecorded = say("home.conflict.notRecorded");

  return [
    { label: say("home.conflict.holder.shell"), value: shell },
    { label: say("home.conflict.holder.hostPid"), value: String(holder.hostPid) },
    {
      label: say("home.conflict.holder.enginePid"),
      value:
        holder.enginePid === undefined || holder.enginePid === null
          ? notRecorded
          : String(holder.enginePid),
    },
    {
      label: say("home.conflict.holder.startedAt"),
      value: instantText(holder.startedAt, notRecorded),
    },
    {
      label: say("home.conflict.holder.heartbeatAt"),
      value: instantText(holder.heartbeatAt, notRecorded),
    },
  ];
}

/** A small label/value list; the labels are already translated by the caller. */
function HolderRows({
  rows,
  stale,
  staleNote,
}: {
  readonly rows: readonly { readonly label: string; readonly value: string }[];
  readonly stale: boolean;
  readonly staleNote: string;
}): ReactElement {
  return (
    <div
      data-testid="home-conflict-holder"
      style={{ display: "flex", flexDirection: "column", gap: 4 }}
    >
      {rows.map((row) => (
        <span key={row.label} style={{ display: "flex", gap: 8 }}>
          <span style={{ minWidth: 128, opacity: 0.8 }}>{row.label}</span>
          <span>{row.value}</span>
        </span>
      ))}
      {stale ? (
        <span data-testid="home-conflict-stale" style={{ opacity: 0.8 }}>
          {staleNote}
        </span>
      ) : null}
    </div>
  );
}

/**
 * Render the conflict.
 *
 * @param props the directory at stake, the holder facts and the available answers
 * @returns the screen
 */
export function HomeConflictPage({
  homeDir,
  holder,
  state = "held",
  onChoose,
  onQuit,
  onCancel,
  onTakeOver,
  onReconnect,
  translate,
}: HomeConflictPageProps): ReactElement {
  const t = useT();
  const say = (key: HomeConflictKey): string => translate?.(key) ?? HOME_CONFLICT_EN[key];

  /** Whether the second confirmation is showing instead of the first answer row. */
  const [confirming, setConfirming] = useState(false);

  const cancel = onCancel ?? onQuit;
  const cancelLabel =
    onCancel === undefined ? t("error.runtimeHomeQuit") : say("home.conflict.action.cancel");

  if (state === "taken-over") {
    return (
      <div className="runtime-error" data-testid="home-conflict-page" data-state="taken-over">
        <ErrorState
          title={say("home.conflict.takenOver.title")}
          detail={say("home.conflict.takenOver.detail")}
        />

        {holder === undefined ? null : (
          <HolderRows
            rows={holderRowsOf(holder, say)}
            stale={holder.stale}
            staleNote={say("home.conflict.holder.stale")}
          />
        )}

        <div className="ui-state__actions" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {onReconnect === undefined ? null : (
            <Button onClick={onReconnect}>{say("home.conflict.action.reconnect")}</Button>
          )}
          <Button variant="secondary" onClick={onChoose}>
            {t("error.runtimeHomeChoose")}
          </Button>
        </div>
      </div>
    );
  }

  const block = homeConflictBlockOf(holder);
  const enginePid = holder?.enginePid ?? null;
  const confirmationMessage = say("home.conflict.confirm.message").replace(
    "{enginePid}",
    enginePid === null ? say("home.conflict.notRecorded") : String(enginePid),
  );

  return (
    <div className="runtime-error" data-testid="home-conflict-page" data-state="held">
      <ErrorState
        title={t("error.runtimeHomeInUse")}
        {...(homeDir === undefined ? {} : { detail: homeDir })}
      />

      {holder === undefined ? null : (
        <HolderRows
          rows={holderRowsOf(holder, say)}
          stale={holder.stale}
          staleNote={say("home.conflict.holder.stale")}
        />
      )}

      {holder === undefined ? null : (
        <div
          data-testid="home-conflict-impact"
          style={{ display: "flex", flexDirection: "column", gap: 2 }}
        >
          <span style={{ fontWeight: 600 }}>{say("home.conflict.impact.title")}</span>
          <span>{say("home.conflict.impact.disconnect")}</span>
          <span>{say("home.conflict.impact.unsaved")}</span>
          <span>{say("home.conflict.impact.interrupted")}</span>
        </div>
      )}

      {confirming ? (
        <div
          data-testid="home-conflict-confirm"
          role="alertdialog"
          aria-label={say("home.conflict.confirm.title")}
          style={
            {
              display: "flex",
              flexDirection: "column",
              gap: 8,
              border: "1px solid currentColor",
              borderRadius: 6,
              padding: 8,
            } satisfies CSSProperties
          }
        >
          <span style={{ fontWeight: 600 }}>{say("home.conflict.confirm.title")}</span>
          <span>{confirmationMessage}</span>
          <span>{say("home.conflict.confirm.detail")}</span>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button
              onClick={() => {
                setConfirming(false);
                onTakeOver?.();
              }}
            >
              {say("home.conflict.action.confirmTakeOver")}
            </Button>
            <Button variant="secondary" onClick={() => setConfirming(false)}>
              {say("home.conflict.action.back")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="ui-state__actions" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {onTakeOver === undefined ? null : (
            <Button
              disabled={block !== null}
              onClick={() => {
                setConfirming(true);
              }}
            >
              {say("home.conflict.action.takeOver")}
            </Button>
          )}
          <Button variant="secondary" onClick={onChoose}>
            {t("error.runtimeHomeChoose")}
          </Button>
          <Button variant="secondary" onClick={cancel}>
            {cancelLabel}
          </Button>
        </div>
      )}

      {onTakeOver !== undefined && block !== null && !confirming ? (
        <p
          data-testid="home-conflict-takeover-blocked"
          className="ui-state__description"
          style={{ margin: 0 }}
        >
          {say(
            block === "no-engine-pid"
              ? "home.conflict.blocked.noEnginePid"
              : "home.conflict.blocked.enginePidIsHost",
          )}
        </p>
      ) : null}
    </div>
  );
}
