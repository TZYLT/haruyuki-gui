// @vitest-environment jsdom
/**
 * One command run in one binding: the states, the line, and the scope.
 *
 * What this proves
 *   The reusable run hook files a command under the binding the host named, runs
 *   one command at a time per binding, and reports running, succeeded, refused
 *   and unknown as four different states. A late answer stays with the operation
 *   that asked; a connection generation change is a different binding; a mirror
 *   draws the host's receipt instead of inventing local progress; and two panes
 *   of one binding watch one run.
 *
 * What this does not prove
 *   The real engine's receipt. The host's command is a fake promise here, so
 *   these cases establish the state machine, the scope filing and the line the
 *   reader sees -- not that a running engine answers. The conversation page's own
 *   entry (typing `/reload` and submitting it) is exercised in the last group
 *   through the real live hook and the real feedback component, with the host's
 *   reload verb faked for the same reason.
 */

import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { createElement, Fragment, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import type {
  ReloadCommandResult,
  ReloadCommandState,
  ReloadTransport,
} from "../conversation-transport.js";
import { createDraftShare, type DraftShare } from "../drafts/index.js";
import { LiveFeedProvider, type LiveFeedValue } from "../live-feed.js";
import type { SendOutcome } from "../use-composer.js";

import {
  commandFeedbackText,
  ConversationCommandFeedback,
  type CommandFeedbackLabels,
} from "./conversation-command-feedback.js";
import {
  conversationCommandScopeKey,
  useConversationCommandRun,
  useConversationReload,
  type ConversationCommandScope,
} from "./conversation-command-run.js";
import { useConversationLive, type ConversationLiveOptions } from "./conversation-live.js";

/** The four lines the tests read, deliberately unlike the product's copy. */
const LABELS: CommandFeedbackLabels = {
  pending: "running",
  completed: "finished",
  refused: "refused",
  unknown: "no answer",
};

/** One command's answer, settled by the test rather than by a host. */
interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
}

/**
 * A promise the test settles.
 *
 * @returns the promise and both of its setters
 */
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });

  return { promise, resolve, reject };
}

/** A whole conversation binding, all four facts named. */
function binding(overrides: Partial<ConversationCommandScope> = {}): ConversationCommandScope {
  return {
    homeId: "home-a",
    connectionGeneration: "generation-1",
    agentId: "agent-a",
    conversationId: "conversation-1",
    ...overrides,
  };
}

/** A live store with no turn in flight and a spy for the transcript's write. */
function idleFeed(apply: () => void): LiveFeedValue {
  return { blocks: [], streaming: false, late: 0, apply, reset: (): void => undefined };
}

/** The conversation page's live half with the two bits of chrome the page draws. */
function LiveHarness(props: { readonly options: ConversationLiveOptions }): ReactElement {
  const live = useConversationLive(props.options, []);

  return createElement(
    Fragment,
    null,
    createElement(ConversationCommandFeedback, { live }),
    createElement("button", { type: "button", onClick: live.submit }, "submit"),
  );
}

/**
 * Mount the live half the way the page mounts it, without the page.
 *
 * @param options the live half's wiring
 * @param feed the live store, whose `apply` records any draw into the transcript
 */
function mountLive(options: ConversationLiveOptions, feed: LiveFeedValue): void {
  const harness = createElement(LiveHarness, { options });
  const withFeed = createElement(LiveFeedProvider, { value: feed, children: harness });

  render(createElement(LocaleProvider, { locale: "zh-CN", children: withFeed }));
}

/** The reload transport with one verb the test settles. */
function reloadTransport(
  run: () => Promise<ReloadCommandResult>,
  availability: ReloadTransport["availability"] = "supported",
): ReloadTransport {
  return { scopeKey: "binding-a", availability, run };
}

