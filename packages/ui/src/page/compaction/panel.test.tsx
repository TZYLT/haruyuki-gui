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

import { CompactionPanel, OVERVIEW_FOLD_LINES } from "./panel.js";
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

/** An overview of exactly `lines` source lines, so the fold is deterministic. */
function overviewWithLines(lines: number): string {
  return Array.from({ length: lines }, (_, at) =>
    at === 0 ? "## Open threads" : `- Thread ${String(at)}`,
  ).join("\n");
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
 * @param options `locked` mirrors the shell's lock on this instance
 * @returns the render root, the spies and a way to redraw the same instance
 */
function draw(
  phase: CompactionPhase,
  locale = "en",
  options: { readonly locked?: boolean; readonly preselect?: number | null } = {},
): {
  readonly container: HTMLElement;
  readonly onConfirm: ReturnType<typeof vi.fn>;
  readonly onCancel: ReturnType<typeof vi.fn>;
  readonly onRetry: ReturnType<typeof vi.fn>;
  readonly onReprepare: ReturnType<typeof vi.fn>;
  readonly rerender: (
    phase: CompactionPhase,
    options?: { readonly locked?: boolean; readonly preselect?: number | null },
  ) => void;
} {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  const onRetry = vi.fn();
  const onReprepare = vi.fn();

  const tree = (nextPhase: CompactionPhase, nextLocked: boolean, preselect: number | null) => (
    <LocaleProvider locale={locale}>
      <CompactionPanel
        phase={nextPhase}
        locked={nextLocked}
        preselectIndex={preselect}
        onConfirm={onConfirm}
        onCancel={onCancel}
        onRetry={onRetry}
        onReprepare={onReprepare}
      />
    </LocaleProvider>
  );

  const locked = options.locked ?? false;
  const preselect = options.preselect ?? null;
  const { container, rerender } = render(tree(phase, locked, preselect));

  return {
    container,
    onConfirm,
    onCancel,
    onRetry,
    onReprepare,
    rerender: (nextPhase, nextOptions = {}) => {
      rerender(
        tree(
          nextPhase,
          nextOptions.locked ?? locked,
          nextOptions.preselect === undefined ? preselect : nextOptions.preselect,
        ),
      );
    },
  };
}

/** Read the drawn row that carries a given engine index. */
function rowOf(blockIndex: number): HTMLElement {
  const row = screen
    .getAllByTestId("compaction-preview-row")
    .find((candidate) => candidate.getAttribute("data-block-index") === String(blockIndex));

  if (row === undefined) {
    throw new Error(`no drawn row carries data-block-index ${String(blockIndex)}`);
  }

  return row;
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

  it("draws the overview and the cut-point table as separate regions", () => {
    draw({ kind: "preview", preview: preview() });

    // The table is here: its six headers are what a reader picks a cut from, and
    // an empty slot would be a preview nobody can act on.
    expect(screen.getByTestId("compaction-table-slot").childNodes.length).toBeGreaterThan(0);
    expect(screen.getByRole("grid")).toBeTruthy();
    // The overview is its own region, drawn from the engine's own text rather
    // than reserved empty: what will be kept and where the cut goes are separate
    // facts, and neither is a slot inside the other.
    const overview = screen.getByTestId("compaction-overview");
    expect(overview.textContent).toContain("## Open threads");
    expect(screen.getByTestId("compaction-table-slot").contains(overview)).toBe(false);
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

  it("keeps the preview table while the answer travels, and makes it read-only", async () => {
    const user = userEvent.setup();

    draw({ kind: "committing", preview: preview() });

    // The store keeps the preview through the committing phase so the reader can
    // still see the cut they confirmed while the answer travels.
    expect(screen.getByRole("grid")).toBeTruthy();
    expect(screen.getByTestId("compaction-table-slot").childNodes.length).toBeGreaterThan(0);
    expect(screen.getByTestId("compaction-status").textContent).toBe("Compacting…");

    // The pick is already made, so the rows report nothing to change.
    await user.click(rowOf(1));

    expect(rowOf(2).getAttribute("data-selected")).toBe("true");
    expect(rowOf(1).getAttribute("data-selected")).toBeNull();
  });
});

describe("CompactionPanel overview", () => {
  it("draws the engine's text and folds it once it runs past the fold", () => {
    const overview = overviewWithLines(OVERVIEW_FOLD_LINES + 1);

    draw({ kind: "preview", preview: preview({ overview }) });

    const text = screen.getByTestId("compaction-overview-text");

    expect(text.textContent).toBe(overview);
    expect(text.getAttribute("data-folded")).toBe("true");
    expect(screen.getByTestId("compaction-overview-toggle").textContent).toBe("Show more");
  });

  it("shows the whole overview once the reader expands it", async () => {
    const user = userEvent.setup();
    const overview = overviewWithLines(OVERVIEW_FOLD_LINES + 3);

    draw({ kind: "preview", preview: preview({ overview }) });

    const toggle = screen.getByTestId("compaction-overview-toggle");

    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toBe("Show more");

    await user.click(toggle);

    const expanded = screen.getByTestId("compaction-overview-text");

    // The text was never cut by characters -- the fold is a clamp -- so expanding
    // removes the clamp and every line is drawn.
    expect(expanded.textContent).toBe(overview);
    expect(expanded.getAttribute("data-folded")).toBeNull();
    expect(expanded.className).not.toContain("--folded");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.textContent).toBe("Show less");

    await user.click(toggle);

    expect(screen.getByTestId("compaction-overview-text").getAttribute("data-folded")).toBe("true");
    expect(toggle.textContent).toBe("Show more");
  });

  it("keeps the collapse control outside the scrolling body for a long overview", async () => {
    const user = userEvent.setup();
    // Longer than any window could show whole: the fix has to hold for the length
    // of the engine's text, not for one convenient summary.
    const overview = overviewWithLines(200);

    draw({ kind: "preview", preview: preview({ overview }) });

    await user.click(screen.getByTestId("compaction-overview-toggle"));

    const text = screen.getByTestId("compaction-overview-text");
    const toggle = screen.getByTestId("compaction-overview-toggle");

    // Expanded, the body is the box that scrolls: the panel gives it a height
    // budget instead of letting it grow with its text. jsdom lays nothing out, so
    // the structure and the rule that produce it are what is checked here.
    expect(text.className).toContain("hz-compaction-panel__overview-text--expanded");

    const bodyRule =
      /\.hz-compaction-panel__overview-text--expanded\s*\{([^}]*)\}/.exec(
        COMPACTION_PANEL_CSS,
      )?.[1] ?? "";

    expect(bodyRule).toContain("overflow-y: auto");
    // A flex child cannot go below its content height without this, so the body
    // would keep its full height and push the rest of the panel off the edge.
    expect(bodyRule).toContain("min-height");

    // The budget the body shrinks into comes from the panel's own ceiling, and
    // the region keeps a floor of its two text rows: squeezed past that, the
    // heading and the toggle would spill over the table instead of the panel
    // taking the overflow.
    const panelRule = /\.hz-compaction-panel\s*\{([^}]*)\}/.exec(COMPACTION_PANEL_CSS)?.[1] ?? "";
    const regionRule =
      /\.hz-compaction-panel > \.hz-compaction-panel__overview\s*\{([^}]*)\}/.exec(
        COMPACTION_PANEL_CSS,
      )?.[1] ?? "";

    expect(panelRule).toContain("max-height");
    expect(regionRule).toContain("min-height");

    // The way back is a sibling of the scrolling body, not a descendant: a control
    // inside a scroller is reachable only by scrolling to it, and the reader who
    // needs this one is the reader who cannot see it.
    expect(text.contains(toggle)).toBe(false);
    expect(toggle.parentElement).toBe(text.parentElement);
  });

  it("offers no toggle when the overview fits in the fold", () => {
    draw({
      kind: "preview",
      preview: preview({ overview: overviewWithLines(OVERVIEW_FOLD_LINES) }),
    });

    expect(screen.getByTestId("compaction-overview-text").getAttribute("data-folded")).toBeNull();
    expect(screen.queryByTestId("compaction-overview-toggle")).toBeNull();
  });

  it("draws no overview region for a stated-empty overview", () => {
    draw({ kind: "preview", preview: preview({ overview: "" }) });

    // An empty overview is the engine saying there is nothing to summarise yet;
    // a frame around nothing, or an invented placeholder, would say more.
    expect(screen.queryByTestId("compaction-overview")).toBeNull();
    expect(screen.queryByText("Overview")).toBeNull();
    expect(screen.getByTestId("compaction-table-slot").childNodes.length).toBeGreaterThan(0);
  });

  it("keeps the overview while the answer travels", () => {
    const overview = overviewWithLines(2);

    draw({ kind: "committing", preview: preview({ overview }) });

    expect(screen.getByTestId("compaction-overview-text").textContent).toBe(overview);
    expect(screen.getByTestId("compaction-status").textContent).toBe("Compacting…");
  });

  it("clamps to the same line count the toggle is decided by", () => {
    const rule =
      /\.hz-compaction-panel__overview-text--folded\s*\{([^}]*)\}/.exec(
        COMPACTION_PANEL_CSS,
      )?.[1] ?? "";

    expect(rule).toContain(`-webkit-line-clamp: ${String(OVERVIEW_FOLD_LINES)}`);
  });
});

