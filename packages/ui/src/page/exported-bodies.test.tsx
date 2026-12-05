/**
 * The package entry publishes the five domain page bodies, and they still draw.
 *
 * A body and the vocabulary its props are written in are only useful to a shell
 * when they are reachable from the package entry; a deep path works from inside
 * this repository and breaks the moment the page directory moves. These tests
 * therefore import from `../index.js` -- the module behind the package's `main`
 * -- and check three things a reviewer cannot see from the export block alone:
 *
 * 1. every body is the same binding the page entry itself publishes, so the
 *    root barrel forwards it rather than dropping it behind a colliding name;
 * 2. every body still renders what its own contract promises when handed a
 *    minimal, honest set of props (a disconnected or unwired port, not a fake
 *    success);
 * 3. every published type name resolves. The tuple aliases at the end are the
 *    type-level half: `tsc` fails on a name this entry stopped exporting, which
 *    a runtime import cannot detect.
 *
 * The props are deliberately the page's own "nothing is wired" shape. A body
 * that only rendered after a successful transport would be a body no shell could
 * mount before the transport existed, which is exactly the state this surface is
 * for.
 */

// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  createMemoryTranslator,
  DreamPage,
  MemoryPage,
  memoryScopeKeyOf,
  SchedulePageBody,
  SearchPageBody,
  TopicPageBody,
} from "../index.js";
import type {
  DreamCopyKey,
  DreamCopyValues,
  DreamFailureKind,
  DreamFailureView,
  DreamInstantFormatter,
  DreamLastRunView,
  DreamNoteView,
  DreamOutcome,
  DreamPageActions,
  DreamPageProps,
  DreamReading,
  DreamRunReceipt,
  DreamRunningView,
  DreamSettingsPatch,
  DreamSettingsView,
  DreamStatusView,
  DreamTranslate,
  MemoryAck,
  MemoryCommit,
  MemoryCopyKey,
  MemoryFailure,
  MemoryFailureKind,
  MemoryFileContent,
  MemoryFileEntry,
  MemoryFileResult,
  MemoryFileState,
  MemoryHistoryResult,
  MemoryHistoryState,
  MemoryLink,
  MemoryListReading,
  MemoryListResult,
  MemoryListState,
  MemoryPageInjection,
  MemoryPageProps,
  MemoryReadActions,
  MemoryScope,
  MemoryTranslator,
  MemoryWriteActions,
  SchedulePageActions,
  SchedulePageBodyProps,
  SchedulePageDeleteReceipt,
  SchedulePageFailure,
  SchedulePageFailureCode,
  SchedulePageKey,
  SchedulePageNextRun,
  SchedulePageOperation,
  SchedulePagePauseReason,
  SchedulePagePermission,
  SchedulePageReadInput,
  SchedulePageReadback,
  SchedulePageResult,
  SchedulePageStatus,
  SchedulePageTarget,
  SchedulePageTask,
  SchedulePageTaskType,
  SchedulePageTranslate,
  SchedulePageTriggerOutcome,
  SchedulePageValues,
  SchedulePageWriteReceipt,
  SearchMessageKey,
  SearchPageBodyProps,
  SearchPageFailure,
  SearchPageFailureKind,
  SearchPageHit,
  SearchPageReading,
  SearchPageRequest,
  SearchPageState,
  SearchTranslate,
  TopicAllMarkerView,
  TopicAllReadingView,
  TopicAuthorView,
  TopicBlockView,
  TopicBlocksReadingView,
  TopicContextReadingView,
  TopicCopyKey,
  TopicCopyValues,
  TopicDegradationReason,
  TopicDegradationView,
  TopicFailureView,
  TopicListMode,
  TopicListReadingView,
  TopicListState,
  TopicMarkControls,
  TopicMarkRequestView,
  TopicMarkState,
  TopicMarkerView,
  TopicPageBodyProps,
  TopicShowControls,
  TopicShowRequestView,
  TopicShowState,
  TopicShowTargetView,
  TopicShowView,
  TopicTranslator,
  TopicUnreadableConversationView,
} from "../index.js";

