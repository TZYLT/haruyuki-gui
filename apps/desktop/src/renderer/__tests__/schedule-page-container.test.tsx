// @vitest-environment jsdom
/**
 * The desktop schedule container.
 *
 * The facts pinned here are the ones a reader would notice if they broke: the
 * tasks the transport answered are drawn with the engine's read-time next run, an
 * empty answer draws the empty state, a refusal keeps the engine's own sentence,
 * a pane with no claim says so instead of listing nothing, a trigger the engine
 * refused is refused while an ambiguous one is `unknown` with no invented run id,
 * a pause is claimed only after its read-back answered, a read-back that failed
 * is never painted as a pause, and a delete waits for the page's in-place second
 * confirmation. The transport is a fake, so no bridge and no main process are
 * involved; the page is the real shared body.
 */

import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { SchedulePageReadInput } from "@haruyuki/ui";
import { SchedulePageContainer } from "../schedule-page-container.js";
import {
  SCHEDULE_CLAIM_UNAVAILABLE,
  type SchedulePaneFacts,
  type SchedulePageTransport,
  type ScheduleTransportFailureCode,
  type ScheduleTransportReply,
  type ScheduleTransportOperation,
} from "../schedule-page-state.js";

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

/**
 * One pane, with every fact a case may need to change.
 *
 * @param overrides the facts this case changes
 * @returns the pane facts
 */
function paneOf(overrides: Partial<SchedulePaneFacts> = {}): SchedulePaneFacts {
  return {
    homeId: "home-a",
    agentId: "agent-a",
    conversationId: null,
    generation: 1,
    link: { status: "connected" },
    ...overrides,
  };
}

/**
 * One task record in the shape the data plane forwards.
 *
 * @param overrides the fields this case changes
 * @returns the record
 */
function taskOf(overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    id: "task-1",
    name: "Daily report",
    cron: "0 9 * * *",
    timezone: "Asia/Shanghai",
    type: "prompt",
    target: { kind: "new", hidden: false },
    permission: "standard",
    status: "active",
    pausedReason: null,
    nextRunAt: { state: "derived", at: "2026-12-06T01:00:00Z", readVia: "list" },
    ...overrides,
  };
}

/**
 * One successful answer for an operation.
 *
 * @param operation the operation that was asked
 * @param reading its reading
 * @returns the reply
 */
function answer<Operation extends ScheduleTransportOperation>(
  operation: Operation,
  reading: Record<string, unknown>,
): ScheduleTransportReply<Operation> {
  return { ok: true, operation, reading };
}

/**
 * One classified refusal.
 *
 * @param code the route's code
 * @param engineText the engine's own sentence, when there is one
 * @returns the reply
 */
function refusal<Operation extends ScheduleTransportOperation>(
  code: ScheduleTransportFailureCode,
  engineText: string | null = null,
): ScheduleTransportReply<Operation> {
  return { ok: false, code, detail: "the schedule route could not answer", engineText };
}

/** Handlers a case may replace; every one has a harmless default below. */
interface TransportHandlers {
  readonly list?: (input?: SchedulePageReadInput) => Promise<ScheduleTransportReply<"list">>;
  readonly get?: (taskId: string) => Promise<ScheduleTransportReply<"get">>;
  readonly trigger?: (taskId: string) => Promise<ScheduleTransportReply<"trigger">>;
  readonly pause?: (taskId: string) => Promise<ScheduleTransportReply<"pause">>;
  readonly resume?: (taskId: string) => Promise<ScheduleTransportReply<"resume">>;
  readonly delete?: (taskId: string) => Promise<ScheduleTransportReply<"delete">>;
  readonly add?: (
    body: Readonly<Record<string, unknown>>,
  ) => Promise<ScheduleTransportReply<"add">>;
  readonly update?: (
    body: Readonly<Record<string, unknown>>,
  ) => Promise<ScheduleTransportReply<"update">>;
  readonly runs?: (
    taskId: string,
    query?: { readonly limit?: number; readonly offset?: number },
  ) => Promise<ScheduleTransportReply<"runs">>;
  readonly create?: (line: string) => Promise<ScheduleTransportReply<"create">>;
}

/** The fake transport and its spies. */
interface FakeTransport {
  readonly transport: SchedulePageTransport;
  readonly list: ReturnType<typeof vi.fn>;
  readonly get: ReturnType<typeof vi.fn>;
  readonly trigger: ReturnType<typeof vi.fn>;
  readonly pause: ReturnType<typeof vi.fn>;
  readonly resume: ReturnType<typeof vi.fn>;
  readonly delete: ReturnType<typeof vi.fn>;
  readonly add: ReturnType<typeof vi.fn>;
  readonly update: ReturnType<typeof vi.fn>;
  readonly runs: ReturnType<typeof vi.fn>;
  readonly create: ReturnType<typeof vi.fn>;
}

