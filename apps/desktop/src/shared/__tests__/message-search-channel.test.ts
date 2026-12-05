/**
 * The shared message-search channel: one name, one payload, one answer.
 *
 * The route's own test drives the handler over fakes; this file pins the half
 * the page and the preload see. Three drifts are possible and each is checked
 * here: the catalogue's name against the registrar's literal, the payload
 * spelling the renderer sends against the main process's decoder, and the
 * failure codes the renderer branches on against the ones the route answers.
 * No Electron is involved: the registrar module is pure.
 */

import { describe, expect, it } from "vitest";

import {
  guardChannel,
  validateChannelName,
  CHANNEL_ALLOWLIST,
  MESSAGE_SEARCH_CHANNEL,
  MESSAGE_SEARCH_FAILURE_CODES,
  type MessageSearchReply,
  type MessageSearchRequest,
} from "../bridge.js";
import {
  MESSAGE_SEARCH_FAILURE_CODES as ROUTE_FAILURE_CODES,
  MESSAGE_SEARCH_IPC_CHANNEL,
  readMessageSearchIpcRequest,
  type MessageSearchIpcReply,
} from "../../main/runtime/message-search-ipc.js";

/** The pane claim every payload in this file presents. */
const CLAIM = {
  token: "claim-1",
  agentId: "agent-a",
  conversationId: "conv-1",
} as const;

/** Renders one main-process reply as the shared view; the assignment is the check. */
const asSharedReply = (reply: MessageSearchIpcReply): MessageSearchReply => reply;

describe("the message-search channel", () => {
  it("is the same literal the registrar answers on", () => {
    expect(MESSAGE_SEARCH_CHANNEL).toBe(MESSAGE_SEARCH_IPC_CHANNEL);
  });

  it("passes the name grammar and the preload allowlist", () => {
    expect(validateChannelName(MESSAGE_SEARCH_CHANNEL).ok).toBe(true);
    expect(guardChannel(MESSAGE_SEARCH_CHANNEL).ok).toBe(true);
    expect(CHANNEL_ALLOWLIST).toContain(MESSAGE_SEARCH_CHANNEL);
  });

  it("answers with the same failure codes the renderer branches on", () => {
    expect([...MESSAGE_SEARCH_FAILURE_CODES]).toEqual([...ROUTE_FAILURE_CODES]);
  });
});

describe("the shared payload", () => {
  it("is the spelling the main process decodes", () => {
    const request: MessageSearchRequest = {
      query: "needle",
      search_mode: "fts",
      limit: 25,
      start_date: "2026-01-01T00:00:00.000Z",
      end_date: "2026-02-01T00:00:00.000Z",
      all_agents: false,
      claim: { ...CLAIM },
    };

    expect(readMessageSearchIpcRequest(request)).toEqual({
      query: "needle",
      searchMode: "fts",
      limit: 25,
      startDate: "2026-01-01T00:00:00.000Z",
      endDate: "2026-02-01T00:00:00.000Z",
      allAgents: false,
      claim: CLAIM,
    });
  });

  it("leaves the widening absent unless the caller stated it", () => {
    const request: MessageSearchRequest = { query: "needle", claim: { ...CLAIM } };

    const decoded = readMessageSearchIpcRequest(request);

    expect(decoded).not.toBeNull();
    expect(decoded?.allAgents).toBe(false);
    expect(request).not.toHaveProperty("all_agents");
  });

  it("carries a reading the shared reply shape accepts", () => {
    const reply = asSharedReply({
      ok: true,
      reading: { hits: [], empty: true, hidden: 0, unattributed: 0 },
    });

    expect(reply).toEqual({
      ok: true,
      reading: { hits: [], empty: true, hidden: 0, unattributed: 0 },
    });
  });

  it("carries a classified failure with the engine's sentence", () => {
    const reply = asSharedReply({
      ok: false,
      code: "refused",
      detail: "the engine refused the search",
      engineText: "no such conversation",
    });

    expect(reply).toEqual({
      ok: false,
      code: "refused",
      detail: "the engine refused the search",
      engineText: "no such conversation",
    });
  });
});
