/**
 * The domain pages this build draws, with the ports it has not wired yet.
 *
 * ## Why the real bodies ship with a failing port
 *
 * The search, schedule, memory, topics and dream bodies are complete: they draw
 * their four states, their refusals and their empty arms without a host. What
 * this build is missing is the transport behind them, and the honest way to ship
 * that gap is a page that says so in the shared catalogue rather than an empty
 * box. Each body is mounted with the one port it cannot do without bound to an
 * explicit failure, so a reader gets the catalogue's own "not wired in this
 * build" sentence instead of a blank surface that reads like a bug.
 *
 * ## Why the sentence comes from the catalogue
 *
 * Every failure below resolves through `useT`, which means the sentence a reader
 * sees is the one the shell's locale already owns. A page that typed an English
 * sentence here would render it in both locales, and the wiring change that
 * replaces these ports would have to hunt the copy down in a component.
 *
 * ## Why the bodies still take their own copy packages
 *
 * The search, schedule and memory bodies accept the shared translator directly,
 * because their keys are catalogue keys. The topic and dream bodies key their
 * sentences their own way, so `domain-copy.ts` maps those two tables onto the
 * catalogue: every sentence a reader sees is the shared one, including the ones
 * injected here. The five topic degradation sentences the catalogue's key grammar
 * cannot address keep the page's English table, and that module is the one place
 * that says so.
 *
 * ## Why one instance per page
 *
 * None of these definitions reads `params` yet: the scope a real instance would
 * need (agent, conversation, home) arrives with the transport. Two tabs would
 * therefore draw the same statement about the same build, so each page declares
 * a single instance and the host focuses the open one.
 */

import { useCallback, useMemo, useState, type ReactElement } from "react";

import { useT } from "../../i18n/index.js";
import { DreamPage } from "../dream/index.js";
import type { DreamFailureView, DreamOutcome, DreamPageActions } from "../dream/index.js";
import { MemoryPage } from "../memory/index.js";
import type { MemoryPageInjection, MemoryScope } from "../memory/index.js";
import { SchedulePageBody } from "../schedule/index.js";
import type {
  SchedulePageActions,
  SchedulePageResult,
  SchedulePageTask,
} from "../schedule/index.js";
import { SearchPageBody } from "../search/index.js";
import type { SearchPageState } from "../search/index.js";
import { TopicPageBody } from "../topic/index.js";
import type { TopicListMode, TopicListState } from "../topic/index.js";
import type { PageDefinition, PageProps } from "../types.js";

import { useDreamTranslator, useTopicTranslator } from "./domain-copy.js";

/**
 * The scope the memory page is told it is drawing for.
 *
 * Empty rather than invented: the page is mounted before any engine link
 * exists, and `generation: 0` is the host's "nothing read yet" value. The link
 * below is disconnected, so the page draws why instead of listing a folder.
 */
const UNWIRED_MEMORY_SCOPE: MemoryScope = Object.freeze({
  homeId: "",
  agentId: "",
  generation: 0,
});

/**
 * Render the search page.
 *
 * The body's contract starts from "what is the page doing"; a build without a
 * search transport can only answer one way. The state starts failed so the
 * sentence is visible on the first paint, and submitting the form answers with
 * the same failure rather than silently doing nothing.
 *
 * @returns the search page body
 */
function SearchDomainPage(_props: PageProps): ReactElement {
  const t = useT();
  const message = t("page.search.unavailable");
  const failed: SearchPageState = { kind: "failed", failure: { kind: "error", message } };
  const [state, setState] = useState<SearchPageState>(failed);
  const onSearch = useCallback((): void => setState(failed), [failed]);

  return <SearchPageBody t={t} state={state} onSearch={onSearch} />;
}

/**
 * Render the schedule page.
 *
 * `list` is the one required port: it is the page's only source of tasks, so a
 * build without it cannot draw an initial state that promises a list. The action
 * answers with a failure in the page's own result union, which the body draws as
 * the read's error state with the catalogue's sentence as its detail.
 *
 * @returns the schedule page body
 */
function ScheduleDomainPage(_props: PageProps): ReactElement {
  const t = useT();
  const list = useCallback(
    async (): Promise<SchedulePageResult<readonly SchedulePageTask[]>> => ({
      ok: false,
      error: { code: "unavailable", message: t("page.schedule.unavailable"), engineText: null },
    }),
    [t],
  );
  const actions = useMemo<SchedulePageActions>(() => ({ list }), [list]);

  return <SchedulePageBody actions={actions} t={t} />;
}

