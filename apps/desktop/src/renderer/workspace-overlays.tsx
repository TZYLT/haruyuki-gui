/**
 * The workspace's overlays: one modal above the page, and nothing underneath it
 * moves.
 *
 * ## What this module owns
 *
 * Which of four things a shell can put above a workspace -- the first-run guide, the
 * about facts, the diagnostics panel, the command palette -- and the behaviour all
 * four share: focus enters the dialog, Tab stays inside it, Escape and the backdrop
 * ask to close, and the element that opened it gets focus back afterwards. Nothing
 * here reads a route, draws a layout or writes one; an overlay is a layer over the
 * page, not a page.
 *
 * ## Why the overlay carries content instead of building it
 *
 * The setup guide, the about facts and the diagnostics panel are delivered modules
 * with their own injection and their own tests. Re-drawing any of them here would be
 * a second copy to keep in step, so this component receives the nodes and supplies
 * only the modal frame, the dismissal and the one action row. The first-run arm
 * reads the posture the gate already derived; it does not ask the engine anything.
 *
 * The command palette is a different shape for the same reason: its entries are the
 * shell's existing actions, injected as data. This module never invents an entry,
 * so an empty list is an empty state rather than a guess at what a user might want.
 *
 * ## Why the first-run overlay is absent for three of its postures
 *
 * `reading` is not an error and not a setup step: a window still waiting for the
 * engine has nothing for a reader to do in a dialog, and the shell draws its own
 * waiting surface. `ready` and `ready-no-conversation` are the ordinary workspace;
 * the second is a fresh home whose first send creates the conversation, so a dialog
 * there would cover the composer that is the answer. Only `missing` (a named setup
 * step, with the injected guide) and `failed` (a start or a read, with its verbatim
 * sentence and a retry) have something to say above the page.
 *
 * ## Why closing only notifies
 *
 * No arm calls the runtime gate, a retry or a read when a dialog closes. The gate
 * owns the handshake and the first-run posture, and an overlay that reset either on
 * dismissal would turn "the reader pressed Escape" into "the window forgot what it
 * learned". `onClose` is a notice; the shell decides what closing means.
 *
 * ## Why the stylesheet is a normal import
 *
 * The rules are ordinary CSS imported by the module that uses them. Importing the
 * file as raw text would hide the import from the repository's ownership, boundary
 * and cycle gates, which is exactly the set of checks this layer must keep passing.
 */

import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
} from "react";

import type { WorkspaceFirstRunStatus } from "./workspace-first-run-state.js";

import "./workspace-overlays.css";

/** One command the palette can run. The shell owns the list; this module draws it. */
export interface WorkspaceOverlayCommand {
  /** Stable identity, handed back to `onRunCommand`. */
  readonly id: string;
  /** The row's text. */
  readonly label: string;
  /** Optional secondary text, such as a shortcut or the page it opens. */
  readonly hint?: string;
  /** Present when the entry exists but cannot run right now. */
  readonly disabled?: boolean;
}

/**
 * What is open above the workspace, if anything.
 *
 * A discriminated union rather than four booleans because exactly one overlay can be
 * open, and the first-run arm has to carry the posture it is drawing: a caller
 * cannot show the guide without saying which step it is on.
 */
export type WorkspaceOverlay =
  | { readonly kind: "none" }
  | {
      readonly kind: "first-run";
      /** The posture the gate derived. Only `missing` and `failed` reach the dialog. */
      readonly status: WorkspaceFirstRunStatus;
      /** Whether the guide may be left unconfigured. False hides the skip action. */
      readonly canSkip: boolean;
    }
  | { readonly kind: "about" }
  | { readonly kind: "diagnostics" }
  | { readonly kind: "command-palette"; readonly items: readonly WorkspaceOverlayCommand[] };

/** The nodes the shell injects. This component composes them; it does not build them. */
export interface WorkspaceOverlayContent {
  /** The delivered setup guide, shown for a `missing` first-run step. */
  readonly firstRun?: ReactNode;
  /** The delivered about page content. */
  readonly about?: ReactNode;
  /** The delivered diagnostics panel content. */
  readonly diagnostics?: ReactNode;
}

/** Every sentence an overlay says, supplied by the shell so this module owns no copy. */
export interface WorkspaceOverlayLabels {
  readonly firstRunTitle: string;
  readonly aboutTitle: string;
  readonly diagnosticsTitle: string;
  readonly commandPaletteTitle: string;
  readonly commandSearch?: string;
  /** Accessible name of the close control. */
  readonly close: string;
  /** The hint drawn beside the close control, typically the Escape key's name. */
  readonly closeHint: string;
  readonly skip: string;
  readonly retry: string;
  /**
   * The translated cause of a failure, drawn above the host's own sentence.
   *
   * The detail is the host's verbatim report and is deliberately untranslated; on
   * its own it may be a log line, a path or nothing at all, so the window names
   * the kind of failure in the reader's language first.
   */
  readonly firstRunReason: string;
  /** Drawn in the detail's place when the host reported no detail of its own. */
  readonly firstRunNoDetail: string;
  readonly continueFromSettings: string;
  readonly emptyCommands: string;
}

