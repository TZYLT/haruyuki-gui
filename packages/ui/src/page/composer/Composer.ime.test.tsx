// @vitest-environment jsdom
/**
 * The composer and the IME: only committed text ever reaches the draft.
 *
 * The candidate a reader is choosing is not text yet. Mirroring it into the
 * shared draft would show half-typed pinyin in every panel of the conversation,
 * and sending on the Enter that picks a candidate would send the half-typed word
 * instead. The composer therefore holds the candidate locally and hands on one
 * write per commit.
 *
 * These cases drive the real store rather than a spy: "the draft agrees with what
 * the reader chose" is a property of the page plus the composer, and a test that
 * only counted callbacks would still pass if the box and the draft drifted apart.
 */

import { act, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { createDraftShare, type DraftShare } from "../drafts/index.js";
import { useDraft } from "../drafts/use-draft.js";

import { Composer } from "./Composer.js";

/** The one conversation this harness shows. */
const CONVERSATION = "conv-1";

/**
 * The composer wired to a real draft share, the way the page wires it.
 *
 * @param props the store, the send verb and what the commit reported
 * @returns the composer element
 */
function Harness(props: {
  readonly share: DraftShare;
  readonly onSend: () => void;
  readonly onCommitted: (next: string) => void;
  /** Bumped by a test that wants a render while the IME is open. */
  readonly tick?: number;
}): ReactElement {
  const draft = useDraft(props.share, CONVERSATION);

  return (
    <Composer
      value={draft}
      onChange={(next) => {
        props.onCommitted(next);
        props.share.set(CONVERSATION, next);
      }}
      onSend={props.onSend}
      onStop={() => undefined}
      state="idle"
    />
  );
}

/** Render the harness inside the locale provider it always lives in. */
function show(overrides: { readonly onSend?: () => void } = {}): {
  readonly share: DraftShare;
  readonly onSend: ReturnType<typeof vi.fn>;
  readonly committed: ReturnType<typeof vi.fn>;
  readonly rerender: () => void;
} {
  const share = createDraftShare();
  const onSend = vi.fn(overrides.onSend);
  const committed = vi.fn();
  let tick = 0;

  const element = (currentTick: number): ReactElement => (
    <LocaleProvider locale="zh-CN">
      <Harness share={share} onSend={onSend} onCommitted={committed} tick={currentTick} />
    </LocaleProvider>
  );

  const { rerender: rerenderTree } = render(element(tick));

  return {
    share,
    onSend,
    committed,
    rerender: () => {
      tick += 1;
      // A real render with the same draft: this is a streaming tick or a status
      // change arriving while the candidate window is open.
      rerenderTree(element(tick));
    },
  };
}

/** The textarea the composer draws. */
function input(): HTMLTextAreaElement {
  return screen.getByTestId("composer-input") as HTMLTextAreaElement;
}

/**
 * Put a value into the box the way the browser does.
 *
 * A plain assignment does not reach a controlled textarea: React tracks the
 * value it last wrote, so the prototype setter is used to make the element look
 * changed before the event is dispatched.
 *
 * @param node the textarea to fill
 * @param text the text it should hold
 */
function setText(node: HTMLTextAreaElement, text: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;

  setter?.call(node, text);
}

/**
 * Start a composition and report candidate steps, as an IME does.
 *
 * @param box the composing textarea
 * @param steps the candidate strings to report, in order
 */
function compose(box: HTMLTextAreaElement, steps: readonly string[]): void {
  act(() => {
    box.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
  });

  for (const step of steps) {
    act(() => {
      setText(box, step);
      box.dispatchEvent(new InputEvent("input", { bubbles: true, data: step, isComposing: true }));
    });
  }
}

/** Report the chosen text the way a `compositionend` does. */
function endComposition(box: HTMLTextAreaElement, chosen: string): void {
  act(() => {
    setText(box, chosen);
    box.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: chosen }));
  });
}

/** Press one key in the box and report whether the page would still handle it. */
function press(key: string, shiftKey = false): boolean {
  return input().dispatchEvent(
    new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }),
  );
}

describe("the composer's IME", () => {
  it("keeps the candidate in the box and out of the shared draft", () => {
    const { share, committed } = show();
    const box = input();

    compose(box, ["ni", "nihao"]);

    // The candidate is on screen -- the reader must see what they are choosing.
    expect(box.value).toBe("nihao");

    // It is not text: the draft has not been written by anything, and the page
    // was told nothing it could mirror into the other panels.
    expect(share.get(CONVERSATION)).toBeUndefined();
    expect(committed).not.toHaveBeenCalled();
  });

  it("keeps the candidate visible across a render while composing", () => {
    const { rerender, share } = show();
    const box = input();

    compose(box, ["ni"]);

    // A streaming tick or a status change redraws the page with the same draft.
    // The controlled value must not win here, or the reader's composition
    // disappears from the box mid-word.
    rerender();

    expect(box.value).toBe("ni");
    expect(share.get(CONVERSATION)).toBeUndefined();
  });

  it("writes the chosen text once, and the draft agrees with the box", () => {
    const { share, committed } = show();
    const box = input();

    compose(box, ["ni", "nihao"]);
    endComposition(box, "你好");

    // One keystroke, one write, and the box the reader sees is the draft the
    // page will send.
    expect(committed).toHaveBeenCalledTimes(1);
    expect(committed).toHaveBeenCalledWith("你好");
    expect(share.get(CONVERSATION)).toBe("你好");
    expect(box.value).toBe("你好");
  });

  it("writes once when the commit's change arrives before the compositionend", () => {
    const { share, committed } = show();
    const box = input();

    compose(box, ["ni"]);

    // The order some builds deliver: a committed change first, the
    // `compositionend` after it. Both describe one keystroke.
    act(() => {
      setText(box, "你");
      box.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          data: "你",
          isComposing: false,
          inputType: "insertText",
        }),
      );
    });

    endComposition(box, "你");

    expect(committed).toHaveBeenCalledTimes(1);
    expect(share.get(CONVERSATION)).toBe("你");
  });

  it("still sends on Enter, and never on the Enter that picks a candidate", () => {
    const { onSend } = show();
    const box = input();

    compose(box, ["ni"]);

    // The IME owns this Enter: it picks the candidate, it does not send -- and
    // the page leaves the key alone rather than pretending it consumed it.
    expect(press("Enter")).toBe(true);
    expect(onSend).not.toHaveBeenCalled();

    endComposition(box, "你");
    press("Enter");

    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("still breaks the line on Shift+Enter", () => {
    const { onSend } = show();
    const box = input();

    compose(box, ["ni"]);
    endComposition(box, "你");

    // The page leaves the key alone: the browser inserts the newline.
    expect(press("Enter", true)).toBe(true);
    expect(onSend).not.toHaveBeenCalled();
  });

  it("leaves the draft alone when the composition is cancelled", () => {
    const { share, committed } = show();
    const box = input();

    compose(box, ["ni"]);

    // Esc in the candidate window abandons the composition: nothing was chosen,
    // so nothing is written and the box returns to the draft it had.
    endComposition(box, "");

    expect(committed).not.toHaveBeenCalled();
    expect(share.get(CONVERSATION)).toBeUndefined();
    expect(box.value).toBe("");
  });
});
