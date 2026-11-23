/**
 * The browser half of keeping a selection across a re-render.
 *
 * Two things live here, and they are here for the same reason: this is the only
 * file in the pair that touches a real document.
 *
 * `createDomSelectionPort` turns a `Range` into (block id, character offset) and
 * back, by walking a block's text nodes. That walk is the representation's whole
 * mechanism -- an offset only means "characters from the start of this block's
 * text" if something counts them -- and it is why the pure module next door needs
 * no DOM at all: `selection.ts` compares and decides, this file counts.
 *
 * `useSelectionAnchor` is the hook a page calls. It reads and writes nothing
 * directly; everything goes through the port it was handed, so a test can drive
 * it with a fake and no layout engine, which is all jsdom can honestly support.
 *
 * Why the restore is driven by a revision number and not by a render
 *   The message re-renders on every streamed delta. Restoring on every render
 *   would re-apply the selection dozens of times per second, fighting a drag in
 *   progress, and the work would run for appends that changed nothing visible.
 *   The caller passes a number it increments when the content actually changed;
 *   the hook acts only when that number moves. A keystroke in the composer, a
 *   hover, an unrelated state update: none of them change the revision, so none
 *   of them touch the selection.
 *
 * Why `useLayoutEffect` for the restore and `useEffect` for the subscription
 *   The restore has to happen after React committed the new DOM and before the
 *   browser paints, otherwise the one frame the reader sees is the one with the
 *   selection gone -- the flicker this feature exists to remove. The subscription
 *   is a plain `useEffect` because listening a frame late costs nothing: a
 *   selection made in that frame has not been captured either way.
 *
 * Why the port must be stable
 *   The subscription is re-established when the port's identity changes, and each
 *   re-installation is a gap. A caller that builds a fresh port on every render
 *   still keeps its capture -- that is a ref, not effect state -- but it pays for
 *   listener churn on every frame. Build the port once and hold the container in
 *   a ref.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import {
  BLOCK_ID_ATTRIBUTE,
  NOTHING_SELECTED,
  captureSelection,
  restoreSelection,
  type ObservedSelectionPort,
  type RestoreOutcome,
  type SelectionCapture,
  type SelectionSpan,
  type TextAnchor,
} from "./selection.js";

/** A DOM boundary point: a node and an offset inside it. */
export interface DomPoint {
  /** The text node (or element) the point sits in. */
  readonly node: Node;
  /** The offset inside that node. */
  readonly offset: number;
}

/** What {@link createDomSelectionPort} needs to find the rendered blocks. */
export interface DomSelectionPortOptions {
  /**
   * The element the blocks live under, read on every call.
   *
   * A thunk rather than an element so a re-mounted container is not cached: the
   * same reason the scroll follower takes one.
   */
  readonly container: () => Element | null;
  /** The document whose selection is read and written, read on every call. */
  readonly ownerDocument: () => Document | null;
}

/**
 * The block element for an id, or `null` when it is not rendered any more.
 *
 * A linear scan rather than `querySelector("[data-block-id=...]")`: a block id is
 * derived from message content, so it may contain characters a CSS selector
 * would have to escape, and an attribute-value selector that throws on one id
 * would break rendering for the whole message.
 *
 * @param root the container to search
 * @param blockId the id to match
 * @returns the block element, or `null`
 */
function blockElementIn(root: Element, blockId: string): Element | null {
  for (const candidate of root.querySelectorAll(`[${BLOCK_ID_ATTRIBUTE}]`)) {
    if (candidate.getAttribute(BLOCK_ID_ATTRIBUTE) === blockId) return candidate;
  }

  return null;
}

/**
 * Every text node under an element, in document order.
 *
 * @param element the block element
 * @returns the text nodes, possibly empty
 */
function textNodesOf(element: Element): Text[] {
  const doc = element.ownerDocument;
  const walker = doc.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];

  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    nodes.push(node as Text);
  }

  return nodes;
}

/**
 * The nearest block element at or above a point, bounded by the container.
 *
 * @param node the point's node
 * @param root the container the search must stay inside
 * @returns the block element, or `null` when the point is outside every block
 */