/** What a shell passes to one {@link WorkspaceOverlays}. */
export interface WorkspaceOverlaysProps {
  readonly overlay: WorkspaceOverlay;
  readonly content: WorkspaceOverlayContent;
  readonly labels: WorkspaceOverlayLabels;
  /** Notified when the reader dismisses the dialog; it does not decide what follows. */
  readonly onClose: () => void;
  /** Asked to read the first-run facts again. */
  readonly onRetry: () => void;
  /** Asked to leave the setup guide unconfigured. */
  readonly onSkip: () => void;
  /** Asked to continue in the settings page instead of the overlay. */
  readonly onContinueFromSettings: () => void;
  /** Runs one command by its injected id. */
  readonly onRunCommand: (id: string) => void;
}

/**
 * The elements a dialog may move focus to.
 *
 * Disabled controls are excluded by the selector rather than filtered afterwards, so
 * Tab cannot land on a control a reader cannot use. The dialog itself is not in this
 * set: it carries `tabIndex={-1}` and is only the fallback when nothing else exists.
 */
const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

/**
 * Draw the one overlay the workspace has open.
 *
 * @param props the overlay, the injected nodes and text, and the shell's callbacks
 * @returns the dialog, or `null` when nothing should cover the page
 */
export function WorkspaceOverlays(props: WorkspaceOverlaysProps): ReactElement | null {
  const { content, labels, overlay } = props;

  switch (overlay.kind) {
    case "none":
      return null;

    case "first-run": {
      // `reading` waits in the shell's own surface, and the two ready postures are
      // the workspace itself. Neither is a dialog, so neither is mounted here.
      if (overlay.status.phase !== "missing" && overlay.status.phase !== "failed") return null;

      const failed = overlay.status.phase === "failed";

      return (
        <OverlayDialog
          key="first-run"
          testId="workspace-overlay-first-run"
          label={labels.firstRunTitle}
          labels={labels}
          onClose={props.onClose}
          actions={
            failed ? (
              <>
                <OverlayButton
                  label={labels.continueFromSettings}
                  onClick={props.onContinueFromSettings}
                />
                <OverlayButton label={labels.retry} onClick={props.onRetry} primary />
              </>
            ) : (
              <>
                {overlay.canSkip ? (
                  <OverlayButton label={labels.skip} onClick={props.onSkip} />
                ) : null}
                <OverlayButton
                  label={labels.continueFromSettings}
                  onClick={props.onContinueFromSettings}
                  primary
                />
              </>
            )
          }
        >
          {failed ? (
            <>
              <p data-testid="workspace-overlay-first-run-reason">{labels.firstRunReason}</p>
              {/* The host's sentence is kept verbatim when it sent one; a failure
                  that carried no detail still has to say something, because an
                  empty box is not an explanation. */}
              <p
                className="hz-workspace-overlay__detail"
                data-testid="workspace-overlay-first-run-detail"
              >
                {overlay.status.phase === "failed" && overlay.status.detail !== ""
                  ? overlay.status.detail
                  : labels.firstRunNoDetail}
              </p>
            </>
          ) : (
            <div className="hz-workspace-overlay__content">{content.firstRun}</div>
          )}
        </OverlayDialog>
      );
    }

    case "about":
      return (
        <OverlayDialog
          key="about"
          testId="workspace-overlay-about"
          label={labels.aboutTitle}
          labels={labels}
          onClose={props.onClose}
        >
          <div className="hz-workspace-overlay__content">{content.about}</div>
        </OverlayDialog>
      );

    case "diagnostics":
      return (
        <OverlayDialog
          key="diagnostics"
          testId="workspace-overlay-diagnostics"
          label={labels.diagnosticsTitle}
          labels={labels}
          onClose={props.onClose}
        >
          <div className="hz-workspace-overlay__content">{content.diagnostics}</div>
        </OverlayDialog>
      );

    case "command-palette":
      return (
        <CommandPalette
          key="command-palette"
          items={overlay.items}
          labels={labels}
          onClose={props.onClose}
          onRunCommand={props.onRunCommand}
        />
      );
  }
}

/** The palette's own props: the entries, plus the two actions they can cause. */
interface CommandPaletteProps {
  readonly items: readonly WorkspaceOverlayCommand[];
  readonly labels: WorkspaceOverlayLabels;
  readonly onClose: () => void;
  readonly onRunCommand: (id: string) => void;
}

