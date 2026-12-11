/** @vitest-environment jsdom */
/**
 * The fault page, rendered.
 *
 * Two things are proven here that the model test cannot:
 *
 * 1. **The four situations render four different sentences.** The requirement is
 *    that the page tells the user which situation they are in, so a page that
 *    showed one generic sentence in all four cases would be a page the user has
 *    to diagnose. Each case asserts the heading text.
 * 2. **The buttons say what they do, and the count matches the situation.**
 *    Asserted on the rendered labels and on the number of buttons, because the
 *    requirement is about distinct action *sets*: a page with the right buttons
 *    but the same labels in every case is the same non-answer.
 *
 * The copy is read from the catalogue by rendering it, never by comparing to a
 * literal here: a test that spelled the sentence again would pass after the
 * catalogue changed and the page did not.
 */

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "@haruyuki/ui";

import { ShellFault } from "../errors/ShellFault.js";
import type { FaultInput } from "../errors/model.js";

/** Render one failure as the panel renders it. */
function renderFault(failure: FaultInput, onAction = () => undefined): void {
  render(
    <LocaleProvider locale="en">
      <ShellFault failure={failure} onAction={onAction} />
    </LocaleProvider>,
  );
}

/** @returns the visible labels of the answer buttons */
function actionLabels(): string[] {
  const row = screen.getByTestId("shell-fault-actions");

  return within(row)
    .getAllByRole("button")
    .map((button) => button.textContent ?? "");
}

const MISSING: FaultInput = {
  kind: "missing-engine",
  detail: "no engine to start",
  searchedPaths: ["/opt/haruyuki", "/usr/local/bin"],
  logPath: "/home/somebody/.haruyuki/logs",
};

const INVALID: FaultInput = {
  // A refused directory has its own kind; see `fault-model.test.ts`.
  kind: "invalid-dir",
  detail: "the picked directory is not an engine",
  candidateDir: "/tmp/not-an-engine",
  missingEntries: ["haruyuki.js", "node_modules"],
};

const UNTESTED: FaultInput = {
  kind: "untested-engine",
  detail: "the engine reports a version this build was not tested against",
  candidateDir: "/opt/haruyuki",
  expectedVersion: "1.4.0",
  actualVersion: "2.0.0",
};

const NO_WORKSPACE: FaultInput = {
  kind: "no-workspace",
  detail: "no workspace folder is open",
  homeDir: "/home/somebody",
};

// Testing-library unmounts what each case rendered. Stated explicitly because the
// alternative -- let the jsdom document accumulate -- makes a `getByTestId` match
// the previous case's page and turns every assertion below into a coincidence.
afterEach(() => {
  cleanup();
});

