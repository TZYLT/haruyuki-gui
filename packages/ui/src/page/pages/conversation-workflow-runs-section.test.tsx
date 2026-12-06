// @vitest-environment jsdom
/**
 * The footer strip that names this conversation's workflow runs.
 *
 * Every case mounts the real conversation page and reads the real footer, the
 * same way the queued line's file does. The component is small; the defects worth
 * preventing are in the page: a strip drawn for another conversation's reading, a
 * terminal status drawn as a page label instead of the engine's word, a failure
 * sentence drawn over rows it did not produce, a control that would invite a press
 * no capability answers, or a closed row dressed as a finished one.
 *
 * The facts that cannot be faked by a plausible-looking strip:
 *
 * - **no reading draws nothing**, and so does a reading that names another pair:
 *   absent is not empty, and another conversation's work is not this one's;
 * - **the row is the engine's**: its status word -- a terminal one included --
 *   description and counters are drawn verbatim, and the counters are labelled
 *   as what the engine reported (agents scheduled so far, not a planned total);
 * - **an empty reading draws nothing**: no row, no sentence, no heading -- the
 *   same absence a missing reading draws, and never a line saying the engine
 *   lists no runs;
 * - **a failed read speaks**: the sentence the read layer carried is drawn, and
 *   it never appears as "no runs";
 * - **the window is gone from the strip**: a disappeared run is named under "No
 *   longer listed" with no retention window beside it, so two readings that
 *   differ only in the reported window draw the same notice;
 * - **a disappearance is news**: the run's description survives and no word in
 *   the strip says the run completed or failed;
 * - **nothing acts on the engine**: no link, field or focusable row -- starting,
 *   stopping and deleting a run have no command on this side of the wire, so such
 *   an affordance would be a lie about a capability. The one control closes the
 *   row it names, on this page only, and sends nothing;
 * - **a closed row is not a finished one**: dismissing a run drops its row and
 *   never dresses it as completed, failed or no longer listed, and a fresh mount
 *   shows it again because nothing was persisted;
 * - **a stale reading is dropped**: after the page moves to another
 *   conversation, the previous conversation's disappeared run is not reported
 *   under the new one.
 */

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import {
  ConversationTransportProvider,
  UNAVAILABLE_TRANSPORT,
  type ConversationTransport,
} from "../conversation-transport.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import type { PageProps } from "../types.js";

import { conversationPage, type ConversationPageProps } from "./conversation.js";
import type { ConversationWorkflowRun, WorkflowRunsReading } from "./conversation-workflow-runs.js";
import { ConversationWorkflowRuns } from "./conversation-workflow-runs-section.js";

/** The page as the host mounts it. */
const Page = conversationPage.component as unknown as (
  props: ConversationPageProps,
) => React.ReactElement;

/** The ids the page is opened with. */
const AGENT_ID = "agent-1";
const CONVERSATION_ID = "conv-1";
const OTHER_CONVERSATION_ID = "conv-2";

/** A feed with nothing in it, as a conversation that just started. */
const FEED: ConversationFeedValue = {
  status: "ready",
  blocks: [],
  hasMore: false,
  loadOlder: async () => undefined,
  reload: async () => undefined,
  error: null,
};

/**
 * The page props for one conversation, as a host mounts the page.
 *
 * @param conversationId the conversation the pane shows
 * @param params the params to use instead, when a case varies them
 * @returns the props
 */
function pageProps(conversationId: string, params?: PageProps["params"]): PageProps {
  return {
    instanceId: "instance-1",
    params: params ?? { conversationId, agentId: AGENT_ID },
    active: true,
    visible: true,
    setTitle: () => undefined,
    setBadge: () => undefined,
    openPage: () => "next",
    close: () => undefined,
  };
}

/** One run, as the core reader projects it. */
function run(
  processId: string,
  overrides: Partial<ConversationWorkflowRun> = {},
): ConversationWorkflowRun {
  return {
    processId,
    status: "running",
    description: `audit ${processId}`,
    startedAtMs: 1_000,
    progress: {
      agentsTotal: 6,
      agentsDone: 3,
      agentsFailed: 1,
      agentsRunning: 2,
      totalTokens: 1_234,
    },
    ...overrides,
  };
}

/**
 * One reading for a pair.
 *
 * @param runs the runs the reading carried
 * @param scope the pair the reading names
 * @param retentionMs the window the engine reported on the answer
 * @returns the reading
 */
