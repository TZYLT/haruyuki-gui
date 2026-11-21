/**
 * The refusal screen: another live process owns this engine home.
 *
 * It is its own surface rather than one more `start-failed` page, because its
 * answers are its own. A crash page offers to restart and a generic runtime
 * failure offers to pick an engine folder; neither helps here. The other process
 * is not this shell's to stop, so the two honest answers are another directory
 * or leaving.
 *
 * The heading is a catalogue sentence; the path is data. The engine's own
 * sentence is deliberately absent: it is English prose about a pid and a
 * heartbeat, written for the log, and it is the one thing on this page that
 * cannot be translated.
 */

import type { ReactElement } from "react";

import { Button, ErrorState, useT } from "@haruyuki/ui";

/** Props of {@link HomeConflictPage}. */
export interface HomeConflictPageProps {
  /** The directory the other process owns, when the failure named one. */
  readonly homeDir?: string;
  /** Open the directory picker for a home to use instead. */
  readonly onChoose: () => void;
  /** Quit. The engine is not running and nothing owns a half-open window. */
  readonly onQuit: () => void;
}

/**
 * Render the refusal.
 *
 * @param props the directory in use and the two answers
 * @returns the screen
 */
export function HomeConflictPage({ homeDir, onChoose, onQuit }: HomeConflictPageProps): ReactElement {
  const t = useT();

  return (
    <div className="runtime-error" data-testid="home-conflict-page">
      <ErrorState
        title={t("error.runtimeHomeInUse")}
        {...(homeDir === undefined ? {} : { detail: homeDir })}
      />

      <div className="ui-state__actions" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <Button onClick={onChoose}>{t("error.runtimeHomeChoose")}</Button>
        <Button variant="secondary" onClick={onQuit}>
          {t("error.runtimeHomeQuit")}
        </Button>
      </div>
    </div>
  );
}
