/**
 * The notification service: five event plans, the merge window, the mute switch
 * and the button route, all against a recording editor double.
 *
 * Nothing here imports `vscode`: the two message calls, the command runner, the
 * mute reader and the clock are arguments, which is the only way the window
 * boundary and the mute default can be exercised without an editor.
 */

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  COMMAND_OPEN_CONVERSATION,
  COMMAND_OPEN_LOGS,
  COMMAND_OPEN_SCHEDULE,
  COMMAND_RECONNECT,
} from "../../shared/channels.js";
import { COMMAND_TAKE_OVER_HOME } from "../home-takeover-command.js";
import {
  COMMAND_OPEN_RELEASE_PAGE,
  createMuteReader,
  createNotificationService,
  DEFAULT_MERGE_WINDOW_MS,
  muteKeyFor,
  NOTIFICATION_KINDS,
  planFor,
  type NotificationEvent,
  type NotificationKind,
  type NotificationService,
  type NotificationWindowLike,
} from "../notifications.js";

/** One message the double was asked to show. */
interface Shown {
  readonly level: "info" | "warn";
  readonly message: string;
  readonly labels: readonly string[];
}

/** One command the double was asked to run. */
interface Executed {
  readonly command: string;
  readonly args: readonly unknown[];
}

/** The editor side of one case. */
interface Harness {
  readonly service: NotificationService;
  readonly shown: Shown[];
  readonly executed: Executed[];
  /** Move the injected clock. */
  advance(ms: number): void;
}

/**
 * Build a service over a recording window.
 *
 * @param options mute set, the labels the user "clicks", the window and clock
 * @returns the service and what it did
 */
function harness(
  options: {
    readonly muted?: readonly NotificationKind[];
    readonly answers?: readonly (string | undefined)[];
    readonly mergeWindowMs?: number;
  } = {},
): Harness {
  const shown: Shown[] = [];
  const executed: Executed[] = [];
  const answers = [...(options.answers ?? [])];
  const muted = new Set<NotificationKind>(options.muted ?? []);
  let clock = 1_000;

  const window: NotificationWindowLike = {
    showInformationMessage(message: string, ...items: string[]) {
      shown.push({ level: "info", message, labels: items });

      return Promise.resolve(answers.shift());
    },
    showWarningMessage(message: string, ...items: string[]) {
      shown.push({ level: "warn", message, labels: items });

      return Promise.resolve(answers.shift());
    },
  };

  const service = createNotificationService({
    window,
    isMuted: (kind) => muted.has(kind),
    executeCommand: (command, args) => {
      executed.push({ command, args });
    },
    now: () => clock,
    ...(options.mergeWindowMs === undefined ? {} : { mergeWindowMs: options.mergeWindowMs }),
  });

  return {
    service,
    shown,
    executed,
    advance: (ms) => {
      clock += ms;
    },
  };
}

/** One approval request waiting in a conversation. */
const APPROVAL: NotificationEvent = {
  kind: "approvalPending",
  agentId: "agent-1",
  conversationId: "conv-1",
  count: 2,
};

/** One failed scheduled run. */
const SCHEDULE_FAILED: NotificationEvent = {
  kind: "scheduleRunFailed",
  taskId: "task-1",
  taskName: "Nightly summary",
  outcome: "failed",
  reason: "the engine exited",
};

/** One finished dream run. */
const DREAM_COMPLETED: NotificationEvent = {
  kind: "dreamCompleted",
  agentId: "agent-1",
  conversationId: "conv-1",
  runId: "run-1",
};

/** One engine that stopped on its own. */
const ENGINE_CRASHED: NotificationEvent = { kind: "engineUnavailable", failure: "crash" };

/** One release a manual check found. */
const UPDATE_AVAILABLE: NotificationEvent = {
  kind: "updateAvailable",
  current: "1.0.0",
  latest: "1.2.0",
  pageUrl: "https://example.test/releases/latest",
};

