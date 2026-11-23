// @vitest-environment node
/**
 * Capturing a selection as data, and putting it back after a re-render.
 *
 * Each case here is written so that removing its guard turns it red. The two that
 * carry the feature are "an append after the selection leaves it restorable" --
 * the reason the module exists -- and "nothing selected stays nothing selected",
 * which is the difference between keeping the reader's caret and throwing it away.
 *
 * The port below is a plain object over a list of blocks, so nothing here needs a
 * DOM, a layout engine or a browser. What that costs is stated at the end of the
 * file: these cases prove the decision logic, not that a browser keeps the range.
 */

import { describe, expect, it } from "vitest";

import {
  BLOCK_ID_ATTRIBUTE,
  NOTHING_SELECTED,
  captureSelection,
  restoreSelection,
  type SelectionCapture,
  type SelectionPort,
  type SelectionSpan,
} from "./selection.js";

/** One rendered block in the fake surface. */
interface FakeBlock {
  readonly id: string;
  text: string;
}

/** A point in the fake surface: inside a block, or somewhere else entirely. */
type FakePoint =
  | { readonly kind: "inside"; readonly blockId: string; readonly offset: number }
  | { readonly kind: "outside" };

/** The fake surface, plus the knobs that let a case break one thing at a time. */
interface FakePort extends SelectionPort<FakePoint> {
  blocks: FakeBlock[];
  span: SelectionSpan<FakePoint> | null;
  applied: SelectionSpan<FakePoint>[];
  throwOnRead: boolean;
  throwOnApply: boolean;
  throwOnTextBetween: boolean;
  reads: number;
}

/**
 * Build a surface over these blocks.
 *
 * @param texts block id to text, in document order
 * @returns the surface
 */
function fakePort(texts: ReadonlyArray<readonly [string, string]>): FakePort {
  const port: FakePort = {
    blocks: texts.map(([id, text]) => ({ id, text })),
    span: null,
    applied: [],
    throwOnRead: false,
    throwOnApply: false,
    throwOnTextBetween: false,
    reads: 0,

    read() {
      port.reads += 1;

      if (port.throwOnRead) throw new Error("the selection went away mid-read");

      return port.span;
    },

    locate(point) {
      if (point.kind === "outside") return null;

      return port.blocks.some((block) => block.id === point.blockId)
        ? { blockId: point.blockId, offset: point.offset }
        : null;
    },

    textLength(blockId) {
      const block = port.blocks.find((candidate) => candidate.id === blockId);

      return block === undefined ? null : block.text.length;
    },

    pointAt(anchor) {
      const block = port.blocks.find((candidate) => candidate.id === anchor.blockId);

      if (block === undefined || anchor.offset > block.text.length) return null;

      return { kind: "inside", blockId: anchor.blockId, offset: anchor.offset };
    },

    textBetween(start, end) {
      if (port.throwOnTextBetween) throw new Error("a boundary point is stale");

      if (start.kind !== "inside" || end.kind !== "inside") return "";

      const startIndex = port.blocks.findIndex((block) => block.id === start.blockId);
      const endIndex = port.blocks.findIndex((block) => block.id === end.blockId);

      if (startIndex === -1 || endIndex === -1) return "";

      if (startIndex === endIndex) {
        const block = port.blocks[startIndex] as FakeBlock;

        return block.text.slice(start.offset, end.offset);
      }

      const first = port.blocks[startIndex] as FakeBlock;
      const last = port.blocks[endIndex] as FakeBlock;
      const middle = port.blocks
        .slice(startIndex + 1, endIndex)
        .map((block) => block.text)
        .join("");

      return first.text.slice(start.offset) + middle + last.text.slice(0, end.offset);
    },

    apply(start, end) {
      if (port.throwOnApply) throw new Error("the selection engine refused the range");

      port.applied.push({ start, end });
      port.span = { start, end };
    },
  };

  return port;
}

/** An inside point, spelled once so the cases stay readable. */
function at(blockId: string, offset: number): FakePoint {
  return { kind: "inside", blockId, offset };
}

/** Select from one point to another, as a drag would. */
function select(port: FakePort, start: FakePoint, end: FakePoint): void {
  port.span = { start, end };
}

