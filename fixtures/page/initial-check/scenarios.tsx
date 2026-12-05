/**
 * The fixture pages: one React element per (page, arm) pair the matrix names.
 *
 * Each function mounts the real shared page body with injected local data. No
 * page component is re-implemented here and no style is overridden: what the
 * harness photographs is the product's own drawing, which is the only way a
 * screenshot can say anything about the product.
 *
 * The dispatch is a plain switch rather than a registry object so a missing arm
 * is a thrown error with the reader's own words in it, instead of `undefined`
 * rendered as a blank page that looks like a product defect.
 */

import { useMemo, useState, type ReactElement } from "react";

import { createTranslator } from "../../../packages/ui/src/i18n/index.js";
import { DreamPage } from "../../../packages/ui/src/page/dream/index.js";
import { MemoryPage } from "../../../packages/ui/src/page/memory/index.js";
import { SchedulePageBody } from "../../../packages/ui/src/page/schedule/index.js";
import type {
  SchedulePageActions,
  SchedulePageResult,
  SchedulePageTask,
} from "../../../packages/ui/src/page/schedule/index.js";
import { SearchPageBody } from "../../../packages/ui/src/page/search/index.js";
import type { SearchPageState } from "../../../packages/ui/src/page/search/index.js";
import { TopicPageBody } from "../../../packages/ui/src/page/topic/index.js";
import type { TopicListState, TopicListMode } from "../../../packages/ui/src/page/topic/index.js";

import {
  dreamActions,
  dreamFormatInstant,
  memoryInjection,
  SCHEDULE_ACTIONS_UNKNOWN_TRIGGER,
  SCHEDULE_LONG_TASK,
  SEARCH_LONG_READING,
  SEARCH_READING,
  TOPIC_ALL,
  TOPIC_BLOCKS,
  TOPIC_SHOW,
} from "./data.js";

/**
 * The real English catalogue.
 *
 * The search body takes the catalogue's translator (its keys are catalogue
 * keys), so the fixture passes the same one a shell would. The other pages ship
 * their own English defaults, which is what they draw here: no translated
 * sentence in this file, so the harness can never go red because a sentence
 * moved.
 */
const catalogue = createTranslator("en");

/** Everything the search body needs for one state. */
const SEARCH_ARMS = new Set(["idle", "results", "long", "empty", "loading", "failed", "refused"]);

/**
 * What the fixture answers when the reader submits the query.
 *
 * The search arms are not mounted as a finished state. The fixture starts the
 * real body in its idle state, the harness types a query into the page's own
 * field and presses Enter, and this function produces the state that submit asks
 * for. A capture therefore shows the words the reader typed beside the result
 * they produced, instead of a result set next to an empty field.
 *
 * @param arm the state name from the matrix
 * @param query the query the page submitted, verbatim
 * @returns the state the page draws after that submit
 */
function searchAnswer(arm: string, query: string): SearchPageState {
  switch (arm) {
    case "results":
      return { kind: "results", reading: SEARCH_READING };
    case "long":
      return { kind: "results", reading: SEARCH_LONG_READING };
    case "empty":
      return { kind: "results", reading: { hits: [], hidden: 0, unattributed: 0 } };
    case "loading":
      return { kind: "loading", query };
    case "failed":
      return {
        kind: "failed",
        failure: {
          kind: "error",
          message: "The search channel closed before the engine answered.",
        },
      };
    case "refused":
      return {
        kind: "failed",
        failure: {
          kind: "refused",
          message: "The engine refused the search: this agent's messages are not readable.",
        },
      };
    default:
      throw new Error(`the search fixture has no arm named "${arm}"`);
  }
}

/**
 * Draw one search arm.
 *
 * Every arm except `idle` is reached through the page's own form: the harness
 * tabs to the query field, types the query and presses Enter, and
 * {@link searchAnswer} answers. `idle` keeps the empty field on purpose, because
 * that is the state before a reader has typed anything.
 *
 * @param arm the state name from the matrix
 * @returns the search body
 */
function SearchScenario({ arm }: { readonly arm: string }): ReactElement {
  const [state, setState] = useState<SearchPageState>({ kind: "idle" });

  if (!SEARCH_ARMS.has(arm)) {
    throw new Error(`the search fixture has no arm named "${arm}"`);
  }

  return (
    <SearchPageBody
      t={catalogue}
      state={state}
      // The widened scope is a host decision. The result arms draw it, because
      // the scope sentence is part of what the image is evidence of; the other
      // arms keep the default.
      allAgents={arm === "results" || arm === "long"}
      onSearch={(request) => {
        setState(searchAnswer(arm, request.query));
      }}
    />
  );
}

/** A read that answers with no tasks, which is the schedule page's empty arm. */
const listEmpty = async (): Promise<SchedulePageResult<readonly SchedulePageTask[]>> => ({
  ok: true,
  value: [],
});

