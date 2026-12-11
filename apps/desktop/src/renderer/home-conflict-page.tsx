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
 * ## Where the words come from
 *
 * Every sentence about the takeover itself is a catalogue key in the `error.*`
 * namespace, the same sentences the main process's native dialog resolves. The
 * screen receives them as `copy`, a projection a host builds with
 * `catalogueCopyOf` over {@link HOME_CONFLICT_COPY_KEYS}; the defaults in
 * {@link HOME_CONFLICT_COPY_EN} are drawn when no copy was injected, so a unit
 * test, a shell that has no catalogue, or a key the catalogue has not copied yet
 * still renders the whole screen in English rather than a blank surface.
 *
 * The holder field labels are the screen's own vocabulary and stay here: no
 * catalogue key owns them yet, and inventing one per label before the wording
 * settles would be a second place to translate.
 *
 * A takeover is offered only when the claim names a child engine. A claim with no
 * engine pid, or one whose engine pid is the host pid, cannot be stopped safely:
 * the only pid left would be the other shell's host, and blind killing it is the
 * accident this screen exists to prevent. The button stays disabled and the
 * reason is printed beside it.
 */

import { useState, type CSSProperties, type ReactElement } from "react";

import { Button, ErrorState, useT, type MessageKey } from "@haruyuki/ui";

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

/**
 * The catalogue keys this screen draws, with the English defaults it falls back
 * to.
 *
 * The keys are spelled out rather than derived from `MessageKey` so a host reads
 * the same list the screen uses: {@link HOME_CONFLICT_COPY_KEYS} is the list a
 * host hands to `catalogueCopyOf`, and the keys are registered as references for
 * the i18n gate, which cannot see a key that only ever travels through a
 * projection. `Partial<Record<Extract<MessageKey, "error.runtime...">>>` is what
 * makes a misspelled key a compile error here.
 */
export const HOME_CONFLICT_COPY_EN = {
  "error.runtimeHomeTakenOver": "Another Haruyuki took over this directory.",
  "error.runtimeHomeTakenOverDetail":
    "This window disconnected from that directory when another Haruyuki took it over. Reconnect, or choose another directory.",
  "error.runtimeHomeTakeOver": "Take over this engine directory",
  "error.runtimeHomeTakeOverTitle": "Take over this directory?",
  "error.runtimeHomeTakeOverImpact":
    "Taking over disconnects the other Haruyuki from the engine, can lose unsaved input in that window, and interrupts any answer or tool run in progress.",
  "error.runtimeHomeTakeOverConfirm": "Stop the engine and take over",
  "error.runtimeHomeTakeOverCancel": "Cancel",
  "error.runtimeHomeTakeOverNoEngine":
    "The claim records no engine process, so there is no safe process to stop.",
  "error.runtimeHomeTakeOverEngineIsHost":
    "The claim names its host process as the engine, so a takeover could stop another application.",
  "error.runtimeHomeChooseOther": "Choose another directory",
  "error.runtimeHomeReconnect": "Reconnect",
} satisfies Partial<Record<Extract<MessageKey, `error.runtime${string}`>, string>>;

/** One sentence this screen can draw from the catalogue. */
export type HomeConflictCopyKey = keyof typeof HOME_CONFLICT_COPY_EN;

/** The keys {@link HOME_CONFLICT_COPY_EN} declares, in reading order. */
export const HOME_CONFLICT_COPY_KEYS = Object.keys(
  HOME_CONFLICT_COPY_EN,
) as readonly HomeConflictCopyKey[];

/** The catalogue copy a host injects; a missing key falls back to the default. */
export type HomeConflictCopy = Partial<Record<HomeConflictCopyKey, string>>;