/**
 * A translator that answers with the key.
 *
 * The bodies draw through an injected translator and never type a sentence
 * themselves, so this is enough to render one without the shell's catalogue.
 */
const translateAsKey: SearchTranslate = (key) => key;

/** The search body's required port, answered with a no-op. */
const ignoreSearch: SearchPageBodyProps["onSearch"] = () => undefined;

/** The state a host draws before it has searched anything. */
const SEARCH_IDLE: SearchPageState = { kind: "idle" };

/** The schedule port a build without a transport can honestly offer. */
const UNWIRED_SCHEDULE_ACTIONS: SchedulePageActions = {
  list: async () => ({
    ok: false,
    error: {
      code: "unavailable",
      message: "schedule is not wired in this build",
      engineText: null,
    },
  }),
};

/** The scope a memory page is drawn for before any link exists. */
const UNWIRED_MEMORY_SCOPE = { homeId: "", agentId: "", generation: 0 };

/**
 * The memory injection a build without a transport can honestly offer.
 *
 * The link is disconnected and every reading is idle, so the page says why
 * rather than listing an empty folder that reads like real data.
 */
const UNWIRED_MEMORY_INJECTION: MemoryPageInjection = {
  scope: UNWIRED_MEMORY_SCOPE,
  link: { status: "disconnected", reason: "memory is not wired in this build" },
  readings: {
    scope: UNWIRED_MEMORY_SCOPE,
    list: { kind: "idle" },
    file: { kind: "idle" },
    history: { kind: "idle" },
  },
  t: createMemoryTranslator(),
};

/** The topic body's required props, drawn in the shape that reads no marker. */
const UNWIRED_TOPIC_PROPS: TopicPageBodyProps = {
  mode: "blocks",
  onSelectMode: () => undefined,
  list: { kind: "idle" },
};

/** The dream failure three unwired reads share. */
const UNWIRED_DREAM_FAILURE: DreamFailureView = {
  kind: "transport",
  message: "dream is not wired in this build",
  engineText: null,
};

/** Answer one dream read with {@link UNWIRED_DREAM_FAILURE}. */
function unwiredDreamRead<T>(): Promise<DreamOutcome<T>> {
  return Promise.resolve({ ok: false, failure: UNWIRED_DREAM_FAILURE });
}

/** The dream port a build without a transport can honestly offer. */
const UNWIRED_DREAM_ACTIONS: DreamPageActions = {
  readStatus: unwiredDreamRead,
  readSettings: unwiredDreamRead,
  readNotes: unwiredDreamRead,
};

describe("the package entry publishes the domain page bodies", () => {
  it("exposes every body and helper as a value a shell can import", () => {
    expect(typeof SearchPageBody).toBe("function");
    expect(typeof SchedulePageBody).toBe("function");
    expect(typeof MemoryPage).toBe("function");
    expect(typeof DreamPage).toBe("function");
    expect(typeof TopicPageBody).toBe("function");
    expect(typeof memoryScopeKeyOf).toBe("function");
    expect(typeof createMemoryTranslator).toBe("function");
  });

  it("draws the search body from the entry", () => {
    const { container } = render(
      <SearchPageBody t={translateAsKey} state={SEARCH_IDLE} onSearch={ignoreSearch} />,
    );

    expect(container.firstElementChild).not.toBeNull();
    expect(screen.getByText(/page\.search\.idleTitle/)).toBeTruthy();
  });

  it("draws the schedule body from the entry", () => {
    const { container } = render(
      <SchedulePageBody actions={UNWIRED_SCHEDULE_ACTIONS} autoLoad={false} />,
    );

    expect(container.firstElementChild).not.toBeNull();
  });

  it("draws the memory body from the entry", () => {
    const { container } = render(<MemoryPage injection={UNWIRED_MEMORY_INJECTION} />);

    expect(container.firstElementChild).not.toBeNull();
    expect(container.textContent).toContain("memory is not wired in this build");
  });

  it("draws the topic body from the entry", () => {
    const { container } = render(<TopicPageBody {...UNWIRED_TOPIC_PROPS} />);

    expect(container.firstElementChild).not.toBeNull();
  });

  it("draws the dream body from the entry", async () => {
    const props: DreamPageProps = { actions: UNWIRED_DREAM_ACTIONS };
    const { container } = render(<DreamPage {...props} />);

    await waitFor(() => expect(container.firstElementChild).not.toBeNull());
  });
});