describe("one command at a time in one binding", () => {
  it("shows it running, then the line the answer carried, and clears the spent line", async () => {
    const share = createDraftShare();
    const job = deferred<ReloadCommandResult>();
    const run = vi.fn(() => job.promise);
    share.set("draft", "/reload");

    const { result } = renderHook(() =>
      useConversationReload(share, "draft", reloadTransport(run), () => share.set("draft", "")),
    );

    act(() => result.current.run());

    expect(result.current.state).toEqual({ kind: "pending" });
    expect(commandFeedbackText(result.current.state, LABELS)).toBe("running");
    expect(run).toHaveBeenCalledTimes(1);

    await act(async () => {
      job.resolve({ kind: "completed", output: "Engine reload complete" });
      await job.promise;
    });

    expect(result.current.state).toEqual({ kind: "completed", output: "Engine reload complete" });
    expect(commandFeedbackText(result.current.state, LABELS)).toBe("Engine reload complete");
    // The line was consumed: completed, unedited, and still the submitted text.
    expect(share.get("draft")).toBe("");
  });

  it("drops a second press while the first is still running and allows one after it settles", async () => {
    const share = createDraftShare();
    const first = deferred<ReloadCommandResult>();
    const second = deferred<ReloadCommandResult>();
    const run = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    share.set("draft", "/reload");

    const { result } = renderHook(() =>
      useConversationReload(share, "draft", reloadTransport(run), () => share.set("draft", "")),
    );

    act(() => {
      result.current.run();
      result.current.run();
    });

    expect(run).toHaveBeenCalledTimes(1);
    expect(result.current.state).toEqual({ kind: "pending" });

    await act(async () => {
      first.resolve({ kind: "completed", output: null });
      await first.promise;
    });

    expect(result.current.state).toEqual({ kind: "completed", output: null });
    expect(commandFeedbackText(result.current.state, LABELS)).toBe("finished");

    // The command's line is gone, but the reader may run it again; the serial
    // rule is about one run in flight, not about one run per binding forever.
    act(() => result.current.run());
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("keeps the submitted line when the engine refused, with the engine's own reason", async () => {
    const share = createDraftShare();
    const job = deferred<ReloadCommandResult>();
    share.set("draft", "/reload");

    const { result } = renderHook(() =>
      useConversationReload(
        share,
        "draft",
        reloadTransport(() => job.promise),
        () => share.set("draft", ""),
      ),
    );

    act(() => result.current.run());

    await act(async () => {
      job.resolve({ kind: "refused", reason: "the runtime has not advertised the command" });
      await job.promise;
    });

    expect(result.current.state).toEqual({
      kind: "refused",
      reason: "the runtime has not advertised the command",
    });
    // A refusal has to leave its line to be retyped.
    expect(share.get("draft")).toBe("/reload");
  });

  it("shows the caller's fallback when a refusal carries no reason", async () => {
    const share = createDraftShare();
    const job = deferred<ReloadCommandResult>();
    share.set("draft", "/reload");

    const { result } = renderHook(() =>
      useConversationReload(
        share,
        "draft",
        reloadTransport(() => job.promise),
        () => share.set("draft", ""),
      ),
    );

    act(() => result.current.run());

    await act(async () => {
      job.resolve({ kind: "refused", reason: null });
      await job.promise;
    });

    expect(commandFeedbackText(result.current.state, LABELS)).toBe("refused");
    expect(share.get("draft")).toBe("/reload");
  });

  it("reports an unknown result as unknown rather than as a success or a refusal", async () => {
    const share = createDraftShare();
    const job = deferred<ReloadCommandResult>();
    share.set("draft", "/reload");

    const { result } = renderHook(() =>
      useConversationReload(
        share,
        "draft",
        reloadTransport(() => job.promise),
        () => share.set("draft", ""),
      ),
    );

    act(() => result.current.run());

    await act(async () => {
      job.resolve({ kind: "unknown" });
      await job.promise;
    });

    expect(result.current.state).toEqual({ kind: "unknown" });
    expect(commandFeedbackText(result.current.state, LABELS)).toBe("no answer");
    // Nobody can say it did not run, so the reader's line is not spent.
    expect(share.get("draft")).toBe("/reload");
  });

  it("treats a thrown command as unknown, never as a refusal", async () => {
    const share = createDraftShare();
    const job = deferred<ReloadCommandResult>();
    share.set("draft", "/reload");

    const { result } = renderHook(() =>
      useConversationReload(
        share,
        "draft",
        reloadTransport(() => job.promise),
        () => share.set("draft", ""),
      ),
    );

    act(() => result.current.run());

    await act(async () => {
      job.reject(new Error("the channel closed"));
      await job.promise.catch(() => undefined);
    });

    expect(result.current.state).toEqual({ kind: "unknown" });
    expect(share.get("draft")).toBe("/reload");
  });

  it("runs the action handed to it for this press, not one kept from an earlier render", async () => {
    const share = createDraftShare();
    const job = deferred<ReloadCommandResult>();
    const kept = vi.fn(() =>
      Promise.resolve<ReloadCommandResult>({ kind: "completed", output: "kept" }),
    );
    const pressed = vi.fn(() => job.promise);

    const { result } = renderHook(() =>
      useConversationCommandRun({
        share,
        scope: "binding-a",
        availability: "supported",
        command: kept,
      }),
    );

    act(() => {
      void result.current.run(pressed);
    });

    // The action the caller built beside this binding is the one that ran: the
    // two cannot drift into a command for another scope.
    expect(kept).not.toHaveBeenCalled();
    expect(pressed).toHaveBeenCalledTimes(1);

    await act(async () => {
      job.resolve({ kind: "completed", output: "pressed" });
      await job.promise;
    });

    expect(result.current.state).toEqual({ kind: "completed", output: "pressed" });
  });

  it("does not clear the box when a completed reply arrives after the binding moved", async () => {
    const share = createDraftShare();
    const job = deferred<ReloadCommandResult>();
    share.set("draft", "/reload");

    const first: ReloadTransport = {
      scopeKey: "generation-1",
      availability: "supported",
      run: () => job.promise,
    };
    const second: ReloadTransport = {
      scopeKey: "generation-2",
      availability: "supported",
      run: () => Promise.resolve<ReloadCommandResult>({ kind: "unknown" }),
    };

    const { result, rerender } = renderHook(
      (props: { readonly transport: ReloadTransport }) =>
        useConversationReload(share, "draft", props.transport, () => share.set("draft", "")),
      { initialProps: { transport: first } },
    );

    act(() => result.current.run());
    rerender({ transport: second });

    // The same box, a different connection generation: the reader is looking at
    // another binding now, so the answer to the old one must not spend its text.
    expect(share.get("draft")).toBe("/reload");

    await act(async () => {
      job.resolve({ kind: "completed", output: null });
      await job.promise;
    });

    expect(share.get("draft")).toBe("/reload");
  });

  it("keeps a line typed while the command was running", async () => {
    const share = createDraftShare();
    const job = deferred<ReloadCommandResult>();
    share.set("draft", "/reload");

    const { result } = renderHook(() =>
      useConversationReload(
        share,
        "draft",
        reloadTransport(() => job.promise),
        () => share.set("draft", ""),
      ),
    );

    act(() => result.current.run());
    share.set("draft", "a sentence typed while it ran");

    await act(async () => {
      job.resolve({ kind: "completed", output: null });
      await job.promise;
    });

    expect(result.current.state).toEqual({ kind: "completed", output: null });
    expect(share.get("draft")).toBe("a sentence typed while it ran");
  });

  it("does nothing when the host has no command for this binding", () => {
    const share = createDraftShare();

    const { result } = renderHook(() =>
      useConversationReload(share, "draft", undefined, () => share.set("draft", "")),
    );

    act(() => result.current.run());

    expect(result.current.state).toBeNull();
    expect(share.get("draft")).toBeUndefined();
  });
});

describe("the scope the host resolved", () => {
  it("keys a binding by every fact, and keeps unknown distinct from empty", () => {
    const base = binding();
    const keys = [
      conversationCommandScopeKey(base),
      conversationCommandScopeKey(binding({ homeId: "home-b" })),
      conversationCommandScopeKey(binding({ connectionGeneration: "generation-2" })),
      conversationCommandScopeKey(binding({ agentId: "agent-b" })),
      conversationCommandScopeKey(binding({ conversationId: "conversation-2" })),
    ];

    // Five bindings, five keys: no fact may be dropped from the key, or a reply
    // would land on the wrong target.
    expect(new Set(keys).size).toBe(keys.length);
    expect(conversationCommandScopeKey(binding({ homeId: null }))).not.toBe(
      conversationCommandScopeKey(binding({ homeId: "" })),
    );
  });

  it("keeps a late answer with the operation that asked and off the next target", async () => {
    const share = createDraftShare();
    const asked = binding();
    // The same agent and conversation on a new link: a different binding, which
    // is exactly the state a reconnect produces.
    const reconnected = binding({ connectionGeneration: "generation-2" });
    const job = deferred<ReloadCommandResult>();
    const runAsked = vi.fn(() => job.promise);
    const runReconnected = vi.fn(() => Promise.resolve<ReloadCommandResult>({ kind: "unknown" }));

    const { result, rerender } = renderHook(
      (props: {
        readonly scope: ConversationCommandScope;
        readonly command: () => Promise<ReloadCommandResult>;
      }) =>
        useConversationCommandRun({
          share,
          scope: props.scope,
          availability: "supported",
          command: props.command,
        }),
      { initialProps: { scope: asked, command: runAsked } },
    );

    act(() => {
      void result.current.run();
    });
    expect(result.current.state).toEqual({ kind: "pending" });

    rerender({ scope: reconnected, command: runReconnected });

    // The new link has not run anything here.
    expect(result.current.state).toBeNull();

    await act(async () => {
      job.resolve({ kind: "completed", output: "Engine reload complete" });
      await job.promise;
    });

    // The answer belongs to the operation that asked, not to the pane that is
    // showing now.
    expect(result.current.state).toBeNull();
    expect(runReconnected).not.toHaveBeenCalled();

    rerender({ scope: asked, command: runAsked });
    expect(result.current.state).toEqual({ kind: "completed", output: "Engine reload complete" });
  });

  it("shares one pending run between two panes of one binding", async () => {
    const share = createDraftShare();
    const scope = binding();
    const job = deferred<ReloadCommandResult>();
    const run = vi.fn(() => job.promise);

    const pane = (): ReturnType<
      typeof renderHook<ReturnType<typeof useConversationCommandRun>, unknown>
    > =>
      renderHook(() =>
        useConversationCommandRun({
          share,
          scope,
          availability: "supported",
          command: run,
        }),
      );

    const first = pane();
    const second = pane();

    act(() => {
      void first.result.current.run();
    });

    // One session, one command: the mirror shows the run it did not start.
    expect(first.result.current.state).toEqual({ kind: "pending" });
    expect(second.result.current.state).toEqual({ kind: "pending" });

    act(() => {
      void second.result.current.run();
    });
    expect(run).toHaveBeenCalledTimes(1);

    await act(async () => {
      job.resolve({ kind: "completed", output: null });
      await job.promise;
    });

    expect(first.result.current.state).toEqual({ kind: "completed", output: null });
    expect(second.result.current.state).toEqual({ kind: "completed", output: null });
  });
});

describe("a pane reading the host's receipt", () => {
  it("draws the host's state and starts no second request while the host says pending", () => {
    const share = createDraftShare();
    const command = vi.fn(() => Promise.resolve<ReloadCommandResult>({ kind: "unknown" }));

    const { result, rerender } = renderHook(
      (props: { readonly receipt: { readonly state: ReloadCommandState | null } }) =>
        useConversationCommandRun({
          share,
          scope: "binding-a",
          availability: "supported",
          receipt: props.receipt,
          command,
        }),
      { initialProps: { receipt: { state: { kind: "pending" } as ReloadCommandState } } },
    );

    expect(result.current.state).toEqual({ kind: "pending" });

    act(() => {
      void result.current.run();
    });
    expect(command).not.toHaveBeenCalled();

    rerender({
      receipt: { state: { kind: "refused", reason: "the runtime has not advertised the command" } },
    });

    expect(result.current.state).toEqual({
      kind: "refused",
      reason: "the runtime has not advertised the command",
    });
    expect(commandFeedbackText(result.current.state, LABELS)).toBe(
      "the runtime has not advertised the command",
    );
  });

  it("asks the host but files no local progress, because the receipt is the record", async () => {
    const share = createDraftShare();
    const command = vi.fn(() =>
      Promise.resolve<ReloadCommandResult>({ kind: "completed", output: null }),
    );

    const { result } = renderHook(() =>
      useConversationCommandRun({
        share,
        scope: "binding-a",
        availability: "supported",
        receipt: { state: null },
        command,
      }),
    );

    act(() => {
      void result.current.run();
    });
    await act(async () => {
      await Promise.resolve();
    });

    // The command was asked for, but this pane's line stays empty until the host
    // says something: a local pending here would be progress nobody else sees.
    expect(command).toHaveBeenCalledTimes(1);
    expect(result.current.state).toBeNull();
  });
});

describe("the command line a reader can see", () => {
  it("renders each arm with the host's words first and the caller's fallback second", () => {
    expect(commandFeedbackText(null, LABELS)).toBeNull();
    expect(commandFeedbackText({ kind: "pending" }, LABELS)).toBe("running");
    expect(commandFeedbackText({ kind: "completed", output: "the engine's line" }, LABELS)).toBe(
      "the engine's line",
    );
    expect(commandFeedbackText({ kind: "completed", output: null }, LABELS)).toBe("finished");
    expect(commandFeedbackText({ kind: "refused", reason: "the engine's reason" }, LABELS)).toBe(
      "the engine's reason",
    );
    expect(commandFeedbackText({ kind: "refused", reason: null }, LABELS)).toBe("refused");
    expect(commandFeedbackText({ kind: "unknown" }, LABELS)).toBe("no answer");
  });

  it("shows the pending line and then the receipt through the page's own reload entry", async () => {
    const share = createDraftShare();
    const job = deferred<ReloadCommandResult>();
    const run = vi.fn(() => job.promise);
    const sent: string[] = [];
    const apply = vi.fn();
    share.set("conv-1", "/reload");

    mountLive(
      {
        conversationId: "conv-1",
        send: (text: string) => {
          sent.push(text);

          return Promise.resolve<SendOutcome>({ kind: "accepted" });
        },
        stop: (): void => undefined,
        readDraft: () => Promise.resolve(null),
        writeDraft: () => Promise.resolve(),
        drafts: share,
        reload: reloadTransport(run),
      },
      idleFeed(apply),
    );

    fireEvent.click(screen.getByRole("button", { name: "submit" }));

    expect(screen.getByText("正在重载…")).toBeTruthy();
    expect(run).toHaveBeenCalledTimes(1);

    await act(async () => {
      job.resolve({ kind: "completed", output: "Engine reload complete" });
      await job.promise;
    });

    expect(screen.getByText("Engine reload complete")).toBeTruthy();
    // A machine receipt is not a message: nothing left for the agent, and
    // nothing was written into the transcript.
    expect(sent).toEqual([]);
    expect(apply).not.toHaveBeenCalled();
    expect(share.get("conv-1")).toBe("");
  });

  it("keeps an unknown word in the box and offers no way to send it", () => {
    const share = createDraftShare();
    const sent: string[] = [];
    const apply = vi.fn();
    share.set("conv-1", "/not-a-command");

    mountLive(
      {
        conversationId: "conv-1",
        send: (text: string) => {
          sent.push(text);

          return Promise.resolve<SendOutcome>({ kind: "accepted" });
        },
        stop: (): void => undefined,
        readDraft: () => Promise.resolve(null),
        writeDraft: () => Promise.resolve(),
        drafts: share,
      },
      idleFeed(apply),
    );

    fireEvent.click(screen.getByRole("button", { name: "submit" }));

    expect(screen.getByText("未知命令")).toBeTruthy();
    // The old escape hatch is gone: a word the command table does not know is not
    // a message the reader chose to write, so nothing may reach the agent.
    expect(screen.queryByRole("button", { name: "按普通消息发送" })).toBeNull();
    expect(sent).toEqual([]);
    expect(apply).not.toHaveBeenCalled();
    expect(share.get("conv-1")).toBe("/not-a-command");
  });
});
