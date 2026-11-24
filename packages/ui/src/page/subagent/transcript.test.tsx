// @vitest-environment jsdom
/**
 * The read-only transcript panel, state by state.
 *
 * The five states exist because they need five different sentences. A test that
 * only checked "something rendered" would pass on a panel that showed "empty"
 * for a run whose conversation simply has not loaded yet, which is the exact
 * confusion the state type was introduced to remove. So each state is mounted on
 * its own and its own sentence is asserted, read from the catalogue through the
 * same translator the component uses.
 *
 * Two assertions go beyond the copy:
 *
 * - the error state must render the engine's sentence *unchanged*, so the test
 *   uses a string with characters a rephrasing pass would eat (a quote, a
 *   newline, a non-ASCII dash) and compares it character for character;
 * - the panel must contain **no composer, no send control, no approval bar and no
 *   input**. That is the whole point of the panel, and the absence of a
 *   component is exactly the kind of fact a later change reverses silently.
 */

import type { Block } from "@haruyuki/protocol";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { createTranslator } from "../../i18n/index.js";
import { ALL_TOKEN_SLOTS } from "../../tokens/index.js";

import { textBlock } from "../message/test-fixtures.js";

import { ensureSubagentStyles, SUBAGENT_CSS, SUBAGENT_STYLE_ELEMENT_ID } from "./styles.js";
import { TranscriptOverlay, type TranscriptRun } from "./transcript.js";

/** English, matching the catalogue the rest of the page tests read. */
const t = createTranslator("en");

/**
 * One run in one state, with no fields the test did not ask for.
 *
 * @param overrides fields to replace
 * @returns the run
 */
function run(overrides: Partial<TranscriptRun> = {}): TranscriptRun {
  const entity: TranscriptRun = {
    subagentId: "subagent-1",
    label: "subagent-1",
    state: "ready",
    blocks: [textBlock()],
  };

  return Object.assign(entity, overrides);
}

/**
 * Mount the panel with the given callbacks.
 *
 * The callbacks default to inert functions so a test that only cares about the
 * rendered state does not have to supply three of them, and a test that does care
 * passes its own recorder.
 *
 * @param runs the runs to offer
 * @param selectedId the selected run
 * @param options overrides for the callbacks
 * @returns the render root
 */
function mount(
  runs: readonly TranscriptRun[],
  selectedId: string,
  options: {
    readonly onRetry?: () => void;
    readonly onClose?: () => void;
    readonly onSelect?: (subagentId: string) => void;
  } = {},
): { readonly container: HTMLElement } {
  const { container } = render(
    <TranscriptOverlay
      runs={runs}
      selectedId={selectedId}
      onSelect={options.onSelect ?? (() => undefined)}
      onClose={options.onClose ?? (() => undefined)}
      onRetry={options.onRetry}
    />,
  );

  return { container };
}

describe("TranscriptOverlay states", () => {
  it("draws a ready run as a message-block list over its blocks", () => {
    mount(
      [run({ state: "ready", blocks: [textBlock({ id: "block-1", text: "Checked the build." })] })],
      "subagent-1",
    );

    const ready = screen.getByTestId("transcript-ready");

    expect(within(ready).getByTestId("message-block-list")).toBeDefined();
    expect(ready.textContent).toContain("Checked the build.");
  });

  it("says it is loading rather than showing an empty box", () => {
    mount([run({ state: "loading" })], "subagent-1");

    const loading = screen.getByTestId("transcript-loading");

    expect(loading.textContent).toBe(t("component.transcript.loading"));
    expect(screen.queryByTestId("message-block-list")).toBeNull();
  });

  it("says the run has no messages yet when it is empty", () => {
    mount([run({ state: "empty" })], "subagent-1");

    expect(screen.getByTestId("transcript-empty").textContent).toBe(
      t("component.transcript.empty"),
    );
  });

  it("says the run has no conversation of its own when it is unavailable", () => {
    // The engine reported a run with no conversation id. There is nothing to
    // read, and that is a fact to state rather than a failure to report.
    mount(
      [run({ subagentId: "subagent-2", label: "subagent-2", state: "unavailable" })],
      "subagent-2",
    );

    expect(screen.getByTestId("transcript-unavailable").textContent).toBe(
      t("component.transcript.unavailable"),
    );
    expect(screen.queryByTestId("message-block-list")).toBeNull();
  });

  it("treats a ready run with no blocks as empty instead of drawing a blank body", () => {
    mount([run({ state: "ready", blocks: [] })], "subagent-1");

    expect(screen.getByTestId("transcript-empty").textContent).toBe(
      t("component.transcript.empty"),
    );
    expect(screen.queryByTestId("message-block-list")).toBeNull();
  });
});

