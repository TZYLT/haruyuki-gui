// @vitest-environment jsdom
/**
 * The hook that keeps a selection across a content update.
 *
 * Three layers, and the difference between them is what this suite can honestly
 * claim. The **decision layer** runs through a fake port that counts calls. The
 * **DOM port** runs through real `Range` objects, which proves the offset
 * arithmetic. The **composition** mounts the hook over the DOM port and bumps a
 * revision, with one step spelled out by hand because jsdom never drops a
 * selection when content changes.
 *
 * What none of it proves: that a browser keeps the range across a React commit,
 * or anything about layout. See the report.
 */

import { act, render, renderHook } from "@testing-library/react";
import { useMemo, useRef, type ReactElement } from "react";
import { describe, expect, it } from "vitest";

import {
  captureSelection,
  restoreSelection,
  type ObservedSelectionPort,
  type RestoreOutcome,
  type SelectionSpan,
} from "./selection.js";
import { createDomSelectionPort, useSelectionAnchor } from "./use-selection-anchor.js";

/** A point in the fake surface: which block, and where in it. */
interface FakePoint {
  readonly blockId: string;
  readonly offset: number;
}
/** A port that records what the hook asked it to do. */
interface FakePort extends ObservedSelectionPort<FakePoint> {
  listeners: number;
  applied: number;
  reads: number;
  fail: boolean;
  grow(next: string): void;
  select(start: number, end: number): void;
}

/** Build a fake surface over one block whose text can grow. */
function fakePort(text: string): FakePort {
  let body = text;
  let span: SelectionSpan<FakePoint> | null = null;
  const subscribers = new Set<() => void>();

  const port: FakePort = {
    listeners: 0,
    applied: 0,
    reads: 0,
    fail: false,

    grow(next) {
      body = next;
    },

    select(start, end) {
      span = {
        start: { blockId: "block-a", offset: start },
        end: { blockId: "block-a", offset: end },
      };

      for (const subscriber of subscribers) subscriber();
    },

    read() {
      port.reads += 1;

      return span;
    },

    locate(point) {
      return point;
    },

    textLength() {
      return body.length;
    },

    pointAt(anchor) {
      return anchor.offset <= body.length ? anchor : null;
    },

    textBetween(start, end) {
      return body.slice(start.offset, end.offset);
    },

    apply() {
      port.applied += 1;

      if (port.fail) throw new Error("the block was replaced");
    },

    observeSelection(listener) {
      subscribers.add(listener);
      port.listeners = subscribers.size;

      return () => {
        subscribers.delete(listener);
        port.listeners = subscribers.size;
      };
    },
  };

  return port;
}

/** The props the hook is mounted with, so a case can move the revision. */
interface ProbeProps {
  readonly port: ObservedSelectionPort<FakePoint>;
  readonly revision: number;
}

/** Mount the hook through `renderHook`, which is how the page drives it. */
function mount(port: ObservedSelectionPort<FakePoint>, revision: number) {
  return renderHook((props: ProbeProps) => useSelectionAnchor(props), {
    initialProps: { port, revision },
  });
}