function reading(
  runs: readonly ConversationWorkflowRun[],
  scope: { agentId: string; conversationId: string } = {
    agentId: AGENT_ID,
    conversationId: CONVERSATION_ID,
  },
  retentionMs: number | null = 300_000,
): WorkflowRunsReading {
  return { ...scope, home: "C:\\homes\\main", generation: 4, retentionMs, runs };
}

/**
 * The page element a host would mount.
 *
 * @param value the reading, or `undefined` when the host has none
 * @param conversationId the conversation the pane shows
 * @param params the params to use instead, when a case varies them
 * @param failure the sentence a failed read stated, when the case has one
 * @returns the element
 */
function pageElement(
  value: WorkflowRunsReading | null | undefined,
  conversationId = CONVERSATION_ID,
  params?: PageProps["params"],
  failure?: string | null,
) {
  return (
    <LocaleProvider locale="en">
      <ConversationFeedProvider value={FEED}>
        <Page
          {...pageProps(conversationId, params)}
          {...(value === undefined ? {} : { workflowRuns: value })}
          {...(failure === undefined ? {} : { workflowRunsFailure: failure })}
        />
      </ConversationFeedProvider>
    </LocaleProvider>
  );
}

/** The strip, when the page drew one. */
function strip(): HTMLElement | null {
  return screen.queryByTestId("conversation-workflow-runs");
}

/** The run rows the strip drew. */
function rows(): HTMLElement[] {
  return screen.queryAllByTestId("conversation-workflow-run");
}

describe("a page the host has not answered for", () => {
  it("draws no strip at all", () => {
    render(pageElement(undefined));

    // Absent is not empty: a page with no reading knows nothing about runs, and
    // a strip claiming there are none would be the page inventing an answer.
    expect(strip()).toBeNull();
  });

  it("draws no strip for another conversation's reading", () => {
    render(
      pageElement(
        reading([run("wf-other")], { agentId: AGENT_ID, conversationId: OTHER_CONVERSATION_ID }),
      ),
    );

    // A reading that names another pair is not this page's answer, whatever it
    // says. Two panes of one window must never trade rows.
    expect(strip()).toBeNull();
    expect(screen.queryByText("audit wf-other")).toBeNull();
  });

  it("draws no strip when the page names no pair to attribute a run to", () => {
    // A pane whose params pin a conversation but no owner carries only the id.
    // The engine attributes a run to a pair, so a strip drawn here would be
    // guessing the other half.
    render(
      pageElement(reading([run("wf-1")]), CONVERSATION_ID, { conversationId: CONVERSATION_ID }),
    );

    expect(strip()).toBeNull();
  });
});

describe("a conversation with retained workflow runs", () => {
  it("draws one row per run the engine listed", () => {
    render(pageElement(reading([run("wf-1"), run("wf-2", { description: "second audit" })])));

    const drawn = rows();

    expect(drawn).toHaveLength(2);
    expect(drawn.map((row) => row.getAttribute("data-process-id"))).toEqual(["wf-1", "wf-2"]);
    expect(screen.getByText("Workflow runs in this conversation")).toBeDefined();
  });

  it("draws the engine's own status word rather than a page label", () => {
    render(pageElement(reading([run("wf-1")])));

    expect(rows()[0]?.getAttribute("data-status")).toBe("running");
  });

  it("draws a finished run with the engine's terminal status", () => {
    // The read is the engine's registry: a finished run stays listed for the
    // window it reports, so its terminal status reaches this page as an ordinary
    // reading and must be drawn, not suppressed or mapped.
    render(
      pageElement(
        reading([run("wf-1", { status: "completed" }), run("wf-2", { status: "failed" })]),
      ),
    );

    expect(rows().map((row) => row.getAttribute("data-status"))).toEqual(["completed", "failed"]);
    expect(screen.getByTestId("conversation-workflow-runs").textContent).toContain("completed");
  });

  it("draws the counters the engine reported, labelled as what they are", () => {
    render(pageElement(reading([run("wf-1")])));

    const row = rows()[0];

    expect(row).toBeDefined();
    if (row === undefined) throw new Error("no run row was drawn");

    const counters =
      within(row).getByTestId("conversation-workflow-run-progress").textContent ?? "";

    expect(counters).toContain("done 3");
    expect(counters).toContain("running 2");
    expect(counters).toContain("failed 1");
    // "scheduled so far" is the engine's semantic: the total is workers scheduled
    // so far, not a planned figure the page could call a percentage of.
    expect(counters).toContain("scheduled so far 6");
    expect(within(row).getByTestId("conversation-workflow-run-tokens").textContent).toContain(
      "1234",
    );
  });

  it("says so when the engine reported no counters", () => {
    render(pageElement(reading([run("wf-1", { progress: null })])));

    const row = rows()[0];

    expect(row).toBeDefined();
    if (row === undefined) throw new Error("no run row was drawn");

    expect(within(row).getByTestId("conversation-workflow-run-progress").textContent).toBe(
      "the engine reported no progress for this run",
    );
  });

  it("carries the pair, home and connection generation the reading was made for", () => {
    render(pageElement(reading([run("wf-1")])));

    const drawn = strip();

    expect(drawn?.getAttribute("data-agent-id")).toBe(AGENT_ID);
    expect(drawn?.getAttribute("data-conversation-id")).toBe(CONVERSATION_ID);
    expect(drawn?.getAttribute("data-home")).toBe("C:\\homes\\main");
    expect(drawn?.getAttribute("data-generation")).toBe("4");
  });

  it("names the pair it was read for, so the attribution is on screen too", () => {
    render(pageElement(reading([run("wf-1")])));

    const attribution = screen.getByTestId("conversation-workflow-runs-attribution");

    expect(attribution.textContent).toContain(AGENT_ID);
    expect(attribution.textContent).toContain(CONVERSATION_ID);
    expect(attribution.textContent).toContain("C:\\homes\\main");
    expect(attribution.textContent).toContain("4");
  });
});