describe("captureSelection", () => {
  it("reports an explicit empty value when nothing is selected", () => {
    const port = fakePort([["block-a", "hello world"]]);

    const capture = captureSelection(port);

    // `none` and not a collapsed range at zero: a zero-width range would be
    // applied on restore, which moves the caret to the top of the message and
    // destroys the selection the reader had.
    expect(capture).toEqual({ kind: "none" });
    expect(port.reads).toBe(1);
  });

  it("captures a range inside one block as offsets against that block", () => {
    const port = fakePort([["block-a", "hello world"]]);

    select(port, at("block-a", 0), at("block-a", 5));

    expect(captureSelection(port)).toEqual({
      kind: "range",
      start: { blockId: "block-a", offset: 0 },
      end: { blockId: "block-a", offset: 5 },
      text: "hello",
    });
  });

  it("captures a collapsed caret as a caret, not as nothing and not as a range", () => {
    const port = fakePort([["block-a", "hello world"]]);

    select(port, at("block-a", 7), at("block-a", 7));

    const capture = captureSelection(port);

    // A click without a drag is a position the reader chose. Calling it "none"
    // would drop it on the next update; calling it a range would give every caret
    // a text fingerprint it cannot have.
    expect(capture).toEqual({ kind: "caret", at: { blockId: "block-a", offset: 7 } });
  });

  it("captures a selection that spans two blocks", () => {
    const port = fakePort([
      ["block-a", "first line"],
      ["block-b", "second line"],
    ]);

    select(port, at("block-a", 6), at("block-b", 6));

    expect(captureSelection(port)).toEqual({
      kind: "range",
      start: { blockId: "block-a", offset: 6 },
      end: { blockId: "block-b", offset: 6 },
      text: "line" + "second",
    });
  });

  it("reports nothing rather than half a selection when an end is outside every block", () => {
    const port = fakePort([["block-a", "hello world"]]);

    // A drag that starts in the message and ends in the composer. Keeping the
    // representable half would move the reader's selection onto text they never
    // chose, and a capture cannot say that it did.
    select(port, at("block-a", 2), { kind: "outside" });

    expect(captureSelection(port)).toEqual({ kind: "none" });
  });

  it("answers an empty value instead of throwing when the selection cannot be read", () => {
    const port = fakePort([["block-a", "hello world"]]);

    port.throwOnRead = true;

    expect(() => captureSelection(port)).not.toThrow();
    expect(captureSelection(port)).toEqual({ kind: "none" });
  });

  it("does not record an offset past the end of the block it sits in", () => {
    const port = fakePort([["block-a", "hi"]]);

    // A point the browser has already invalidated. Recording it would make every
    // later restore fail on an anchor that never addressed text.
    select(port, { kind: "inside", blockId: "block-a", offset: 9 }, at("block-a", 9));

    expect(captureSelection(port)).toEqual({ kind: "none" });
  });
});