describe("useSelectionAnchor over a fake port", () => {
  it("captures when the selection changes", () => {
    const port = fakePort("hello world");
    const hook = mount(port, 0);

    act(() => {
      port.select(0, 5);
    });

    expect(hook.result.current.captured()).toEqual({
      kind: "range",
      start: { blockId: "block-a", offset: 0 },
      end: { blockId: "block-a", offset: 5 },
      text: "hello",
    });

    hook.unmount();
  });

  it("restores after a content update", () => {
    const port = fakePort("hello world");
    const hook = mount(port, 0);

    act(() => {
      port.select(0, 5);
    });

    act(() => {
      port.grow("hello world and more");
    });

    // A new revision: the caller is saying the DOM under the selection changed.
    hook.rerender({ port, revision: 1 });

    expect(port.applied).toBe(1);
    expect(hook.result.current.lastOutcome).toEqual({ status: "restored", span: "in-block" });

    hook.unmount();
  });

  it("does not touch the selection for renders that did not change the content", () => {
    const port = fakePort("hello world");
    const hook = mount(port, 4);

    act(() => {
      port.select(0, 5);
    });

    const readsBefore = port.reads;

    // Three renders at the same revision: a keystroke in the composer, a hover, a
    // state update somewhere else. None of them is a content change.
    hook.rerender({ port, revision: 4 });
    hook.rerender({ port, revision: 4 });
    hook.rerender({ port, revision: 4 });

    expect(port.applied).toBe(0);
    expect(port.reads).toBe(readsBefore);

    hook.unmount();
  });

  it("restores once per revision, not once per render after it", () => {
    const port = fakePort("hello world");
    const hook = mount(port, 0);

    act(() => {
      port.select(0, 5);
    });

    hook.rerender({ port, revision: 1 });
    hook.rerender({ port, revision: 1 });
    hook.rerender({ port, revision: 1 });

    expect(port.applied).toBe(1);

    hook.unmount();
  });

  it("does not restore on mount", () => {
    const port = fakePort("hello world");
    const hook = mount(port, 7);

    // Mounting is not a content change: nothing has been captured, and a restore
    // would write to a document the reader has not touched.
    expect(port.applied).toBe(0);
    expect(hook.result.current.captured()).toEqual({ kind: "none" });

    hook.unmount();
  });
  it("keeps rendering when the restore cannot be done", () => {
    const port = fakePort("hello world");
    const hook = mount(port, 0);

    port.fail = true;

    act(() => {
      port.select(0, 5);
    });

    expect(() => {
      hook.rerender({ port, revision: 1 });
    }).not.toThrow();

    // A lost selection costs a re-drag. A thrown restore would cost the page.
    expect(hook.result.current.lastOutcome).toEqual({
      status: "not-restored",
      reason: "unplaceable",
    });

    hook.unmount();
  });

  it("removes its listener on unmount", () => {
    const port = fakePort("hello world");

    expect(port.listeners).toBe(0);

    const hook = mount(port, 0);

    expect(port.listeners).toBe(1);

    hook.unmount();

    // The assertion the effect's cleanup exists for. A listener left behind holds
    // the component, keeps capturing into a dead ref, and fires on every selection
    // the reader makes anywhere in the document for the rest of the session.
    expect(port.listeners).toBe(0);
  });

  it("does not leave a listener behind across a port change", () => {
    const first = fakePort("hello world");
    const second = fakePort("hello world");
    const hook = mount(first, 0);

    expect(first.listeners).toBe(1);

    hook.rerender({ port: second, revision: 0 });

    expect(first.listeners).toBe(0);
    expect(second.listeners).toBe(1);

    hook.unmount();

    expect(second.listeners).toBe(0);
  });

  it("stops listening while disabled", () => {
    const port = fakePort("hello world");
    const hook = renderHook(
      (props: { readonly enabled: boolean }) =>
        useSelectionAnchor({ port, revision: 0, enabled: props.enabled }),
      { initialProps: { enabled: false } },
    );

    expect(port.listeners).toBe(0);

    hook.rerender({ enabled: true });

    expect(port.listeners).toBe(1);

    hook.unmount();

    expect(port.listeners).toBe(0);
  });
});

/** A rendered block container the DOM cases select inside. */
function blockHost(): HTMLElement {
  const host = document.createElement("div");

  host.innerHTML = '<div data-block-id="block-a"><p>hello world</p></div>';
  document.body.append(host);

  return host;
}

/** The text node of a block's paragraph in a host. */
function paragraphText(host: HTMLElement, blockId = "block-a"): Text {
  const paragraph = host.querySelector(`[data-block-id="${blockId}"] p`);
  const text = paragraph?.firstChild;

  if (!(text instanceof Text)) throw new Error(`no text node in ${blockId}`);

  return text;
}
/** Select `[start, end)` of one text node, as a drag would. */
function selectText(node: Text, start: number, end: number, endNode = node, endOffset = end): void {
  const selection = document.getSelection();

  if (selection === null) throw new Error("this environment has no selection");

  const range = document.createRange();

  range.setStart(node, start);
  range.setEnd(endNode, endOffset);
  selection.removeAllRanges();
  selection.addRange(range);
}

