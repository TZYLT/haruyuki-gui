/**
 * @vitest-environment jsdom
 *
 * The vector-index section as this shell's settings entry draws it.
 *
 * The section is only reachable when the host injects the nine verbs, so these
 * cases drive the registry's real entry through the posted message family: a
 * context carrying a bound pair makes the section mount, and every read the
 * section issues must reach the host under its own action name with the pair and
 * generation the document draws.
 *
 * The last case is the honesty rule: an engine with no vector-index route shows
 * the committed "failed read, not an unconfigured agent" sentence and draws no
 * settings block, rather than zeroes that nobody measured.
 */

import { createElement } from "react";

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  LocaleProvider,
  settingsPage,
  type AgentRow,
  type PageDefinition,
  type PageProps,
} from "@haruyuki/ui";

import { resetWebviewApi } from "../bridge.js";
import { withSettingsHome } from "../settings-page-host.js";

/** The pair the document is told it is bound to. */
const SCOPE = { agentId: "agent-a", conversationId: "conversation-a" } as const;
const GENERATION = 1;

const agent: AgentRow = { id: "agent-a", name: "Memo" };

/** One resolved settings block, in the page's view spelling. */
function configView(weight = 0.5) {
  return {
    enabled: true,
    backend: "builtin",
    model: "mock-embedding-v1",
    endpoint: null,
    weight,
    candidateDepth: 20,
    chunkTarget: 200,
    chunkMax: 256,
    chunkOverlap: 20,
    maxChunksPerMessage: 64,
    threads: 4,
    gpu: "auto",
    quantization: "int8",
    keepSpaces: 2,
  };
}

/** One stored-space row, in the page's view spelling. */
const profile = {
  index: 1,
  spaceId: "space-mock",
  model: "mock-embedding-v1",
  dimensions: 8,
  quantization: "int8",
  chunks: 10,
  bytes: 4096,
  builtAt: "2026-11-29T05:47:39.740Z",
  active: true,
  pinned: false,
  legacy: false,
};

/** One device block, in the page's view spelling. */
const device = {
  backend: "builtin",
  requested: ["cpu"],
  initialized: ["cpu"],
  gpu: false,
  degraded: false,
  degradedReason: null,
  threads: 4,
  warmupMs: 120,
  measuredAt: "2026-11-29T05:47:39.740Z",
};

/** One answered document: what it posted and helpers to answer its requests. */
interface DocumentDouble {
  readonly posted: Record<string, unknown>[];
  mount(): void;
  /** Answer the last pending action of one name, as the host does. */
  answer(action: string, value: unknown): Promise<void>;
  /** Post the context the host would publish for this document. */
  answerContext(): Promise<void>;
}

/** One message the host would post into the document. */
function dispatchMessage(data: Record<string, unknown>): void {
  globalThis.dispatchEvent(new MessageEvent("message", { data }));
}

/** The webview double the wrapper talks to. */
function documentDouble(): DocumentDouble {
  const posted: Record<string, unknown>[] = [];

  (globalThis as { acquireVsCodeApi?: unknown }).acquireVsCodeApi = () => ({
    postMessage: (message: unknown) => posted.push(message as Record<string, unknown>),
    getState: () => undefined,
    setState: () => undefined,
  });
  resetWebviewApi();

  function lastAction(action: string): Record<string, unknown> | undefined {
    return posted.findLast(
      (message) => message["kind"] === "settings.action" && message["action"] === action,
    );
  }

  async function waitForAction(action: string): Promise<Record<string, unknown>> {
    let request: Record<string, unknown> | undefined;

    await waitFor(() => {
      request = lastAction(action);
      expect(request).toBeDefined();
    });

    if (request === undefined) throw new Error(`no ${action} request was posted`);

    return request;
  }

  async function answerAction(action: string, value: unknown): Promise<void> {
    const request = await waitForAction(action);

    act(() => {
      dispatchMessage({
        kind: "settings.action.result",
        requestId: request["requestId"],
        value,
      });
    });
  }

  return {
    posted,
    mount(): void {
      const HostPage = withSettingsHome(settingsPage as PageDefinition);

      render(
        <LocaleProvider locale="en">
          {createElement(HostPage.component, {} as PageProps)}
        </LocaleProvider>,
      );
    },
    answer: answerAction,
    async answerContext(): Promise<void> {
      let request: Record<string, unknown> | undefined;

      await waitFor(() => {
        request = posted.findLast((message) => message["kind"] === "settings.context.read");
        expect(request).toBeDefined();
      });

      act(() => {
        dispatchMessage({
          kind: "settings.context",
          requestId: request?.["requestId"],
          scope: SCOPE,
          generation: GENERATION,
        });
      });
    },
  };
}