/**
 * Draw the command palette.
 *
 * The active entry is state rather than DOM focus: the listbox keeps focus and names
 * one option through `aria-activedescendant`, so Arrow/Enter never have to move focus
 * between rows. Disabled entries are skipped by the arrows and refused by both the
 * click and the Enter path, and an empty list draws its own sentence instead of a
 * listbox -- there is no first entry to make active and nothing an Enter could run.
 *
 * @param props the injected entries and the shell's two callbacks
 * @returns the dialog with the listbox or the empty state
 */
function CommandPalette(props: CommandPaletteProps): ReactElement {
  const { labels, onClose, onRunCommand } = props;
  const [query, setQuery] = useState("");
  const term = query.trim().toLocaleLowerCase();
  const items =
    term === ""
      ? props.items
      : props.items.filter(
          (item) =>
            item.label.toLocaleLowerCase().includes(term) ||
            item.hint?.toLocaleLowerCase().includes(term),
        );
  const [activeIndex, setActiveIndex] = useState(() => firstEnabled(items));
  const listId = useId();

  // Follow the injected list when its identity changes, so a stale index cannot
  // point past the end of a shorter list. The ids are the dependency: a caller that
  // rebuilds an equal list does not move the selection.
  const itemKey = items.map((item) => item.id).join("\u0000");

  useEffect(() => {
    setActiveIndex(firstEnabled(items));
  }, [itemKey]);

  const run = (item: WorkspaceOverlayCommand): void => {
    if (item.disabled === true) return;

    onClose();
    onRunCommand(item.id);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (items.length === 0 || event.nativeEvent.isComposing) return;

    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setActiveIndex(nextEnabled(items, activeIndex, 1));
        return;
      case "ArrowUp":
        event.preventDefault();
        setActiveIndex(nextEnabled(items, activeIndex, -1));
        return;
      case "Home":
        if (event.target instanceof HTMLInputElement) return;
        event.preventDefault();
        setActiveIndex(firstEnabled(items));
        return;
      case "End":
        if (event.target instanceof HTMLInputElement) return;
        event.preventDefault();
        setActiveIndex(lastEnabled(items));
        return;
      case "Enter": {
        event.preventDefault();
        const active = items[activeIndex];

        if (active !== undefined) run(active);

        return;
      }
      default:
        return;
    }
  };

  return (
    <OverlayDialog
      testId="workspace-overlay-command-palette"
      label={labels.commandPaletteTitle}
      labels={labels}
      onClose={onClose}
      onKeyDown={handleKeyDown}
    >
      {labels.commandSearch === undefined ? null : (
        <input
          type="search"
          role="combobox"
          className="hz-workspace-overlay__command-search"
          placeholder={labels.commandSearch}
          aria-label={labels.commandSearch}
          aria-autocomplete="list"
          aria-expanded={items.length > 0}
          aria-controls={items.length > 0 ? listId : undefined}
          aria-activedescendant={activeIndex >= 0 ? optionId(listId, activeIndex) : undefined}
          data-overlay-autofocus=""
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
      )}
      {items.length === 0 ? (
        <p className="hz-workspace-overlay__empty" data-testid="workspace-overlay-command-empty">
          {labels.emptyCommands}
        </p>
      ) : (
        <div
          id={listId}
          role="listbox"
          aria-label={labels.commandPaletteTitle}
          className="hz-workspace-overlay__listbox"
          {...(labels.commandSearch === undefined
            ? {
                "aria-activedescendant":
                  activeIndex >= 0 ? optionId(listId, activeIndex) : undefined,
                "data-overlay-autofocus": "",
                tabIndex: 0,
              }
            : {})}
        >
          {items.map((item, index) => (
            <div
              key={item.id}
              id={optionId(listId, index)}
              role="option"
              aria-selected={index === activeIndex}
              aria-disabled={item.disabled === true ? true : undefined}
              className="hz-workspace-overlay__command"
              data-testid={`workspace-overlay-option-${item.id}`}
              onClick={() => {
                run(item);
              }}
            >
              <span className="hz-workspace-overlay__command-label">{item.label}</span>
              {item.hint === undefined ? null : (
                <span className="hz-workspace-overlay__command-hint">{item.hint}</span>
              )}
            </div>
          ))}
        </div>
      )}
    </OverlayDialog>
  );
}

/** The frame every overlay shares: backdrop, titled dialog, close control, focus rules. */
interface OverlayDialogProps {
  /** The dialog's accessible name, drawn as its heading. */
  readonly label: string;
  readonly labels: WorkspaceOverlayLabels;
  readonly onClose: () => void;
  /** The test id on the dialog; the backdrop uses the same id plus `-backdrop`. */
  readonly testId: string;
  readonly children: ReactNode;
  /** The action row, when the overlay has one. */
  readonly actions?: ReactNode;
  /** The overlay's own key handling, layered on top of the shared Escape rule. */
  readonly onKeyDown?: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
}