/**
 * Build a transport whose operations a test controls.
 *
 * @param handlers the operations this case overrides
 * @returns the transport and its spies
 */
function fakeTransport(handlers: TransportHandlers = {}): FakeTransport {
  const list = vi.fn(
    handlers.list ??
      (async (): Promise<ScheduleTransportReply<"list">> => answer("list", { tasks: [] })),
  );
  const get = vi.fn(
    handlers.get ?? (async (): Promise<ScheduleTransportReply<"get">> => refusal("not-found")),
  );
  const runs = vi.fn(
    handlers.runs ??
      (async (): Promise<ScheduleTransportReply<"runs">> =>
        answer("runs", {
          entries: [],
          total: 0,
          offset: 0,
          limit: 20,
          hasMore: false,
          nextOffset: null,
        })),
  );
  const create = vi.fn(
    handlers.create ??
      (async (): Promise<ScheduleTransportReply<"create">> =>
        answer("create", { state: "invalid", issues: [] })),
  );
  const trigger = vi.fn(
    handlers.trigger ??
      (async (): Promise<ScheduleTransportReply<"trigger">> =>
        answer("trigger", { started: true, runId: null })),
  );
  const pause = vi.fn(
    handlers.pause ??
      (async (): Promise<ScheduleTransportReply<"pause">> =>
        answer("pause", { task: null, warning: null })),
  );
  const resume = vi.fn(
    handlers.resume ??
      (async (): Promise<ScheduleTransportReply<"resume">> =>
        answer("resume", { task: null, warning: null })),
  );
  const remove = vi.fn(
    handlers.delete ??
      (async (): Promise<ScheduleTransportReply<"delete">> => answer("delete", { found: true })),
  );
  const add = vi.fn(
    handlers.add ??
      (async (): Promise<ScheduleTransportReply<"add">> => answer("add", { task: null })),
  );
  const update = vi.fn(
    handlers.update ??
      (async (): Promise<ScheduleTransportReply<"update">> => answer("update", { task: null })),
  );

  return {
    transport: { list, get, runs, create, trigger, pause, resume, delete: remove, add, update },
    list,
    get,
    runs,
    create,
    trigger,
    pause,
    resume,
    delete: remove,
    add,
    update,
  };
}

/**
 * Render the container.
 *
 * @param transport the fake transport
 * @param pane the pane facts
 * @param onOpenRunLog the run-records entry, when a case needs it
 * @returns the render result
 */
function draw(
  transport: SchedulePageTransport,
  pane: SchedulePaneFacts = paneOf(),
  onOpenRunLog?: (taskId: string) => void,
) {
  return render(
    <SchedulePageContainer
      transport={transport}
      pane={pane}
      {...(onOpenRunLog === undefined ? {} : { onOpenRunLog })}
    />,
  );
}

/**
 * Wait for the page to hold one listed task.
 *
 * @param name the task's name
 * @returns the row element
 */
async function findRow(name = "Daily report"): Promise<HTMLElement> {
  const heading = await screen.findByText(name);

  return heading.closest("li") ?? heading;
}

/**
 * A promise a test settles at the moment it wants an answer to land.
 *
 * @returns the promise and its resolver
 */
function deferred<T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
}

/* ------------------------------------------------------------------------- */
/* The listing                                                               */
/* ------------------------------------------------------------------------- */