describe("CompactionPanel preview pick", () => {
  it("drops a pick when a new preview arrives, without being unmounted", async () => {
    const user = userEvent.setup();
    const { onConfirm, rerender } = draw({
      kind: "preview",
      preview: preview({
        prepareId: "prep-1",
        blocks: [block({ index: 1 }), block({ index: 2 }), block({ index: 3 })],
        suggestionIndex: null,
      }),
    });

    await user.click(rowOf(3));

    expect(screen.getByTestId("compaction-confirm").hasAttribute("disabled")).toBe(false);

    // The page keeps the panel mounted across every phase, so the pick has to be
    // cleared by the new preview rather than by an unmount and a fresh state.
    rerender({ kind: "idle" });
    rerender({
      kind: "preview",
      preview: preview({
        prepareId: "prep-2",
        blocks: [block({ index: 1 }), block({ index: 2 })],
        suggestionIndex: null,
      }),
    });

    // Row 3 is not in this table. Carrying the pick over would offer a cut point
    // the engine never sent in this preview, and confirm would send it.
    expect(screen.getByTestId("compaction-confirm").hasAttribute("disabled")).toBe(true);

    await user.click(screen.getByTestId("compaction-confirm"));

    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("confirms the row's own engine index rather than its position", async () => {
    const user = userEvent.setup();
    const { onConfirm } = draw({
      kind: "preview",
      preview: preview({
        prepareId: "prep-10-20",
        blocks: [block({ index: 10 }), block({ index: 20, title: "Double bass background" })],
        suggestionIndex: 10,
      }),
    });

    await user.click(rowOf(20));

    expect(rowOf(20).getAttribute("data-selected")).toBe("true");

    await user.click(screen.getByTestId("compaction-confirm"));

    expect(onConfirm).toHaveBeenCalledWith(20);
    expect(onConfirm).not.toHaveBeenCalledWith(1);
  });

  it("draws the row a command named as the default pick", async () => {
    const user = userEvent.setup();
    const { onConfirm } = draw(
      { kind: "preview", preview: preview({ suggestionIndex: 2 }) },
      "en",
      { preselect: 1 },
    );

    // The name is a default, not a decision: the table draws it selected and the
    // engine's suggestion is only the fallback when nothing was named.
    expect(rowOf(1).getAttribute("data-selected")).toBe("true");
    expect(rowOf(2).getAttribute("data-selected")).toBeNull();

    await user.click(screen.getByTestId("compaction-confirm"));

    expect(onConfirm).toHaveBeenCalledWith(1);
  });

  it("lets the reader's own pick win over the row a command named", async () => {
    const user = userEvent.setup();
    const { onConfirm } = draw(
      { kind: "preview", preview: preview({ suggestionIndex: 2 }) },
      "en",
      { preselect: 1 },
    );

    await user.click(rowOf(2));

    expect(rowOf(2).getAttribute("data-selected")).toBe("true");
    expect(rowOf(1).getAttribute("data-selected")).toBeNull();

    await user.click(screen.getByTestId("compaction-confirm"));

    expect(onConfirm).toHaveBeenCalledWith(2);
  });

  it("ignores a named row this preview does not draw", () => {
    draw({ kind: "preview", preview: preview({ suggestionIndex: null }) }, "en", {
      preselect: 9,
    });

    // A name that answers a different table must not be drawn here, and confirm
    // must not send a cut point this preview never offered.
    expect(screen.getByTestId("compaction-confirm").hasAttribute("disabled")).toBe(true);
    expect(rowOf(1).getAttribute("data-selected")).toBeNull();
    expect(rowOf(2).getAttribute("data-selected")).toBeNull();
  });
});

describe("CompactionPanel lock", () => {
  it("draws the preview but takes no action while the shell has locked it", async () => {
    const user = userEvent.setup();
    const { onCancel } = draw({ kind: "preview", preview: preview() }, "en", { locked: true });

    // What is drawn does not change: the table and the selected row stay, so the
    // reader can still read the preview this instance is not allowed to spend.
    expect(screen.getByRole("grid")).toBeTruthy();
    expect(rowOf(2).getAttribute("data-selected")).toBe("true");

    expect(screen.getByTestId("compaction-confirm").hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("compaction-cancel").hasAttribute("disabled")).toBe(true);

    await user.click(rowOf(1));

    expect(rowOf(1).getAttribute("data-selected")).toBeNull();
    expect(rowOf(2).getAttribute("data-selected")).toBe("true");

    fireEvent.keyDown(panelOf(), { key: "Escape" });

    expect(onCancel).not.toHaveBeenCalled();
  });

  it("leaves the preview controls enabled when the shell has not locked it", () => {
    draw({ kind: "preview", preview: preview() });

    expect(screen.getByTestId("compaction-confirm").hasAttribute("disabled")).toBe(false);
    expect(screen.getByTestId("compaction-cancel").hasAttribute("disabled")).toBe(false);
  });

  it("disables retry and reprepare while locked, but keeps the way out", () => {
    draw(failed("prepare-expired"), "en", { locked: true });

    expect(screen.getByTestId("compaction-reprepare").hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("compaction-close").hasAttribute("disabled")).toBe(false);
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

  it("draws no folded-topics heading when the fold stated an empty list", () => {
    draw({ kind: "receipt", receipt: receipt({ foldedTopics: [] }) });

    // `[]` is a stated "nothing folded", not an unstated answer: a heading over an
    // empty list would announce topics that are not named below it.
    expect(screen.queryByTestId("compaction-folded-topics")).toBeNull();
    expect(screen.queryByText("Topics folded")).toBeNull();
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
