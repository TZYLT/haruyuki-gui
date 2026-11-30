// @vitest-environment jsdom
/**
 * The panel's context-chip chain, from a pushed frame to the title band.
 *
 * What this case proves that the two halves cannot:
 *
 * - a `session.view` answer carrying `view.context` reaches the conversation
 *   page's title band as a chip, through the real session store the frames are
 *   applied to rather than through a fixture value;
 * - the chip's subscription is the context page's own -- one instance, one
 *   selector, one conversation -- because a second subscription would be a
 *   second answer to "how full is this conversation";
 * - no answer means no chip, rather than a chip with a zero.
 *
 * The page handle is a recorder, the same way the panel's other cases stand one
 * in: nothing here posts to an editor.
 */

import { act, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  conversationPage,
  createPageRegistry,
  LocaleProvider,
  type PageRegistry,
} from "@haruyuki/ui";

import { resetWebviewApi } from "../bridge.js";
import { CONTEXT_READING_INSTANCE_ID, PanelContextReadingHost } from "../context-page-host.js";
import { PageHost } from "../page-host.js";
import { createSessionViews } from "../session-views.js";
import { createPanelUsage } from "../usage-view.js";

/** One `session.view` frame, as the core sends it. */
function viewFrame(value: unknown, revision: number, conversationId = "conv-1"): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.view",
    body: {
      instanceId: CONTEXT_READING_INSTANCE_ID,
      selector: "view.context",
      params: { conversationId },
      revision,
      epoch: 0,
      value,
    },
  });
}

/** A page handle that records what this document posted. */
function installApi(): Record<string, unknown>[] {
  const posted: Record<string, unknown>[] = [];

  Reflect.set(globalThis, "acquireVsCodeApi", () => ({
    postMessage(message: unknown): void {
      posted.push(message as Record<string, unknown>);
    },
  }));
  resetWebviewApi();

  return posted;
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "acquireVsCodeApi");
  resetWebviewApi();
});

/** The one reading the ready state draws. */
const VIEW = {
  tokens: 84_000,
  limit: 128_000,
  source: "agent-config",
  // Deliberately not the ratio of the two figures above: the chip divides the
  // figures itself, so a host that echoed this value would prove nothing.
  percentage: 7,
  parts: null,
  estimated: false,
};

/** @returns the panel's own registry, so the real conversation page is drawn */
function realRegistry(): PageRegistry {
  const registry = createPageRegistry();

  registry.register(conversationPage);

  return registry;
}

/** A usage store with no agent: this file grades the chip. */
const USAGE_STUB = createPanelUsage({ post: () => undefined, frames: () => () => undefined });

/** Mount the page host under the context-reading boundary. */
function mountShell(
  views: ReturnType<typeof createSessionViews>,
  conversationId: string | null,
): ReturnType<typeof render> {
  return render(
    <LocaleProvider locale="en">
      <PanelContextReadingHost
        views={views}
        conversationId={conversationId}
        agentId={null}
        usage={USAGE_STUB}
      >
        <PageHost pageId="conversation" instanceId="conversation" registry={realRegistry()} />
      </PanelContextReadingHost>
    </LocaleProvider>,
  );
}

/** The session requests this document posted, decoded. */
function postedRequests(posted: Record<string, unknown>[]): {
  t: string;
  body: { selector?: string; instanceId?: string; params?: Record<string, unknown> };
}[] {
  return posted
    .filter((message) => message["kind"] === "session.request")
    .map(
      (message) =>
        JSON.parse((message as { payload: string }).payload) as {
          t: string;
          body: { selector?: string; instanceId?: string; params?: Record<string, unknown> };
        },
    );
}

describe("the panel's context-chip chain", () => {
  it("draws the chip for the reading a pushed answer carried, and nothing before one", async () => {
    const posted = installApi();
    const views = createSessionViews(() => "req-1");

    const { container } = mountShell(views, "conv-1");

    // Nothing pushed: no chip. This is also the drawing a panel whose host never
    // reported produces, which is why the absent case cannot look different.
    expect(container.querySelector(".ui-context-chip")).toBeNull();

    await waitFor(() => expect(postedRequests(posted)).toHaveLength(1));

    // The subscription is the context page's own: its instance, its selector,
    // and the conversation the panel is showing.
    const request = postedRequests(posted)[0];

    expect(request?.t).toBe("session.subscribe");
    expect(request?.body.instanceId).toBe(CONTEXT_READING_INSTANCE_ID);
    expect(request?.body.selector).toBe("view.context");
    expect(request?.body.params).toEqual({ conversationId: "conv-1" });

    act(() => {
      views.receive(viewFrame(VIEW, 1));
    });

    await waitFor(() =>
      expect(container.querySelector(".ui-context-chip")?.textContent).toBe("84k/128k(65.6%)"),
    );
  });

  it("opens no subscription before a conversation is known", () => {
    const posted = installApi();
    const views = createSessionViews(() => "req-1");

    const { container } = mountShell(views, null);

    // A subscription naming no conversation is refused by the core as bad
    // params, so none is opened and the band stays bare.
    expect(postedRequests(posted)).toHaveLength(0);
    expect(container.querySelector(".ui-context-chip")).toBeNull();
  });
});
