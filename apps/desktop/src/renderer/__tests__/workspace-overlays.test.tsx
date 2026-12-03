// @vitest-environment jsdom
/**
 * The workspace overlays, proved through what a reader can do with them.
 *
 * The cases mount the real component and drive it the way the shell does: the
 * overlay is a controlled prop, the trigger is a real button, and every dismissal
 * is a key press or a press on the backdrop rather than a call into a model. The
 * focus cases are the ones that make the modal's contract checkable -- an overlay
 * that forgets where it came from, or lets Tab walk into the page behind it, is
 * the bug these tests exist for.
 *
 * Two module mocks keep the other half of the contract visible. `../stores.js` is
 * mocked so a render that quietly saved or republished a layout would be caught
 * instead of accepted, and every callback is a spy so "closing only notifies" can
 * be asserted by what was *not* called.
 *
 * The first-run cases are deliberately the posture matrix: only the two postures
 * with something to say may mount a dialog, and the other three must not -- the
 * phase test is what fails if that gate is ever loosened to "any first-run".
 */

import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState, type ReactElement } from "react";
import { describe, expect, it, vi, type Mock } from "vitest";

import type { WorkspaceFirstRunStatus } from "../workspace-first-run-state.js";
import {
  WorkspaceOverlays,
  type WorkspaceOverlay,
  type WorkspaceOverlayCommand,
  type WorkspaceOverlayContent,
  type WorkspaceOverlayLabels,
} from "../workspace-overlays.js";
import { publishLayout, receiveLayout } from "../stores.js";

/*
 * The layout stores are the only way this renderer can save or show a layout, so
 * replacing them with spies is what turns "the overlay is not a layout owner" into
 * an assertion instead of a hope.
 */
const layoutStores = vi.hoisted(() => ({
  publishLayout: vi.fn(),
  receiveLayout: vi.fn(),
}));

vi.mock("../stores.js", () => layoutStores);

const LABELS: WorkspaceOverlayLabels = {
  firstRunTitle: "Finish setup",
  aboutTitle: "About this window",
  diagnosticsTitle: "Diagnostics",
  commandPaletteTitle: "Commands",
  close: "Close",
  closeHint: "Esc",
  skip: "Skip for now",
  retry: "Try again",
  continueFromSettings: "Continue in settings",
  emptyCommands: "No commands available",
  firstRunReason: "The settings could not be read.",
  firstRunNoDetail: "The window did not report a reason.",
};

const CONTENT: WorkspaceOverlayContent = {
  firstRun: <div>Injected setup guide</div>,
  about: <div>Injected about facts</div>,
  diagnostics: <div>Injected diagnostics panel</div>,
};

const READING: WorkspaceFirstRunStatus = { phase: "reading", waitingFor: "engine" };
const READY: WorkspaceFirstRunStatus = { phase: "ready" };
const READY_NO_CONVERSATION: WorkspaceFirstRunStatus = { phase: "ready-no-conversation" };

const MISSING: WorkspaceFirstRunStatus = {
  phase: "missing",
  step: "provider",
  gap: { kind: "no-provider-listed", candidates: [] },
};

const ENGINE_FAILED: WorkspaceFirstRunStatus = {
  phase: "failed",
  origin: "engine",
  failure: { kind: "start-failed", detail: "The engine did not start." },
  detail: "The engine did not start.",
  retryable: true,
};

const READ_FAILED: WorkspaceFirstRunStatus = {
  phase: "failed",
  origin: "read",
  section: "providers",
  failure: { phase: "read", detail: "The bridge refused to answer." },
  detail: "The bridge refused to answer.",
  retryable: true,
};

const COMMANDS: readonly WorkspaceOverlayCommand[] = [
  { id: "settings", label: "Open settings", hint: "Ctrl+," },
  { id: "retired", label: "Retired command", disabled: true },
  { id: "about", label: "Open about" },
];

/** What a single mount returns: the render result plus every callback spy. */
interface Mounted {
  readonly onClose: Mock;
  readonly onRetry: Mock;
  readonly onSkip: Mock;
  readonly onContinueFromSettings: Mock;
  readonly onRunCommand: Mock;
  readonly unmount: () => void;
}

