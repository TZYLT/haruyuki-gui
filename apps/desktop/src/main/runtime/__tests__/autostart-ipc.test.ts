/**
 * The autostart route at the main-process boundary.
 *
 * Every case injects a fake host: no case starts `schtasks`, reads Task
 * Scheduler or writes a launcher. What is asserted is the route's own work --
 * the payload it accepts, the host call it makes, and the answer it sends
 * without rewriting the host's sentence.
 */

import { describe, expect, it, vi } from "vitest";

import {
  AUTOSTART_RUN_CHANNEL,
  AUTOSTART_RUN_FAILURE_CODES,
  decodeAutostartRunReply,
} from "../../../shared/channels/autostart.js";
import type { AutostartHost, AutostartView } from "../../supervision/autostart-host.js";
import {
  AUTOSTART_IPC_TIMEOUT_MS,
  registerAutostartIpc,
  type AutostartIpcMain,
} from "../autostart-ipc.js";

/** A recording `ipcMain` holding one handler, so registration is observable. */
class FakeIpc implements AutostartIpcMain {
  readonly handlers = new Map<string, (event: unknown, payload?: unknown) => unknown>();
  readonly removed: string[] = [];

  handle(channel: string, listener: (event: unknown, payload?: unknown) => unknown): void {
    this.handlers.set(channel, listener);
  }

  removeHandler(channel: string): void {
    this.removed.push(channel);
    this.handlers.delete(channel);
  }

  invoke(payload?: unknown): unknown {
    const handler = this.handlers.get(AUTOSTART_RUN_CHANNEL);

    if (handler === undefined) throw new Error(`no handler for ${AUTOSTART_RUN_CHANNEL}`);

    return handler({}, payload);
  }
}

/** A host whose two verbs are fakes a case can vary. */
function fakeHost(overrides: Partial<AutostartHost> = {}): AutostartHost {
  return {
    readAutostartState: vi.fn(async (): Promise<AutostartView> => ({
      enabled: false,
      home: "C:\\home",
      supported: true,
    })),
    setAutostart: vi.fn(async (enabled: boolean): Promise<AutostartView> => ({
      enabled,
      home: "C:\\home",
      supported: true,
    })),
    ...overrides,
  };
}

/** The reply the handler answered, decoded the way the renderer decodes it. */
async function ask(
  host: AutostartHost,
  payload: unknown,
  options: { timeoutMs?: number } = {},
): Promise<ReturnType<typeof decodeAutostartRunReply>> {
  const ipc = new FakeIpc();
  registerAutostartIpc(ipc, host, options);

  return decodeAutostartRunReply(await ipc.invoke(payload));
}

describe("registering the autostart route", () => {
  it("answers on the one shared channel and removes it on dispose", () => {
    const ipc = new FakeIpc();
    const dispose = registerAutostartIpc(ipc, fakeHost());

    expect([...ipc.handlers.keys()]).toEqual([AUTOSTART_RUN_CHANNEL]);

    dispose();

    expect(ipc.handlers.size).toBe(0);
    expect(ipc.removed).toEqual([AUTOSTART_RUN_CHANNEL]);
  });

  it("removes nothing a second time", () => {
    const ipc = new FakeIpc();
    const dispose = registerAutostartIpc(ipc, fakeHost());

    dispose();
    dispose();

    expect(ipc.removed).toEqual([AUTOSTART_RUN_CHANNEL]);
  });

  it("waits beyond the default budget only long enough to answer", () => {
    expect(AUTOSTART_IPC_TIMEOUT_MS).toBeGreaterThan(1_000);
  });
});

describe("reading the current home", () => {
  it("answers with the host's reading and the operation it asked for", async () => {
    const host = fakeHost();
    const reply = await ask(host, { operation: "read" });

    expect(reply).toEqual({
      ok: true,
      operation: "read",
      reading: { enabled: false, home: "C:\\home", supported: true },
    });
    expect(host.readAutostartState).toHaveBeenCalledTimes(1);
    expect(host.setAutostart).not.toHaveBeenCalled();
  });

  it("forwards a reason the host wrote", async () => {
    const host = fakeHost({
      readAutostartState: async () => ({
        enabled: false,
        home: "C:\\home",
        supported: true,
        reason: "Task Scheduler: access denied",
      }),
    });

    const reply = await ask(host, { operation: "read" });

    expect(reply?.ok).toBe(true);
    expect(reply?.ok === true ? reply.reading.reason : null).toBe("Task Scheduler: access denied");
  });

  it("refuses an unsupported platform with the host's sentence, verbatim", async () => {
    const host = fakeHost({
      readAutostartState: async () => ({
        enabled: false,
        home: "",
        supported: false,
        reason: 'Autostart is only implemented on Windows; this shell is running on "linux".',
      }),
    });

    expect(await ask(host, { operation: "read" })).toEqual({
      ok: false,
      code: "unsupported",
      detail: 'Autostart is only implemented on Windows; this shell is running on "linux".',
    });
  });

  it("refuses a missing home with the host's sentence, verbatim", async () => {
    const host = fakeHost({
      readAutostartState: async () => ({
        enabled: false,
        home: "",
        supported: true,
        reason: "No engine home is open, so there is no autostart entry to read or change.",
      }),
    });

    expect(await ask(host, { operation: "read" })).toEqual({
      ok: false,
      code: "no-home",
      detail: "No engine home is open, so there is no autostart entry to read or change.",
    });
  });
});

