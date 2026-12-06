/**
 * The renderer transport over the autostart route.
 *
 * Every case injects a fake `invoke`. What is asserted is the payload the page's
 * two verbs send, the reading they answer with, and how each classified failure
 * reaches the settings section: the two absence answers become the host's own
 * reading again, and every other refusal rejects with the route's code.
 */

import { describe, expect, it, vi } from "vitest";

import { AUTOSTART_RUN_CHANNEL } from "../../shared/channels/autostart.js";
import {
  AutostartTransportError,
  createAutostartTransport,
  type AutostartBridgeSurface,
} from "../autostart-transport.js";

/** A bridge that records the call and answers with the value a case supplies. */
function bridge(answer: (payload: unknown) => unknown): {
  readonly surface: AutostartBridgeSurface;
  readonly calls: readonly { channel: string; payload: unknown }[];
} {
  const calls: { channel: string; payload: unknown }[] = [];

  return {
    surface: {
      invoke: async (channel: string, payload?: unknown) => {
        calls.push({ channel, payload });

        return answer(payload);
      },
    },
    calls,
  };
}

/** The rejection a case expects, with the transport's own code. */
async function rejectionOf(promise: Promise<unknown>): Promise<AutostartTransportError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AutostartTransportError) return error;

    throw error;
  }

  throw new Error("the transport resolved where the case expected a rejection");
}

describe("reading the current home", () => {
  it("sends the read operation on the one channel", async () => {
    const { surface, calls } = bridge(() => ({
      ok: true,
      operation: "read",
      reading: { enabled: true, home: "C:\\home", supported: true },
    }));
    const transport = createAutostartTransport({ invoke: surface.invoke });

    expect(await transport.readAutostartState()).toEqual({
      enabled: true,
      home: "C:\\home",
      supported: true,
    });
    expect(calls).toEqual([{ channel: AUTOSTART_RUN_CHANNEL, payload: { operation: "read" } }]);
  });

  it("keeps the machine's own state instead of flattening it into the switch answer", async () => {
    // A missing task and a failed query both answer `enabled: false`. The state
    // is what keeps the settings page from drawing the second as the first, so
    // the wire must hand it over untouched.
    const { surface } = bridge(() => ({
      ok: true,
      operation: "read",
      reading: {
        enabled: false,
        home: "C:\\home",
        supported: true,
        state: "unknown",
        reason: "The task query failed with exit code 1.",
      },
    }));
    const transport = createAutostartTransport({ invoke: surface.invoke });

    expect(await transport.readAutostartState()).toEqual({
      enabled: false,
      home: "C:\\home",
      supported: true,
      state: "unknown",
      reason: "The task query failed with exit code 1.",
    });
  });

  it("turns an unsupported answer back into the host's reading", async () => {
    const { surface } = bridge(() => ({
      ok: false,
      code: "unsupported",
      detail: 'Autostart is only implemented on Windows; this shell is running on "linux".',
    }));
    const transport = createAutostartTransport({ invoke: surface.invoke });

    expect(await transport.readAutostartState()).toEqual({
      enabled: false,
      home: "",
      supported: false,
      reason: 'Autostart is only implemented on Windows; this shell is running on "linux".',
    });
  });

  it("turns a missing-home answer back into the host's reading", async () => {
    const { surface } = bridge(() => ({
      ok: false,
      code: "no-home",
      detail: "No engine home is open, so there is no autostart entry to read or change.",
    }));
    const transport = createAutostartTransport({ invoke: surface.invoke });

    expect(await transport.readAutostartState()).toEqual({
      enabled: false,
      home: "",
      supported: true,
      reason: "No engine home is open, so there is no autostart entry to read or change.",
    });
  });
});