describe("TranscriptOverlay error state", () => {
  it("passes the engine's sentence through unchanged and offers a retry", () => {
    const onRetry = vi.fn();
    // A sentence a rephrasing pass would rewrite: a newline, an em dash, quotes.
    const errorText = 'Read failed: "connection" reset\n— retry when ready';

    mount([run({ state: "error", errorText })], "subagent-1", { onRetry });

    const error = screen.getByTestId("transcript-error");

    expect(error.querySelector(".hz-subagent-transcript__error")?.textContent).toBe(errorText);

    fireEvent.click(screen.getByTestId("transcript-retry"));

    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("draws no retry control when the host has no way to retry", () => {
    mount([run({ state: "error", errorText: "Read failed" })], "subagent-1");

    // The sentence is still the engine's own.
    expect(screen.getByTestId("transcript-error").textContent).toContain("Read failed");
    // A button nobody listens to is worse than no button.
    expect(screen.queryByTestId("transcript-retry")).toBeNull();
  });
});

describe("TranscriptOverlay selection", () => {
  it("draws no chooser for a single run", () => {
    mount([run()], "subagent-1");

    expect(screen.queryByTestId("transcript-chooser")).toBeNull();
    // With one run the label still says which one it is.
    expect(screen.getByTestId("transcript-label").textContent).toBe("subagent-1");
  });

  it("draws a labelled chooser for two runs and marks the selected one", () => {
    mount(
      [
        run({ subagentId: "subagent-1", label: "First run" }),
        run({ subagentId: "subagent-2", label: "Second run", state: "empty" }),
      ],
      "subagent-2",
    );

    const chooser = screen.getByTestId("transcript-chooser");

    // The group is named by its visible label rather than by a second copy of
    // the same sentence: one source of truth, and no double announcement.
    const pickLabel = within(chooser).getByText(t("component.transcript.pick"));

    expect(chooser.getAttribute("aria-labelledby")).toBe(pickLabel.getAttribute("id"));
    expect(chooser.getAttribute("aria-label")).toBeNull();

    const options = within(chooser).getAllByTestId("transcript-option");

    expect(options).toHaveLength(2);
    expect(options[0]?.getAttribute("aria-current")).toBe("false");
    expect(options[1]?.getAttribute("aria-current")).toBe("true");
    // The selected run is the one whose body is on screen.
    expect(screen.getByTestId("transcript-empty")).toBeDefined();
  });

  it("reports the id of the run the reader picks", () => {
    const selections: string[] = [];

    mount(
      [
        run({ subagentId: "subagent-1", label: "First run" }),
        run({ subagentId: "subagent-2", label: "Second run", state: "loading" }),
      ],
      "subagent-1",
      { onSelect: (subagentId) => selections.push(subagentId) },
    );

    const options = screen.getAllByTestId("transcript-option");

    fireEvent.click(options[1] as HTMLElement);

    expect(selections).toEqual(["subagent-2"]);
  });
});

describe("TranscriptOverlay read-only guarantee", () => {
  it("contains no composer, no send control, no approval bar and no input", () => {
    const blocks: readonly Block[] = [textBlock()];

    const { container } = mount(
      [
        run({ state: "ready", blocks }),
        run({
          subagentId: "subagent-2",
          label: "Failed",
          state: "error",
          errorText: "Read failed",
        }),
      ],
      "subagent-1",
      { onRetry: () => undefined },
    );

    // Nothing in this tree can take an answer from the reader: no text field, no
    // textarea, no form, no contenteditable, and no approval bar.
    expect(container.querySelector("input")).toBeNull();
    expect(container.querySelector("textarea")).toBeNull();
    expect(container.querySelector("form")).toBeNull();
    expect(container.querySelector("[contenteditable]")).toBeNull();
    expect(container.querySelector(".hz-approval-bar")).toBeNull();
    expect(container.querySelector("[data-testid='approval-bar']")).toBeNull();
    expect(screen.queryByTestId("composer-input")).toBeNull();
    expect(screen.queryByTestId("composer-send")).toBeNull();
    expect(screen.queryByTestId("composer-stop")).toBeNull();
    expect(screen.queryByTestId("composer-hint")).toBeNull();

    // The only controls are the way out, the run chooser and (on a failure) a
    // retry: every one of them reads, none of them writes to the conversation.
    const controls = [...container.querySelectorAll("button")].map(
      (button) => button.getAttribute("data-testid") ?? button.className,
    );

    expect(new Set(controls)).toEqual(new Set(["transcript-close", "transcript-option"]));
  });

  it("stays read-only in the error state too, where a retry control is drawn", () => {
    // The error state is the one place this panel gains a control of its own.
    // "Read the run again" is not "answer the run", so the guarantee has to hold
    // there as well -- and that is exactly the state a later change would be
    // most tempted to grow a text box in.
    const { container } = mount([run({ state: "error", errorText: "Read failed" })], "subagent-1", {
      onRetry: () => undefined,
    });

    expect(container.querySelector("input")).toBeNull();
    expect(container.querySelector("textarea")).toBeNull();
    expect(container.querySelector("form")).toBeNull();
    expect(container.querySelector("[contenteditable]")).toBeNull();
    expect(container.querySelector(".hz-approval-bar")).toBeNull();

    const controls = [...container.querySelectorAll("button")].map(
      (button) => button.getAttribute("data-testid") ?? button.className,
    );

    expect(new Set(controls)).toEqual(new Set(["transcript-close", "transcript-retry"]));
  });
});

describe("TranscriptOverlay chrome", () => {
  it("headings and the close control are the panel's own words", () => {
    const closes: number[] = [];

    mount([run()], "subagent-1", { onClose: () => closes.push(1) });

    // The panel is a labelled region, not a dialog: it traps no focus and blocks
    // nothing, so claiming dialog semantics would promise modal behaviour it does
    // not have. The accessible name comes from the heading, so the two cannot
    // drift apart.
    const panel = screen.getByTestId("subagent-transcript-panel");
    const heading = within(panel).getByRole("heading", { name: t("component.transcript.title") });

    expect(panel.getAttribute("aria-labelledby")).toBe(heading.getAttribute("id"));
    expect(screen.getByTestId("subagent-transcript")).toBeDefined();
    expect(screen.getByTestId("transcript-close").textContent).toBe(
      t("component.transcript.close"),
    );

    fireEvent.click(screen.getByTestId("transcript-close"));

    expect(closes).toHaveLength(1);
  });

  it("stays closable when the host opened it with no runs at all", () => {
    const closes: number[] = [];

    mount([], "subagent-1", { onClose: () => closes.push(1) });

    expect(screen.getByTestId("transcript-empty").textContent).toBe(
      t("component.transcript.empty"),
    );

    fireEvent.click(screen.getByTestId("transcript-close"));

    expect(closes).toHaveLength(1);
  });
});

describe("subagent stylesheet", () => {
  it("names only declared slots, never a fallback and never a raw colour", () => {
    // jsdom applies no CSS, so the token rule is asserted against the emitted
    // string: a typo'd slot renders as an empty declaration, which no rendered
    // DOM assertion would show.
    const known = new Set(ALL_TOKEN_SLOTS);

    for (const match of SUBAGENT_CSS.matchAll(/var\(\s*(--ui-[A-Za-z0-9-]+)/g)) {
      const name = match[1];

      if (name !== undefined) expect(known.has(name), name).toBe(true);
    }

    expect(SUBAGENT_CSS).not.toMatch(/var\(\s*--ui-[A-Za-z0-9-]+\s*,/);
    expect(SUBAGENT_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\s*\(/);
  });

  it("injects one sheet behind a stable id and is idempotent", () => {
    document.getElementById(SUBAGENT_STYLE_ELEMENT_ID)?.remove();

    const first = ensureSubagentStyles(document);
    const second = ensureSubagentStyles(document);

    expect(first.id).toBe(SUBAGENT_STYLE_ELEMENT_ID);
    expect(second).toBe(first);
    expect(document.querySelectorAll(`#${SUBAGENT_STYLE_ELEMENT_ID}`)).toHaveLength(1);
    expect(first.textContent).toBe(SUBAGENT_CSS);
  });
});