describe("createDomSelectionPort", () => {
  it("counts characters across a block's text nodes, not across its elements", () => {
    // The offset has to mean the same thing on capture and on restore, and the only
    // number that does is the length of the text before the point. A walk that
    // counted one per element would land a few characters off on the way back,
    // which reads as "the selection jumped" rather than as an arithmetic bug.
    const host = document.createElement("div");
    const block = document.createElement("div");

    block.setAttribute("data-block-id", "block-a");
    block.append("plain ");

    const bold = document.createElement("b");

    bold.append("bold");
    block.append(bold, " tail");
    host.append(block);
    document.body.append(host);

    const anchor = createDomSelectionPort({
      container: () => host,
      ownerDocument: () => document,
    }).locate({ node: bold.firstChild as Text, offset: 3 });

    // "plain " is six characters; "bol" makes nine.
    expect(anchor).toEqual({ blockId: "block-a", offset: 9 });

    host.remove();
  });

  it("places an offset back where it was taken from", () => {
    const host = blockHost();
    const port = createDomSelectionPort({
      container: () => host,
      ownerDocument: () => document,
    });
    const start = port.pointAt({ blockId: "block-a", offset: 0 });
    const end = port.pointAt({ blockId: "block-a", offset: 8 });

    expect(start).not.toBeNull();
    expect(end).not.toBeNull();
    expect(port.textBetween(start!, end!)).toBe("hello wo");

    host.remove();
  });

  it("places a cross-block selection as one range across the two blocks", () => {
    const host = blockHost();
    const port = createDomSelectionPort({
      container: () => host,
      ownerDocument: () => document,
    });

    // A drag from inside one block into the next. The offsets resolve to one range
    // whose ends are in different blocks, which is the shape a reader expects and
    // the reason the capture keeps a block id per end rather than one block.
    const second = document.createElement("div");

    second.setAttribute("data-block-id", "block-b");
    second.innerHTML = "<p>second line</p>";
    host.append(second);

    selectText(paragraphText(host), 6, 0, second.firstChild!.firstChild as Text, 6);

    const capture = captureSelection(port);

    expect(capture).toMatchObject({ kind: "range", text: "worldsecond" });

    const outcome = restoreSelection(port, capture);

    expect(outcome).toEqual({ status: "restored", span: "across-blocks" });
    expect(document.getSelection()?.toString()).toBe("worldsecond");

    host.remove();
  });

  it("reports a lost selection instead of throwing when the block is gone", () => {
    const host = blockHost();
    const port = createDomSelectionPort({
      container: () => host,
      ownerDocument: () => document,
    });

    selectText(paragraphText(host), 0, 5);

    const capture = captureSelection(port);

    // The block was replaced: the id the capture names is no longer rendered.
    host.querySelector('[data-block-id="block-a"]')?.remove();

    expect(() => restoreSelection(port, capture)).not.toThrow();
    expect(restoreSelection(port, capture)).toEqual({
      status: "not-restored",
      reason: "block-missing",
    });

    host.remove();
  });
});

/** What the page component reports back, so a case can read the outcome. */
interface SurfaceProps {
  readonly text: string;
  readonly revision: number;
  readonly onOutcome: (outcome: RestoreOutcome | null) => void;
}

/** A page-like surface: one growing block and the hook, driven by a revision. */
function Surface({ text, revision, onOutcome }: SurfaceProps): ReactElement {
  const host = useRef<HTMLDivElement | null>(null);
  const port = useMemo(
    () => createDomSelectionPort({ container: () => host.current, ownerDocument: () => document }),
    [],
  );
  const controller = useSelectionAnchor({ port, revision });

  onOutcome(controller.lastOutcome);

  return (
    <div ref={host}>
      <div data-block-id="block-a">
        <p>{text}</p>
      </div>
    </div>
  );
}

describe("a selection kept across a growing block, end to end", () => {
  it("survives an append and reads the same text back", () => {
    let outcome: RestoreOutcome | null = null;
    const page = render(
      <Surface text="hello world" revision={0} onOutcome={(next) => (outcome = next)} />,
    );
    const selection = document.getSelection();

    if (selection === null) throw new Error("this environment has no selection");

    selectText(paragraphText(page.container), 0, 5);
    document.dispatchEvent(new Event("selectionchange"));

    // The append, and the selection the browser drops because the DOM under it
    // changed. jsdom has no such behaviour, so the drop is spelled out here -- and
    // that spelled-out step is exactly what this test cannot prove about a browser.
    selection.removeAllRanges();
    page.rerender(
      <Surface text="hello world and more" revision={1} onOutcome={(next) => (outcome = next)} />,
    );

    expect(outcome).toEqual({ status: "restored", span: "in-block" });
    expect(selection.toString()).toBe("hello");

    page.unmount();
  });

  it("reports a lost selection instead of throwing when the block is gone", () => {
    let outcome: RestoreOutcome | null = null;
    const page = render(
      <Surface text="hello world" revision={0} onOutcome={(next) => (outcome = next)} />,
    );

    selectText(paragraphText(page.container), 0, 5);
    document.dispatchEvent(new Event("selectionchange"));

    // The block was replaced: the id the capture names is no longer rendered.
    page.container.querySelector('[data-block-id="block-a"]')?.remove();

    expect(() => {
      page.rerender(
        <Surface text="something else" revision={1} onOutcome={(next) => (outcome = next)} />,
      );
    }).not.toThrow();

    expect(outcome).toEqual({ status: "not-restored", reason: "block-missing" });

    page.unmount();
  });
});