/**
 * Draw one modal dialog and keep focus inside it.
 *
 * The previous focus owner is captured on mount and restored on unmount, which is
 * what makes an overlay close onto the control that opened it. Dismissal has three
 * spellings -- Escape, a press on the backdrop itself, and the close control -- and
 * all three call the same notice. A press that starts inside the dialog and ends on
 * the backdrop is not a dismissal, because the check is on the press's target.
 *
 * @param props the frame's text, content and close handling
 * @returns the backdrop with the dialog inside it
 */
function OverlayDialog(props: OverlayDialogProps): ReactElement {
  const { actions, children, label, labels, onClose, onKeyDown, testId } = props;
  const panel = useRef<HTMLDivElement | null>(null);
  const restoreTo = useRef<HTMLElement | null>(null);
  const closeNotice = useRef(onClose);
  const titleId = useId();

  // The shell may hand down a new callback without remounting the dialog; the
  // listener installed once reads the latest one from the ref.
  closeNotice.current = onClose;

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    restoreTo.current = opener;

    const root = panel.current;
    const target =
      root?.querySelector<HTMLElement>("[data-overlay-autofocus]") ??
      root?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ??
      root ??
      null;

    target?.focus();

    const handleKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeNotice.current();

        return;
      }

      if (event.key !== "Tab" || root === null) return;

      const focusable = focusableIn(root);

      if (focusable.length === 0) {
        event.preventDefault();
        root.focus();

        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      if (first === undefined || last === undefined) return;

      if (!root.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();

        return;
      }

      if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown, true);

    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);

      const opener = restoreTo.current;

      restoreTo.current = null;

      if (opener !== null && opener.isConnected) opener.focus();
    };
  }, []);

  const closeFromBackdrop = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (event.target === event.currentTarget) onClose();
  };

  return (
    <div
      className="hz-workspace-overlay__backdrop"
      data-testid={`${testId}-backdrop`}
      onMouseDown={closeFromBackdrop}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="hz-workspace-overlay__dialog"
        data-testid={testId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <header className="hz-workspace-overlay__header">
          <h2 id={titleId} className="hz-workspace-overlay__title">
            {label}
          </h2>
          <span className="hz-workspace-overlay__close-hint">{labels.closeHint}</span>
          <button
            type="button"
            className="hz-workspace-overlay__close"
            aria-label={labels.close}
            title={labels.close}
            onClick={onClose}
          >
            ×
          </button>
        </header>
        <div className="hz-workspace-overlay__body">{children}</div>
        {actions === undefined ? null : (
          <div className="hz-workspace-overlay__actions">{actions}</div>
        )}
      </div>
    </div>
  );
}

/** One action-row control. */
interface OverlayButtonProps {
  readonly label: string;
  readonly onClick: () => void;
  /** Whether this is the row's recommended action. */
  readonly primary?: boolean;
}

/**
 * Draw one button in an overlay's action row.
 *
 * @param props the text and the callback; `primary` only changes the style
 * @returns the button
 */
function OverlayButton({ label, onClick, primary = false }: OverlayButtonProps): ReactElement {
  const className = primary
    ? "hz-workspace-overlay__button hz-workspace-overlay__button--primary"
    : "hz-workspace-overlay__button";

  return (
    <button type="button" className={className} onClick={onClick}>
      {label}
    </button>
  );
}

/** @param root the dialog element @returns the focusable elements in document order */
function focusableIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
}

/** @param items the injected entries @returns the first runnable index, or -1 */
function firstEnabled(items: readonly WorkspaceOverlayCommand[]): number {
  return items.findIndex((item) => item.disabled !== true);
}

/** @param items the injected entries @returns the last runnable index, or -1 */
function lastEnabled(items: readonly WorkspaceOverlayCommand[]): number {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];

    if (item !== undefined && item.disabled !== true) return index;
  }

  return -1;
}

/**
 * Walk from one entry to the next runnable one, wrapping at the ends.
 *
 * @param items the injected entries
 * @param from the current index, or -1 when nothing is active
 * @param step `1` for down, `-1` for up
 * @returns the next runnable index, or -1 when every entry is disabled
 */
function nextEnabled(
  items: readonly WorkspaceOverlayCommand[],
  from: number,
  step: 1 | -1,
): number {
  const count = items.length;

  if (count === 0) return -1;

  let index = from < 0 ? (step > 0 ? -1 : 0) : from;

  for (let hop = 0; hop < count; hop += 1) {
    index = (index + step + count) % count;

    const item = items[index];

    if (item !== undefined && item.disabled !== true) return index;
  }

  return -1;
}

/** @param listId the listbox id @param index the entry's position @returns its option id */
function optionId(listId: string, index: number): string {
  return `${listId}-option-${String(index)}`;
}