function blockOf(node: Node, root: Element): Element | null {
  for (let current: Node | null = node; current !== null; current = current.parentNode) {
    if (current.nodeType === Node.ELEMENT_NODE) {
      const element = current as Element;

      if (element.hasAttribute(BLOCK_ID_ATTRIBUTE)) return element;
    }

    if (current === root) return null;
  }

  return null;
}

/**
 * How many characters of a block's text sit before one point.
 *
 * Counted with a `Range` from the block's start to the point: `Range.toString()`
 * concatenates the text of the text nodes it covers and inserts nothing for the
 * elements between them, which is exactly the count an offset means -- the same
 * number as the length of `textContent` up to that point. Anything else (adding
 * one per element, say) would make an offset mean one thing on capture and
 * another on restore.
 *
 * @param block the block element
 * @param node the point's node
 * @param offset the offset inside that node
 * @returns the character offset, or `null` when the point does not order against the block
 */
function offsetWithinBlock(block: Element, node: Node, offset: number): number | null {
  try {
    const range = block.ownerDocument.createRange();

    range.setStart(block, 0);
    range.setEnd(node, offset);

    return range.toString().length;
  } catch {
    // A point whose offset exceeds its node, or one in another document. Both are
    // "this point does not belong to this block", which the caller already has a
    // value for.
    return null;
  }
}

/**
 * Build a selection port over a rendered block container.
 *
 * @param options where the blocks and the document are
 * @returns the port the hook and the pure module both use
 */
export function createDomSelectionPort(
  options: DomSelectionPortOptions,
): ObservedSelectionPort<DomPoint> {
  /** The container, or `null` when the page has not rendered it yet. */
  function root(): Element | null {
    return options.container();
  }

  return {
    read(): SelectionSpan<DomPoint> | null {
      const doc = options.ownerDocument();
      const selection = doc?.getSelection() ?? null;

      // `rangeCount === 0` is "nothing selected", which the capture keeps distinct
      // from a caret -- see `SelectionCapture`.
      if (doc === null || selection === null || selection.rangeCount === 0) return null;

      const range = selection.getRangeAt(0);

      return {
        start: { node: range.startContainer, offset: range.startOffset },
        end: { node: range.endContainer, offset: range.endOffset },
      };
    },

    locate(point: DomPoint): TextAnchor | null {
      const rootElement = root();

      // A point outside the container is somebody else's selection: the composer,
      // another message, a terminal. Not this module's to keep.
      if (rootElement === null || !rootElement.contains(point.node)) return null;

      const block = blockOf(point.node, rootElement);
      const blockId = block?.getAttribute(BLOCK_ID_ATTRIBUTE) ?? null;

      if (block === null || blockId === null) return null;

      const offset = offsetWithinBlock(block, point.node, point.offset);

      return offset === null ? null : { blockId, offset };
    },

    textLength(blockId: string): number | null {
      const rootElement = root();
      const block = rootElement === null ? null : blockElementIn(rootElement, blockId);

      return block === null ? null : (block.textContent ?? "").length;
    },

    pointAt(anchor: TextAnchor): DomPoint | null {
      const rootElement = root();
      const block = rootElement === null ? null : blockElementIn(rootElement, anchor.blockId);

      if (block === null) return null;

      const nodes = textNodesOf(block);
      let remaining = anchor.offset;

      for (const node of nodes) {
        const length = node.data.length;

        // `<=`, so an offset on a node boundary resolves to the end of the earlier
        // node. Both describe the same text position, and the earlier one keeps a
        // range whose ends are in one node inside it.
        if (remaining <= length) return { node, offset: remaining };

        remaining -= length;
      }

      // An empty block has no text node to place a point in, and a caret at its
      // start is still a position the reader can have.
      if (nodes.length === 0) return anchor.offset === 0 ? { node: block, offset: 0 } : null;

      // Past the end of the last text node. The caller's length check rejects this;
      // answering `null` keeps the decision in one place rather than clamping here
      // and again there.
      return null;
    },

    textBetween(start: DomPoint, end: DomPoint): string {
      const doc = options.ownerDocument();

      if (doc === null) throw new Error("no document");

      const range = doc.createRange();

      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);

      return range.toString();
    },

    apply(start: DomPoint, end: DomPoint): void {
      const doc = options.ownerDocument();
      const selection = doc?.getSelection() ?? null;

      if (doc === null || selection === null) return;

      if (start.node === end.node && start.offset === end.offset) {
        selection.collapse(start.node, start.offset);

        return;
      }

      const range = doc.createRange();

      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);

      selection.removeAllRanges();
      selection.addRange(range);
    },

    observeSelection(listener: () => void): () => void {
      const doc = options.ownerDocument();

      if (doc === null) return () => undefined;

      // The event is the document's, not the container's: a browser dispatches
      // `selectionchange` on the document when a selection anywhere changes, and
      // `locate` is what narrows it to this container.
      doc.addEventListener("selectionchange", listener);

      return () => {
        doc.removeEventListener("selectionchange", listener);
      };
    },
  };
}