describe("asking for one state", () => {
  it("sends the requested value and answers with the read-back", async () => {
    const { surface, calls } = bridge((payload) => ({
      ok: true,
      operation: "set",
      reading: {
        enabled: (payload as { enabled?: unknown }).enabled === true,
        home: "C:\\home",
        supported: true,
      },
    }));
    const transport = createAutostartTransport({ invoke: surface.invoke });

    expect(await transport.setAutostart(true)).toEqual({
      enabled: true,
      home: "C:\\home",
      supported: true,
    });
    expect(calls).toEqual([
      { channel: AUTOSTART_RUN_CHANNEL, payload: { operation: "set", enabled: true } },
    ]);
  });

  it("answers with the machine's state even when it disagrees with the request", async () => {
    const { surface } = bridge(() => ({
      ok: true,
      operation: "set",
      reading: {
        enabled: false,
        home: "C:\\home",
        supported: true,
        reason: "The delete was refused because the task is not provably this home's.",
      },
    }));
    const transport = createAutostartTransport({ invoke: surface.invoke });

    expect(await transport.setAutostart(false)).toEqual({
      enabled: false,
      home: "C:\\home",
      supported: true,
      reason: "The delete was refused because the task is not provably this home's.",
    });
  });
});

describe("failures the section has to show", () => {
  it("rejects a refused host call with the route's code and sentence", async () => {
    const { surface } = bridge(() => ({
      ok: false,
      code: "refused",
      detail: "Task Scheduler: access denied",
    }));
    const transport = createAutostartTransport({ invoke: surface.invoke });

    const error = await rejectionOf(transport.readAutostartState());

    expect(error.code).toBe("refused");
    expect(error.message).toBe("Task Scheduler: access denied");
  });

  it("rejects an exceeded budget with the timeout code", async () => {
    const { surface } = bridge(() => ({
      ok: false,
      code: "timeout",
      detail:
        "The autostart request did not settle within 20000 ms, so the machine state is unknown.",
    }));
    const transport = createAutostartTransport({ invoke: surface.invoke });

    const error = await rejectionOf(transport.setAutostart(true));

    expect(error.code).toBe("timeout");
    expect(error.message).toContain("unknown");
  });

  it("rejects a missing bridge as disconnected and keeps its message", async () => {
    const transport = createAutostartTransport({
      invoke: async () => {
        throw new Error("No handler registered for bridge:control.autostart.run");
      },
    });

    const error = await rejectionOf(transport.readAutostartState());

    expect(error.code).toBe("disconnected");
    expect(error.message).toContain("No handler registered for bridge:control.autostart.run");
  });

  it("rejects an answer that is not an autostart reply", async () => {
    const { surface } = bridge(() => ({ ok: true, reading: 7 }));
    const transport = createAutostartTransport({ invoke: surface.invoke });

    const error = await rejectionOf(transport.readAutostartState());

    expect(error.code).toBe("refused");
    expect(error.message).toContain("not an autostart reply");
  });

  it("rejects an answer for the operation it did not ask", async () => {
    const { surface } = bridge(() => ({
      ok: true,
      operation: "read",
      reading: { enabled: false, home: "C:\\home", supported: true },
    }));
    const transport = createAutostartTransport({ invoke: surface.invoke });

    const error = await rejectionOf(transport.setAutostart(true));

    expect(error.code).toBe("refused");
    expect(error.message).toContain("read");
    expect(error.message).toContain("set");
  });

  it("quotes a non-Error rejection without rewriting it", async () => {
    const transport = createAutostartTransport({
      invoke: async () => Promise.reject("the bridge returned nothing"),
    });

    const error = await rejectionOf(transport.readAutostartState());

    expect(error.code).toBe("disconnected");
    expect(error.message).toContain("the bridge returned nothing");
  });
});

describe("the transport's channel", () => {
  it("is the one the route declares", async () => {
    const { surface, calls } = bridge(() => ({
      ok: true,
      operation: "read",
      reading: { enabled: false, home: "C:\\home", supported: true },
    }));
    const transport = createAutostartTransport({ invoke: surface.invoke });

    await transport.readAutostartState();

    expect(calls[0]?.channel).toBe(AUTOSTART_RUN_CHANNEL);
    expect(vi.isMockFunction(surface.invoke)).toBe(false);
  });
});
