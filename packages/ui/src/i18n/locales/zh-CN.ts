/**
 * The Chinese catalogue.
 *
 * Typed against the English catalogue's key set, so a missing or invented key is
 * a compile error here rather than a runtime fallback. That is the cheapest
 * possible enforcement of "the two key sets must be exactly equal": it happens
 * before any gate runs.
 *
 * Chinese plurals use `other` only. That is measured, not assumed:
 * `new Intl.PluralRules("zh").select(1)` returns `other`, so a `one` branch would
 * be dead code that a translator could still fill in and a reviewer could still
 * approve.
 *
 * The parts, and the prefixes each one owns, are listed in `en.ts`.
 */

import type { en } from "./en.js";
import type { LocaleMessages } from "../types.js";
import { common } from "./zh-CN/common.js";
import { about } from "./zh-CN/about.js";
import { component } from "./zh-CN/component.js";
import { notifications } from "./zh-CN/notifications.js";
import { takeover } from "./zh-CN/takeover.js";
import { pageConversation } from "./zh-CN/page-conversation.js";
import { pageCompaction } from "./zh-CN/page-compaction.js";
import { pageContext } from "./zh-CN/page-context.js";
import { pageFrame } from "./zh-CN/page-frame.js";
import { pageSearch } from "./zh-CN/page-search.js";
import { pageSchedule } from "./zh-CN/page-schedule.js";
import { pageMemory } from "./zh-CN/page-memory.js";
import { pageTopic } from "./zh-CN/page-topic.js";
import { pageDream } from "./zh-CN/page-dream.js";
import { pageSettings } from "./zh-CN/page-settings.js";
import { pageRecall } from "./zh-CN/page-recall.js";
import { pageCommand } from "./zh-CN/page-command.js";
import { pageSamples } from "./zh-CN/page-samples.js";
import { pageFiles } from "./zh-CN/page-files.js";
import { pageConcurrency } from "./zh-CN/page-concurrency.js";
import { pageViewer } from "./zh-CN/page-viewer.js";
import { error } from "./zh-CN/error.js";

/** The Chinese catalogue, assembled from its parts; keyed exactly like the English one. */
export const zhCN = {
  ...common,
  ...about,
  ...component,
  ...notifications,
  ...takeover,
  ...pageConversation,
  ...pageCompaction,
  ...pageContext,
  ...pageFrame,
  ...pageSearch,
  ...pageSchedule,
  ...pageMemory,
  ...pageTopic,
  ...pageDream,
  ...pageSettings,
  ...pageRecall,
  ...pageCommand,
  ...pageSamples,
  ...pageFiles,
  ...pageConcurrency,
  ...pageViewer,
  ...error,
} as const satisfies Record<keyof typeof en, string> & LocaleMessages;