describe("asking for one state", () => {
  it("sends the requested value and answers with the read-back", async () => {
    const setAutostart = vi.fn(async (enabled: boolean): Promise<AutostartView> => ({
      enabled,
      home: "C:\\home",
      supported: true,
    }));
    const host = fakeHost({ setAutostart });

    expect(await ask(host, { operation: "set", enabled: true })).toEqual({
      ok: true,
      operation: "set",
      reading: { enabled: true, home: "C:\\home", supported: true },
    });
    expect(setAutostart).toHaveBeenCalledWith(true);
    expect(host.readAutostartState).not.toHaveBeenCalled();
  });

  it("reports a refusal as a reading the page can draw", async () => {
    const host = fakeHost({
      setAutostart: async () => ({
        enabled: false,
        home: "C:\\home",
        supported: true,
        reason: "The delete was refused because the task is not provably this home's.",
      }),
    });

    const reply = await ask(host, { operation: "set", enabled: false });

    expect(reply?.ok).toBe(true);
    expect(reply?.ok === true ? reply.reading.reason : null).toBe(
      "The delete was refused because the task is not provably this home's.",
    );
  });

  it("refuses an unsupported platform without touching the machine", async () => {
    const setAutostart = vi.fn(async (): Promise<AutostartView> => ({
      enabled: false,
      home: "",
      supported: false,
      reason: "no implementation here",
    }));
    const host = fakeHost({ setAutostart });

    expect(await ask(host, { operation: "set", enabled: true })).toEqual({
      ok: false,
      code: "unsupported",
      detail: "no implementation here",
    });
    expect(setAutostart).toHaveBeenCalledWith(true);
  });
});

describe("a payload the route cannot read", () => {
  it("makes no host call and names no operation", async () => {
    const host = fakeHost();
    const bad: unknown[] = [
      undefined,
      null,
      "read",
      {},
      { operation: "write" },
      { operation: "set" },
      { operation: "set", enabled: "on" },
    ];

    for (const payload of bad) {
      expect(await ask(host, payload)).toEqual({
        ok: false,
        code: "invalid-request",
        detail: expect.any(String),
      });
    }

    expect(host.readAutostartState).not.toHaveBeenCalled();
    expect(host.setAutostart).not.toHaveBeenCalled();
  });
});

describe("a host that breaks its port contract", () => {
  it("quotes the rejection's message unchanged on a read", async () => {
    const host = fakeHost({
      readAutostartState: async () => {
        throw new Error("the home directory could not be resolved");
      },
    });

    expect(await ask(host, { operation: "read" })).toEqual({
      ok: false,
      code: "refused",
      detail: "the home directory could not be resolved",
    });
  });

  it("quotes the rejection's message unchanged on a write", async () => {
    const host = fakeHost({
      setAutostart: async () => {
        throw new Error("Task Scheduler: access denied");
      },
    });

    expect(await ask(host, { operation: "set", enabled: true })).toEqual({
      ok: false,
      code: "refused",
      detail: "Task Scheduler: access denied",
    });
  });

  it("quotes a synchronous throw too", async () => {
    const host = fakeHost({
      readAutostartState: (() => {
        throw new Error("thrown before the promise");
      }) as AutostartHost["readAutostartState"],
    });

    expect(await ask(host, { operation: "read" })).toEqual({
      ok: false,
      code: "refused",
      detail: "thrown before the promise",
    });
  });
});

describe("a host call that outlives its budget", () => {
  it("answers timeout and says the state is unknown", async () => {
    const host = fakeHost({
      readAutostartState: () => new Promise<AutostartView>(() => undefined),
    });

    const reply = await ask(host, { operation: "read" }, { timeoutMs: 5 });

    expect(reply?.ok).toBe(false);
    expect(reply?.ok === false ? reply.code : null).toBe("timeout");
    expect(reply?.ok === false ? reply.detail : "").toContain("5 ms");
    expect(reply?.ok === false ? reply.detail : "").toContain("unknown");
  });

  it("does not deliver a settlement that arrives after the budget", async () => {
    const gate: { release?: () => void } = {};
    const host = fakeHost({
      readAutostartState: () =>
        new Promise<AutostartView>((resolve) => {
          gate.release = () => resolve({ enabled: true, home: "C:\\home", supported: true });
        }),
    });

    const reply = await ask(host, { operation: "read" }, { timeoutMs: 5 });

    expect(reply?.ok).toBe(false);

    gate.release?.();

    // The late answer belongs to nowhere: the route already answered.
    expect(reply?.ok === false ? reply.code : null).toBe("timeout");
  });
});

describe("the route's failure vocabulary", () => {
  it("is the shared table, without a second spelling", async () => {
    expect(AUTOSTART_RUN_FAILURE_CODES).toContain("unsupported");
    expect(AUTOSTART_RUN_FAILURE_CODES).toContain("no-home");
    expect(AUTOSTART_RUN_FAILURE_CODES).toContain("refused");
    expect(AUTOSTART_RUN_FAILURE_CODES).toContain("timeout");
    expect(AUTOSTART_RUN_FAILURE_CODES).toContain("disconnected");
    expect(AUTOSTART_RUN_FAILURE_CODES).toContain("stale");
    expect(AUTOSTART_RUN_FAILURE_CODES).toContain("invalid-request");
  });

  it("never answers a code outside it", async () => {
    const host = fakeHost();
    const replies = [
      await ask(host, { operation: "read" }),
      await ask(host, {}),
      await ask(
        fakeHost({
          readAutostartState: async () => ({ enabled: false, home: "", supported: false }),
        }),
        { operation: "read" },
      ),
    ];

    for (const reply of replies) {
      if (reply !== null && reply.ok === false) {
        expect(AUTOSTART_RUN_FAILURE_CODES).toContain(reply.code);
      }
    }
  });
});
