/**
 * The session settings actions.
 *
 * Pinned here: **binding** (the pair is in `runtime`, never the body),
 * **confirmation** (only a frame naming that pair, received after the reread was
 * asked for, is an answer - see the reread-window cases below), **no echo** (a
 * restored change is drawn as the engine's value, never the requested one),
 * **catalogue** (a toolset is written only when a live reading listed it), and
 * **bounds** (each request carries its family's ceiling and the subscription is
 * released after every action).
 */

import { describe, expect, it } from "vitest";

import type { MergerChange } from "../../merge/types.js";
import { SESSION_SETTINGS_SETTLE_MS } from "./conversation-settings.js";
import type {
  SessionCwdWriteRequest,
  SessionModeWriteRequest,
  SessionToolsetWriteRequest,
} from "./conversation-settings.js";
import {
  CATALOGUE,
  READ,
  RUNTIME,
  SCOPE,
  answered,
  flush,
  harness,
  refused,
  statusChange,
} from "./conversation-settings-test-support.js";
import type { RecordingChanges, RecordingSender } from "./conversation-settings-test-support.js";
import { defaultTimeoutMs, maxTimeoutMs } from "./timeouts";

/* ------------------------------------------------------------------------- */
/* Reading                                                                   */
/* ------------------------------------------------------------------------- */

describe("readSession", () => {
  it("asks for a replay of exactly this pair and projects the matched status", async () => {
    const { actions, sender, stream } = harness();
    const run = actions.readSession(READ);

    await flush();

    expect(sender.requests).toHaveLength(1);
    expect(sender.sent(0)).toMatchObject({
      capability: "conversation.sync",
      body: { force_device_status: true },
      runtime: RUNTIME,
      timeoutMs: defaultTimeoutMs("conversation.sync"),
    });

    stream.emit(statusChange());
    sender.answerNext(answered({}));

    const result = await run;

    expect(result).toEqual({
      ok: true,
      value: {
        scope: SCOPE,
        generation: 1,
        permissionMode: "standard",
        permissionModeLock: "unreported",
        rules: {
          state: "listed",
          rules: [{ rule: "Bash(ls:*)", type: "allow", scope: "project" }],
        },
        cwd: "C:\\work",
        cwdRevision: 1,
        toolsets: {
          state: "listed",
          choices: [
            { id: "auto", label: "Auto" },
            { id: "letta", label: "Letta" },
            { id: "none", label: "None" },
            { id: "default", label: "Default" },
            { id: "codex", label: "Codex" },
          ],
        },
        toolsetPreference: "auto",
      },
    });
    expect(stream.subscribers()).toBe(0);
  });

  it("ignores a status frame that names another conversation", async () => {
    const { actions, sender, stream } = harness();
    const run = actions.readSession(READ);

    await flush();
    stream.emit(statusChange({}, "conversation-b"));
    stream.emit(statusChange());
    sender.answerNext(answered({}));

    const result = await run;

    expect(result.ok).toBe(true);
  });

  it("treats a device change it cannot read as no receipt at all", async () => {
    const { actions, sender, stream, clock } = harness();
    const run = actions.readSession(READ);

    await flush();

    // A frame for the right pair whose payload is not an object: the decode
    // refuses it, and a refusal is not a reading.
    const unreadable: MergerChange = {
      kind: "state.device",
      authorAgentId: SCOPE.agentId,
      runtimeAgentId: SCOPE.agentId,
      subagentId: null,
      conversationId: SCOPE.conversationId,
      at: 1,
      value: { runtime: RUNTIME },
    };

    stream.emit(unreadable);
    sender.answerNext(answered({}));

    await flush();
    clock.fireAll();

    const result = await run;

    expect(result).toEqual({
      ok: false,
      failure: { phase: "read", code: "no-status", detail: null },
    });
  });

  it("classifies an engine refusal and never invents a reading", async () => {
    const { actions, sender } = harness();
    const run = actions.readSession(READ);

    await flush();
    sender.answerNext(refused("UNKNOWN_COMMAND", "unsupported command"));

    const result = await run;

    expect(result).toEqual({
      ok: false,
      failure: { phase: "read", code: "engine-unsupported", detail: "unsupported command" },
    });
  });

  it("refuses a request with no usable pair before sending anything", async () => {
    const { actions, sender } = harness();

    const result = await actions.readSession({
      scope: { agentId: "", conversationId: "conversation-a" },
      generation: 1,
    });

    expect(result).toEqual({
      ok: false,
      failure: { phase: "read", code: "invalid-scope", detail: null },
    });
    expect(sender.requests).toHaveLength(0);
  });

  it("stamps the reading with the caller's generation, not with a remembered one", async () => {
    const { actions, sender, stream } = harness();
    const run = actions.readSession({ scope: SCOPE, generation: 7 });

    await flush();
    stream.emit(statusChange());
    sender.answerNext(answered({}));

    const result = await run;

    expect(result.ok && result.value.generation).toBe(7);
  });
});

