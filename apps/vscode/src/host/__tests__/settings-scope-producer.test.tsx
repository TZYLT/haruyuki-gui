/**
 * @vitest-environment jsdom
 *
 * Where the settings page's scope comes from, end to end: a conversation pane's
 * verified pair and the live engine home reach the document, and a compaction
 * read carries exactly that scope back to the host.
 *
 * Why both halves are here
 *   The defect this file guards is between them. The host can publish a scope the
 *   document never draws, and the document can stamp a request with a scope the
 *   host published but dropped a moment later; either way the compaction section
 *   says "open a conversation" while a conversation is open. One file walks the
 *   chain -- host link answer, then the real registered page, then the posted
 *   action -- so a fix on one side cannot pass while the other still loses it.
 */

import { createElement } from "react";

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { LocaleProvider, settingsPage, type PageDefinition, type PageProps } from "@haruyuki/ui";
import { SETTINGS_HORIZONTAL_FIXTURE } from "@haruyuki/ui/testing";

import { resetWebviewApi } from "../../webview/bridge.js";
import { createSettingsLink, type SettingsPanelDeps } from "../settings-panel.js";
import { withSettingsHome } from "../../webview/settings-page-host.js";

/** The pane the settings page was opened from. */
const PANE = { agentId: "agent-ada", conversationId: "conversation-1" };
/** The live engine home and generation the pane was confirmed in. */
const HOME = "C:/engine/home";
const GENERATION = 4;

/** The fixed sentence the layout draws when a route has no subject. */
const NO_SCOPE = "Open a conversation to view these settings.";

/** One recorded command answer, so a case can wait on the chain. */
function settledValue(): unknown {
  return {
    ok: true,
    value: {
      mode: "sliding_window",
      modeSupported: true,
      percent: 30,
      prompt: "summarise the tail",
      clipChars: 4000,
    },
  };
}

/** One host link over a document double, with the settings family answered. */
function hostHarness(): {
  readonly deps: SettingsPanelDeps;
  readonly posted: Record<string, unknown>[];
  readonly requested: string[];
  readonly committed: unknown[];
  readonly link: ReturnType<typeof createSettingsLink>;
} {
  const posted: Record<string, unknown>[] = [];
  const requested: string[] = [];
  const committed: unknown[] = [];

  const concrete = {
    webview: {
      postMessage(message: unknown): void {
        posted.push(message as Record<string, unknown>);
      },
    },
  } as never;

  const deps: SettingsPanelDeps = {
    actions: {
      inspectHomes: async () => {
        throw new Error("no home discovery in this case");
      },
      selectHome: async () => ({ kind: "adopted", home: HOME }),
    },
    settings: {
      request: (payload) => {
        requested.push(payload);
        return true;
      },
      onReply: () => () => undefined,
      ready: async () => true,
      context: () => ({ scope: PANE, generation: GENERATION }),
      compactionScope: () => ({ home: HOME, generation: GENERATION }),
      openComposer: () => undefined,
    },
    compaction: {
      readCompactionSettings: async (request) => {
        committed.push(request);
        return settledValue() as never;
      },
      writeCompactionSettings: async (request) => {
        committed.push(request);
        return settledValue() as never;
      },
    },
    log: {
      write: () => undefined,
      event: () => undefined,
      failure: () => undefined,
      show: () => undefined,
      droppedLines: 0,
    },
  };

  return { deps, posted, requested, committed, link: createSettingsLink(deps, concrete) };
}

/** Wait for one posted message matching a predicate. */
async function untilPosted(
  posted: readonly Record<string, unknown>[],
  match: (message: Record<string, unknown>) => boolean,
): Promise<Record<string, unknown>> {
  let found: Record<string, unknown> | undefined;

  await waitFor(() => {
    found = posted.find(match);
    expect(found).toBeDefined();
  });

  return found as Record<string, unknown>;
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(globalThis, "acquireVsCodeApi");
  resetWebviewApi();
});

