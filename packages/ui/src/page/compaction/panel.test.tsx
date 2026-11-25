// @vitest-environment jsdom
/**
 * The compaction panel, as the reader meets it.
 *
 * The assertions are about behaviour and structure, not about appearance: jsdom
 * performs no layout, so a test that read a computed width would only restate the
 * stylesheet. What is checked instead is the part the reader depends on -- which
 * state is drawn, which control is offered or disabled, what a failure says, and
 * where focus can go.
 *
 * The kata of this file is the split between a normal outcome and a fault. A
 * conversation with nothing to compact and a cancelled run are answers, an
 * expired preview is a thing to redo, and only a real refusal is painted as an
 * error. Each of those is a case below because a single "failure" test would
 * pass while every one of them was drawn in the same red.
 */

import type {
  CompactionBlockView,
  CompactionFailureKind,
  CompactionPhase,
  CompactionPreviewView,
  CompactionReceiptView,
} from "@haruyuki/core/compaction";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { createTranslator, LocaleProvider, type MessageKey } from "../../i18n/index.js";

import { CompactionPanel } from "./panel.js";
import { COMPACTION_PANEL_CSS, COMPACTION_PANEL_STYLE_ELEMENT_ID } from "./styles.js";

/** One cut-point row with every field the panel reads. */
function block(overrides: Partial<CompactionBlockView> = {}): CompactionBlockView {
  return {
    index: 1,
    title: "Session start and greeting",
    createdBy: "summarizer",
    messageCount: 2,
    tokens: 456,
    startsAt: "2026-11-25T10:44:54.290Z",
    sparse: false,
    ...overrides,
  };
}

/** One preview with a suggested row. */
function preview(overrides: Partial<CompactionPreviewView> = {}): CompactionPreviewView {
  return {
    prepareId: "prep-1",
    model: "deepseek/deepseek-flash",
    overview: "## Open threads",
    blocks: [block({ index: 1 }), block({ index: 2, title: "Double bass background" })],
    suggestionIndex: 2,
    degraded: null,
    ...overrides,
  };
}

/** One receipt that wrote something. */
function receipt(overrides: Partial<CompactionReceiptView> = {}): CompactionReceiptView {
  return {
    executed: true,
    foldedTopics: ["Session start and greeting"],
    messagesBefore: 8,
    messagesAfter: 7,
    requestedTitle: "Double bass background",
    ...overrides,
  };
}

/** One failed phase. */
function failed(kind: CompactionFailureKind, engineText: string | null = null): CompactionPhase {
  return {
    kind: "failed",
    failure: {
      kind,
      commandCode: engineText === null ? null : "REJECTED",
      engineText,
    },
  };
}

/**
 * Render the panel with spies.
 *
 * @param phase the phase to draw
 * @param locale the catalogue to translate under
 * @returns the render root and the spies
 */
function draw(
  phase: CompactionPhase,
  locale = "en",
): {
  readonly container: HTMLElement;
  readonly onConfirm: ReturnType<typeof vi.fn>;
  readonly onCancel: ReturnType<typeof vi.fn>;
  readonly onRetry: ReturnType<typeof vi.fn>;
  readonly onReprepare: ReturnType<typeof vi.fn>;
} {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  const onRetry = vi.fn();
  const onReprepare = vi.fn();

  const { container } = render(
    <LocaleProvider locale={locale}>
      <CompactionPanel
        phase={phase}
        onConfirm={onConfirm}
        onCancel={onCancel}
        onRetry={onRetry}
        onReprepare={onReprepare}
      />
    </LocaleProvider>,
  );

  return { container, onConfirm, onCancel, onRetry, onReprepare };
}

/** Read the drawn panel, failing the test when nothing was drawn. */
function panelOf(): HTMLElement {
  return screen.getByTestId("compaction-panel");
}