/* ------------------------------------------------------------------------- */
/* Writing the directory                                                     */
/* ------------------------------------------------------------------------- */

describe("writeCwd", () => {
  it("sends only the directory, bound by the runtime, then confirms from a status", async () => {
    const { actions, sender, stream, clock } = harness();
    const request: SessionCwdWriteRequest = { scope: SCOPE, generation: 1, cwd: "C:\\work\\next" };
    const run = actions.writeCwd(request);

    await flush();

    expect(sender.sent(0)).toMatchObject({
      capability: "device.setState",
      body: { payload: { cwd: "C:\\work\\next" } },
      runtime: RUNTIME,
      timeoutMs: defaultTimeoutMs("device.setState"),
    });
    expect(sender.sent(0).body).not.toHaveProperty("payload.mode");
    expect(sender.sent(0).body).not.toHaveProperty("payload.agent_id");

    sender.answerNext(answered({}));
    await flush();

    expect(sender.sent(1)).toMatchObject({
      capability: "conversation.sync",
      body: { force_device_status: true },
      runtime: RUNTIME,
    });

    stream.emit(statusChange({ current_working_directory: "C:\\work\\next", cwd_revision: 2 }));
    sender.answerNext(answered({}));

    const result = await run;

    expect(result.ok && result.value.cwd).toBe("C:\\work\\next");
    expect(result.ok && result.value.cwdRevision).toBe(2);
    expect(clock.queued()).toBe(0);
  });

  it("draws the engine's restored directory instead of the one that was asked for", async () => {
    const { actions, sender, stream } = harness();
    const run = actions.writeCwd({ scope: SCOPE, generation: 1, cwd: "C:\\missing" });

    await flush();
    sender.answerNext(answered({}));
    await flush();

    // The measured silent rejection: no reply, no error, a restored status.
    stream.emit(statusChange({ current_working_directory: "C:\\work", cwd_revision: 4 }));
    sender.answerNext(answered({}));

    const result = await run;

    expect(result.ok && result.value.cwd).toBe("C:\\work");
    expect(result.ok && result.value.cwdRevision).toBe(4);
  });

  it("says the write was accepted and unconfirmed when no status matched", async () => {
    const { actions, sender, clock } = harness();
    const run = actions.writeCwd({ scope: SCOPE, generation: 1, cwd: "C:\\other" });

    await flush();
    sender.answerNext(answered({}));
    await flush();
    sender.answerNext(answered({}));

    await flush();
    clock.fireAll();

    const result = await run;

    expect(result).toEqual({
      ok: false,
      failure: { phase: "effect", code: "no-status", detail: null },
    });
    expect(result.ok).toBe(false);
  });

  it("reports a save failure when the setter itself was not accepted", async () => {
    const { actions, sender } = harness();
    const run = actions.writeCwd({ scope: SCOPE, generation: 1, cwd: "C:\\other" });

    await flush();
    sender.answerNext(refused("NOT_CONNECTED"));

    const result = await run;

    expect(result).toMatchObject({
      ok: false,
      failure: { phase: "save", code: "engine-unreachable" },
    });
    expect(sender.requests).toHaveLength(1);
  });

  it("refuses a blank or oversized directory without sending it", async () => {
    const { actions, sender } = harness();

    const blank = await actions.writeCwd({ scope: SCOPE, generation: 1, cwd: "   " });
    const long = await actions.writeCwd({ scope: SCOPE, generation: 1, cwd: "c".repeat(5_000) });

    expect(blank).toEqual({
      ok: false,
      failure: { phase: "save", code: "invalid-cwd", detail: null },
    });
    expect(long).toEqual({
      ok: false,
      failure: { phase: "save", code: "invalid-cwd", detail: null },
    });
    expect(sender.requests).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------------- */
/* Writing the toolset                                                       */
/* ------------------------------------------------------------------------- */

describe("writeToolset", () => {
  /** The uniform shape of these writes: a read, then the write, then a sync. */
  function write(preference: string): SessionToolsetWriteRequest {
    return { scope: SCOPE, generation: 1, preference };
  }

  it("writes a listed, contract-known preference and confirms it", async () => {
    const { actions, sender, stream } = harness();
    const run = actions.writeToolset(write("codex"));

    await flush();

    // The catalogue is read first, so "listed" is a live fact.
    expect(sender.sent(0).capability).toBe("conversation.sync");
    stream.emit(statusChange());
    sender.answerNext(answered({}));
    await flush();

    expect(sender.sent(1)).toMatchObject({
      capability: "toolset.update",
      body: { toolset_preference: "codex" },
      runtime: RUNTIME,
      timeoutMs: defaultTimeoutMs("toolset.update"),
    });

    sender.answerNext(answered({ current_toolset: "none", current_toolset_preference: "codex" }));
    await flush();
    sender.answerNext(answered({}));
    await flush();

    stream.emit(statusChange({ current_toolset_preference: "codex" }));

    const result = await run;

    expect(result.ok && result.value.toolsetPreference).toBe("codex");
  });

  it("refuses an id this build's contract does not know, without asking the engine", async () => {
    const { actions, sender } = harness();

    const result = await actions.writeToolset(write("bogus-toolset"));

    expect(result).toEqual({
      ok: false,
      failure: { phase: "save", code: "invalid-preference", detail: null },
    });
    expect(sender.requests).toHaveLength(0);
  });

  it("refuses when the engine reported no catalogue, because nothing can be proved listed", async () => {
    const { actions, sender, stream } = harness();
    const run = actions.writeToolset(write("codex"));

    await flush();
    stream.emit(statusChange({ available_toolsets: undefined }));
    sender.answerNext(answered({}));

    const result = await run;

    expect(result).toEqual({
      ok: false,
      failure: { phase: "read", code: "toolset-catalogue-absent", detail: null },
    });
    expect(sender.requests.map((request) => request.capability)).toEqual(["conversation.sync"]);
  });

  it("refuses an id the engine did not list", async () => {
    const { actions, sender, stream } = harness();
    const run = actions.writeToolset(write("letta"));

    await flush();
    stream.emit(statusChange({ available_toolsets: [{ id: "auto" }, { id: "none" }] }));
    sender.answerNext(answered({}));

    const result = await run;

    expect(result).toEqual({
      ok: false,
      failure: { phase: "save", code: "toolset-not-offered", detail: null },
    });
    expect(sender.requests.map((request) => request.capability)).toEqual(["conversation.sync"]);
  });

  it("draws the preference the replayed status names, not the one that was asked for", async () => {
    const { actions, sender, stream } = harness();
    const run = actions.writeToolset(write("codex"));

    await flush();
    stream.emit(statusChange());
    sender.answerNext(answered({}));
    await flush();
    sender.answerNext(answered({ current_toolset_preference: "codex" }));
    await flush();
    sender.answerNext(answered({}));
    await flush();

    // The engine answered, and the replayed status still names the old value:
    // the reading is the answer, and it says the switch did not take.
    stream.emit(statusChange({ current_toolset_preference: "auto" }));

    const result = await run;

    expect(result.ok && result.value.toolsetPreference).toBe("auto");
  });

  it("says the toolset write was accepted and unconfirmed when no status matched", async () => {
    const { actions, sender, stream, clock } = harness();
    const run = actions.writeToolset(write("codex"));

    await flush();
    stream.emit(statusChange());
    sender.answerNext(answered({}));
    await flush();
    sender.answerNext(answered({ current_toolset_preference: "codex" }));
    await flush();
    sender.answerNext(answered({}));
    await flush();
    clock.fireAll();

    const result = await run;

    expect(result).toEqual({
      ok: false,
      failure: { phase: "effect", code: "no-status", detail: null },
    });
  });
});

/* ------------------------------------------------------------------------- */
/* Writing the permission tier                                               */
/* ------------------------------------------------------------------------- */

describe("writePermissionMode", () => {
  /** One tier write against {@link SCOPE}. */
  function write(mode: string): SessionModeWriteRequest {
    return { scope: SCOPE, generation: 1, mode };
  }

  /** Answer the pre-read: an authoritative status carrying `lock`, then the reply. */
  async function answerPreRead(
    sender: RecordingSender,
    stream: RecordingChanges,
    lock: unknown,
  ): Promise<void> {
    stream.emit(statusChange({ permission_mode_locked: lock }));
    sender.answerNext(answered({}));
    await flush();
  }

  it("writes an unlocked tier and answers only from the matching read-back", async () => {
    const { actions, sender, stream } = harness();
    const run = actions.writePermissionMode(write("acceptEdits"));

    await flush();
    expect(sender.sent(0)).toMatchObject({
      capability: "conversation.sync",
      body: { force_device_status: true },
      runtime: RUNTIME,
    });

    await answerPreRead(sender, stream, false);

    expect(sender.sent(1)).toMatchObject({
      capability: "device.setState",
      body: { payload: { mode: "acceptEdits" } },
      runtime: RUNTIME,
      timeoutMs: defaultTimeoutMs("device.setState"),
    });
    expect(sender.sent(1).body).not.toHaveProperty("payload.cwd");
    expect(sender.sent(1).body).not.toHaveProperty("payload.agent_id");

    sender.answerNext(answered({}));
    await flush();

    expect(sender.sent(2)).toMatchObject({ capability: "conversation.sync", runtime: RUNTIME });

    // Only the engine's own later status names the new tier.
    stream.emit(
      statusChange({ permission_mode_locked: false, current_permission_mode: "acceptEdits" }),
    );
    sender.answerNext(answered({}));

    const result = await run;

    expect(result.ok && result.value.permissionMode).toBe("acceptEdits");
    expect(result.ok && result.value.permissionModeLock).toBe("unlocked");
    expect(result.ok && result.value.generation).toBe(1);
  });

  it("refuses to write while the engine reports the tier pinned, and sends no write", async () => {
    const { actions, sender, stream } = harness();
    const run = actions.writePermissionMode(write("unrestricted"));

    await flush();
    await answerPreRead(sender, stream, true);

    const result = await run;

    expect(result).toEqual({
      ok: false,
      failure: { phase: "save", code: "mode-locked", detail: null },
    });
    expect(sender.requests.map((request) => request.capability)).toEqual(["conversation.sync"]);
  });

  it("stays read only when the engine reports no lock at all", async () => {
    const { actions, sender, stream } = harness();
    const run = actions.writePermissionMode(write("strict"));

    await flush();
    stream.emit(statusChange());
    sender.answerNext(answered({}));

    const result = await run;

    expect(result).toEqual({
      ok: false,
      failure: { phase: "save", code: "mode-lock-unreported", detail: null },
    });
    expect(sender.requests.map((request) => request.capability)).toEqual(["conversation.sync"]);
  });

  it("stays read only when the lock field cannot be read", async () => {
    const { actions, sender, stream } = harness();
    const run = actions.writePermissionMode(write("strict"));

    await flush();
    await answerPreRead(sender, stream, "false");

    const result = await run;

    expect(result).toEqual({
      ok: false,
      failure: { phase: "save", code: "mode-lock-unreadable", detail: null },
    });
    expect(sender.requests.map((request) => request.capability)).toEqual(["conversation.sync"]);
  });

  it("refuses a tier the engine does not accept before sending anything", async () => {
    const { actions, sender } = harness();

    const result = await actions.writePermissionMode(write("bogus-mode"));

    expect(result).toEqual({
      ok: false,
      failure: { phase: "save", code: "invalid-mode", detail: null },
    });
    expect(sender.requests).toHaveLength(0);
  });

  it("does not claim success when the read-back keeps the previous tier", async () => {
    const { actions, sender, stream } = harness();
    const run = actions.writePermissionMode(write("unrestricted"));

    await flush();
    await answerPreRead(sender, stream, false);
    sender.answerNext(answered({}));
    await flush();
    sender.answerNext(answered({}));
    await flush();

    // The engine's own post-write state still names `standard`: the refusal path
    // pushes an authoritative status, and this is it.
    stream.emit(
      statusChange({ permission_mode_locked: false, current_permission_mode: "standard" }),
    );

    const result = await run;

    expect(result).toEqual({
      ok: false,
      failure: { phase: "save", code: "mode-refused", detail: null },
    });
  });

  it("treats a read-back that reports the tier pinned as a refusal, not a success", async () => {
    const { actions, sender, stream } = harness();
    const run = actions.writePermissionMode(write("unrestricted"));

    await flush();
    await answerPreRead(sender, stream, false);
    sender.answerNext(answered({}));
    await flush();
    sender.answerNext(answered({}));
    await flush();

    // The tier arrived and the lock arrived with it: a run took the session
    // between the pre-read and the write, so this is not the reader's choice.
    stream.emit(
      statusChange({ permission_mode_locked: true, current_permission_mode: "unrestricted" }),
    );

    const result = await run;

    expect(result).toEqual({
      ok: false,
      failure: { phase: "save", code: "mode-locked", detail: null },
    });
  });

  it("does not turn a failed reread into a verified receipt", async () => {
    const { actions, sender, stream } = harness();
    const run = actions.writeCwd({ scope: SCOPE, generation: 1, cwd: "C:\\work\\next" });

    await flush();
    sender.answerNext(answered({}));
    await flush();

    // A frame arrives while the reread is in flight, then the request fails: no
    // ack means this module never verified the state, so no receipt.
    stream.emit(statusChange({ current_working_directory: "C:\\work\\next", cwd_revision: 2 }));
    sender.answerNext(refused("TIMEOUT", "no answer within the budget"));

    expect(await run).toMatchObject({
      ok: false,
      failure: { phase: "effect", code: "engine-timeout" },
    });
  });

  it("says the write was accepted and unconfirmed when no status arrived", async () => {
    const { actions, sender, stream, clock } = harness();
    const run = actions.writePermissionMode(write("standard"));

    await flush();
    await answerPreRead(sender, stream, false);
    sender.answerNext(answered({}));
    await flush();
    sender.answerNext(answered({}));
    await flush();
    clock.fireAll();

    const result = await run;

    expect(result).toEqual({
      ok: false,
      failure: { phase: "effect", code: "no-status", detail: null },
    });
  });

  it("keeps the directory writable while the tier is pinned", async () => {
    const { actions, sender, stream } = harness();
    const run = actions.writeCwd({ scope: SCOPE, generation: 1, cwd: "C:\\work\\next" });

    await flush();
    sender.answerNext(answered({}));
    await flush();
    sender.answerNext(answered({}));
    await flush();

    // A locked status answers the directory write as usual: the lock covers the
    // tier, not the working directory.
    stream.emit(
      statusChange({
        permission_mode_locked: true,
        current_working_directory: "C:\\work\\next",
        cwd_revision: 2,
      }),
    );

    const result = await run;

    expect(result.ok && result.value.cwd).toBe("C:\\work\\next");
    expect(result.ok && result.value.permissionModeLock).toBe("locked");
    expect(sender.requests.map((request) => request.capability)).toEqual([
      "device.setState",
      "conversation.sync",
    ]);
  });
});

/* ------------------------------------------------------------------------- */
/* The reread window                                                         */
/* ------------------------------------------------------------------------- */

describe("the receipt is a re-read, not an echo", () => {
  it("refuses a frame that was already travelling when the reread was asked for", async () => {
    const { actions, sender, stream, clock } = harness();
    const run = actions.writeCwd({ scope: SCOPE, generation: 1, cwd: "C:\\work\\next" });

    await flush();

    // Same scope, requested directory - but it was already in flight.
    stream.emit(statusChange({ current_working_directory: "C:\\work\\next", cwd_revision: 3 }));
    sender.answerNext(answered({}));
    await flush();

    sender.answerNext(answered({}));
    await flush();
    clock.fireAll();

    expect(await run).toEqual({
      ok: false,
      failure: { phase: "effect", code: "no-status", detail: null },
    });
  });

  it("does not confirm a tier from a frame that predates the reread", async () => {
    const { actions, sender, stream, clock } = harness();
    const run = actions.writePermissionMode({ scope: SCOPE, generation: 1, mode: "unrestricted" });

    await flush();
    stream.emit(
      statusChange({ permission_mode_locked: false, current_permission_mode: "standard" }),
    );
    sender.answerNext(answered({}));
    await flush();

    // The pinned tier equals the one being written, before the reread.
    stream.emit(
      statusChange({ permission_mode_locked: false, current_permission_mode: "unrestricted" }),
    );
    sender.answerNext(answered({}));
    await flush();
    sender.answerNext(answered({}));
    await flush();
    clock.fireAll();

    expect(await run).toEqual({
      ok: false,
      failure: { phase: "effect", code: "no-status", detail: null },
    });
  });

  it("does not confirm a toolset from a frame that predates the reread", async () => {
    const { actions, sender, stream, clock } = harness();
    const run = actions.writeToolset({ scope: SCOPE, generation: 1, preference: "codex" });

    await flush();
    // The pre-read lists the catalogue, so the id may be written at all.
    stream.emit(
      statusChange({ available_toolsets: CATALOGUE, current_toolset_preference: "auto" }),
    );
    sender.answerNext(answered({}));
    await flush();

    // The preference reaches the requested id before the reread: another surface's
    // change, or the tail of the pre-read's replay.
    stream.emit(statusChange({ current_toolset_preference: "codex" }));
    sender.answerNext(answered({}));
    await flush();
    sender.answerNext(answered({}));
    await flush();
    clock.fireAll();

    expect(await run).toEqual({
      ok: false,
      failure: { phase: "effect", code: "no-status", detail: null },
    });
  });

  it("answers with the replay, not with a frame that merely raced ahead of it", async () => {
    const { actions, sender, stream } = harness();
    const run = actions.writeCwd({ scope: SCOPE, generation: 1, cwd: "C:\\work\\next" });

    await flush();
    sender.answerNext(answered({}));
    await flush();

    // Both arrive during the reread; the second is the replay, and the later one
    // is the answer.
    stream.emit(statusChange({ current_working_directory: "C:\\work\\other", cwd_revision: 5 }));
    stream.emit(statusChange({ current_working_directory: "C:\\work\\next", cwd_revision: 6 }));
    sender.answerNext(answered({}));

    const result = await run;

    expect(result.ok && result.value.cwd).toBe("C:\\work\\next");
    expect(result.ok && result.value.cwdRevision).toBe(6);
  });

  it("keeps the reread open for a bounded window when the replay lags its reply", async () => {
    const { actions, sender, stream } = harness();
    const run = actions.writeCwd({ scope: SCOPE, generation: 1, cwd: "C:\\work\\next" });

    await flush();
    sender.answerNext(answered({}));
    await flush();
    sender.answerNext(answered({}));
    await flush();

    // Local delivery can trail the reply; the frame still belongs to this reread.
    stream.emit(statusChange({ current_working_directory: "C:\\work\\next", cwd_revision: 4 }));

    const result = await run;

    expect(result.ok && result.value.cwd).toBe("C:\\work\\next");
  });
});

/* ------------------------------------------------------------------------- */
/* The invariants that hold for every action                                 */
/* ------------------------------------------------------------------------- */

describe("bounds and read-only surface", () => {
  it("names no capability outside the three it may use", async () => {
    const { actions, sender, stream, clock } = harness();

    const read = actions.readSession(READ);
    await flush();
    stream.emit(statusChange());
    sender.answerNext(answered({}));
    await read;

    const write = actions.writeCwd({ scope: SCOPE, generation: 1, cwd: "C:\\next" });
    await flush();
    sender.answerNext(answered({}));
    await flush();
    stream.emit(statusChange({ current_working_directory: "C:\\next" }));
    sender.answerNext(answered({}));
    await write;

    expect(sender.requests.map((request) => request.capability)).toEqual([
      "conversation.sync",
      "device.setState",
      "conversation.sync",
    ]);
    expect(clock.queued()).toBe(0);
  });

  it("gives every request a finite budget at or below its family ceiling", async () => {
    const { actions, sender, stream } = harness();
    const run = actions.readSession(READ);

    await flush();
    stream.emit(statusChange());
    sender.answerNext(answered({}));
    await run;

    for (const request of sender.requests) {
      expect(typeof request.timeoutMs).toBe("number");
      expect(request.timeoutMs).toBeLessThanOrEqual(maxTimeoutMs(request.capability));
    }
  });

  it("arms its own settle window, not one a caller could stretch", async () => {
    const { actions, sender, clock } = harness();
    const run = actions.readSession(READ);

    await flush();
    sender.answerNext(answered({}));
    await flush();

    expect(clock.delays()).toEqual([SESSION_SETTINGS_SETTLE_MS]);

    clock.fireAll();
    await run;
  });

  it("releases its subscription even when the action is refused", async () => {
    const { actions, sender, stream } = harness();
    const run = actions.readSession(READ);

    await flush();
    sender.answerNext(refused("TIMEOUT", "no answer within the budget"));
    await run;

    expect(stream.subscribers()).toBe(0);
  });
});
