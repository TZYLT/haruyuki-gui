/**
 * The shared dream channel: one name, six operations, one answer each.
 *
 * The route's own test drives the handler over fakes and the renderer's test
 * drives the transport over a fake invoke; this file pins the half both sides
 * see. Three drifts are possible and each is checked here: the catalogue's name
 * against the registrar's literal, the payload spelling the renderer sends against
 * the main process's decoder, and the failure codes the renderer branches on
 * against the ones the shared declaration answers. No Electron is involved: every
 * module below is pure.
 */

import { describe, expect, it } from "vitest";

import {
  CHANNEL_ALLOWLIST,
  DREAM_RUN_CHANNEL,
  DREAM_RUN_FAILURE_CODES,
  DREAM_RUN_OPERATIONS,
  guardChannel,
  validateChannelName,
  type DreamRunPayload,
} from "../bridge.js";
import {
  DREAM_IPC_CHANNEL,
  DREAM_IPC_OPERATIONS,
  readDreamIpcRequest,
} from "../../main/runtime/dream-ipc.js";
import { DREAM_TRANSPORT_FAILURE_CODES } from "../../renderer/dream-page-state.js";

/** The pane claim every payload in this file presents. */
const CLAIM = {
  token: "claim-1",
  agentId: "agent-a",
  conversationId: "conv-1",
} as const;

describe("the dream channel", () => {
  it("is the same literal the registrar answers on", () => {
    expect(DREAM_RUN_CHANNEL).toBe(DREAM_IPC_CHANNEL);
  });

  it("passes the name grammar and the preload allowlist", () => {
    expect(validateChannelName(DREAM_RUN_CHANNEL).ok).toBe(true);
    expect(guardChannel(DREAM_RUN_CHANNEL).ok).toBe(true);
    expect(CHANNEL_ALLOWLIST).toContain(DREAM_RUN_CHANNEL);
  });

  it("answers with the same failure codes the renderer branches on", () => {
    expect([...DREAM_RUN_FAILURE_CODES]).toEqual([...DREAM_TRANSPORT_FAILURE_CODES]);
  });

  it("declares every operation the registrar answers", () => {
    expect([...DREAM_RUN_OPERATIONS]).toEqual([...DREAM_IPC_OPERATIONS]);
  });

  it("is the spelling the main process decodes", () => {
    const status: DreamRunPayload = { operation: "readStatus", claim: { ...CLAIM } };
    const settings: DreamRunPayload = { operation: "readSettings", claim: { ...CLAIM } };
    const notes: DreamRunPayload = { operation: "readNotes", claim: { ...CLAIM } };
    const write: DreamRunPayload = {
      operation: "writeSettings",
      patch: { enabled: true, maxPerRun: 100, tiers: { tidy: true } },
      claim: { ...CLAIM },
    };
    const append: DreamRunPayload = {
      operation: "addNote",
      text: "remember",
      queuedNotes: 0,
      claim: { ...CLAIM },
    };
    const remove: DreamRunPayload = {
      operation: "removeNote",
      noteId: "note-1",
      claim: { ...CLAIM },
    };

    for (const payload of [status, settings, notes, write, append, remove]) {
      expect(readDreamIpcRequest(payload)).toEqual(payload);
    }
  });

  it("refuses a payload that names no claim or an unknown operation", () => {
    expect(readDreamIpcRequest({ operation: "readStatus" })).toBeNull();
    expect(readDreamIpcRequest({ operation: "runNow", claim: CLAIM })).toBeNull();
    expect(readDreamIpcRequest({ operation: "writeSettings", patch: {}, claim: CLAIM })).toBeNull();
  });
});