describe("the schedule container's listing", () => {
  it("draws a loading status before the list answers, then the task and its next run", async () => {
    const pending = deferred<ScheduleTransportReply<"list">>();
    const wire = fakeTransport({ list: () => pending.promise });

    draw(wire.transport);

    expect(await screen.findByText("Reading the scheduled tasks…")).toBeTruthy();

    await act(async () => {
      pending.resolve(answer("list", { tasks: [taskOf()] }));
    });

    await screen.findByText("Daily report");
    expect(wire.list).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Next run: 2026-12-06T01:00:00Z")).toBeTruthy();
    expect(screen.getByText("0 9 * * *")).toBeTruthy();
  });

  it("draws an empty answer as the page's empty state", async () => {
    const wire = fakeTransport();

    draw(wire.transport);

    await screen.findByText("No scheduled tasks");
    expect(wire.list).toHaveBeenCalledTimes(1);
  });

  it("relays a list refusal with the engine's own sentence", async () => {
    const wire = fakeTransport({
      list: async () => refusal("refused", "cron_list is not permitted for this agent"),
    });

    draw(wire.transport);

    await screen.findByText("The scheduled tasks could not be read");
    expect(screen.getByText("cron_list is not permitted for this agent")).toBeTruthy();
  });

  it("fails with the missing claim rather than drawing an empty list", async () => {
    const wire = fakeTransport();

    draw(wire.transport, paneOf({ agentId: null }));

    await screen.findByText(SCHEDULE_CLAIM_UNAVAILABLE);
    expect(wire.list).not.toHaveBeenCalled();
  });

  it("reads under the scope the pane facts name", async () => {
    const wire = fakeTransport({
      list: async () => answer("list", { tasks: [taskOf()] }),
    });

    draw(wire.transport, paneOf({ conversationId: "conversation-9" }));

    await findRow();
    expect(wire.list.mock.calls[0]?.[0]).toEqual({
      agentId: "agent-a",
      conversationId: "conversation-9",
    });
  });

  it("fails an unreadable task record instead of drawing a guessed row", async () => {
    const wire = fakeTransport({
      list: async () => answer("list", { tasks: [{ ...taskOf(), status: "exploded" }] }),
    });

    draw(wire.transport);

    await screen.findByText("The scheduled tasks could not be read");
    expect(screen.getByText("the schedule answer could not be read (task)")).toBeTruthy();
  });
});

/* ------------------------------------------------------------------------- */
/* Triggering                                                               */
/* ------------------------------------------------------------------------- */

describe("the schedule container's trigger", () => {
  it("treats the engine's started:false as a refusal and relays its reason", async () => {
    const user = userEvent.setup();
    const wire = fakeTransport({
      list: async () => answer("list", { tasks: [taskOf()] }),
      trigger: async () =>
        answer("trigger", { started: false, reason: "the task was cancelled by the engine" }),
    });

    draw(wire.transport);
    await findRow();

    await user.click(screen.getByRole("button", { name: "Run now: Daily report" }));

    expect(await screen.findByText("the task was cancelled by the engine")).toBeTruthy();
    expect(screen.queryByText(/Result unknown: the engine did not confirm the run\./)).toBeNull();
    expect(wire.get).not.toHaveBeenCalled();
  });

  it("draws an ambiguous trigger as unknown, names no run, and points at the run records", async () => {
    const user = userEvent.setup();
    const onOpenRunLog = vi.fn();
    const wire = fakeTransport({
      list: async () => answer("list", { tasks: [taskOf()] }),
      trigger: async () => refusal("timeout"),
    });

    draw(wire.transport, paneOf(), onOpenRunLog);
    await findRow();

    await user.click(screen.getByRole("button", { name: "Run now: Daily report" }));

    expect(
      await screen.findByText(/Result unknown: the engine did not confirm the run\./),
    ).toBeTruthy();
    expect(screen.queryByText(/^Run started\.$/)).toBeNull();
    expect(wire.get).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Run records: Daily report" }));
    expect(onOpenRunLog).toHaveBeenCalledWith("task-1");
  });
});

/* ------------------------------------------------------------------------- */
/* Writing                                                                   */
/* ------------------------------------------------------------------------- */

