/** @vitest-environment jsdom */
/**
 * The grouped context page, from the editor panel's real entry, against the
 * shared target fixture.
 *
 * What this file adds to the shell's own context cases
 *   The real boundary (`PanelContextReadingHost`) and the real page registry are
 *   mounted, the engine answers arrive as `session.view` frames on the document's
 *   store, and the document is read with `readContextDrawing` from
 *   `@haruyuki/ui/testing`. The desktop regression reads its document with the
 *   same function and compares against the same figures.
 *
 * The chain every case walks
 *   page -> posted `session.subscribe` request -> engine `session.view` answer ->
 *   the store's identity/epoch guards -> the shared page -> the visible figures.
 */

import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { createPageRegistry, LocaleProvider, type PageRegistry } from "@haruyuki/ui";
import {
  CONTEXT_HORIZONTAL_DRAWING,
  CONTEXT_HORIZONTAL_FIGURES,
  CONTEXT_HORIZONTAL_FIXTURE,
  CONTEXT_HORIZONTAL_OTHER_DRAWING,
  readContextDrawing,
} from "@haruyuki/ui/testing";

import { resetWebviewApi } from "../bridge.js";
import { CONTEXT_READING_INSTANCE_ID, PanelContextReadingHost } from "../context-page-host.js";
import { PageHost } from "../page-host.js";
import { createSessionViews } from "../session-views.js";
import { createPanelUsage, type PanelUsageStore } from "../usage-view.js";

/** The fixture's two implicit targets: one conversation id, two owners. */
const FIRST = CONTEXT_HORIZONTAL_FIXTURE.first;
const SECOND = CONTEXT_HORIZONTAL_FIXTURE.second;
const NAMED = CONTEXT_HORIZONTAL_FIXTURE.named;

/** A usage store with no agent: this file grades the reading, not billing. */
const USAGE_STUB = createPanelUsage({ post: () => undefined, frames: () => () => undefined });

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

/** One `session.view` frame for `view.context`, as the core sends it. */
function viewFrame(options: {
  readonly value: unknown;
  readonly conversationId: string;
  readonly agentId?: string;
  readonly epoch: number;
  readonly revision?: number;
}): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.view",
    body: {
      instanceId: CONTEXT_READING_INSTANCE_ID,
      selector: "view.context",
      params: {
        conversationId: options.conversationId,
        ...(options.agentId === undefined ? {} : { agentId: options.agentId }),
      },
      revision: options.revision ?? 1,
      epoch: options.epoch,
      value: options.value,
    },
  });
}

/** The session requests this document posted, decoded. */
function postedRequests(
  posted: Record<string, unknown>[],
): { t: string; body: { selector?: string; params?: Record<string, unknown> } }[] {
  return posted
    .filter((message) => message["kind"] === "session.request")
    .map(
      (message) =>
        JSON.parse((message as { payload: string }).payload) as {
          t: string;
          body: { selector?: string; params?: Record<string, unknown> };
        },
    );
}

/** The registry the panel builds, holding the shared context page. */
async function realRegistry(): Promise<PageRegistry> {
  const { PANEL_PAGES } = await import("../registry.js");
  const registry = createPageRegistry();

  for (const page of PANEL_PAGES) registry.register(page);

  return registry;
}

/** The seams a case may inject beyond the reading itself. */
interface MountOptions {
  readonly params?: Readonly<Record<string, unknown>>;
}

/** Mount the page host under the real context-reading boundary. */
function mountShell(
  views: ReturnType<typeof createSessionViews>,
  conversationId: string,
  agentId: string,
  registry: PageRegistry,
  options: MountOptions = {},
): ReturnType<typeof render> {
  return render(
    <LocaleProvider locale="en">
      <PanelContextReadingHost
        views={views}
        conversationId={conversationId}
        agentId={agentId}
        usage={USAGE_STUB}
        {...(options.params === undefined ? {} : { params: options.params })}
      >
        <PageHost pageId="context" instanceId="context" registry={registry} />
      </PanelContextReadingHost>
    </LocaleProvider>,
  );
}

/** Deliver one pushed answer to every mounted store. */
function deliver(views: ReturnType<typeof createSessionViews>, payload: string): void {
  act(() => {
    views.receive(payload);
  });
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "acquireVsCodeApi");
  resetWebviewApi();
});