/** Options a case may vary without rebuilding the labels. */
interface RenderOptions {
  readonly content?: WorkspaceOverlayContent;
  readonly onRunCommand?: Mock;
  readonly labels?: WorkspaceOverlayLabels;
}

/**
 * Mount one overlay with fresh spies.
 *
 * @param overlay the controlled overlay prop
 * @param options the injected content and an optional command runner
 * @returns the spies, so a case can assert both what fired and what did not
 */
function renderOverlay(overlay: WorkspaceOverlay, options: RenderOptions = {}): Mounted {
  const onClose = vi.fn();
  const onRetry = vi.fn();
  const onSkip = vi.fn();
  const onContinueFromSettings = vi.fn();
  const onRunCommand = options.onRunCommand ?? vi.fn();
  const { unmount } = render(
    <WorkspaceOverlays
      overlay={overlay}
      content={options.content ?? CONTENT}
      labels={options.labels ?? LABELS}
      onClose={onClose}
      onRetry={onRetry}
      onSkip={onSkip}
      onContinueFromSettings={onContinueFromSettings}
      onRunCommand={onRunCommand}
    />,
  );

  return { onClose, onRetry, onSkip, onContinueFromSettings, onRunCommand, unmount };
}

/** The trigger and the overlay in one tree, so focus can be observed to return. */
interface FocusHarnessProps {
  readonly overlay: WorkspaceOverlay;
  readonly onClose: () => void;
  readonly onRunCommand?: (id: string) => void;
  readonly onRetry?: () => void;
  readonly onSkip?: () => void;
  readonly onContinueFromSettings?: () => void;
}

/**
 * A shell in miniature: one button opens the overlay, and the overlay's own close
 * notice puts it back to `none`, which is what unmounts the dialog.
 *
 * @param props the overlay to open and the callbacks the test watches
 * @returns the trigger and the controlled overlay
 */
function FocusHarness(props: FocusHarnessProps): ReactElement {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open overlay
      </button>
      <WorkspaceOverlays
        overlay={open ? props.overlay : { kind: "none" }}
        content={CONTENT}
        labels={LABELS}
        onClose={() => {
          props.onClose();
          setOpen(false);
        }}
        onRetry={props.onRetry ?? vi.fn()}
        onSkip={props.onSkip ?? vi.fn()}
        onContinueFromSettings={props.onContinueFromSettings ?? vi.fn()}
        onRunCommand={props.onRunCommand ?? vi.fn()}
      />
    </>
  );
}