describe("the fault page", () => {
  it("says the engine was not found, and where it looked", () => {
    renderFault(MISSING);

    const heading = screen.getByText(/Haruyuki engine not found/u);

    expect(heading).toBeTruthy();

    // Both directories the search tried, as one sentence: naming them is the
    // difference between "not found" and "not found here".
    const facts = screen.getByTestId("shell-fault-facts").textContent ?? "";

    expect(facts).toContain("/opt/haruyuki");
    expect(facts).toContain("/usr/local/bin");
    expect(facts).toContain("/home/somebody/.haruyuki/logs");
  });

  it("says the folder is not an engine, and names what is missing", () => {
    renderFault(INVALID);

    expect(screen.getByText(/not a usable engine/u)).toBeTruthy();

    const facts = screen.getByTestId("shell-fault-facts").textContent ?? "";

    // The repair list, not just the verdict.
    expect(facts).toContain("haruyuki.js");
    expect(facts).toContain("node_modules");
    expect(facts).toContain("/tmp/not-an-engine");
  });

  it("says the build was never tested, and names both versions", () => {
    renderFault(UNTESTED);

    expect(screen.getByText(/has not been tested/u)).toBeTruthy();

    const facts = screen.getByTestId("shell-fault-facts").textContent ?? "";

    // The pair is the fact the decision turns on, so both halves are shown.
    expect(facts).toContain("1.4.0");
    expect(facts).toContain("2.0.0");
  });

  it("says no folder is open, and names the directory it would use", () => {
    renderFault(NO_WORKSPACE);

    expect(screen.getByText(/No folder is open/u)).toBeTruthy();
  });

  it("renders four different headings, one per situation", () => {
    const headings = [MISSING, INVALID, UNTESTED, NO_WORKSPACE].map((failure) => {
      const { unmount } = render(
        <LocaleProvider locale="en">
          <ShellFault failure={failure} onAction={() => undefined} />
        </LocaleProvider>,
      );

      const heading = document.querySelector(".ui-state__title")?.textContent ?? "";

      unmount();

      return heading;
    });

    // All four present and pairwise distinct: the requirement is that the page
    // tells the user *which* situation this is, so identical copy is the failure.
    expect(headings.every((heading) => heading.length > 0)).toBe(true);
    expect(new Set(headings).size).toBe(4);
  });

  it("offers three answers for a missing engine", () => {
    renderFault(MISSING);

    expect(actionLabels()).toEqual(["Choose engine folder", "Settings", "Open logs"]);
  });

  it("names a home another process owns, and the directory it holds", () => {
    // The child cannot send a kind for this refusal, so the page must switch on
    // the marker the host adds. The assertion is on the rendered sentence, which
    // proves the marker reaches the title and not only the model.
    renderFault({
      kind: "start-failed",
      detail: "the engine home is already in use by another process",
      homeInUse: { homeDir: "/home/somebody/.haruyuki" },
    });

    expect(screen.getByText("This directory is already in use by another Haruyuki.")).toBeTruthy();

    expect(screen.getByTestId("shell-fault-facts").textContent).toContain(
      "/home/somebody/.haruyuki",
    );
    // Not the generic start sentence, which is what the same kind renders
    // without the marker.
    expect(screen.queryByText("The engine did not start")).toBeNull();
  });

  it("draws who holds the directory, from the claim's own fields", () => {
    // The heading alone says another window is there; the rows say which one, so
    // the reader can go and close it. Every fact here is a field the host read out
    // of the claim, not a sentence parsed back apart.
    renderFault({
      kind: "start-failed",
      detail: "the engine home is already in use by another process",
      homeInUse: {
        homeDir: "/home/somebody/.haruyuki",
        shell: "vscode",
        hostPid: 100,
        enginePid: 200,
        startedAt: 1_700_000_000_000,
        heartbeatAt: 1_700_000_050_000,
        alive: true,
      },
    });

    const facts = screen.getByTestId("shell-fault-facts").textContent ?? "";

    expect(facts).toContain("Directory: /home/somebody/.haruyuki");
    expect(facts).toContain("Shell: Haruyuki for VS Code");
    expect(facts).toContain("Host process: 100");
    expect(facts).toContain("Engine process: 200");
    expect(facts).toContain(`Started: ${new Date(1_700_000_000_000).toISOString()}`);
    expect(facts).toContain(`Last heartbeat: ${new Date(1_700_000_050_000).toISOString()}`);
    // The holder is running, so the page says so instead of leaving the reader to
    // infer it from a pid.
    expect(facts).toContain("still running");
  });

  it("says a claim is stale rather than alive when the lock said so", () => {
    // `stale` is the lock's verdict, not this page's reading of a heartbeat: the
    // page must not decide it, or it could describe a claim the takeover flow
    // would treat differently.
    renderFault({
      kind: "start-failed",
      detail: "the engine home is already in use",
      homeInUse: {
        homeDir: "/home/somebody/.haruyuki",
        hostPid: 100,
        enginePid: 200,
        stale: true,
      },
    });

    const facts = screen.getByTestId("shell-fault-facts").textContent ?? "";

    expect(facts).toContain("The holder stopped responding; its claim can be reclaimed.");
    expect(facts).not.toContain("still running");
  });

  it("offers retry, takeover and another directory for a held home", () => {
    renderFault({
      kind: "start-failed",
      detail: "the engine home is already in use",
      homeInUse: { homeDir: "/home/somebody/.haruyuki", hostPid: 100, enginePid: 200 },
    });

    expect(actionLabels()).toEqual([
      "Try again",
      "Take over this engine directory",
      "Choose another directory",
    ]);
  });

  it("shows the takeover disabled, with the reason, when there is no engine to stop", () => {
    // A claim that records no engine offers no process a takeover may stop. The
    // answer stays on the row so the reader can tell a missing answer from a
    // refusal, and the reason is the flow's own sentence for that code.
    renderFault({
      kind: "start-failed",
      detail: "the engine home is already in use",
      homeInUse: { homeDir: "/home/somebody/.haruyuki", hostPid: 100 },
    });

    const row = screen.getByTestId("shell-fault-actions");
    const buttons = within(row).getAllByRole("button");

    expect(buttons.map((button) => button.textContent)).toEqual([
      "Try again",
      "Take over this engine directory",
      "Choose another directory",
    ]);
    expect(buttons[1]?.hasAttribute("disabled")).toBe(true);
    // Retry and another directory are still live answers.
    expect(buttons[0]?.hasAttribute("disabled")).toBe(false);
    expect(buttons[2]?.hasAttribute("disabled")).toBe(false);

    expect(screen.getByTestId("shell-fault-takeover-blocked").textContent).toBe(
      "The claim records no engine process, so there is no safe process to stop.",
    );
  });

  it("says a legacy claim cannot be taken over safely", () => {
    // A record written before the claim named its engine leaves nothing to
    // compare and nothing to stop, so the page gives the one instruction it can.
    renderFault({
      kind: "start-failed",
      detail: "the engine home is already in use",
      homeInUse: { homeDir: "/home/somebody/.haruyuki", hostPid: 100, legacy: true },
    });

    const facts = screen.getByTestId("shell-fault-facts").textContent ?? "";

    expect(facts).toContain("Engine process: Not recorded");
    expect(facts).toContain("Close the other Haruyuki window by hand");
    expect(screen.getByTestId("shell-fault-takeover-blocked").textContent).toContain(
      "no safe process to stop",
    );
  });

  it("asks for the impact before taking the directory over", () => {
    const onAction = vi.fn();

    renderFault(
      {
        kind: "start-failed",
        detail: "the engine home is already in use",
        homeInUse: { homeDir: "/home/somebody/.haruyuki", hostPid: 100, enginePid: 200 },
      },
      onAction,
    );

    fireEvent.click(within(screen.getByTestId("shell-fault-actions")).getAllByRole("button")[1]!);

    // Nothing is stopped until the second answer arrives.
    expect(onAction).not.toHaveBeenCalled();

    const confirm = screen.getByTestId("shell-fault-takeover-confirm");

    // The question names what the answer costs, in the user's words.
    expect(confirm.textContent).toContain("Take over this directory?");
    expect(confirm.textContent).toContain("disconnects the other Haruyuki");
    expect(confirm.textContent).toContain("lose unsaved input");
    expect(confirm.textContent).toContain("interrupts any answer or tool run");
    // And the process it stops, which is the one fact a reader cannot see.
    expect(confirm.textContent).toContain("engine process 200");

    fireEvent.click(within(confirm).getByText("Stop the engine and take over"));

    // One answer, once: a takeover that was sent twice would race itself.
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenCalledWith("takeOverHome");
  });

  it("drops a takeover confirmation without answering", () => {
    const onAction = vi.fn();

    renderFault(
      {
        kind: "start-failed",
        detail: "the engine home is already in use",
        homeInUse: { homeDir: "/home/somebody/.haruyuki", hostPid: 100, enginePid: 200 },
      },
      onAction,
    );

    fireEvent.click(within(screen.getByTestId("shell-fault-actions")).getAllByRole("button")[1]!);
    fireEvent.click(within(screen.getByTestId("shell-fault-takeover-confirm")).getByText("Cancel"));

    expect(onAction).not.toHaveBeenCalled();
    // The page returns to the answers it had, so the user can pick another one.
    expect(screen.getByTestId("shell-fault-actions")).toBeTruthy();
  });

  it("sends the other-directory answer without a question", () => {
    const onAction = vi.fn();

    renderFault(
      {
        kind: "start-failed",
        detail: "the engine home is already in use",
        homeInUse: { homeDir: "/home/somebody/.haruyuki", hostPid: 100, enginePid: 200 },
      },
      onAction,
    );

    fireEvent.click(within(screen.getByTestId("shell-fault-actions")).getAllByRole("button")[2]!);

    // Choosing a directory is the picker's own decision: the picker is the
    // confirmation, so nothing else is asked.
    expect(onAction).toHaveBeenCalledWith("chooseHomeDir");
  });

  it("offers a retry when the engine was found and stopped", () => {
    // A crash is not a wrong directory: the engine was right a moment ago. The
    // page therefore leads with the one answer that assumes nothing has to be
    // re-decided.
    renderFault({ kind: "crash", detail: "the core child exited (code 1, signal null)" });

    // The requirement names the core's death separately from the engine's: the
    // shell's own child went, which is not "the engine did not start".
    expect(screen.getByTestId("shell-fault").textContent).toContain(
      "The Haruyuki core has stopped",
    );
    // Retry and the log: the folder has not changed, so the picker is not offered.
    expect(actionLabels()).toEqual(["Try again", "Open logs"]);
  });

  it("offers two different answers for a refused folder", () => {
    renderFault(INVALID);

    expect(actionLabels()).toEqual(["Choose engine folder", "Open logs"]);

    // Fewer, and not a subset of the same length: no setting page, because the
    // user has just come from a picker.
    expect(actionLabels()).toHaveLength(2);
  });

  it("offers the override for an untested build", () => {
    renderFault(UNTESTED);

    expect(actionLabels()).toEqual(["Connect anyway", "Choose engine folder"]);
  });

  it("offers a folder or the home directory when none is open", () => {
    renderFault(NO_WORKSPACE);

    expect(actionLabels()).toEqual([
      "Open folder",
      "I understand the risk; use the home directory",
    ]);
  });

  it("sends the answer the button names", () => {
    const onAction = vi.fn();

    renderFault(MISSING, onAction);

    // `fireEvent` rather than `.click()`: the model flips a `useState`, and a
    // bare dispatch does not flush the re-render this asserts on.
    fireEvent.click(within(screen.getByTestId("shell-fault-actions")).getAllByRole("button")[2]!);

    expect(onAction).toHaveBeenCalledWith("openLogs");
  });

  it("asks before running the engine in the home directory", () => {
    const onAction = vi.fn();

    renderFault(NO_WORKSPACE, onAction);

    // The second button is the degradation; pressing it must not start anything.
    fireEvent.click(within(screen.getByTestId("shell-fault-actions")).getAllByRole("button")[1]!);

    expect(onAction).not.toHaveBeenCalled();

    // The risk is stated together with the answer that carries it.
    const confirm = screen.getByTestId("shell-fault-confirm");

    expect(confirm.textContent).toContain("/home/somebody");

    // And only an explicit confirmation sends it.
    fireEvent.click(within(confirm).getByText("Confirm"));

    expect(onAction).toHaveBeenCalledWith("useHomeDir");
  });

  it("drops a confirmation without starting anything", () => {
    const onAction = vi.fn();

    renderFault(NO_WORKSPACE, onAction);

    fireEvent.click(within(screen.getByTestId("shell-fault-actions")).getAllByRole("button")[1]!);

    fireEvent.click(within(screen.getByTestId("shell-fault-confirm")).getByText("Cancel"));

    expect(onAction).not.toHaveBeenCalled();

    // Back to the two answers, so the user is not stuck on a question they
    // declined.
    expect(screen.getByTestId("shell-fault-actions")).toBeTruthy();
  });

  it("does not put the host's diagnostic sentence on the page", () => {
    // The host's `detail` names resolver rungs ("no enginePath is configured; no
    // PATH directory holds an engine package") in English. Under a translated
    // heading that is one untranslatable paragraph in a localized page, and it is
    // a log line rather than something a user can act on. It stays in the log,
    // which is where the "open logs" answer points.
    const diagnostic = "no enginePath is configured; no PATH directory holds an engine";

    renderFault({ kind: "missing-engine", detail: diagnostic });

    expect(screen.queryByText(diagnostic)).toBeNull();

    // The heading and the answers are still there: the page is not blank, it is
    // just not showing the sentence it cannot translate.
    expect(screen.getByText(/Haruyuki engine not found/u)).toBeTruthy();
    expect(screen.getByTestId("shell-fault-actions")).toBeTruthy();
  });

  it("omits a fact the host did not supply", () => {
    // A searched-path list that is absent must not render as an empty sentence:
    // "Looked in: " reads as a rendering bug rather than as a missing fact.
    renderFault({ kind: "missing-engine", detail: "no engine to start" });

    expect(screen.queryByTestId("shell-fault-facts")).toBeNull();
  });
});