/** The screen's own labels: holder fields and the directory picker's message. */
export const HOME_CONFLICT_LABELS = {
  shell: "Shell",
  hostPid: "Host process",
  enginePid: "Engine process",
  startedAt: "Started",
  heartbeatAt: "Last heartbeat",
  stale: "The holder stopped responding; its claim can be reclaimed.",
  shellDesktop: "Haruyuki for desktop",
  shellVscode: "Haruyuki for VS Code",
  shellUnknown: "Unknown shell",
  notRecorded: "Not recorded",
  confirmMessage: "This stops engine process {enginePid}.",
} as const;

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
  /** Catalogue sentences over {@link HOME_CONFLICT_COPY_KEYS}; defaults otherwise. */
  readonly copy?: HomeConflictCopy;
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
): readonly { readonly label: string; readonly value: string }[] {
  const shell =
    holder.shell === "desktop"
      ? HOME_CONFLICT_LABELS.shellDesktop
      : holder.shell === "vscode"
        ? HOME_CONFLICT_LABELS.shellVscode
        : HOME_CONFLICT_LABELS.shellUnknown;
  const notRecorded = HOME_CONFLICT_LABELS.notRecorded;

  return [
    { label: HOME_CONFLICT_LABELS.shell, value: shell },
    { label: HOME_CONFLICT_LABELS.hostPid, value: String(holder.hostPid) },
    {
      label: HOME_CONFLICT_LABELS.enginePid,
      value:
        holder.enginePid === undefined || holder.enginePid === null
          ? notRecorded
          : String(holder.enginePid),
    },
    {
      label: HOME_CONFLICT_LABELS.startedAt,
      value: instantText(holder.startedAt, notRecorded),
    },
    {
      label: HOME_CONFLICT_LABELS.heartbeatAt,
      value: instantText(holder.heartbeatAt, notRecorded),
    },
  ];
}

/** A small label/value list; the labels are already resolved by the caller. */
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
  copy,
}: HomeConflictPageProps): ReactElement {
  const t = useT();

  /**
   * One catalogue sentence, preferring the injected projection.
   *
   * The fallback is the module's English default rather than the key: a screen
   * that reads a key to the user is a screen that failed.
   */
  const say = (key: HomeConflictCopyKey): string => copy?.[key] ?? HOME_CONFLICT_COPY_EN[key];

  /** Whether the second confirmation is showing instead of the first answer row. */
  const [confirming, setConfirming] = useState(false);

  const cancel = onCancel ?? onQuit;
  const cancelLabel =
    onCancel === undefined ? t("error.runtimeHomeQuit") : say("error.runtimeHomeTakeOverCancel");

  if (state === "taken-over") {
    return (
      <div className="runtime-error" data-testid="home-conflict-page" data-state="taken-over">
        <ErrorState
          title={say("error.runtimeHomeTakenOver")}
          detail={say("error.runtimeHomeTakenOverDetail")}
        />

        {holder === undefined ? null : (
          <HolderRows
            rows={holderRowsOf(holder)}
            stale={holder.stale}
            staleNote={HOME_CONFLICT_LABELS.stale}
          />
        )}

        <div className="ui-state__actions" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {onReconnect === undefined ? null : (
            <Button onClick={onReconnect}>{say("error.runtimeHomeReconnect")}</Button>
          )}
          <Button variant="secondary" onClick={onChoose}>
            {say("error.runtimeHomeChooseOther")}
          </Button>
        </div>
      </div>
    );
  }

  const block = homeConflictBlockOf(holder);
  const enginePid = holder?.enginePid ?? null;
  const confirmationMessage = HOME_CONFLICT_LABELS.confirmMessage.replace(
    "{enginePid}",
    enginePid === null ? HOME_CONFLICT_LABELS.notRecorded : String(enginePid),
  );

  return (
    <div className="runtime-error" data-testid="home-conflict-page" data-state="held">
      <ErrorState
        title={t("error.runtimeHomeInUse")}
        {...(homeDir === undefined ? {} : { detail: homeDir })}
      />

      {holder === undefined ? null : (
        <HolderRows
          rows={holderRowsOf(holder)}
          stale={holder.stale}
          staleNote={HOME_CONFLICT_LABELS.stale}
        />
      )}

      {holder === undefined ? null : (
        <p
          data-testid="home-conflict-impact"
          className="ui-state__description"
          style={{ margin: 0 }}
        >
          {say("error.runtimeHomeTakeOverImpact")}
        </p>
      )}

      {confirming ? (
        <div
          data-testid="home-conflict-confirm"
          role="alertdialog"
          aria-label={say("error.runtimeHomeTakeOverTitle")}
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
          <span style={{ fontWeight: 600 }}>{say("error.runtimeHomeTakeOverTitle")}</span>
          <span>{confirmationMessage}</span>
          <span>{say("error.runtimeHomeTakeOverImpact")}</span>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button
              onClick={() => {
                setConfirming(false);
                onTakeOver?.();
              }}
            >
              {say("error.runtimeHomeTakeOverConfirm")}
            </Button>
            <Button variant="secondary" onClick={() => setConfirming(false)}>
              {say("error.runtimeHomeTakeOverCancel")}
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
              {say("error.runtimeHomeTakeOver")}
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
              ? "error.runtimeHomeTakeOverNoEngine"
              : "error.runtimeHomeTakeOverEngineIsHost",
          )}
        </p>
      ) : null}
    </div>
  );
}