describe("the schedule container's writes", () => {
  it("pauses only after the read-back shows the paused task", async () => {
    const user = userEvent.setup();
    const wire = fakeTransport({
      list: async () => answer("list", { tasks: [taskOf()] }),
      pause: async () => answer("pause", { task: null, warning: null }),
      get: async () =>
        answer("get", {
          task: taskOf({
            status: "paused",
            nextRunAt: { state: "derived", at: null, readVia: "get" },
          }),
        }),
    });

    draw(wire.transport);
    await findRow();

    await user.click(screen.getByRole("button", { name: "Pause: Daily report" }));

    expect(await screen.findByText("Paused Daily report.")).toBeTruthy();
    expect(wire.get).toHaveBeenCalledWith("task-1");
    expect(screen.getByText("Paused")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Resume: Daily report" })).toBeTruthy();
  });

  it("does not claim the pause when the read-back failed", async () => {
    const user = userEvent.setup();
    const wire = fakeTransport({
      list: async () => answer("list", { tasks: [taskOf()] }),
      pause: async () => answer("pause", { task: null, warning: null }),
      get: async () => refusal("timeout", "the engine did not answer the read-back"),
    });

    draw(wire.transport);
    await findRow();

    await user.click(screen.getByRole("button", { name: "Pause: Daily report" }));

    expect(
      await screen.findByText("The write was accepted, but the task could not be read back."),
    ).toBeTruthy();
    expect(screen.getByText("the engine did not answer the read-back")).toBeTruthy();
    expect(screen.queryByText("Paused Daily report.")).toBeNull();
    expect(screen.getByText("Active")).toBeTruthy();
    expect(screen.getByText("Next run unknown")).toBeTruthy();
  });

  it("asks for the page's in-place confirmation before deleting", async () => {
    const user = userEvent.setup();
    const wire = fakeTransport({
      list: async () => answer("list", { tasks: [taskOf()] }),
    });

    draw(wire.transport);
    await findRow();

    await user.click(screen.getByRole("button", { name: "Delete: Daily report" }));

    const dialog = await screen.findByRole("dialog");
    expect(wire.delete).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "Delete the task" }));

    expect(await screen.findByText("Deleted Daily report.")).toBeTruthy();
    expect(wire.delete).toHaveBeenCalledWith("task-1");
    expect(screen.queryByTestId("schedule-task-task-1")).toBeNull();
  });

  it("reports a task that was already gone through the delete receipt's found flag", async () => {
    const user = userEvent.setup();
    const wire = fakeTransport({
      list: async () => answer("list", { tasks: [taskOf()] }),
      delete: async () => answer("delete", { found: false }),
    });

    draw(wire.transport);
    await findRow();

    await user.click(screen.getByRole("button", { name: "Delete: Daily report" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Delete the task" }));

    expect(await screen.findByText("Daily report was already gone.")).toBeTruthy();
    expect(screen.queryByTestId("schedule-task-task-1")).toBeNull();
  });
});

/* ------------------------------------------------------------------------- */
/* Create and run history                                                    */
/* ------------------------------------------------------------------------- */

describe("the schedule container's create and run history", () => {
  it("reads the run history the page asks for, under the claim", async () => {
    const user = userEvent.setup();
    const wire = fakeTransport({
      list: async () => answer("list", { tasks: [taskOf()] }),
      runs: async () =>
        answer("runs", {
          entries: [
            {
              ts: 1_766_000_000_000,
              status: "error",
              runOutcome: "failed",
              error: "the runtime was not available",
              runId: "run-1",
            },
          ],
          total: 1,
          offset: 0,
          limit: 20,
          hasMore: false,
          nextOffset: null,
        }),
    });

    draw(wire.transport);
    await findRow();

    await user.click(screen.getByRole("button", { name: "Run records: Daily report" }));

    expect(await screen.findByText("Run records: Daily report")).toBeTruthy();
    expect(await screen.findByText("the runtime was not available")).toBeTruthy();
    expect(await screen.findByText("Run run-1")).toBeTruthy();
    expect(wire.runs).toHaveBeenCalledWith("task-1", { limit: 20, offset: 0 });
  });

  it("relays a route refusal for the run history as a failure state", async () => {
    const user = userEvent.setup();
    const wire = fakeTransport({
      list: async () => answer("list", { tasks: [taskOf()] }),
      runs: async () => refusal("timeout"),
    });

    draw(wire.transport);
    await findRow();

    await user.click(screen.getByRole("button", { name: "Run records: Daily report" }));

    expect(await screen.findByText("The engine did not answer in time")).toBeTruthy();
    // A refusal that names a timeout is retryable; the entry is offered.
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("keeps a refused create line and sends no write", async () => {
    const user = userEvent.setup();
    const wire = fakeTransport({
      list: async () => answer("list", { tasks: [] }),
      create: async () =>
        answer("create", {
          state: "invalid",
          issues: [
            {
              code: "missing-flags",
              message: "missing required flags: --target",
              flag: null,
              missing: ["--target"],
            },
          ],
        }),
    });

    draw(wire.transport);
    await screen.findByText("No scheduled tasks");

    await user.click(screen.getByRole("button", { name: "New task" }));
    await user.type(screen.getByLabelText("Add flags"), '--cron "0 9 * * *"');
    await user.click(screen.getByRole("button", { name: "Create the task" }));

    expect(await screen.findByText("missing required flags: --target")).toBeTruthy();
    expect(wire.create).toHaveBeenCalledWith('--cron "0 9 * * *"');
    expect((screen.getByLabelText("Add flags") as HTMLTextAreaElement).value).toBe(
      '--cron "0 9 * * *"',
    );
    // The structured refusal never became an add.
    expect(wire.add).not.toHaveBeenCalled();
  });

  it("refuses a create when the pane holds no claim, without sending it", async () => {
    const user = userEvent.setup();
    const wire = fakeTransport();
    draw(wire.transport, paneOf({ link: { status: "disconnected", reason: "no link" } }));

    await user.click(await screen.findByRole("button", { name: "New task" }));
    await user.type(screen.getByLabelText("Add flags"), "--cron x");
    await user.click(screen.getByRole("button", { name: "Create the task" }));

    expect(await screen.findByText("The engine could not be reached")).toBeTruthy();
    expect(wire.create).not.toHaveBeenCalled();
  });

  it("creates once and re-reads the list from the engine", async () => {
    const user = userEvent.setup();
    let call = 0;
    const wire = fakeTransport({
      list: async () => {
        call += 1;

        return answer("list", { tasks: call === 1 ? [] : [taskOf()] });
      },
      create: async () =>
        answer("create", {
          state: "created",
          receipt: { task: null, warning: null, readback: { action: "list", agentId: "agent-a" } },
          name: "Daily report",
        }),
    });

    draw(wire.transport);
    await screen.findByText("No scheduled tasks");

    await user.click(screen.getByRole("button", { name: "New task" }));
    await user.type(screen.getByLabelText("Add flags"), '--cron "0 9 * * *"');
    await user.click(screen.getByRole("button", { name: "Create the task" }));

    expect(await screen.findByText("Created Daily report.")).toBeTruthy();
    expect(await screen.findByText("Daily report")).toBeTruthy();
    expect(wire.create).toHaveBeenCalledTimes(1);
    expect(call).toBe(2);
  });
});

describe("the schedule container's edit and last run", () => {
  it("sends one partial edit under the claim, then reads the task and the list back", async () => {
    const user = userEvent.setup();
    let calls = 0;
    const wire = fakeTransport({
      list: async () => {
        calls += 1;

        return answer("list", {
          tasks: [taskOf({ description: "a daily note", recurring: true })],
        });
      },
      update: async () =>
        answer("update", {
          task: null,
          warning: null,
          readback: { action: "get", taskId: "task-1" },
        }),
      get: async () => answer("get", taskOf({ timezone: "Asia/Tokyo" })),
    });

    draw(wire.transport);
    await findRow();

    await user.click(screen.getByRole("button", { name: "Edit: Daily report" }));

    const timezone = screen.getByLabelText("Time zone (IANA)");
    await user.clear(timezone);
    await user.type(timezone, "Asia/Tokyo");
    await user.click(screen.getByRole("button", { name: "Save the changes" }));

    expect(await screen.findByText("Saved Daily report.")).toBeTruthy();

    // Only the changed field travels; the route builds the wire body from it.
    expect(wire.update).toHaveBeenCalledWith({ taskId: "task-1", timezone: "Asia/Tokyo" });
    // The write is followed by the read its receipt names, and then by a re-read
    // of the whole list, so the row the reader sees is the engine's answer.
    expect(wire.get).toHaveBeenCalledWith("task-1");
    expect(calls).toBe(2);
  });

  it("keeps the editor open when the route refuses the edit", async () => {
    const user = userEvent.setup();
    const wire = fakeTransport({
      list: async () => answer("list", { tasks: [taskOf({ description: "", recurring: true })] }),
      update: async () =>
        refusal("invalid-request", "an updated timezone must be an IANA zone name"),
    });

    draw(wire.transport);
    await findRow();

    await user.click(screen.getByRole("button", { name: "Edit: Daily report" }));

    const timezone = screen.getByLabelText("Time zone (IANA)");
    await user.clear(timezone);
    await user.type(timezone, "Mars/Olympus");
    await user.click(screen.getByRole("button", { name: "Save the changes" }));

    // The refusal is drawn with the route's own sentence, and the form stays open
    // so the reader can fix the one field that was refused.
    expect(await screen.findByText("an updated timezone must be an IANA zone name")).toBeTruthy();
    expect(screen.getByLabelText("Time zone (IANA)")).toBeTruthy();
  });

  it("draws the last run the engine projected, with its own failure sentence", async () => {
    const wire = fakeTransport({
      list: async () =>
        answer("list", {
          tasks: [
            taskOf({
              lastRunAt: "2026-12-05T01:00:00Z",
              lastOutcome: "failed",
              lastRunOutcome: "failed",
              lastRunError: "the runtime was not available",
              failedCount: 2,
            }),
          ],
        }),
    });

    draw(wire.transport);

    const row = await findRow();

    expect(within(row).getByText("Last run failed")).toBeTruthy();
    expect(within(row).getByText("the runtime was not available")).toBeTruthy();
    expect(within(row).getByText("2 failed run(s) counted on this task")).toBeTruthy();
  });
});