describe("a run the engine no longer lists", () => {
  it("is reported as no longer listed, with the description the last reading had", () => {
    const { rerender } = render(
      pageElement(reading([run("wf-1"), run("wf-2", { description: "second audit" })])),
    );

    rerender(pageElement(reading([run("wf-1")])));

    const notice = screen.getByTestId("conversation-workflow-runs-vanished");

    expect(within(notice).getByText("second audit")).toBeDefined();
    expect(within(notice).getByText("No longer listed")).toBeDefined();
  });

  it("does not claim the run completed or failed", () => {
    const { rerender } = render(pageElement(reading([run("wf-1")])));

    rerender(pageElement(reading([])));

    const drawn = strip();
    const text = drawn?.textContent ?? "";

    expect(drawn).not.toBeNull();
    // A run that left the list may have aged out, been stopped, or been cleared
    // by an engine restart, and this page cannot say which. The notice states
    // only that it is no longer listed; neither ending may be attributed to it.
    expect(text).not.toMatch(/\bcompleted\b/i);
    expect(text).not.toMatch(/\bsucceeded\b/i);
    expect(text).toContain("No longer listed");
    expect(text).toContain("audit wf-1");
  });

  it("states the disappearance and nothing about the window", () => {
    const { rerender } = render(pageElement(reading([run("wf-1")], undefined, 300_000)));

    rerender(pageElement(reading([], undefined, 300_000)));

    const notice = screen.getByTestId("conversation-workflow-runs-vanished");
    const text = notice.textContent ?? "";

    // The notice survives because a run that left the list is news about
    // something that existed. The retention window is not: it is the persistent
    // empty-state line this strip no longer prints, so the notice keeps the
    // heading and the description and explains nothing.
    expect(text).toContain("No longer listed");
    expect(notice.querySelectorAll("p")).toHaveLength(1);
    expect(text).not.toMatch(/minute|second/i);
    expect(within(notice).queryByTestId("conversation-workflow-runs-retention")).toBeNull();
  });

  it("says the same thing whatever window the frame carried", () => {
    // The sentence that named the window is gone, so two readings that differ
    // only in the reported window must draw the same notice.
    const first = render(pageElement(reading([run("wf-1")], undefined, 300_000)));

    first.rerender(pageElement(reading([], undefined, 300_000)));
    const oneWindow = strip()?.textContent;

    first.unmount();

    const second = render(pageElement(reading([run("wf-1")], undefined, 90_000)));

    second.rerender(pageElement(reading([], undefined, 90_000)));

    expect(strip()?.textContent).toBe(oneWindow);
  });

  it("keeps the vanished entry out of the run rows", () => {
    const { rerender } = render(pageElement(reading([run("wf-1")])));

    rerender(pageElement(reading([])));

    // A disappeared run is not a run row: it has no engine status and no
    // counters, and drawing it as one would be the page filling in the gaps.
    expect(rows()).toHaveLength(0);
  });

  it("draws nothing once the host stops handing over a reading", () => {
    const { rerender } = render(pageElement(reading([run("wf-1")])));

    rerender(pageElement(null));

    // The notice's sentence is a claim about what the engine lists now. With no
    // reading there is nothing that claim could rest on.
    expect(strip()).toBeNull();
  });

  it("draws nothing for a disappearance while the host has no reading", () => {
    const { rerender } = render(pageElement(reading([run("wf-1")])));

    rerender(pageElement(reading([])));

    expect(screen.getByTestId("conversation-workflow-runs-vanished")).toBeDefined();

    rerender(pageElement(null));

    expect(strip()).toBeNull();
  });

  it("does not report the previous conversation's disappeared run under the new one", () => {
    const { rerender } = render(pageElement(reading([run("wf-1")])));

    // The engine's next reading for this conversation lists nothing, so the run's
    // disappearance is on screen...
    rerender(pageElement(reading([])));

    expect(screen.getByTestId("conversation-workflow-runs-vanished")).toBeDefined();

    // ...and the reader switches pane to another conversation. Nothing read under
    // the first conversation may be reported under the second: the new pane's own
    // empty answer draws nothing, and the old run's disappearance is not carried
    // over.
    rerender(
      pageElement(
        reading([], { agentId: AGENT_ID, conversationId: OTHER_CONVERSATION_ID }),
        OTHER_CONVERSATION_ID,
      ),
    );

    // Neither the first pane's notice nor a line about the new pane's silence:
    // an empty list draws nothing, so there is no strip to attribute at all.
    expect(strip()).toBeNull();
    expect(screen.queryByTestId("conversation-workflow-runs-vanished")).toBeNull();
    expect(screen.queryByText("audit wf-1")).toBeNull();
    expect(screen.queryByTestId("conversation-workflow-runs-empty")).toBeNull();
  });
});