describe("restoreSelection", () => {
  it("puts a range back exactly, in the block it was taken from", () => {
    const port = fakePort([["block-a", "hello world"]]);

    select(port, at("block-a", 0), at("block-a", 5));

    const capture = captureSelection(port);

    port.applied = [];
    const outcome = restoreSelection(port, capture);

    expect(outcome).toEqual({ status: "restored", span: "in-block" });
    expect(port.applied).toEqual([{ start: at("block-a", 0), end: at("block-a", 5) }]);
  });

  it("restores a selection across two blocks as a range across them", () => {
    const port = fakePort([
      ["block-a", "first line"],
      ["block-b", "second line"],
    ]);

    select(port, at("block-a", 6), at("block-b", 6));

    const capture = captureSelection(port);

    port.applied = [];

    expect(restoreSelection(port, capture)).toEqual({
      status: "restored",
      span: "across-blocks",
    });
    expect(port.applied).toEqual([{ start: at("block-a", 6), end: at("block-b", 6) }]);
  });

  it("round-trips a collapsed caret", () => {
    const port = fakePort([["block-a", "hello world"]]);

    select(port, at("block-a", 7), at("block-a", 7));

    const capture = captureSelection(port);

    port.applied = [];

    expect(restoreSelection(port, capture)).toEqual({ status: "restored", span: "caret" });
    expect(port.applied).toEqual([{ start: at("block-a", 7), end: at("block-a", 7) }]);
  });

  it("keeps the selection when text is appended after it", () => {
    // The case the module exists for. A streamed answer grows; the block keeps its
    // id and the text before the selection is unchanged, so the offsets still
    // address the same characters.
    const port = fakePort([["block-a", "hello world"]]);

    select(port, at("block-a", 0), at("block-a", 5));

    const capture = captureSelection(port);

    (port.blocks[0] as FakeBlock).text = "hello world, and more arrived after it";
    port.applied = [];

    expect(restoreSelection(port, capture)).toEqual({ status: "restored", span: "in-block" });
    expect(port.applied).toEqual([{ start: at("block-a", 0), end: at("block-a", 5) }]);
  });

  it("refuses to restore when a block the selection referred to is gone", () => {
    const port = fakePort([
      ["block-a", "first line"],
      ["block-b", "second line"],
    ]);

    select(port, at("block-a", 6), at("block-b", 6));

    const capture = captureSelection(port);

    // The message was re-parsed and the second block was replaced. Narrowing the
    // range to the surviving block would select text the reader never chose, and
    // would look like a successful restore.
    port.blocks = [port.blocks[0] as FakeBlock];
    port.applied = [];

    expect(restoreSelection(port, capture)).toEqual({
      status: "not-restored",
      reason: "block-missing",
    });
    expect(port.applied).toEqual([]);
  });

  it("refuses to restore when the block is shorter than the recorded offset", () => {
    const port = fakePort([["block-a", "hello world"]]);

    select(port, at("block-a", 6), at("block-a", 11));

    const capture = captureSelection(port);

    (port.blocks[0] as FakeBlock).text = "hello";
    port.applied = [];

    // Clamping to the new end would select "hello" while telling the page the
    // restore succeeded. The reader would copy the wrong word and find out at the
    // paste.
    expect(restoreSelection(port, capture)).toEqual({
      status: "not-restored",
      reason: "offset-out-of-range",
    });
    expect(port.applied).toEqual([]);
  });

  it("refuses to restore when the block now holds different text at the same offsets", () => {
    const port = fakePort([["block-a", "hello world"]]);

    select(port, at("block-a", 0), at("block-a", 5));

    const capture = captureSelection(port);

    // Same length, same offsets, different message: a re-render that replaced the
    // block. The fingerprint is what separates this from an append.
    (port.blocks[0] as FakeBlock).text = "HELLO world";
    port.applied = [];

    expect(restoreSelection(port, capture)).toEqual({
      status: "not-restored",
      reason: "text-changed",
    });
    expect(port.applied).toEqual([]);
  });

  it("restores nothing instead of dropping the caret when nothing was captured", () => {
    const port = fakePort([["block-a", "hello world"]]);

    port.applied = [];

    expect(restoreSelection(port, NOTHING_SELECTED)).toEqual({
      status: "not-restored",
      reason: "nothing-captured",
    });
    // The load-bearing assertion: no write at all. A collapsed range at the start
    // of the message would move the reader's caret away from where they left it.
    expect(port.applied).toEqual([]);
  });

  it("refuses a backwards range inside one block rather than letting it collapse", () => {
    const port = fakePort([["block-a", "hello world"]]);
    const capture: SelectionCapture = {
      kind: "range",
      start: { blockId: "block-a", offset: 8 },
      end: { blockId: "block-a", offset: 2 },
      text: "o wor",
    };

    // A browser clamps a range whose end precedes its start onto the start, so
    // this would look like a restored selection of no text.
    expect(restoreSelection(port, capture)).toEqual({
      status: "not-restored",
      reason: "anchor-order",
    });
    expect(port.applied).toEqual([]);
  });

  it("answers a port that cannot place the selection without throwing", () => {
    const port = fakePort([["block-a", "hello world"]]);

    select(port, at("block-a", 0), at("block-a", 5));

    const capture = captureSelection(port);

    port.throwOnApply = true;

    expect(() => restoreSelection(port, capture)).not.toThrow();
    expect(restoreSelection(port, capture)).toEqual({
      status: "not-restored",
      reason: "unplaceable",
    });
  });

  it("answers a stale boundary point without throwing", () => {
    const port = fakePort([["block-a", "hello world"]]);

    select(port, at("block-a", 0), at("block-a", 5));

    const capture = captureSelection(port);

    port.throwOnTextBetween = true;

    expect(restoreSelection(port, capture)).toEqual({
      status: "not-restored",
      reason: "unplaceable",
    });
  });

  it("does not consult the surface when there is nothing to restore", () => {
    const port = fakePort([["block-a", "hello world"]]);

    restoreSelection(port, NOTHING_SELECTED);

    // No read, no length check, no write: a restore of nothing must not touch a
    // document whose state the reader controls.
    expect(port.reads).toBe(0);
    expect(port.applied).toEqual([]);
  });
});

describe("the block attribute", () => {
  it("names the attribute the rendered surface carries", () => {
    // The capture reads ids through this name; a silent rename on either side
    // would make every block unaddressable and every restore fail.
    expect(BLOCK_ID_ATTRIBUTE).toBe("data-block-id");
  });
});