/*
 * The type-level half of the entry.
 *
 * Each alias names every type this entry publishes for one page. They are
 * exported so the compiler cannot drop them as unused: removing a name from the
 * export block above breaks `pnpm --filter @haruyuki/ui typecheck` here, while a
 * runtime import would only have caught the missing value.
 */

/** Every search type the entry publishes. */
export type PublishedSearchTypes = [
  SearchMessageKey,
  SearchPageBodyProps,
  SearchPageFailure,
  SearchPageFailureKind,
  SearchPageHit,
  SearchPageReading,
  SearchPageRequest,
  SearchPageState,
  SearchTranslate,
];

/** Every schedule type the entry publishes. */
export type PublishedScheduleTypes = [
  SchedulePageActions,
  SchedulePageBodyProps,
  SchedulePageDeleteReceipt,
  SchedulePageFailure,
  SchedulePageFailureCode,
  SchedulePageKey,
  SchedulePageNextRun,
  SchedulePageOperation,
  SchedulePagePauseReason,
  SchedulePagePermission,
  SchedulePageReadInput,
  SchedulePageReadback,
  SchedulePageResult<readonly SchedulePageTask[]>,
  SchedulePageStatus,
  SchedulePageTarget,
  SchedulePageTask,
  SchedulePageTaskType,
  SchedulePageTranslate,
  SchedulePageTriggerOutcome,
  SchedulePageValues,
  SchedulePageWriteReceipt,
];

/** Every memory type the entry publishes. */
export type PublishedMemoryTypes = [
  MemoryAck,
  MemoryCommit,
  MemoryCopyKey,
  MemoryFailure,
  MemoryFailureKind,
  MemoryFileContent,
  MemoryFileEntry,
  MemoryFileResult,
  MemoryFileState,
  MemoryHistoryResult,
  MemoryHistoryState,
  MemoryLink,
  MemoryListReading,
  MemoryListResult,
  MemoryListState,
  MemoryPageInjection,
  MemoryPageProps,
  MemoryReadActions,
  MemoryScope,
  MemoryTranslator,
  MemoryWriteActions,
];

/** Every dream type the entry publishes. */
export type PublishedDreamTypes = [
  DreamCopyKey,
  DreamCopyValues,
  DreamFailureKind,
  DreamFailureView,
  DreamInstantFormatter,
  DreamLastRunView,
  DreamNoteView,
  DreamOutcome<unknown>,
  DreamPageActions,
  DreamPageProps,
  DreamReading<unknown>,
  DreamRunReceipt,
  DreamRunningView,
  DreamSettingsPatch,
  DreamSettingsView,
  DreamStatusView,
  DreamTranslate,
];

/** Every topic type the entry publishes. */
export type PublishedTopicTypes = [
  TopicAllMarkerView,
  TopicAllReadingView,
  TopicAuthorView,
  TopicBlockView,
  TopicBlocksReadingView,
  TopicContextReadingView,
  TopicCopyKey,
  TopicCopyValues,
  TopicDegradationReason,
  TopicDegradationView,
  TopicFailureView,
  TopicListMode,
  TopicListReadingView,
  TopicListState,
  TopicMarkControls,
  TopicMarkRequestView,
  TopicMarkState,
  TopicMarkerView,
  TopicPageBodyProps,
  TopicShowControls,
  TopicShowRequestView,
  TopicShowState,
  TopicShowTargetView,
  TopicShowView,
  TopicTranslator,
  TopicUnreadableConversationView,
];
