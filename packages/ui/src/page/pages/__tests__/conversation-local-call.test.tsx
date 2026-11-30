// @vitest-environment jsdom
/**
 * The half of `/context-limit` that waits.
 *
 * The policy module decides what a reader asked for; this is the caller that has
 * to keep the line where they typed it until the write has answered, and to say
 * what happened when it does. That is a timing rule, so it is tested through a
 * mounted hook rather than by calling the module: the promise resolving in the
 * middle is the whole subject.
 *
 * The four cases are the four answers: taken, refused by the engine, refused by the
 * policy before anything was sent, and a shell with no write at all. Only the first
 * may spend the reader's line.
 */

import { act, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../../i18n/index.js";
import type {
  ContextLimitTransport,
  ContextLimitWriteResult,
} from "../../conversation-transport.js";

import { useLocalActionCall, type LocalActionCall } from "../conversation-local-call.js";

/** One mounted caller, and the receipt it drew. */
interface Harness {
  readonly call: () => LocalActionCall;
  readonly clearDraft: ReturnType<typeof vi.fn>;
  readonly write: ReturnType<typeof vi.fn>;
  /** Resolve the write the caller is waiting on. */
  readonly settle: (result: ContextLimitWriteResult) => void;
  /** Reject the write the caller is waiting on. */
  readonly reject: (reason: Error) => void;
}

/** A caller whose write answers only when the test says so. */
function mount(withWrite: boolean): Harness {
  const clearDraft = vi.fn();
  let settleWrite: ((result: ContextLimitWriteResult) => void) | null = null;
  let rejectWrite: ((reason: Error) => void) | null = null;
  const write = vi.fn(
    () =>
      new Promise<ContextLimitWriteResult>((resolve, reject) => {
        settleWrite = resolve;
        rejectWrite = reject;
      }),
  );
  const seam: ContextLimitTransport = { write };
  const held: { current: LocalActionCall | null } = { current: null };

  function Probe(): ReactElement {
    const call = useLocalActionCall({
      conversationId: "conv-1",
      ...(withWrite ? { contextLimit: seam } : {}),
      clearDraft,
      openCommandMenu: () => undefined,
      stillHolds: () => true,
    });

    held.current = call;

    return <div data-testid="receipt">{call.receipt ?? ""}</div>;
  }

  render(
    <LocaleProvider locale="en">
      <Probe />
    </LocaleProvider>,
  );

  return {
    call: () => {
      if (held.current === null) throw new Error("the probe did not mount");

      return held.current;
    },
    clearDraft,
    write,
    settle: (result) => {
      if (settleWrite === null) throw new Error("no write was started");

      settleWrite(result);
    },
    reject: (reason) => {
      if (rejectWrite === null) throw new Error("no write was started");

      rejectWrite(reason);
    },
  };
}

/** Wait for the settled promise's own continuation to run. */
async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

describe("a context-window write that is still in flight", () => {
  it("keeps the reader's line until the engine answers, then spends it", async () => {
    const harness = mount(true);

    act(() => harness.call().run("context-limit", ["200k"], "/context-limit 200k"));

    // The write was asked for, in the shape the host takes, and the line is still
    // there: clearing it here would leave a refusal with nothing to retype.
    expect(harness.write).toHaveBeenCalledWith("conv-1", {
      tokens: 200_000,
      reset: false,
      override: false,
    });
    expect(harness.clearDraft).not.toHaveBeenCalled();

    harness.settle({ kind: "applied" });
    await flush();

    expect(harness.clearDraft).toHaveBeenCalledTimes(1);
    // The receipt states the window that now applies, so the reader is not left
    // with a silence where a command used to be.
    expect(screen.getByTestId("receipt").textContent).toContain("200,000 tokens");
  });

  it("keeps the line and says why when the engine refuses", async () => {
    const harness = mount(true);

    act(() => harness.call().run("context-limit", ["200k"], "/context-limit 200k"));
    harness.settle({ kind: "refused", reason: "the engine said no" });
    await flush();

    expect(harness.clearDraft).not.toHaveBeenCalled();
    expect(screen.getByTestId("receipt").textContent).toContain("the engine said no");
  });

  it("keeps the line when the host rejects instead of answering", async () => {
    const harness = mount(true);

    act(() => harness.call().run("context-limit", ["200k"], "/context-limit 200k"));
    harness.reject(new Error("the shell is unreachable"));
    await flush();

    // A rejection is not an applied write: the line stays and the reason travels.
    expect(harness.clearDraft).not.toHaveBeenCalled();
    expect(screen.getByTestId("receipt").textContent).toContain("the shell is unreachable");
  });
});

describe("a context-window request the page refuses itself", () => {
  it("sends nothing and spends nothing when the window is under the floor", () => {
    const harness = mount(true);

    act(() => harness.call().run("context-limit", ["1000"], "/context-limit 1000"));

    // 1,000 tokens is below the floor, so no write is attempted and the reader's
    // line is still there to correct.
    expect(harness.write).not.toHaveBeenCalled();
    expect(harness.clearDraft).not.toHaveBeenCalled();
  });

  it("sends nothing when this shell has no write at all", () => {
    const harness = mount(false);

    act(() => harness.call().run("context-limit", ["200k"], "/context-limit 200k"));

    expect(harness.write).not.toHaveBeenCalled();
    expect(harness.clearDraft).not.toHaveBeenCalled();
  });
});
