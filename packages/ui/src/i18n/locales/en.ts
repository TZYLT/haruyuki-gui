/**
 * The English message catalogue.
 *
 * This file is the **type source** for the whole i18n layer: `MessageKey` is
 * `keyof typeof en`, so a key that does not exist here is a compile error at the
 * call site. That is why the catalogue is a TypeScript module and not JSON -- a
 * JSON file would need a separate type generation step, and until that step ran
 * a typo in `t()` would be a runtime string.
 *
 * Key rules: a namespace from a closed set, then two to four
 * `lowerCamelCase` segments. The four-segment ceiling is deliberate: a deeper
 * path means the sentence should be composed from smaller pieces, not addressed
 * by a longer id.
 *
 * Values are ICU MessageFormat. Named arguments only -- positional arguments are
 * banned because they make a translation reorder silently wrong.
 *
 * ## One part per surface
 *
 * The catalogue used to be a single module, and it grew past the point where
 * two contributions could land without colliding: one key for the context page
 * and one key for the composer were edits to the same thousand-line file. The
 * keys are now split by the surface they belong to, and this module is where
 * the parts are assembled. A new key goes into the part that owns its prefix,
 * and the public surface - `en` and `MessageKey` - is exactly what it was.
 *
 * - `common` - `common.action`, `common.state`, `common.crash`, `common.engine`, `common.menu`,
 *   `a11y.action`
 * - `about` - `common.about`, `common.diagnostics`
 * - `component` - `component.*`
 * - `notifications` - `common.notifications`
 * - `takeover` - `common.takeover`
 * - `page-conversation` - `page.conversation`, `page.message`, `page.composer`
 * - `page-compaction` - `page.compaction`
 * - `page-context` - `page.context`
 * - `page-frame` - `page.frame`, `page.topbar`, `page.nav`, `page.tree`, and the
 *   page-frame sentences of `page.search`, `page.schedule`, `page.memory`
 * - `page-search` - the search body's `page.search` keys
 * - `page-schedule` - the schedule body's `page.schedule` keys
 * - `page-memory` - the memory body's `page.memory` keys
 * - `page-topic` - `page.topic`
 * - `page-dream` - `page.dream`
 * - `page-settings` - `page.settings`
 * - `page-recall` - `page.recall`, `page.hidden`
 * - `page-command` - `page.command`
 * - `page-samples` - `page.patterns`, `page.commandSample`, `page.terminal`, `page.error`
 * - `page-files` - `page.files`
 * - `page-concurrency` - `page.concurrency`
 * - `page-viewer` - `page.viewer`
 * - `error` - `error.*`
 *
 * A part is listed in this file once, and the aggregate spreads them in that
 * order; the order of the keys inside a part is the part's own.
 */

import type { LocaleMessages } from "../types.js";
import { common } from "./en/common.js";
import { about } from "./en/about.js";
import { component } from "./en/component.js";
import { notifications } from "./en/notifications.js";
import { takeover } from "./en/takeover.js";
import { pageConversation } from "./en/page-conversation.js";
import { pageCompaction } from "./en/page-compaction.js";
import { pageContext } from "./en/page-context.js";
import { pageFrame } from "./en/page-frame.js";
import { pageSearch } from "./en/page-search.js";
import { pageSchedule } from "./en/page-schedule.js";
import { pageMemory } from "./en/page-memory.js";
import { pageTopic } from "./en/page-topic.js";
import { pageDream } from "./en/page-dream.js";
import { pageSettings } from "./en/page-settings.js";
import { pageRecall } from "./en/page-recall.js";
import { pageCommand } from "./en/page-command.js";
import { pageSamples } from "./en/page-samples.js";
import { pageFiles } from "./en/page-files.js";
import { pageConcurrency } from "./en/page-concurrency.js";
import { pageViewer } from "./en/page-viewer.js";
import { error } from "./en/error.js";

/** The English catalogue, assembled from the parts above. Also the shape all other catalogues must match. */
export const en = {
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
} satisfies LocaleMessages;

/** The key union every `t()` call is checked against. */
export type MessageKey = keyof typeof en;