describe("the host's settings scope answer", () => {
  it("carries the pane's pair and the live engine home", async () => {
    const harness = hostHarness();

    harness.link.receive({ kind: "settings.context.read", requestId: "ctx-1" });

    const answer = await untilPosted(harness.posted, (message) => message["requestId"] === "ctx-1");

    expect(answer).toEqual({
      kind: "settings.context",
      requestId: "ctx-1",
      scope: PANE,
      generation: GENERATION,
      compactionScope: { home: HOME, generation: GENERATION },
    });

    harness.link.dispose();
  });

  it("keeps the engine home on the context it publishes before an action", async () => {
    const harness = hostHarness();

    harness.link.receive({
      kind: "settings.action",
      requestId: "action-1",
      action: "readAgents",
      params: null,
    });

    const published = await untilPosted(
      harness.posted,
      (message) => message["requestId"] === "action-1-context",
    );

    // The document replaces its whole context with each answer, so an action's
    // pre-read that left the home out would retract the compaction route.
    expect(published).toMatchObject({
      kind: "settings.context",
      scope: PANE,
      generation: GENERATION,
      compactionScope: { home: HOME, generation: GENERATION },
    });

    harness.link.dispose();
  });

  it("runs a compaction read with the scope the document was given", async () => {
    const harness = hostHarness();

    harness.link.receive({
      kind: "settings.action",
      requestId: "read-1",
      action: "readCompactionSettings",
      params: { agentId: PANE.agentId, scope: { home: HOME, generation: GENERATION } },
    });

    await waitFor(() => expect(harness.committed).toHaveLength(1));

    expect(harness.committed[0]).toEqual({
      agentId: PANE.agentId,
      scope: { home: HOME, generation: GENERATION },
    });

    const answer = await untilPosted(
      harness.posted,
      (message) => message["requestId"] === "read-1",
    );

    expect(answer["kind"]).toBe("settings.action.result");

    harness.link.dispose();
  });

  it("answers no scope when the host has no connected engine", async () => {
    const harness = hostHarness();
    const deps: SettingsPanelDeps = {
      ...harness.deps,
      settings: {
        ...(harness.deps.settings as NonNullable<SettingsPanelDeps["settings"]>),
        context: () => ({ scope: null, generation: 0 }),
        compactionScope: () => null,
      },
    };
    const concrete = {
      webview: {
        postMessage(message: unknown): void {
          harness.posted.push(message as Record<string, unknown>);
        },
      },
    } as never;
    const link = createSettingsLink(deps, concrete);

    link.receive({ kind: "settings.context.read", requestId: "ctx-none" });

    const answer = await untilPosted(
      harness.posted,
      (message) => message["requestId"] === "ctx-none",
    );

    expect(answer).toEqual({
      kind: "settings.context",
      requestId: "ctx-none",
      scope: null,
      generation: 0,
    });

    link.dispose();
  });
});

/** What the mounted document posted. */
interface DocumentDouble {
  readonly posted: Record<string, unknown>[];
}

/** Dispatch one host message into the document's listeners. */
function postToDocument(data: Record<string, unknown>): void {
  act(() => {
    globalThis.dispatchEvent(new MessageEvent("message", { data }));
  });
}

/** Mount the real registered settings page over a webview double. */
async function mountDocument(context: Record<string, unknown>): Promise<DocumentDouble> {
  const posted: Record<string, unknown>[] = [];

  Reflect.set(globalThis, "acquireVsCodeApi", () => ({
    postMessage: (message: unknown) => posted.push(message as Record<string, unknown>),
    getState: () => undefined,
    setState: () => undefined,
  }));
  resetWebviewApi();

  const HostPage = withSettingsHome(settingsPage as PageDefinition);

  render(
    <LocaleProvider locale="en">
      {createElement(HostPage.component, {} as PageProps)}
    </LocaleProvider>,
  );

  const contextRequest = await untilPosted(
    posted,
    (message) => message["kind"] === "settings.context.read",
  );

  // The host's scope answer first, so the page draws with the subject a real
  // host would state; then the agent list that chooses the ordinary page.
  postToDocument({ kind: "settings.context", ...context, requestId: contextRequest["requestId"] });

  // The scope answer moves the generation, so the wrapper asks for the agent
  // list again; answer every read it makes until the page has left its loading
  // state, which is what a real host does without counting the reads.
  const answered = new Set<unknown>();

  await waitFor(
    () => {
      for (const message of posted) {
        if (message["kind"] !== "settings.action" || message["action"] !== "readAgents") continue;
        if (answered.has(message["requestId"])) continue;

        answered.add(message["requestId"]);

        postToDocument({
          kind: "settings.action.result",
          requestId: message["requestId"],
          value: { ok: true, value: SETTINGS_HORIZONTAL_FIXTURE.agents },
        });
      }

      expect(screen.queryByText("Loading")).toBeNull();
    },
    { timeout: 3000 },
  );

  return { posted };
}

describe("the document's compaction entry", () => {
  it("reads compaction settings with the pair and home it was given", async () => {
    const user = userEvent.setup();
    const document = await mountDocument({
      scope: PANE,
      generation: GENERATION,
      compactionScope: { home: HOME, generation: GENERATION },
    });

    await user.click(await screen.findByRole("button", { name: "Compaction" }));

    const read = await untilPosted(
      document.posted,
      (message) =>
        message["kind"] === "settings.action" && message["action"] === "readCompactionSettings",
    );

    expect(read["params"]).toEqual({
      agentId: PANE.agentId,
      scope: { home: HOME, generation: GENERATION },
    });
  });

  it("says a conversation is needed when the host states no scope", async () => {
    const user = userEvent.setup();
    await mountDocument({ scope: null, generation: 0 });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Compaction" })).toBeTruthy();
    });

    await user.click(screen.getByRole("button", { name: "Compaction" }));

    expect(await screen.findByText(NO_SCOPE)).toBeTruthy();
  });
});