describe("a conversation the engine lists nothing for", () => {
  it("draws nothing at all, not even a line saying so", () => {
    render(pageElement(reading([])));

    // The engine listing no run is not news. A footer strip that says so on every
    // quiet conversation is a line the reader learns to skip, so the page draws
    // the same nothing it draws when the host has no answer.
    expect(strip()).toBeNull();
    expect(screen.queryByTestId("conversation-workflow-runs-empty")).toBeNull();
    expect(screen.queryByText(/lists no runs/i)).toBeNull();
    expect(screen.queryByText("Workflow runs in this conversation")).toBeNull();
    expect(rows()).toHaveLength(0);
  });

  it("draws nothing whatever window the frame carried", () => {
    // The sentence used to name the window the read was told. With the sentence
    // gone, neither the window nor its absence may bring a line back.
    for (const retentionMs of [300_000, 90_000, null]) {
      const drawn = render(pageElement(reading([], undefined, retentionMs)));

      expect(strip(), String(retentionMs)).toBeNull();

      drawn.unmount();
    }
  });

  it("draws nothing for an empty list in a conversation that never listed a run", () => {
    // The quiet case from a cold start, as distinct from a conversation whose run
    // has just vanished: same absence on screen, and neither is a sentence.
    const { rerender } = render(pageElement(reading([])));

    expect(strip()).toBeNull();

    rerender(pageElement(reading([])));

    expect(strip()).toBeNull();
  });
});

describe("a read that failed", () => {
  it("draws nothing at all in the footer", () => {
    // The real-machine shape: the engine has not become ready, so there is no
    // reading and no run, and the read layer stated the reason. The strip used to
    // draw its heading above that sentence -- two lines of chrome in a footer for
    // a conversation with nothing run in it. The footer shows actual runs, so it
    // draws nothing; the sentence is stated by `/maintenance workflows`, which
    // reports a refused read in the engine's own words.
    render(pageElement(null, CONVERSATION_ID, undefined, "the engine has not become ready"));

    expect(strip()).toBeNull();
    expect(screen.queryByText("Workflow runs in this conversation")).toBeNull();
    expect(screen.queryByText("the engine has not become ready")).toBeNull();
    expect(rows()).toHaveLength(0);
  });

  it("draws nothing for a classified sentence either", () => {
    render(pageElement(null, CONVERSATION_ID, undefined, "The workflow runs could not be read."));

    expect(strip()).toBeNull();
    expect(screen.queryByText("The workflow runs could not be read.")).toBeNull();
  });

  it("still draws the rows when a stale failure sentence arrives with them", () => {
    // A reading and a failure are never both this page's answer, but a host that
    // hands over a sentence anyway must not have the footer hide real runs for it
    // -- and the sentence does not appear over rows it did not produce.
    render(pageElement(reading([run("wf-1")]), CONVERSATION_ID, undefined, "a stale sentence"));

    expect(rows()).toHaveLength(1);
    expect(screen.queryByText("a stale sentence")).toBeNull();
  });

  it("draws nothing when neither an answer nor a failure arrived", () => {
    render(pageElement(null));

    expect(strip()).toBeNull();
  });

  it("keeps the heading when the strip still has a row to head", () => {
    // The heading is owed to a list, so it comes back with one.
    render(pageElement(reading([run("wf-1")])));

    const drawn = strip();

    expect(screen.getByText("Workflow runs in this conversation")).toBeDefined();
    expect(drawn?.getAttribute("data-state")).toBe("listed");
    expect(rows()).toHaveLength(1);
  });
});