describe("the five event families", () => {
  it("opens the conversation an approval request is waiting in", async () => {
    const case_ = harness({ answers: ["Open Conversation"] });

    const delivery = await case_.service.notify(APPROVAL);

    expect(case_.shown).toEqual([
      {
        level: "info",
        message: "2 approval requests are waiting for your answer.",
        labels: ["Open Conversation"],
      },
    ]);
    expect(delivery).toEqual({
      shown: true,
      choice: "Open Conversation",
      command: COMMAND_OPEN_CONVERSATION,
    });
    expect(case_.executed).toEqual([
      {
        command: COMMAND_OPEN_CONVERSATION,
        args: [{ agentId: "agent-1", conversationId: "conv-1" }],
      },
    ]);
  });

  it("opens the schedule page for a failed or skipped run", async () => {
    const case_ = harness({ answers: ["Open Schedule", "Open Schedule"] });

    await case_.service.notify(SCHEDULE_FAILED);

    expect(case_.shown[0]?.level).toBe("warn");
    expect(case_.shown[0]?.message).toBe('Scheduled task "Nightly summary" failed.');
    expect(case_.executed).toEqual([{ command: COMMAND_OPEN_SCHEDULE, args: [] }]);

    case_.advance(DEFAULT_MERGE_WINDOW_MS);

    const skipped = await case_.service.notify({ ...SCHEDULE_FAILED, outcome: "skipped" });

    expect(skipped.shown).toBe(true);
    expect(case_.shown).toHaveLength(2);
    expect(case_.shown[1]?.message).toBe('Scheduled task "Nightly summary" was skipped.');
    expect(case_.executed[1]?.command).toBe(COMMAND_OPEN_SCHEDULE);
  });

  it("opens the conversation a dream completed in", async () => {
    const case_ = harness({ answers: ["Open Conversation"] });

    await case_.service.notify(DREAM_COMPLETED);

    expect(case_.shown[0]).toEqual({
      level: "info",
      message: "A dream run completed.",
      labels: ["Open Conversation"],
    });
    expect(case_.executed[0]?.command).toBe(COMMAND_OPEN_CONVERSATION);
  });

  it("offers reconnect when the engine crashed or disconnected", async () => {
    const case_ = harness({ answers: ["Reconnect"] });

    await case_.service.notify(ENGINE_CRASHED);

    expect(case_.shown[0]?.level).toBe("warn");
    expect(case_.shown[0]?.message).toBe("The Haruyuki engine stopped unexpectedly.");
    expect(case_.executed).toEqual([{ command: COMMAND_RECONNECT, args: [] }]);
  });

  it("offers the release page when a manual check found a newer build", async () => {
    const case_ = harness({ answers: ["Open Release Page"] });

    await case_.service.notify(UPDATE_AVAILABLE);

    expect(case_.shown[0]?.message).toBe("Haruyuki 1.2.0 is available; this build is 1.0.0.");
    expect(case_.executed).toEqual([
      { command: COMMAND_OPEN_RELEASE_PAGE, args: ["https://example.test/releases/latest"] },
    ]);
  });
});

describe("the action every plan names", () => {
  it("names the commands each family offers, and every label", () => {
    const cases: readonly (readonly [NotificationKind, NotificationEvent])[] = [
      ["approvalPending", APPROVAL],
      ["scheduleRunFailed", SCHEDULE_FAILED],
      ["dreamCompleted", DREAM_COMPLETED],
      ["engineUnavailable", ENGINE_CRASHED],
      ["updateAvailable", UPDATE_AVAILABLE],
    ];
    const commands = new Map<NotificationKind, readonly string[]>([
      ["approvalPending", [COMMAND_OPEN_CONVERSATION]],
      ["scheduleRunFailed", [COMMAND_OPEN_SCHEDULE]],
      ["dreamCompleted", [COMMAND_OPEN_CONVERSATION]],
      // The crash and the disconnect offer the recoverable step and the one that
      // explains a failure retrying cannot fix.
      ["engineUnavailable", [COMMAND_RECONNECT, COMMAND_OPEN_LOGS]],
      ["updateAvailable", [COMMAND_OPEN_RELEASE_PAGE]],
    ]);

    for (const [kind, event] of cases) {
      const plan = planFor(event);

      expect(plan.actions.length).toBeGreaterThanOrEqual(1);
      expect(plan.actions.map((action) => action.command)).toEqual(commands.get(kind));
      expect(plan.actions.every((action) => action.label.length > 0)).toBe(true);
    }
  });

  it("offers the takeover, not a retry, when another shell took the home", () => {
    // Reconnecting would start an engine the other shell's claim refuses again,
    // so the two answers are the takeover and the log.
    const plan = planFor({ kind: "engineUnavailable", failure: "disconnected", takenOver: true });

    expect(plan.actions.map((action) => action.command)).toEqual([
      COMMAND_TAKE_OVER_HOME,
      COMMAND_OPEN_LOGS,
    ]);
  });

  it("resolves its copy from the catalogue when the shell supplies one", () => {
    // A key the catalogue carries wins over the module's English default, which
    // is what a translated editor must see.
    const plan = planFor(ENGINE_CRASHED, (key) =>
      key === "common.notifications.engineCrashed" ? "Der Motor ist ausgefallen." : undefined,
    );

    expect(plan.message).toBe("Der Motor ist ausgefallen.");
    // A key the catalogue does not answer keeps the English default rather than
    // printing the key.
    expect(plan.actions[0]?.label).toBe("Reconnect");
  });
});