/** The actions the schedule arms share, with the read replaced per arm. */
function scheduleActions(arm: string): SchedulePageActions {
  const base = SCHEDULE_ACTIONS_UNKNOWN_TRIGGER;

  switch (arm) {
    case "tasks":
    case "trigger-unknown":
    case "initial":
      return base;
    case "long":
      return { ...base, list: async () => ({ ok: true, value: [SCHEDULE_LONG_TASK] }) };
    case "empty":
      return { ...base, list: listEmpty };
    case "loading":
      return {
        ...base,
        list: (): Promise<SchedulePageResult<readonly SchedulePageTask[]>> =>
          new Promise(() => undefined),
      };
    case "error":
      return {
        ...base,
        list: async () => ({
          ok: false,
          error: {
            code: "unavailable",
            message: "The engine connection is not open.",
            engineText: "schedule.list failed: engine is not connected",
          },
        }),
      };
    default:
      throw new Error(`the schedule fixture has no arm named "${arm}"`);
  }
}

/**
 * Draw one schedule arm.
 *
 * `autoLoad` is the page's default here on purpose: the ordinary case is a host
 * that reads on mount, and the loading arm exercises the state that follows. The
 * `initial` arm is the host that mounted the page in the background, where the
 * read is an explicit button instead of something that already happened.
 *
 * @param arm the state name from the matrix
 * @returns the schedule body
 */
function ScheduleScenario({ arm }: { readonly arm: string }): ReactElement {
  const actions = useMemo<SchedulePageActions>(() => scheduleActions(arm), [arm]);

  return <SchedulePageBody actions={actions} autoLoad={arm !== "initial"} />;
}

/**
 * Draw one memory arm.
 *
 * @param arm the state name from the matrix
 * @returns the memory page
 */
function MemoryScenario({ arm }: { readonly arm: string }): ReactElement {
  const injection = useMemo(() => {
    if (arm !== "ready" && arm !== "empty" && arm !== "error") {
      throw new Error(`the memory fixture has no arm named "${arm}"`);
    }

    return memoryInjection(arm);
  }, [arm]);

  return <MemoryPage injection={injection} />;
}

/**
 * Draw one dream arm.
 *
 * @param arm the state name from the matrix
 * @returns the dream page
 */
function DreamScenario({ arm }: { readonly arm: string }): ReactElement {
  const actions = useMemo(() => {
    if (
      arm !== "ready" &&
      arm !== "empty" &&
      arm !== "error" &&
      arm !== "refused" &&
      arm !== "started"
    ) {
      throw new Error(`the dream fixture has no arm named "${arm}"`);
    }

    return dreamActions(arm);
  }, [arm]);

  return <DreamPage actions={actions} formatInstant={dreamFormatInstant} />;
}

/**
 * Draw one topic arm.
 *
 * The mode switch is live: selecting a shape re-renders the same reading, which
 * is what a host does. The arms other than `blocks` keep the blocks shape
 * because the state, not the shape, is what the image is about.
 *
 * @param arm the state name from the matrix
 * @returns the topic page
 */
function TopicScenario({ arm }: { readonly arm: string }): ReactElement {
  const [mode, setMode] = useState<TopicListMode>(arm === "all" ? "all" : "blocks");

  const list = useMemo<TopicListState>(() => {
    if (arm === "empty") {
      return { kind: "ready", reading: { ...TOPIC_BLOCKS, blocks: [] } };
    }

    if (arm === "failure") {
      return {
        kind: "failure",
        failure: {
          kind: "refused",
          message: "The engine refused this read: the conversation is not open to this reader.",
        },
      };
    }

    if (arm === "all") {
      return { kind: "ready", reading: TOPIC_ALL };
    }

    if (arm === "blocks" || arm === "readonly") {
      return { kind: "ready", reading: TOPIC_BLOCKS };
    }

    throw new Error(`the topic fixture has no arm named "${arm}"`);
  }, [arm]);

  const show = useMemo(
    () =>
      arm === "blocks"
        ? {
            state: { kind: "ready" as const, reading: TOPIC_SHOW },
            open: () => undefined,
            close: () => undefined,
            exportText: () => undefined,
          }
        : undefined,
    [arm],
  );

  const mark = useMemo(
    () => ({ state: { kind: "idle" as const }, submit: () => undefined }),
    [],
  );

  return (
    <TopicPageBody
      mode={mode}
      onSelectMode={setMode}
      list={list}
      {...(show === undefined ? {} : { show })}
      mark={mark}
      readOnly={arm === "readonly"}
      readOnlyReason="This conversation is hidden, so its markers cannot be changed here."
    />
  );
}

/**
 * The page-and-arm dispatch.
 *
 * @param page the page id from the matrix
 * @param arm the state name from the matrix
 * @returns the element to mount
 * @throws when the pair is not one this fixture knows
 */
export function renderScenario(page: string, arm: string): ReactElement {
  switch (page) {
    case "search":
      return <SearchScenario arm={arm} />;
    case "schedule":
      return <ScheduleScenario arm={arm} />;
    case "memory":
      return <MemoryScenario arm={arm} />;
    case "dream":
      return <DreamScenario arm={arm} />;
    case "topic":
      return <TopicScenario arm={arm} />;
    default:
      throw new Error(`the initial-check fixture has no page named "${page}"`);
  }
}