describe("CompactionPanel states", () => {
  it("draws nothing while there is no compaction", () => {
    const { container } = draw({ kind: "idle" });

    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId("compaction-panel")).toBeNull();
  });

  it("says it is preparing and offers only a way out", () => {
    draw({ kind: "preparing" });

    const panel = panelOf();

    expect(panel.getAttribute("data-state")).toBe("preparing");
    expect(panel.getAttribute("aria-busy")).toBe("true");
    expect(screen.getByTestId("compaction-status").textContent).toBe("Preparing the compaction…");
    expect(screen.getByTestId("compaction-cancel")).toBeDefined();
    expect(screen.queryByTestId("compaction-confirm")).toBeNull();
  });

  it("draws the cut-point table in its region and leaves the overview to its own delivery", () => {
    draw({ kind: "preview", preview: preview() });

    // The table is here: its six headers are what a reader picks a cut from, and
    // an empty slot would be a preview nobody can act on.
    expect(screen.getByTestId("compaction-table-slot").childNodes.length).toBeGreaterThan(0);
    expect(screen.getByRole("grid")).toBeTruthy();
    // The overview is still its own delivery; this is the assertion that says so.
    expect(screen.getByTestId("compaction-overview-slot").childNodes).toHaveLength(0);
    expect(panelOf().getAttribute("data-state")).toBe("preview");
  });

  it("confirms the row the engine suggested", async () => {
    const user = userEvent.setup();
    const { onConfirm } = draw({ kind: "preview", preview: preview({ suggestionIndex: 2 }) });

    const confirm = screen.getByTestId("compaction-confirm");

    expect(confirm.hasAttribute("disabled")).toBe(false);

    await user.click(confirm);

    expect(onConfirm).toHaveBeenCalledWith(2);
  });

  it("disables confirmation when the engine named no row this table has", () => {
    draw({ kind: "preview", preview: preview({ suggestionIndex: null }) });

    expect(screen.getByTestId("compaction-confirm").hasAttribute("disabled")).toBe(true);
  });

  it("disables every control while the commit is in flight", () => {
    draw({ kind: "committing", preview: preview() });

    const panel = panelOf();

    expect(panel.getAttribute("data-state")).toBe("committing");
    expect(panel.getAttribute("aria-busy")).toBe("true");
    expect(screen.getByTestId("compaction-cancel").hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("compaction-confirm").hasAttribute("disabled")).toBe(true);
  });

  it("stops Escape from leaving while the commit is in flight", () => {
    const { onCancel } = draw({ kind: "committing", preview: preview() });

    fireEvent.keyDown(panelOf(), { key: "Escape" });

    expect(onCancel).not.toHaveBeenCalled();
  });

  it("keeps the warning about a degraded summary in the committing state too", () => {
    draw({ kind: "committing", preview: preview({ degraded: "format" }) });

    expect(screen.getByTestId("compaction-downgrade").getAttribute("data-degraded")).toBe("format");
  });
});

describe("CompactionPanel receipt", () => {
  it("names the chosen cut, the folded topics and the message counts", () => {
    draw({ kind: "receipt", receipt: receipt() });

    expect(screen.getByTestId("compaction-outcome").textContent).toBe("Compaction complete");
    expect(screen.getByTestId("compaction-requested-title").textContent).toBe(
      "Your chosen cut: Double bass background",
    );
    expect(screen.getByTestId("compaction-folded-topics").textContent).toBe(
      "Session start and greeting",
    );
    expect(screen.getByTestId("compaction-message-counts").textContent).toBe("Messages: 8 → 7");
  });

  it("says nothing was written for an unexecuted commit, and keeps its stated zeroes", () => {
    draw({
      kind: "receipt",
      receipt: receipt({
        executed: false,
        foldedTopics: [],
        messagesBefore: 0,
        messagesAfter: 0,
        requestedTitle: null,
      }),
    });

    expect(screen.getByTestId("compaction-outcome").textContent).toBe(
      "Nothing was written this time",
    );
    expect(screen.queryByTestId("compaction-requested-title")).toBeNull();
    expect(screen.getByTestId("compaction-message-counts").textContent).toBe("Messages: 0 → 0");
  });

  it("omits a fact the answer did not carry instead of inventing one", () => {
    draw({
      kind: "receipt",
      receipt: receipt({
        foldedTopics: null,
        messagesBefore: null,
        messagesAfter: null,
        requestedTitle: null,
      }),
    });

    expect(screen.queryByTestId("compaction-folded-topics")).toBeNull();
    expect(screen.queryByTestId("compaction-message-counts")).toBeNull();
  });

  it("offers only the way out", () => {
    draw({ kind: "receipt", receipt: receipt() });

    expect(screen.getByTestId("compaction-close")).toBeDefined();
    expect(screen.queryByTestId("compaction-retry")).toBeNull();
    expect(screen.queryByTestId("compaction-confirm")).toBeNull();
  });
});