describe("the merge window", () => {
  it("folds a burst for one target into the message already shown", async () => {
    const case_ = harness({ mergeWindowMs: 1_000 });

    const first = await case_.service.notify(APPROVAL);
    const second = await case_.service.notify({ ...APPROVAL, count: 3 });
    const third = await case_.service.notify({ ...APPROVAL, count: 4 });

    expect(first.shown).toBe(true);
    expect(second).toEqual({ shown: false, reason: "merged", occurrences: 2 });
    expect(third).toEqual({ shown: false, reason: "merged", occurrences: 3 });
    expect(case_.shown).toHaveLength(1);
    expect(case_.service.latest("approvalPending")?.occurrences).toBe(3);
  });

  it("shows again once the window has passed, and starts a new count", async () => {
    const case_ = harness({ mergeWindowMs: 1_000 });

    await case_.service.notify(APPROVAL);
    case_.advance(1_000);

    const again = await case_.service.notify(APPROVAL);

    expect(again).toEqual({ shown: true, choice: null, command: null });
    expect(case_.shown).toHaveLength(2);
  });

  it("does not merge events aimed at different targets", async () => {
    const case_ = harness({ mergeWindowMs: 1_000 });

    await case_.service.notify(APPROVAL);
    await case_.service.notify({ ...APPROVAL, conversationId: "conv-2" });

    expect(case_.shown).toHaveLength(2);
  });

  it("has a window long enough to fold a burst", () => {
    expect(DEFAULT_MERGE_WINDOW_MS).toBeGreaterThanOrEqual(5_000);
  });
});

describe("the mute switch", () => {
  it("suppresses the message but keeps the record a surface can read", async () => {
    const case_ = harness({ muted: ["approvalPending"] });

    const delivery = await case_.service.notify(APPROVAL);

    expect(delivery).toEqual({ shown: false, reason: "muted", occurrences: 1 });
    expect(case_.shown).toHaveLength(0);
    expect(case_.service.latest("approvalPending")).toMatchObject({
      kind: "approvalPending",
      target: "conv-1",
      occurrences: 1,
      reportedCount: 2,
      muted: true,
    });
    expect(case_.service.snapshot()).toHaveLength(1);
  });

  it("reads one contributed key per family and defaults to not muted", () => {
    const values = new Map<string, boolean>([["haruyuki.notifications.engineUnavailable", true]]);
    const read = createMuteReader((key, fallback) => values.get(key) ?? fallback);

    expect(read("engineUnavailable")).toBe(true);
    expect(read("approvalPending")).toBe(false);
    expect(muteKeyFor("updateAvailable")).toBe("haruyuki.notifications.updateAvailable");
  });

  it("is contributed for every family, defaulting to not muted", () => {
    const manifest = JSON.parse(
      readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
    ) as {
      readonly contributes: {
        readonly configuration: {
          readonly properties: Readonly<
            Record<string, { readonly type: string; readonly default: unknown }>
          >;
        };
      };
    };
    const properties = manifest.contributes.configuration.properties;

    for (const kind of NOTIFICATION_KINDS) {
      const entry = properties[muteKeyFor(kind)];

      expect(entry?.type).toBe("boolean");
      expect(entry?.default).toBe(false);
    }
  });
});

describe("the button route", () => {
  it("runs no command when the message is dismissed or an unknown label arrives", async () => {
    const dismissed = harness();
    const unknown = harness({ answers: ["Not a button"] });

    expect(await dismissed.service.notify(ENGINE_CRASHED)).toEqual({
      shown: true,
      choice: null,
      command: null,
    });
    expect(await unknown.service.notify(ENGINE_CRASHED)).toEqual({
      shown: true,
      choice: "Not a button",
      command: null,
    });
    expect(dismissed.executed).toHaveLength(0);
    expect(unknown.executed).toHaveLength(0);
  });

  it("tells a subscriber when the record set moves", async () => {
    const case_ = harness({ muted: ["engineUnavailable"] });
    let changes = 0;
    const stop = case_.service.subscribe(() => {
      changes += 1;
    });

    await case_.service.notify(ENGINE_CRASHED);
    stop();
    await case_.service.notify(ENGINE_CRASHED);

    expect(changes).toBe(1);
  });
});