describe("the editor shell's grouped context entry", () => {
  it("asks for the pair it shows and draws the shared grouped body", async () => {
    const posted = installApi();
    const views = createSessionViews(() => "req-1");
    const registry = await realRegistry();
    const panel = mountShell(views, NAMED.conversationId, NAMED.agentId, registry, {
      params: { conversationId: NAMED.conversationId, agentId: NAMED.agentId },
    });

    const subscribed = postedRequests(posted).filter(
      (request) => request.body.selector === "view.context",
    );

    expect(subscribed).toHaveLength(1);
    // The subscription carries both halves of the target: the panel's own agent
    // is the only owner this document can name for the conversation.
    expect(subscribed[0]?.body.params).toEqual({
      conversationId: NAMED.conversationId,
      agentId: NAMED.agentId,
    });

    deliver(
      views,
      viewFrame({
        value: CONTEXT_HORIZONTAL_FIXTURE.reading,
        conversationId: NAMED.conversationId,
        agentId: NAMED.agentId,
        epoch: CONTEXT_HORIZONTAL_FIXTURE.epoch,
      }),
    );

    // The share is `tokens / limit` (30%), never the wire's own 90%.
    expect(readContextDrawing(panel.container)).toEqual(CONTEXT_HORIZONTAL_DRAWING);
    expect(panel.container.textContent).not.toContain("90%");
  });

  it("does not draw one agent's implicit reading under another agent", async () => {
    installApi();
    const firstViews = createSessionViews(() => "req-first");
    const secondViews = createSessionViews(() => "req-second");
    const registry = await realRegistry();
    const firstPanel = mountShell(firstViews, FIRST.conversationId, FIRST.agentId, registry, {
      params: { conversationId: FIRST.conversationId, agentId: FIRST.agentId },
    });
    const secondPanel = mountShell(secondViews, SECOND.conversationId, SECOND.agentId, registry, {
      params: { conversationId: SECOND.conversationId, agentId: SECOND.agentId },
    });

    // Both agents' implicit conversation is the same string. The answer names
    // the first owner, so the second panel must not apply it.
    deliver(
      firstViews,
      viewFrame({
        value: CONTEXT_HORIZONTAL_FIXTURE.reading,
        conversationId: FIRST.conversationId,
        agentId: FIRST.agentId,
        epoch: CONTEXT_HORIZONTAL_FIXTURE.epoch,
      }),
    );
    deliver(
      secondViews,
      viewFrame({
        value: CONTEXT_HORIZONTAL_FIXTURE.reading,
        conversationId: FIRST.conversationId,
        agentId: FIRST.agentId,
        epoch: CONTEXT_HORIZONTAL_FIXTURE.epoch,
      }),
    );

    expect(readContextDrawing(firstPanel.container)).toEqual(CONTEXT_HORIZONTAL_DRAWING);
    expect(secondPanel.container.textContent).not.toContain(CONTEXT_HORIZONTAL_FIGURES[0]?.value);

    // The second agent's own answer is the one its panel may draw, and it is a
    // different reading divided by a different ceiling: the two panels share the
    // conversation id but not the denominator, so neither may borrow the other's
    // figure.
    deliver(
      secondViews,
      viewFrame({
        value: CONTEXT_HORIZONTAL_FIXTURE.otherReading,
        conversationId: SECOND.conversationId,
        agentId: SECOND.agentId,
        epoch: CONTEXT_HORIZONTAL_FIXTURE.epoch,
      }),
    );

    expect(readContextDrawing(secondPanel.container)).toEqual(CONTEXT_HORIZONTAL_OTHER_DRAWING);
    // The first agent's panel still draws its own denominator.
    expect(readContextDrawing(firstPanel.container)).toEqual(CONTEXT_HORIZONTAL_DRAWING);
  });

  it("drops a late answer from a replaced connection and an older revision", async () => {
    installApi();
    const views = createSessionViews(() => "req-1");
    const registry = await realRegistry();
    const panel = mountShell(views, NAMED.conversationId, NAMED.agentId, registry, {
      params: { conversationId: NAMED.conversationId, agentId: NAMED.agentId },
    });

    deliver(
      views,
      viewFrame({
        value: CONTEXT_HORIZONTAL_FIXTURE.reading,
        conversationId: NAMED.conversationId,
        agentId: NAMED.agentId,
        epoch: CONTEXT_HORIZONTAL_FIXTURE.epoch,
      }),
    );
    expect(readContextDrawing(panel.container)).toEqual(CONTEXT_HORIZONTAL_DRAWING);

    // An answer already in flight when the connection was replaced belongs to the
    // old link, whatever revision it claims.
    deliver(
      views,
      viewFrame({
        value: CONTEXT_HORIZONTAL_FIXTURE.otherReading,
        conversationId: NAMED.conversationId,
        agentId: NAMED.agentId,
        epoch: CONTEXT_HORIZONTAL_FIXTURE.staleEpoch,
        revision: 9,
      }),
    );
    expect(readContextDrawing(panel.container)).toEqual(CONTEXT_HORIZONTAL_DRAWING);

    // A reordered frame from the same connection and an answer about another
    // conversation are both stale news for this page.
    deliver(
      views,
      viewFrame({
        value: CONTEXT_HORIZONTAL_FIXTURE.otherReading,
        conversationId: NAMED.conversationId,
        agentId: NAMED.agentId,
        epoch: CONTEXT_HORIZONTAL_FIXTURE.epoch,
        revision: 0,
      }),
    );
    deliver(
      views,
      viewFrame({
        value: CONTEXT_HORIZONTAL_FIXTURE.otherReading,
        conversationId: `${NAMED.conversationId}-other`,
        agentId: NAMED.agentId,
        epoch: CONTEXT_HORIZONTAL_FIXTURE.epoch,
        revision: 5,
      }),
    );
    expect(readContextDrawing(panel.container)).toEqual(CONTEXT_HORIZONTAL_DRAWING);
  });
});