describe("CompactionPanel failures", () => {
  /** Expected tone and primary action, one row per failure kind. */
  const expectations: ReadonlyArray<{
    readonly kind: CompactionFailureKind;
    readonly tone: "neutral" | "warning" | "danger";
    readonly action: "retry" | "reprepare" | "dismiss";
  }> = [
    { kind: "nothing-to-compact", tone: "neutral", action: "dismiss" },
    { kind: "cancelled", tone: "neutral", action: "dismiss" },
    { kind: "no-row-chosen", tone: "neutral", action: "reprepare" },
    { kind: "prepare-expired", tone: "neutral", action: "reprepare" },
    { kind: "block-index-out-of-range", tone: "danger", action: "retry" },
    { kind: "backend-unsupported", tone: "danger", action: "retry" },
    { kind: "busy", tone: "warning", action: "retry" },
    { kind: "unknown", tone: "danger", action: "retry" },
  ];

  /** The catalogue key each failure kind's sentence comes from. */
  const sentenceKeys: Readonly<Record<CompactionFailureKind, MessageKey>> = {
    "nothing-to-compact": "page.compaction.failure.nothingToCompact",
    cancelled: "page.compaction.failure.cancelled",
    "no-row-chosen": "page.compaction.failure.noRowChosen",
    "prepare-expired": "page.compaction.failure.prepareExpired",
    "block-index-out-of-range": "page.compaction.failure.blockIndexOutOfRange",
    "backend-unsupported": "page.compaction.failure.backendUnsupported",
    busy: "page.compaction.failure.busy",
    unknown: "page.compaction.failure.unknown",
  };

  const t = createTranslator("en");

  it("gives every failure kind its own sentence, tone and primary action", () => {
    for (const expectation of expectations) {
      const { container } = draw(failed(expectation.kind));
      const panel = container.querySelector<HTMLElement>('[data-testid="compaction-panel"]');

      expect(panel?.getAttribute("data-tone"), expectation.kind).toBe(expectation.tone);
      expect(container.querySelector('[data-testid="compaction-outcome"]')?.textContent).toBe(
        t(sentenceKeys[expectation.kind]),
      );
      expect(
        container.querySelector('[data-testid="compaction-retry"]') !== null,
        expectation.kind,
      ).toBe(expectation.action === "retry");
      expect(
        container.querySelector('[data-testid="compaction-reprepare"]') !== null,
        expectation.kind,
      ).toBe(expectation.action === "reprepare");
      // Every failure keeps a way out, including a normal outcome.
      expect(
        container.querySelector('[data-testid="compaction-close"]') !== null,
        expectation.kind,
      ).toBe(true);
    }
  });

  it("does not paint a normal outcome as an error", () => {
    for (const kind of ["nothing-to-compact", "cancelled", "no-row-chosen"] as const) {
      const { container } = draw(failed(kind));
      const panel = container.querySelector<HTMLElement>('[data-testid="compaction-panel"]');

      expect(panel?.getAttribute("data-tone"), kind).toBe("neutral");
      // A neutral outcome is a status, not an alert: it must not interrupt.
      expect(container.querySelector('[role="alert"]'), kind).toBeNull();
      expect(
        container.querySelector('[data-testid="compaction-outcome"]')?.getAttribute("role"),
      ).toBe("status");
      expect(container.querySelector('[data-testid="compaction-failed-heading"]'), kind).toBeNull();
    }
  });

  it("guides a reader who never chose a row instead of reporting a fault", () => {
    draw(failed("no-row-chosen"));

    // Nothing was sent and nothing failed; the reader still has to choose. The
    // copy therefore asks for a cut point and the way on is a fresh preview.
    expect(panelOf().getAttribute("data-tone")).toBe("neutral");
    expect(screen.getByTestId("compaction-outcome").textContent).toBe("Choose a cut point first");
    expect(screen.getByTestId("compaction-outcome").getAttribute("role")).toBe("status");
    expect(screen.getByTestId("compaction-reprepare")).toBeDefined();
    expect(screen.queryByTestId("compaction-retry")).toBeNull();
    expect(screen.queryByTestId("compaction-engine-text")).toBeNull();
  });

  it("treats an expired preview as a thing to redo, not as a fault", () => {
    draw(failed("prepare-expired"));

    expect(panelOf().getAttribute("data-tone")).toBe("neutral");
    expect(screen.getByTestId("compaction-reprepare")).toBeDefined();
    expect(screen.queryByTestId("compaction-retry")).toBeNull();
    expect(screen.getByTestId("compaction-outcome").getAttribute("role")).toBe("status");
  });

  it("quotes the engine's own sentence verbatim for a real fault", () => {
    const sentence = "compaction failed: model returned nothing";
    draw(failed("unknown", sentence));

    expect(screen.getByTestId("compaction-engine-text").textContent).toBe(sentence);
    expect(panelOf().getAttribute("data-tone")).toBe("danger");
    expect(screen.getByTestId("compaction-outcome").getAttribute("role")).toBe("alert");
    expect(screen.getByTestId("compaction-retry")).toBeDefined();
  });

  it("quotes the out-of-range sentence instead of swallowing it", () => {
    const sentence =
      "block_index 999 is out of range: this preview has 4 blocks. Pick an index from topic_report.blocks, or omit block_index to compress by the rate.";
    draw(failed("block-index-out-of-range", sentence));

    expect(screen.getByTestId("compaction-engine-text").textContent).toBe(sentence);
  });

  it("keeps the engine's sentence out of a normal outcome", () => {
    // The engine states "nothing to trim" as a refusal, but the panel's own
    // sentence is the required copy for that outcome; echoing the engine here
    // would show a second, English-only explanation of a normal result.
    draw(failed("nothing-to-compact", "Nothing to trim: this conversation is too short."));

    expect(screen.queryByTestId("compaction-engine-text")).toBeNull();
  });

  it("marks a busy engine as a warning rather than a fault", () => {
    draw(failed("busy", "A compaction is already running for this conversation."));

    expect(panelOf().getAttribute("data-tone")).toBe("warning");
    expect(screen.getByTestId("compaction-retry")).toBeDefined();
    expect(screen.getByTestId("compaction-outcome").getAttribute("role")).toBe("status");
  });
});

