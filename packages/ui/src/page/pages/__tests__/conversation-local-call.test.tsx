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

import { formatMessage, LocaleProvider } from "../../../i18n/index.js";
import {
  ConversationTransportProvider,
  UNAVAILABLE_TRANSPORT,
  type ContextLimitTransport,
  type ContextLimitWriteResult,
} from "../../conversation-transport.js";
import type { ContextPendingAnswer, ContextPendingFacts } from "../conversation-local-actions.js";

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
  /** Take the probe out of the document, so another one can take its place. */
  readonly unmount: () => void;
}

/** A caller whose write answers only when the test says so. */
function mount(withWrite: boolean, defaultWindow?: number): Harness {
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
  const seam: ContextLimitTransport = {
    ...(defaultWindow === undefined ? {} : { defaultWindow }),
    write,
  };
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

  const view = render(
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
    unmount: () => view.unmount(),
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

/** The two sentences a successful call can leave, for one window. */
function successSentences(tokens: number): readonly string[] {
  return [
    formatMessage("en", "page.composer.slashContextLimitApplied", { limit: tokens }),
    formatMessage("en", "page.composer.slashContextLimitReset", { limit: tokens }),
  ];
}

/** The line the probe drew, or the empty string before it drew one. */
function drawn(): string {
  return screen.getByTestId("receipt").textContent ?? "";
}

describe("a context-window request the page refuses itself, in words", () => {
  it("says the window is under the floor and names the flag that lifts it", () => {
    const harness = mount(true);

    act(() => harness.call().run("context-limit", ["1000"], "/context-limit 1000"));

    expect(drawn()).toBe(
      formatMessage("en", "page.composer.slashContextLimitBelowMinimum", { minimum: 30_000 }),
    );
    // A refusal is not a success: neither sentence a successful call leaves was
    // drawn, and the reader's line is still there to correct.
    expect(successSentences(1_000)).not.toContain(drawn());
    expect(harness.clearDraft).not.toHaveBeenCalled();
  });

  it("says the window is above the model's default and names the same flag", () => {
    const harness = mount(true, 100_000);

    act(() => harness.call().run("context-limit", ["200k"], "/context-limit 200k"));

    expect(drawn()).toBe(
      formatMessage("en", "page.composer.slashContextLimitAboveDefault", { default: 100_000 }),
    );
    expect(successSentences(200_000)).not.toContain(drawn());
    expect(harness.clearDraft).not.toHaveBeenCalled();
  });

  it("says this build cannot set the window, which is neither success nor refusal", () => {
    const harness = mount(false);

    act(() => harness.call().run("context-limit", ["200k"], "/context-limit 200k"));

    expect(drawn()).toBe(formatMessage("en", "page.composer.slashContextLimitUnwired"));
    expect(successSentences(200_000)).not.toContain(drawn());
    expect(harness.clearDraft).not.toHaveBeenCalled();
  });
});

/** The report facts, with the flags a case cares about overridden. */
function factsOf(overrides: Partial<ContextPendingFacts> = {}): ContextPendingFacts {
  return {
    hasSnapshot: true,
    hasPending: false,
    memoryReachable: true,
    dirty: false,
    tools: { changed: false, added: [], removed: [] },
    ...overrides,
  };
}

/** One mounted caller whose pending question answers with one given result. */
function mountPending(answer: ContextPendingAnswer): {
  readonly call: () => LocalActionCall;
  readonly ask: ReturnType<typeof vi.fn>;
  readonly unmount: () => void;
} {
  const ask = vi.fn(() => Promise.resolve(answer));
  const held: { current: LocalActionCall | null } = { current: null };

  function Probe(): ReactElement {
    const call = useLocalActionCall({
      conversationId: "conv-1",
      clearDraft: () => undefined,
      openCommandMenu: () => undefined,
      stillHolds: () => true,
    });

    held.current = call;

    return <div data-testid="receipt">{call.receipt ?? ""}</div>;
  }

  const view = render(
    <LocaleProvider locale="en">
      <ConversationTransportProvider value={{ ...UNAVAILABLE_TRANSPORT, contextPending: { ask } }}>
        <Probe />
      </ConversationTransportProvider>
    </LocaleProvider>,
  );

  return {
    call: () => {
      if (held.current === null) throw new Error("the probe did not mount");

      return held.current;
    },
    ask,
    unmount: () => view.unmount(),
  };
}

/**
 * Ask one pending question and let the answer's continuation run.
 *
 * The probe is unmounted before this returns so a case that asks several
 * questions in one test reads each answer from its own tree instead of tripping
 * over the previous one's receipt.
 */
async function askPending(answer: ContextPendingAnswer): Promise<string> {
  const harness = mountPending(answer);

  act(() => harness.call().run("context-pending", [], "/context-pending"));
  await flush();

  const line = drawn();

  harness.unmount();

  return line;
}

describe("a pending-prefix answer, in words", () => {
  it("hedges 'no registered change' to the last report", async () => {
    const line = await askPending({ kind: "report", report: factsOf() });

    expect(line).toBe(formatMessage("en", "page.composer.slashContextPendingNone"));
    // Not the sentence a conversation without a frozen prefix gets: a comparison
    // against nothing is not a comparison, so the two must not collapse.
    expect(line).not.toBe(formatMessage("en", "page.composer.slashContextPendingNoSnapshot"));
  });

  it("keeps a missing frozen prefix as its own sentence", async () => {
    const line = await askPending({ kind: "report", report: factsOf({ hasSnapshot: false }) });

    expect(line).toBe(formatMessage("en", "page.composer.slashContextPendingNoSnapshot"));
    expect(line).not.toBe(formatMessage("en", "page.composer.slashContextPendingNone"));
  });

  it("adds the uncommitted sentence when the working tree has edits", async () => {
    const line = await askPending({ kind: "report", report: factsOf({ dirty: true }) });

    expect(line).toBe(
      `${formatMessage("en", "page.composer.slashContextPendingNone")} ${formatMessage(
        "en",
        "page.composer.slashContextPendingDirty",
      )}`,
    );
  });

  it("says changes are waiting when the report carries pending ones", async () => {
    const line = await askPending({ kind: "report", report: factsOf({ hasPending: true }) });

    expect(line).toBe(formatMessage("en", "page.composer.slashContextPendingFound"));
  });

  it("says the memory half is unknown when the report could not read it", async () => {
    const line = await askPending({ kind: "report", report: factsOf({ memoryReachable: false }) });

    expect(line).toBe(formatMessage("en", "page.composer.slashContextPendingUnknown"));
  });

  it("quotes the engine when it refused", async () => {
    const line = await askPending({
      kind: "refused",
      reason: "no frozen prefix in this backend",
      unsupported: false,
    });

    expect(line).toBe(
      formatMessage("en", "page.composer.slashContextPendingRefused", {
        reason: "no frozen prefix in this backend",
      }),
    );
  });

  it("says the engine did not answer, not that it lacks the report", async () => {
    const line = await askPending({ kind: "no-answer", reason: "the call timed out" });

    expect(line).toBe(formatMessage("en", "page.composer.slashContextPendingNoAnswer"));
    // A build too old to know the command sends no frame at all, so a timeout may
    // never be worded as a missing capability.
    expect(line).not.toBe(formatMessage("en", "page.composer.slashContextPendingUnavailable"));
  });

  it("says the build lacks the report only when the engine said so", async () => {
    const line = await askPending({
      kind: "refused",
      reason: "not_supported: no frozen prefix",
      unsupported: true,
    });

    expect(line).toBe(formatMessage("en", "page.composer.slashContextPendingUnavailable"));
    expect(line).not.toBe(formatMessage("en", "page.composer.slashContextPendingNoAnswer"));
  });

  it("says this build cannot ask when no route is wired", () => {
    // No transport provider, so the page has no pending verb at all: nobody asked
    // the engine anything, so the sentence may not say what the engine offers.
    const harness = mount(true);

    act(() => harness.call().run("context-pending", [], "/context-pending"));

    expect(drawn()).toBe(formatMessage("en", "page.composer.slashContextPendingNoRoute"));
    expect(drawn()).not.toBe(formatMessage("en", "page.composer.slashContextPendingUnavailable"));
  });

  it("keeps the four ways of not getting a report apart", async () => {
    // Four different facts, four different sentences: nobody asked (no route),
    // asked and got nothing (no answer), the engine said it cannot (unsupported),
    // and the engine answered but could not read its own memory (unknown). Merging
    // any two of them would make the page claim something nobody measured.
    //
    // The no-route line is read off a mounted page rather than composed from the
    // catalogue, so this asserts what the page draws.
    const routeHarness = mount(true);

    act(() => routeHarness.call().run("context-pending", [], "/context-pending"));

    const noRoute = drawn();

    routeHarness.unmount();

    const lines = [
      noRoute,
      await askPending({ kind: "no-answer", reason: "the call timed out" }),
      await askPending({
        kind: "refused",
        reason: "not_supported: no frozen prefix",
        unsupported: true,
      }),
      await askPending({ kind: "report", report: factsOf({ memoryReachable: false }) }),
    ];

    expect(lines).toEqual([
      formatMessage("en", "page.composer.slashContextPendingNoRoute"),
      formatMessage("en", "page.composer.slashContextPendingNoAnswer"),
      formatMessage("en", "page.composer.slashContextPendingUnavailable"),
      formatMessage("en", "page.composer.slashContextPendingUnknown"),
    ]);
    expect(new Set(lines).size).toBe(4);
  });
});
