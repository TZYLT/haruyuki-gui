/**
 * Where the two injected sections sit on the page, and what the page does when a
 * host has not supplied them.
 *
 * The page's rule is that every injected section draws nothing for its own
 * `hidden` arm, and that an absent injection is the same thing: a shell that has
 * not wired a route yet still mounts a page, and that page must not draw a section
 * it has no reading for. These cases pin that rule for the quota and pending
 * sections, place them beside the sections that already existed, and check that
 * the compaction entry is still drawn after them - the entry's behaviour is the
 * delivered panel's, and adding sections must not move or replace it.
 */

// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import type { PageProps } from "../types.js";

import type {
  ContextCompactionEntry,
  ContextPageInjection,
  ContextPageView,
  UsageState,
} from "./contract.js";
import { ContextPage } from "./page.js";
import type { ContextPendingState } from "./pending.js";
import { ContextPageProvider } from "./provider.js";
import type { ContextQuotaState } from "./quota.js";

/** The page props the frame would pass; `params` is replaced per test. */
const PAGE_PROPS: PageProps = {
  instanceId: "context-1",
  params: {},
  active: true,
  visible: true,
  setTitle: () => {},
  setBadge: () => {},
  openPage: () => "id",
  close: () => {},
};

/** One ready view. */
const VIEW: ContextPageView = {
  tokens: 120,
  limit: 400,
  source: "agent-config",
  percentage: 30,
  parts: { system: 40, tools: 10, messages: 60 },
  estimated: false,
};

/** One quota reading with one measured window. */
const QUOTA: ContextQuotaState = {
  status: "ready",
  reading: {
    providerName: "chatgpt",
    planType: "plus",
    limitReached: false,
    rateLimitReachedType: null,
    primary: {
      label: "5h",
      usedPercent: 58,
      windowDurationMins: 300,
      resetsAt: 1767225600,
    },
    secondary: null,
    additional: [],
    credits: null,
    individualLimit: null,
  },
};

/** One report with a waiting tool change. */
const PENDING: ContextPendingState = {
  status: "report",
  report: {
    hasSnapshot: true,
    hasPending: true,
    memoryReachable: true,
    dirty: false,
    tools: { changed: true, added: ["shell"], removed: [] },
  },
};

/**
 * The injection a host with every route wired supplies.
 *
 * @param overrides fields to replace
 * @returns the injection
 */
function injection(overrides: Partial<ContextPageInjection> = {}): ContextPageInjection {
  return {
    reading: { status: "ready", view: VIEW },
    usage: { status: "hidden" } satisfies UsageState,
    quota: QUOTA,
    pending: PENDING,
    compaction: null,
    ...overrides,
  };
}

/**
 * Render the page inside its injection boundary.
 *
 * @param subject the injection to hand over
 * @returns the render result
 */
function renderPage(subject: ContextPageInjection) {
  return render(
    <LocaleProvider locale="en">
      <ContextPageProvider value={subject}>
        <ContextPage {...PAGE_PROPS} />{" "}
      </ContextPageProvider>
    </LocaleProvider>,
  );
}

describe("the context page's quota and pending sections", () => {
  it("draws both sections for a ready reading when the host supplied them", () => {
    renderPage(injection());

    expect(screen.getByTestId("context-quota")).toBeTruthy();
    expect(screen.getByTestId("context-pending")).toBeTruthy();
  });

  it("draws neither when the host supplied no state at all", () => {
    renderPage(injection({ quota: undefined, pending: undefined }));

    expect(screen.queryByTestId("context-quota")).toBeNull();
    expect(screen.queryByTestId("context-pending")).toBeNull();
    // The sections that already existed are still drawn: an absent injection hides
    // its own section, not the page.
    expect(screen.getByTestId("context-share")).toBeTruthy();
  });

  it("draws neither when the host supplied the hidden arm", () => {
    renderPage(injection({ quota: { status: "hidden" }, pending: { status: "hidden" } }));

    expect(screen.queryByTestId("context-quota")).toBeNull();
    expect(screen.queryByTestId("context-pending")).toBeNull();
  });

  it("draws the quota section beside the cost section for a tab with no conversation", () => {
    renderPage(
      injection({
        reading: { status: "empty" },
        conversation: "none",
      }),
    );

    expect(screen.getByTestId("context-empty")).toBeTruthy();
    expect(screen.getByTestId("context-quota")).toBeTruthy();
    expect(screen.getByTestId("context-pending")).toBeTruthy();
  });

  it("keeps the quota section off a conversation's empty reading", () => {
    renderPage(injection({ reading: { status: "empty" }, conversation: "named" }));

    // The quota is the account's, so a tab that names a conversation and reported
    // no figures about it draws neither the cost nor the quota - and the pending
    // report, which is about that conversation, is still drawn.
    expect(screen.queryByTestId("context-quota")).toBeNull();
    expect(screen.getByTestId("context-pending")).toBeTruthy();
  });

  it("still draws the compaction entry, after the new sections", () => {
    const open = vi.fn();
    const compaction: ContextCompactionEntry = { open };

    renderPage(injection({ compaction }));

    expect(screen.getByTestId("context-quota")).toBeTruthy();
    expect(screen.getByTestId("context-pending")).toBeTruthy();
    expect(screen.getByText("Compaction")).toBeTruthy();
  });

  it("still opens the delivered compaction panel from its entry", async () => {
    const open = vi.fn();

    renderPage(injection({ compaction: { open } }));
    await userEvent.click(screen.getByRole("button", { name: "Open the compaction panel" }));

    expect(open).toHaveBeenCalledTimes(1);
  });

  it("does not keep one conversation's pending names after the tab rebinds", () => {
    const { rerender } = renderPage(injection());

    expect(screen.getAllByTestId("context-pending-tool-names")[0]?.textContent).toContain("shell");

    rerender(
      <LocaleProvider locale="en">
        <ContextPageProvider
          value={injection({
            pending: {
              status: "report",
              report: {
                hasSnapshot: true,
                hasPending: true,
                memoryReachable: true,
                dirty: false,
                tools: { changed: true, added: ["http"], removed: [] },
              },
            },
          })}
        >
          <ContextPage {...PAGE_PROPS} />
        </ContextPageProvider>
      </LocaleProvider>,
    );

    expect(screen.getAllByTestId("context-pending-tool-names")[0]?.textContent).toContain("http");
    expect(screen.queryByText(/shell/)).toBeNull();
  });
});