/**
 * Render the memory page.
 *
 * A disconnected link is the page's own arm for "nothing read over this link may
 * be drawn": it clears the folder and file surfaces and prints the reason. That
 * is the memory page's honest state here, rather than a fabricated empty folder.
 *
 * @returns the memory page body
 */
function MemoryDomainPage(_props: PageProps): ReactElement {
  const t = useT();
  const injection: MemoryPageInjection = {
    scope: UNWIRED_MEMORY_SCOPE,
    link: { status: "disconnected", reason: t("page.memory.notWired") },
    readings: {
      scope: UNWIRED_MEMORY_SCOPE,
      list: { kind: "idle" },
      file: { kind: "idle" },
      history: { kind: "idle" },
    },
    t,
  };

  return <MemoryPage injection={injection} />;
}

/**
 * Render the topics page.
 *
 * The list state is a failure rather than idle: the shape switch stays visible
 * so a reader can see the three readings this page will offer, and the failure
 * says the read this build cannot perform. The page's own copy keys resolve
 * through the catalogue, so its chrome follows the host locale too.
 *
 * @returns the topics page body
 */
function TopicsDomainPage(_props: PageProps): ReactElement {
  const t = useT();
  const topicT = useTopicTranslator();
  const [mode, setMode] = useState<TopicListMode>("blocks");
  const list: TopicListState = {
    kind: "failure",
    failure: { kind: "failed", message: t("page.topic.notWired") },
  };

  return <TopicPageBody mode={mode} onSelectMode={setMode} list={list} t={topicT} />;
}

/**
 * Answer a dream read with the build's not-wired failure.
 *
 * The three read verbs share one answer, which is why the page draws one error
 * arm per section instead of three different stories about the same gap.
 *
 * @param failure the failure every read answers with
 * @returns a resolved outcome carrying that failure
 */
function notWiredOutcome<T>(failure: DreamFailureView): Promise<DreamOutcome<T>> {
  return Promise.resolve({ ok: false, failure });
}

/**
 * Render the dream page.
 *
 * The three reads are required by the page's contract, so all three are bound to
 * the same failure and the status, settings and note sections each draw the
 * error state. The write verbs are omitted: a control that cannot run must not
 * be drawn, and the page already turns an absent verb into "not available". The
 * page's own keys resolve through the catalogue, so its chrome follows the host
 * locale like the rest of the frame.
 *
 * @returns the dream page body
 */
function DreamDomainPage(_props: PageProps): ReactElement {
  const t = useT();
  const dreamT = useDreamTranslator();
  const failure: DreamFailureView = {
    kind: "transport",
    message: t("page.dream.notWired"),
    engineText: null,
  };
  const actions = useMemo<DreamPageActions>(
    () => ({
      readStatus: () => notWiredOutcome(failure),
      readSettings: () => notWiredOutcome(failure),
      readNotes: () => notWiredOutcome(failure),
    }),
    [failure],
  );

  return <DreamPage actions={actions} t={dreamT} />;
}

/**
 * The search page's definition.
 *
 * One instance: the page holds a query and a reading, and both shells open it as
 * a single surface rather than a set of scoped tabs.
 */
export const searchPage: PageDefinition = {
  id: "search",
  titleKey: "page.search.title",
  icon: "search",
  allowMultiple: false,
  component: SearchDomainPage,
};

/** The schedule page's definition, single-instance for the same reason. */
export const schedulePage: PageDefinition = {
  id: "schedule",
  titleKey: "page.schedule.title",
  icon: "calendar",
  allowMultiple: false,
  component: ScheduleDomainPage,
};

/**
 * The memory page's definition.
 *
 * Single-instance because the scope that would make two tabs distinct is not
 * read yet; a second copy would repeat the same disconnected statement.
 */
export const memoryPage: PageDefinition = {
  id: "memory",
  titleKey: "page.memory.title",
  icon: "file",
  allowMultiple: false,
  component: MemoryDomainPage,
};

/**
 * The topics page's definition.
 *
 * One instance while the page reads no conversation: two tabs could not name
 * two different conversations yet, so they would draw the same failure.
 */
export const topicsPage: PageDefinition = {
  id: "topics",
  titleKey: "page.topic.title",
  icon: "file",
  allowMultiple: false,
  component: TopicsDomainPage,
};

/** The dream page's definition, single-instance while its scope is unwired. */
export const dreamPage: PageDefinition = {
  id: "dream",
  titleKey: "page.dream.title",
  icon: "clock",
  allowMultiple: false,
  component: DreamDomainPage,
};