describe("CompactionPanel keyboard and locale", () => {
  it("reaches both preview controls by Tab and runs the focused one with Enter", async () => {
    const user = userEvent.setup();
    const { onConfirm } = draw({ kind: "preview", preview: preview() });

    const cancel = screen.getByTestId("compaction-cancel");
    const confirm = screen.getByTestId("compaction-confirm");

    // The table comes first in reading order, and it is one tab stop rather than
    // one per row: a roving index means a table of ten blocks does not cost ten
    // presses to walk past. A keyboard reader therefore reaches the row it will
    // confirm before reaching the control that confirms it.
    await user.tab();

    expect(document.activeElement?.getAttribute("data-block-index")).toBe("2");

    await user.tab();
    expect(document.activeElement).toBe(cancel);

    await user.tab();
    expect(document.activeElement).toBe(confirm);

    await user.keyboard("{Enter}");

    expect(onConfirm).toHaveBeenCalledWith(2);
  });

  it("leaves the panel when Escape is pressed inside it", async () => {
    const user = userEvent.setup();
    const { onCancel } = draw({ kind: "preview", preview: preview() });

    screen.getByTestId("compaction-cancel").focus();
    await user.keyboard("{Escape}");

    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("draws the same state in Chinese without leaving English behind", () => {
    draw({ kind: "preparing" }, "zh-CN");

    expect(screen.getByTestId("compaction-panel").getAttribute("aria-label")).toBe("上下文压缩");
    expect(screen.getByTestId("compaction-cancel").textContent).toBe("取消");
  });
});

describe("CompactionPanel mounting", () => {
  it("is a normal-flow footer strip, not a dialog or an overlay", () => {
    draw({ kind: "preparing" });

    const panel = panelOf();

    // The page mounts this as the first child of the footer column; the marker is
    // how a test or a reviewer names the strip without reading styles.
    expect(panel.getAttribute("data-footer-slot")).toBe("compaction");
    expect(panel.getAttribute("role")).toBe("region");
    expect(panel.getAttribute("style")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    // No `position` or `z-index` in the panel's own rule: the stacking order is
    // the footer column's, not a number this component could get wrong.
    const rule = /\.hz-compaction-panel\s*\{([^}]*)\}/.exec(COMPACTION_PANEL_CSS)?.[1] ?? "";
    expect(rule).not.toContain("position");
    expect(rule).not.toContain("z-index");
  });

  it("installs its stylesheet once, however often it renders", () => {
    draw({ kind: "preparing" });
    draw({ kind: "receipt", receipt: receipt() });

    expect(document.querySelectorAll(`#${COMPACTION_PANEL_STYLE_ELEMENT_ID}`)).toHaveLength(1);
  });
});