describe("the strip is a reading with one local control", () => {
  it("carries no control that would act on the engine", () => {
    render(pageElement(reading([run("wf-1"), run("wf-2")])));

    const drawn = strip();

    expect(drawn).not.toBeNull();
    if (drawn === null) throw new Error("no strip was drawn");

    // Start, stop and delete are not built and have no command on this side of
    // the wire, so no link, field, tabindex or role=button appears here. The rows
    // are not clickable either: a press on the row itself would invite an action
    // the page cannot take.
    expect(drawn.querySelectorAll("a, input, select, textarea")).toHaveLength(0);
    expect(drawn.querySelector('[role="button"]')).toBeNull();
    expect(drawn.querySelector("[tabindex]")).toBeNull();
    expect(drawn.getAttribute("role")).toBeNull();
    expect(
      drawn.querySelectorAll("[data-testid='conversation-workflow-run'] [onclick]"),
    ).toHaveLength(0);

    // The one pressable thing is the row's close control, and it is a real button
    // with a name that says which row it closes. Anything more would be an
    // affordance the engine cannot answer.
    const controls = drawn.querySelectorAll("button");
    expect(controls).toHaveLength(2);
    for (const control of Array.from(controls)) {
      expect(control.getAttribute("type")).toBe("button");
      expect(control.getAttribute("aria-label")).toMatch(/^Dismiss audit wf-/);
    }
  });

  it("is a section of the footer, not a dialog or a panel over the page", () => {
    render(pageElement(reading([run("wf-1")])));

    expect(strip()?.tagName).toBe("SECTION");
  });
});

describe("a host that replaces the sentences", () => {
  it("draws the replacement, so the keys can move into a catalogue later", () => {
    render(
      <ConversationWorkflowRuns
        reading={reading([run("wf-1")])}
        conversation={{ agentId: AGENT_ID, conversationId: CONVERSATION_ID }}
        copy={{ "page.conversation.workflowRunsTitle": "Werkstrom-lopende" }}
      />,
    );

    expect(screen.getByText("Werkstrom-lopende")).toBeDefined();
    // The unsupplied keys keep their English defaults, so a host replacing one
    // sentence does not blank the rest.
    expect(screen.getByTestId("conversation-workflow-run-tokens").textContent).toContain("tokens");
    expect(screen.queryByText("Workflow runs in this conversation")).toBeNull();
  });
});