/** Mount the wrapper, settle the route and bind the pair the settings belong to. */
async function mountBound(): Promise<DocumentDouble> {
  const document = documentDouble();
  document.mount();

  // The wrapper asks for the engine's agent list to choose between the first-run
  // guide and the ordinary page; one agent selects the ordinary page.
  await document.answer("readAgents", { ok: true, value: [agent] });
  await document.answerContext();

  // The connection generation moved with the context, so the route is checked
  // again against the new boundary before the page is drawn.
  await document.answer("readAgents", { ok: true, value: [agent] });

  // The layout draws one route at a time: the vector-index section mounts when
  // the reader selects it, which is also when its three reads are issued.
  fireEvent.click(await screen.findByRole("button", { name: "Vector index settings" }));

  return document;
}

afterEach(() => {
  cleanup();
  delete (globalThis as { acquireVsCodeApi?: unknown }).acquireVsCodeApi;
  resetWebviewApi();
});

describe("the vector-index section in the settings entry", () => {
  it("mounts with the injected group and reads through the host's action names", async () => {
    const document = await mountBound();

    await document.answer("embeddingReadConfig", {
      ok: true,
      value: { config: configView(), keys: [{ key: "weight", value: 0.5 }] },
    });
    await document.answer("embeddingReadDevice", { ok: true, value: device });
    await document.answer("embeddingListProfiles", { ok: true, value: [profile] });

    const section = await screen.findByTestId("settings-page-embedding");

    const resolved = await screen.findByTestId("embedding-config");

    expect(within(resolved).getByText("mock-embedding-v1")).toBeTruthy();
    expect(within(resolved).getByText("0.5")).toBeTruthy();
    expect(screen.getByTestId("embedding-device")).toBeTruthy();
    expect(screen.getByTestId("embedding-profile")).toBeTruthy();

    // Every request carried the pair and the generation this document draws: the
    // child's fence refuses a request without them.
    for (const name of ["embeddingReadConfig", "embeddingReadDevice", "embeddingListProfiles"]) {
      const request = document.posted.findLast(
        (message) => message["kind"] === "settings.action" && message["action"] === name,
      );

      expect(request?.["params"]).toMatchObject({ scope: SCOPE, generation: GENERATION });
    }

    expect(section).toBeTruthy();
  });

  it("draws the committed unavailable state, not zeroes, when the engine has no route", async () => {
    const document = await mountBound();

    await document.answer("embeddingReadConfig", {
      ok: false,
      error: {
        code: "runtime-unavailable",
        message: "the engine returned no vector-index settings for this scope",
      },
    });
    await document.answer("embeddingReadDevice", { ok: true, value: null });
    await document.answer("embeddingListProfiles", { ok: true, value: [] });

    const unavailable = await screen.findByTestId("embedding-unavailable");

    expect(unavailable.textContent).toContain(
      "This engine has no vector index route for this agent",
    );
    // Nothing was invented from a failed read: no settings block is drawn.
    expect(screen.queryByTestId("embedding-config")).toBeNull();
  });

  it("stores one value and draws the read-back the child reported", async () => {
    const document = await mountBound();

    await document.answer("embeddingReadConfig", {
      ok: true,
      value: { config: configView(), keys: [{ key: "weight", value: 0.5 }] },
    });
    await document.answer("embeddingReadDevice", { ok: true, value: device });
    await document.answer("embeddingListProfiles", { ok: true, value: [] });

    const value = await screen.findByLabelText("Value");

    fireEvent.change(value, { target: { value: "0.25" } });
    fireEvent.click(screen.getByRole("button", { name: "Store the value" }));

    let write: Record<string, unknown> | undefined;

    await waitFor(() => {
      write = document.posted.findLast(
        (message) =>
          message["kind"] === "settings.action" && message["action"] === "embeddingWriteConfig",
      );
      expect(write).toBeDefined();
    });

    expect(write?.["params"]).toMatchObject({
      scope: SCOPE,
      generation: GENERATION,
      key: "weight",
      value: 0.25,
    });

    // The answer is the child's read-back, and the section draws that value
    // rather than the number that was typed.
    await document.answer("embeddingWriteConfig", {
      ok: true,
      value: {
        config: configView(0.25),
        keys: [{ key: "weight", value: 0.25 }],
        requiresRebuild: true,
      },
    });

    const notice = await screen.findByTestId("embedding-notice");

    expect(notice.getAttribute("data-kind")).toBe("applied");
    expect(notice.textContent).toContain("The engine was read again");
    expect(screen.getByTestId("embedding-rebuild-required")).toBeTruthy();
  });
});