/** Props of {@link useSelectionAnchor}. */
export interface UseSelectionAnchorOptions<P> {
  /** The rendered surface, built once by the caller and kept stable. */
  readonly port: ObservedSelectionPort<P>;
  /**
   * A number the caller increments when the message content changed.
   *
   * The single trigger for a restore: not a render, not a keystroke, not a timer.
   */
  readonly revision: number;
  /** Whether the hook is active. Defaults to `true`. */
  readonly enabled?: boolean;
}

/** What the page can read back from {@link useSelectionAnchor}. */
export interface SelectionAnchorController {
  /** The most recent capture, as a function so reading it never re-renders. */
  readonly captured: () => SelectionCapture;
  /** How the last content update treated the selection, or `null` before one. */
  readonly lastOutcome: RestoreOutcome | null;
}

/**
 * Whether two outcomes say the same thing.
 *
 * Keeps a repeated failure from re-rendering the page on every streamed delta: the
 * same reason twice is the same fact, and a state write for it is a render nobody
 * asked for.
 *
 * @param previous the outcome already published
 * @param next the outcome just produced
 * @returns whether they are the same
 */
function sameOutcome(previous: RestoreOutcome | null, next: RestoreOutcome): boolean {
  if (previous === null || previous.status !== next.status) return false;

  if (previous.status === "restored" && next.status === "restored") {
    return previous.span === next.span;
  }

  if (previous.status === "not-restored" && next.status === "not-restored") {
    return previous.reason === next.reason;
  }

  return false;
}

/**
 * Keep the reader's text selection across content updates.
 *
 * @param options the port, the content revision and an optional switch
 * @returns the last capture and the last restore outcome, for a page that reports them
 */
export function useSelectionAnchor<P>(
  options: UseSelectionAnchorOptions<P>,
): SelectionAnchorController {
  const { port, revision, enabled = true } = options;

  /**
   * The live capture.
   *
   * A ref rather than state on purpose: a selection changes on every pointer move
   * during a drag, and publishing each one would re-render the page -- the page in
   * the middle of streaming -- once per pixel. Nothing renders from this value;
   * the restore reads it after a commit.
   */
  const capture = useRef<SelectionCapture>(NOTHING_SELECTED);

  /**
   * The revision the DOM currently reflects.
   *
   * Seeded with the first revision so mounting restores nothing: at that point
   * nothing has been captured, and a restore attempt would write to a document the
   * reader has not touched.
   */
  const settledRevision = useRef<number>(revision);

  const [lastOutcome, setLastOutcome] = useState<RestoreOutcome | null>(null);

  useEffect(() => {
    if (!enabled) return undefined;

    return port.observeSelection(() => {
      capture.current = captureSelection(port);
    });
  }, [enabled, port]);

  useLayoutEffect(() => {
    if (!enabled) return;

    // A render that did not change the content must not touch the selection.
    if (settledRevision.current === revision) return;

    settledRevision.current = revision;

    const outcome = restoreSelection(port, capture.current);

    setLastOutcome((previous) => (sameOutcome(previous, outcome) ? previous : outcome));

    // A restore replaces the selection, and a browser may adjust the range it was
    // given. Re-reading it keeps the next update working from what the reader
    // actually has rather than from what this call aimed at.
    if (outcome.status === "restored") capture.current = captureSelection(port);
  }, [enabled, port, revision]);

  const captured = useCallback((): SelectionCapture => capture.current, []);

  return { captured, lastOutcome };
}