describe("WorkspaceOverlays", () => {
  it("draws nothing for the none overlay", () => {
    const { unmount } = renderOverlay({ kind: "none" });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.textContent).toBe("");

    unmount();
  });

  it("keeps the first-run dialog closed for the postures that are not a gap", () => {
    for (const status of [READING, READY, READY_NO_CONVERSATION]) {
      const { unmount } = renderOverlay({ kind: "first-run", status, canSkip: true });

      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByText("Injected setup guide")).toBeNull();

      unmount();
    }
  });

  it("draws the injected guide, the skip and the settings exit for a missing step", () => {
    const { onSkip, onContinueFromSettings, onRetry } = renderOverlay({
      kind: "first-run",
      status: MISSING,
      canSkip: true,
    });

    expect(screen.getByRole("dialog", { name: LABELS.firstRunTitle })).toBeTruthy();
    expect(screen.getByText("Injected setup guide")).toBeTruthy();
    expect(screen.queryByTestId("workspace-overlay-first-run-detail")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: LABELS.skip }));
    expect(onSkip).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: LABELS.continueFromSettings }));
    expect(onContinueFromSettings).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it("omits the skip action when the guide may not be skipped", () => {
    renderOverlay({ kind: "first-run", status: MISSING, canSkip: false });

    expect(screen.queryByRole("button", { name: LABELS.skip })).toBeNull();
    expect(screen.getByRole("button", { name: LABELS.continueFromSettings })).toBeTruthy();
  });

  it("draws an engine failure's own sentence and retries it", () => {
    const { onRetry } = renderOverlay({
      kind: "first-run",
      status: ENGINE_FAILED,
      canSkip: true,
    });

    expect(screen.getByTestId("workspace-overlay-first-run-detail").textContent).toBe(
      ENGINE_FAILED.phase === "failed" ? ENGINE_FAILED.detail : "",
    );
    // A failure is not the setup guide: the guide's injected body is not in its place.
    expect(screen.queryByText("Injected setup guide")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: LABELS.retry }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("draws a failed read's own sentence", () => {
    renderOverlay({ kind: "first-run", status: READ_FAILED, canSkip: true });

    expect(screen.getByTestId("workspace-overlay-first-run-detail").textContent).toBe(
      "The bridge refused to answer.",
    );
  });

  it("names a failed read's cause in the window's own language, with its retry", () => {
    const { onRetry } = renderOverlay({
      kind: "first-run",
      status: READ_FAILED,
      canSkip: true,
    });

    // The reason is a sentence this window translates; the detail below it is the
    // host's verbatim report, kept because it is what a reader sends on.
    expect(screen.getByTestId("workspace-overlay-first-run-reason").textContent).toBe(
      LABELS.firstRunReason,
    );
    expect(screen.getByTestId("workspace-overlay-first-run-detail").textContent).toBe(
      READ_FAILED.phase === "failed" ? READ_FAILED.detail : "",
    );

    fireEvent.click(screen.getByRole("button", { name: LABELS.retry }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("draws the fallback sentence rather than an empty detail", () => {
    const status: WorkspaceFirstRunStatus = {
      phase: "failed",
      origin: "read",
      section: "providers",
      failure: { phase: "read", detail: null },
      detail: "",
      retryable: true,
    };

    renderOverlay({ kind: "first-run", status, canSkip: true });

    expect(screen.getByTestId("workspace-overlay-first-run-reason").textContent).toBe(
      LABELS.firstRunReason,
    );
    expect(screen.getByTestId("workspace-overlay-first-run-detail").textContent).toBe(
      LABELS.firstRunNoDetail,
    );
  });

  it("draws each injected node under its own kind", () => {
    const about = renderOverlay({ kind: "about" });

    expect(screen.getByRole("dialog", { name: LABELS.aboutTitle })).toBeTruthy();
    expect(screen.getByText("Injected about facts")).toBeTruthy();
    about.unmount();

    const diagnostics = renderOverlay({ kind: "diagnostics" });

    expect(screen.getByRole("dialog", { name: LABELS.diagnosticsTitle })).toBeTruthy();
    expect(screen.getByText("Injected diagnostics panel")).toBeTruthy();
    diagnostics.unmount();

    const palette = renderOverlay({ kind: "command-palette", items: COMMANDS });

    expect(screen.getByRole("dialog", { name: LABELS.commandPaletteTitle })).toBeTruthy();
    expect(screen.getByText("Open settings")).toBeTruthy();
    expect(screen.getByText("Ctrl+,")).toBeTruthy();
    expect(screen.queryByText("Injected setup guide")).toBeNull();
    palette.unmount();
  });

  it("closes on Escape and returns focus to the trigger", () => {
    const onClose = vi.fn();
    const onRetry = vi.fn();
    const onSkip = vi.fn();
    const onContinueFromSettings = vi.fn();
    const onRunCommand = vi.fn();

    render(
      <FocusHarness
        overlay={{ kind: "about" }}
        onClose={onClose}
        onRetry={onRetry}
        onSkip={onSkip}
        onContinueFromSettings={onContinueFromSettings}
        onRunCommand={onRunCommand}
      />,
    );

    const trigger = screen.getByRole("button", { name: "Open overlay" });

    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole("dialog", { name: LABELS.aboutTitle });

    expect(dialog.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(document, { key: "Escape" });

    expect(onClose).toHaveBeenCalledTimes(1);
    // Dismissal is a notice, not a retry, a skip or a command.
    expect(onRetry).not.toHaveBeenCalled();
    expect(onSkip).not.toHaveBeenCalled();
    expect(onContinueFromSettings).not.toHaveBeenCalled();
    expect(onRunCommand).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("closes on a press on the backdrop and returns focus to the trigger", () => {
    const onClose = vi.fn();

    render(<FocusHarness overlay={{ kind: "diagnostics" }} onClose={onClose} />);

    const trigger = screen.getByRole("button", { name: "Open overlay" });

    trigger.focus();
    fireEvent.click(trigger);

    fireEvent.mouseDown(screen.getByTestId("workspace-overlay-diagnostics-backdrop"));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("does not treat a press that starts inside the dialog as a backdrop dismissal", () => {
    const { onClose } = renderOverlay({ kind: "about" });

    fireEvent.mouseDown(screen.getByTestId("workspace-overlay-about"));

    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps Tab inside the dialog", () => {
    renderOverlay({ kind: "first-run", status: ENGINE_FAILED, canSkip: false });

    const dialog = screen.getByRole("dialog", { name: LABELS.firstRunTitle });
    const close = within(dialog).getByRole("button", { name: LABELS.close });
    const actions = within(dialog).getAllByRole("button");
    const last = actions[actions.length - 1];

    expect(last).toBeDefined();

    if (last === undefined) return;

    last.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(close);

    close.focus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it("walks past disabled entries and runs the active one", () => {
    const { onClose, onRunCommand } = renderOverlay({
      kind: "command-palette",
      items: COMMANDS,
    });

    const list = screen.getByRole("listbox");
    const options = within(list).getAllByRole("option");

    expect(options[0]?.getAttribute("aria-selected")).toBe("true");

    fireEvent.keyDown(list, { key: "ArrowDown" });
    expect(options[2]?.getAttribute("aria-selected")).toBe("true");

    fireEvent.keyDown(list, { key: "ArrowUp" });
    expect(options[0]?.getAttribute("aria-selected")).toBe("true");

    fireEvent.keyDown(list, { key: "ArrowUp" });
    expect(options[2]?.getAttribute("aria-selected")).toBe("true");

    fireEvent.keyDown(list, { key: "Enter" });

    expect(onRunCommand).toHaveBeenCalledWith("about");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("filters commands and dismisses before opening the next overlay", () => {
    const { onClose, onRunCommand } = renderOverlay(
      { kind: "command-palette", items: COMMANDS },
      { labels: { ...LABELS, commandSearch: "Search actions" } },
    );
    const input = screen.getByRole("combobox", { name: "Search actions" });
    fireEvent.change(input, { target: { value: "about" } });
    expect(screen.getAllByRole("option")).toHaveLength(1);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onRunCommand).toHaveBeenCalledWith("about");
    expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(
      onRunCommand.mock.invocationCallOrder[0]!,
    );
  });

  it("does not run a disabled entry", () => {
    const { onClose, onRunCommand } = renderOverlay({
      kind: "command-palette",
      items: COMMANDS,
    });

    fireEvent.click(screen.getByTestId("workspace-overlay-option-retired"));

    expect(onRunCommand).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("draws an empty state and keeps Enter inert when there are no commands", () => {
    const { onClose, onRunCommand } = renderOverlay({ kind: "command-palette", items: [] });

    expect(screen.getByText(LABELS.emptyCommands)).toBeTruthy();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.queryAllByRole("option")).toHaveLength(0);

    fireEvent.keyDown(screen.getByRole("dialog", { name: LABELS.commandPaletteTitle }), {
      key: "Enter",
    });

    expect(onRunCommand).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes after running a command and returns focus to the trigger", () => {
    const onClose = vi.fn();
    const onRunCommand = vi.fn();

    render(
      <FocusHarness
        overlay={{ kind: "command-palette", items: [{ id: "about", label: "Open about" }] }}
        onClose={onClose}
        onRunCommand={onRunCommand}
      />,
    );

    const trigger = screen.getByRole("button", { name: "Open overlay" });

    trigger.focus();
    fireEvent.click(trigger);

    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Enter" });

    expect(onRunCommand).toHaveBeenCalledWith("about");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("renders every overlay without saving or showing a layout", () => {
    expect(vi.isMockFunction(publishLayout)).toBe(true);
    expect(vi.isMockFunction(receiveLayout)).toBe(true);

    const overlays: readonly WorkspaceOverlay[] = [
      { kind: "first-run", status: MISSING, canSkip: true },
      { kind: "first-run", status: ENGINE_FAILED, canSkip: true },
      { kind: "about" },
      { kind: "diagnostics" },
      { kind: "command-palette", items: COMMANDS },
    ];

    for (const overlay of overlays) {
      const { unmount } = renderOverlay(overlay);

      fireEvent.keyDown(document, { key: "Escape" });
      unmount();
    }

    expect(publishLayout).not.toHaveBeenCalled();
    expect(receiveLayout).not.toHaveBeenCalled();
  });
});
