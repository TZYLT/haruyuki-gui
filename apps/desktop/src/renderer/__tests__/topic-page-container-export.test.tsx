// @vitest-environment jsdom
/**
 * The container's export direction.
 *
 * This suite asks one question: when the page's export control is pressed, what
 * does the container ask the host for, and what does it do with the answer? The
 * preview reading itself is proved in the container's main suite, so a failure
 * here names the export and nothing else.
 *
 * The two facts a reader cannot check by eye get their own cases: the host is
 * asked by the address on screen rather than with the text the control hands
 * over, and a cancellation leaves the preview alone because it wrote nothing.
 */

import { act, renderHook, waitFor } from "@testing-library/react";

// The jump control's open path reaches the shell's boot module, which reads the
// renderer document at import time. This file tests the container's props, not a
// window, so the boot surface is replaced the way the domain-page suites do.
vi.mock("../boot.js", () => ({
  boot: {
    theme: { mode: "light", contrast: "normal" },
    fontScale: "md",
    locale: "en",
    panel: null,
    crash: null,
    bridge: { appVersion: "0.0.0", bridgeVersion: "1", frameProtocolVersion: 1 },
    identity: null,
  },
  shellBridge: null,
}));

import { describe, expect, it, vi } from "vitest";

import {
  useTopicPageContainer,
  type TopicExportTransportReply,
  type TopicPageContainerOptions,
  type TopicPageScope,
  type TopicShowTransport,
  type TopicShowTransportReply,
} from "../topic-page-container.js";
import type { TopicTransport } from "../topic-transport.js";

/** The pane every case draws for. */
const SCOPE: TopicPageScope = { agentId: "agent-a", conversationId: "conv-1", generation: 1 };

/** A truncated preview answer, with the publisher's byte budget. */
const SHOW_READING = {
  target: {
    conversationId: "conv-1",
    markerId: "marker-a",
    markerNumber: 1,
    title: "Planning",
    createdBy: "agent",
    createdAt: "2026-12-01T10:00:00.000Z",
    anchorMessageId: "message-1",
    evicted: true,
    previousAnchorMessageId: null,
    previousCreatedBy: null,
  },
  header: "Topic #1: Planning",
  body: "the first part",
  text: "short preview",
  completeText: "the complete topic text",
  messageCount: 6,
  shownMessageCount: 2,
  omittedMessageCount: 4,
  chars: 13,
  bytes: 13,
  completeChars: 24,
  completeBytes: 24,
  budgetBytes: 4096,
  truncated: true,
};

/** A transport whose list and write answers every case here ignores. */
function transportOf(): TopicTransport {
  return {
    list: vi.fn(async () => ({
      ok: true as const,
      reading: {
        mode: "blocks" as const,
        conversationId: "conv-1",
        contextMessageCount: 0,
        blocks: [],
      },
    })),
    mark: vi.fn(async () => ({
      ok: true as const,
      receipt: {
        markerId: "marker-1",
        anchorMessageId: null,
        contextMessageCount: 1,
        turnsSincePrevious: null,
        conversationId: "conv-1",
      },
    })),
    show: vi.fn(),
  };
}

/**
 * Mount the container over one preview port.
 *
 * @param show the preview port
 * @returns the render result and the transport the pane would use
 */
function renderContainer(show: TopicShowTransport) {
  const transport = transportOf();
  const options: TopicPageContainerOptions = { transport, scope: SCOPE, show };

  return {
    transport,
    ...renderHook((props: TopicPageContainerOptions) => useTopicPageContainer(props), {
      initialProps: options,
    }),
  };
}

/** Let every settled promise and a macrotask run inside React's act. */
async function flushPending(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

describe("the container's export direction", () => {
  it("exports the address on screen, never the text the control hands over", async () => {
    const exportPort = vi.fn(async (): Promise<TopicExportTransportReply> => ({
      ok: true,
      receipt: { path: "C:\\tmp\\topic-1-x.md", bytes: 42, overwritten: false },
    }));
    const showPort: TopicShowTransport = {
      show: vi.fn(async (): Promise<TopicShowTransportReply> => ({
        ok: true,
        reading: SHOW_READING,
      })),
      export: exportPort,
    };
    const { result } = renderContainer(showPort);

    act(() => {
      result.current.show?.open({ conversationId: "conv-1", selector: "#1" });
    });

    await waitFor(() => {
      expect(result.current.show?.state.kind).toBe("ready");
    });

    act(() => {
      // The page's control passes its complete text; the container asks the host
      // to rebuild and write from the preview's own address instead.
      result.current.show?.exportText?.("a string this window made up");
    });

    await flushPending();

    expect(exportPort).toHaveBeenCalledWith({ conversationId: "conv-1", selector: "#1" });
  });

  it("keeps the preview when the export was cancelled", async () => {
    const showPort: TopicShowTransport = {
      show: vi.fn(async (): Promise<TopicShowTransportReply> => ({
        ok: true,
        reading: SHOW_READING,
      })),
      export: vi.fn(async (): Promise<TopicExportTransportReply> => ({
        ok: false,
        code: "cancelled",
        detail: "the reader declined the write.",
        engineText: null,
      })),
    };
    const { result } = renderContainer(showPort);

    act(() => {
      result.current.show?.open({ conversationId: "conv-1", selector: "#1" });
    });

    await waitFor(() => {
      expect(result.current.show?.state.kind).toBe("ready");
    });

    act(() => {
      result.current.show?.exportText?.("ignored");
    });
    await flushPending();

    expect(result.current.show?.state.kind).toBe("ready");
  });

  it("draws the host's sentence when the write failed", async () => {
    const showPort: TopicShowTransport = {
      show: vi.fn(async (): Promise<TopicShowTransportReply> => ({
        ok: true,
        reading: SHOW_READING,
      })),
      export: vi.fn(async (): Promise<TopicExportTransportReply> => ({
        ok: false,
        code: "write-failed",
        detail: "The file holds 12 bytes after a 42-byte write.",
        engineText: null,
      })),
    };
    const { result } = renderContainer(showPort);

    act(() => {
      result.current.show?.open({ conversationId: "conv-1", selector: "#1" });
    });

    await waitFor(() => {
      expect(result.current.show?.state.kind).toBe("ready");
    });

    act(() => {
      result.current.show?.exportText?.("ignored");
    });
    await flushPending();

    expect(result.current.show?.state).toEqual({
      kind: "failure",
      failure: { kind: "failed", message: "The file holds 12 bytes after a 42-byte write." },
    });
  });

  it("has no export exit before a preview is open", () => {
    const showPort: TopicShowTransport = {
      show: vi.fn(async (): Promise<TopicShowTransportReply> => ({
        ok: true,
        reading: SHOW_READING,
      })),
      export: vi.fn(async (): Promise<TopicExportTransportReply> => ({
        ok: true,
        receipt: { path: "C:\\tmp\\x.md", bytes: 1, overwritten: false },
      })),
    };
    const { result } = renderContainer(showPort);

    expect(result.current.show?.exportText).toBeUndefined();
  });

  it("offers no export control when the preview port cannot write", async () => {
    const showPort: TopicShowTransport = {
      show: vi.fn(async (): Promise<TopicShowTransportReply> => ({
        ok: true,
        reading: SHOW_READING,
      })),
    };
    const { result } = renderContainer(showPort);

    act(() => {
      result.current.show?.open({ conversationId: "conv-1", selector: "#1" });
    });

    await waitFor(() => {
      expect(result.current.show?.state.kind).toBe("ready");
    });

    expect(result.current.show?.exportText).toBeUndefined();
  });
});