describe("a run the reader closes by hand", () => {
  it("drops the row it closes and leaves the other rows alone", async () => {
    const user = userEvent.setup();

    render(pageElement(reading([run("wf-1"), run("wf-2", { description: "second audit" })])));

    expect(rows()).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "Dismiss audit wf-1" }));

    // One row goes. The reader closed one run, not the strip: the other run is
    // still an ordinary reading of this conversation.
    expect(rows()).toHaveLength(1);
    expect(rows()[0]?.getAttribute("data-process-id")).toBe("wf-2");
    expect(screen.queryByText("audit wf-1")).toBeNull();
  });

  it("draws nothing at all once every run is closed", async () => {
    const user = userEvent.setup();

    render(pageElement(reading([run("wf-1")])));

    await user.click(screen.getByRole("button", { name: "Dismiss audit wf-1" }));

    // A footer strip with no row left has nothing to report. Drawing a heading
    // over an empty list would be the empty-state line this strip refuses.
    expect(strip()).toBeNull();
  });

  it("does not dress the closed run as finished, failed or no longer listed", async () => {
    const user = userEvent.setup();

    render(pageElement(reading([run("wf-1"), run("wf-2")])));

    await user.click(screen.getByRole("button", { name: "Dismiss audit wf-1" }));

    const text = strip()?.textContent ?? "";

    // A dismissal is the reader's own act, not a fact about the run. The strip
    // may not imply the engine finished it, stopped it, or dropped it.
    expect(text).not.toMatch(/\bcompleted\b/i);
    expect(text).not.toMatch(/\bsucceeded\b/i);
    expect(screen.queryByTestId("conversation-workflow-runs-vanished")).toBeNull();
  });

  it("sends nothing and calls no engine verb when a run is closed", async () => {
    const user = userEvent.setup();
    const sent: unknown[] = [];
    const transport: ConversationTransport = {
      ...UNAVAILABLE_TRANSPORT,
      conversationId: CONVERSATION_ID,
      send: (text: string) => {
        sent.push({ verb: "send", text });
        return Promise.resolve({ kind: "failed", reason: "no engine" } as const);
      },
      stop: () => {
        sent.push({ verb: "stop" });
      },
      compact: {
        prepare: () => {
          sent.push({ verb: "compact.prepare" });
          return Promise.resolve({
            step: "failed",
            reason: "no engine",
          }) as never;
        },
        commit: () => {
          sent.push({ verb: "compact.commit" });
          return Promise.resolve({ step: "failed", reason: "no engine" }) as never;
        },
        cancel: () => {
          sent.push({ verb: "compact.cancel" });
          return Promise.resolve({ step: "failed", reason: "no engine" }) as never;
        },
      },
    };

    render(
      <LocaleProvider locale="en">
        <ConversationTransportProvider value={transport}>
          <ConversationFeedProvider value={FEED}>
            <Page {...pageProps(CONVERSATION_ID)} workflowRuns={reading([run("wf-1")])} />
          </ConversationFeedProvider>
        </ConversationTransportProvider>
      </LocaleProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Dismiss audit wf-1" }));

    // Closing a row is a view concern. There is no capability on this side of
    // the wire that closes a run, so the control must not pretend there is one.
    expect(sent).toEqual([]);
  });

  it("keeps the dismissal to the conversation it was made in", async () => {
    const user = userEvent.setup();
    const { rerender } = render(pageElement(reading([run("wf-1")])));

    await user.click(screen.getByRole("button", { name: "Dismiss audit wf-1" }));
    expect(strip()).toBeNull();

    // The reader switches pane. The next conversation's rows were never
    // dismissed by anyone, so its run is drawn again.
    rerender(
      pageElement(
        reading([run("wf-other")], { agentId: AGENT_ID, conversationId: OTHER_CONVERSATION_ID }),
        OTHER_CONVERSATION_ID,
      ),
    );

    expect(rows()).toHaveLength(1);
    expect(rows()[0]?.getAttribute("data-process-id")).toBe("wf-other");
  });

  it("shows the run again when the page is reopened", async () => {
    const user = userEvent.setup();
    const first = render(pageElement(reading([run("wf-1")])));

    await user.click(screen.getByRole("button", { name: "Dismiss audit wf-1" }));
    expect(strip()).toBeNull();

    first.unmount();

    // Nothing is persisted beyond the mounted page: reopening the conversation
    // shows the run again. That is the honest behaviour, because the engine
    // still lists the run and the page may not claim otherwise once it is fresh.
    render(pageElement(reading([run("wf-1")])));

    expect(rows()).toHaveLength(1);
  });

  it("still reports the engine dropping a run the reader had closed", async () => {
    const user = userEvent.setup();
    const { rerender } = render(pageElement(reading([run("wf-1"), run("wf-2")])));

    await user.click(screen.getByRole("button", { name: "Dismiss audit wf-1" }));
    expect(rows()).toHaveLength(1);

    // The engine stops listing the closed run. The notice is the page's account of
    // what the engine did, drawn from the engine's own readings, so a private view
    // act does not rewrite it: suppressing the name here would let the page say
    // nothing vanished when something did.
    rerender(pageElement(reading([run("wf-2")])));

    const notice = screen.getByTestId("conversation-workflow-runs-vanished");

    expect(within(notice).getByText("audit wf-1")).toBeDefined();
    // The row itself is still closed, and the notice still is not a row.
    expect(rows()).toHaveLength(1);
    expect(rows()[0]?.getAttribute("data-process-id")).toBe("wf-2");
  });
});
