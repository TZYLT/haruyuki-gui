/**
 * the initial-check matrix: one entry per image the harness captures.
 *
 * The list lives here, in plain JavaScript, so the browser entry and the
 * Playwright harness read the same source. A second copy inside the fixture
 * would drift, and the drift would be invisible: the harness would capture a
 * page it named one way and the entry would draw another, which is exactly the
 * mislabelled image this package exists to prevent.
 *
 * Each entry names:
 *
 *   page/arm           which page body to mount in which of its states
 *   variant            `keyboard` when the image is the focus-ring capture
 *   width              the viewport width in CSS pixels
 *   evidence           one English sentence for the report: what the image shows
 *   kinds              the coverage labels this image earns
 *   expect             what must be in the document before the capture is taken
 *   interact           a press the page needs to reach the state (a trigger, a run)
 *   focus              the control a keyboard user has to reach for this image
 *
 * The selectors point at the page's own markup (`data-testid`, `role`, element
 * classes). None of them is a copy sentence: a translation change must not turn
 * the harness red, and a harness that matched English prose would pass on the
 * day two sentences were swapped.
 */

/** The pages this package covers. */
export const PAGES = Object.freeze(["search", "schedule", "memory", "dream", "topic"]);

/** The viewport widths, in CSS pixels: a desktop window and a narrow one. */
export const WIDE = 1280;
export const NARROW = 420;

/**
 * The labels every page has to earn for the package to be complete.
 *
 * `unknown-result` is added for the two pages that own that arm: a schedule
 * trigger the engine did not confirm, and a dream run the engine declined. For
 * the other pages the arm does not exist, and the report says so rather than
 * inventing an image for it.
 */
export const REQUIRED_KINDS = Object.freeze([
  "normal",
  "empty-or-loading",
  "error-or-refusal",
  "unknown-result",
  "long-text",
  "wide",
  "narrow",
  "keyboard",
]);

/** Pages whose contract has no unknown-result arm. */
export const PAGES_WITHOUT_UNKNOWN_RESULT = Object.freeze(["search", "memory", "topic"]);

/**
 * The query the harness types into the search page's own field.
 *
 * The search arms are reached through the page's form rather than by injecting a
 * finished state: the harness tabs to the field, types these words and presses
 * Enter, so every search image shows the query beside the result it produced.
 * The text lives here, beside the scenario that types it, so the harness and the
 * report cannot disagree about what was typed.
 */
export const SEARCH_QUERY_TEXT = "next wake";

/**
 * The interaction that drives one search arm through the page's own form.
 *
 * @returns {{ keyboard: { selector: string, text: string }, waitFor: string }} the interaction
 */
function searchSubmit(waitFor) {
  return { keyboard: { selector: "input", text: SEARCH_QUERY_TEXT }, waitFor };
}

/**
 * One scenario.
 *
 * @typedef {object} Scenario
 * @property {string} page page id, matching the fixture entry's dispatch
 * @property {string} arm the page state to mount
 * @property {string} [variant] `keyboard` for the focus-ring capture
 * @property {number} width viewport width in CSS pixels
 * @property {string} evidence what the image is evidence of
 * @property {readonly string[]} kinds coverage labels
 * @property {{ selector: string, text?: string }} expect what must be drawn
 * @property {{ click?: { selector?: string, role?: string, name?: RegExp }, keyboard?: { selector: string, text: string }, waitFor: string }} [interact]
 *   how the page reaches this state: one press, or the keyboard path (Tab to the
 *   field, type, Enter). A `keyboard` selector equal to `focus.selector` also
 *   supplies the Tab presses the focus check reports.
 * @property {{ selector: string, label: string }} [focus]
 */

/** @type {readonly Scenario[]} */
export const SCENARIOS = Object.freeze([
  /* Search ---------------------------------------------------------------- */
  {
    page: "search",
    arm: "idle",
    width: WIDE,
    evidence:
      "The first paint before any search: one sentence saying how to start, and an empty field that is empty because nothing has been typed yet.",
    kinds: [],
    expect: { selector: "[data-state='idle']" },
  },
  {
    page: "search",
    arm: "results",
    width: WIDE,
    evidence:
      "A query typed into the page's own field and submitted with Enter: five hits in three conversations, the two loss counts, and a hit long enough to wrap.",
    kinds: ["normal", "wide"],
    expect: { selector: "[data-state='idle']" },
    interact: searchSubmit("[data-testid='search-results']"),
  },
  {
    page: "search",
    arm: "results",
    width: NARROW,
    evidence:
      "The same typed query and result set in a 420 px window: one reading column, no sideways scroll.",
    kinds: ["narrow"],
    expect: { selector: "[data-state='idle']" },
    interact: searchSubmit("[data-testid='search-results']"),
  },
  {
    page: "search",
    arm: "results",
    variant: "keyboard",
    width: NARROW,
    evidence:
      "The keyboard path: Tab reaches the query field, the query is typed, Enter submits it, the field keeps the shared focus ring and the result region opens.",
    kinds: ["keyboard"],
    expect: { selector: "[data-state='idle']" },
    interact: searchSubmit("[data-testid='search-results']"),
    focus: { selector: "input", label: "query field" },
  },
  {
    page: "search",
    arm: "empty",
    width: WIDE,
    evidence:
      "A submitted query that matched nothing: the empty state, not an error, with the words the reader typed still in the field.",
    kinds: ["empty-or-loading"],
    expect: { selector: "[data-state='idle']" },
    interact: searchSubmit("[data-state='results'] .ui-state"),
  },
  {
    page: "search",
    arm: "loading",
    width: WIDE,
    evidence:
      "A submitted query still waiting for an answer: the query is named in the loading sentence and the shared skeleton announces the wait.",
    kinds: ["empty-or-loading"],
    expect: { selector: "[data-state='idle']" },
    interact: searchSubmit("[data-state='loading']"),
  },
  {
    page: "search",
    arm: "failed",
    width: WIDE,
    evidence:
      "The submitted query broke before an answer: the error heading with the engine's own sentence beneath it, and the typed query still in the field.",
    kinds: ["error-or-refusal"],
    expect: { selector: "[data-state='idle']" },
    interact: searchSubmit("[data-state='failed'] [role='alert']"),
  },
  {
    page: "search",
    arm: "refused",
    width: WIDE,
    evidence:
      "The engine refused the submitted query: a different heading from a search that broke.",
    kinds: ["error-or-refusal"],
    expect: { selector: "[data-state='idle']" },
    interact: searchSubmit("[data-state='failed'] [role='alert']"),
  },
  {
    page: "search",
    arm: "long",
    width: WIDE,
    evidence:
      "Long snippets and an unbroken identifier produced by the typed query: the reading wraps and the surface scrolls once.",
    kinds: ["long-text"],
    expect: { selector: "[data-state='idle']" },
    interact: searchSubmit("[data-testid='search-results']"),
  },
  {
    page: "search",
    arm: "long",
    width: NARROW,
    evidence: "The same long text in a 420 px window: wrapping, still one vertical scroll axis.",
    kinds: ["long-text", "narrow"],
    expect: { selector: "[data-state='idle']" },
    interact: searchSubmit("[data-testid='search-results']"),
  },

  /* Schedule -------------------------------------------------------------- */
  {
    page: "schedule",
    arm: "initial",
    width: WIDE,
    evidence:
      "A page mounted in the background: the read has not run, and the state offers it as a button instead of pretending to be empty.",
    kinds: [],
    expect: { selector: ".hz-schedule .ui-state" },
  },
  {
    page: "schedule",
    arm: "tasks",
    width: WIDE,
    evidence:
      "Three tasks: an active one with a derived next run, one paused by the engine, and one whose next run is not in the receipt.",
    kinds: ["normal", "wide"],
    expect: { selector: "[data-testid='schedule-task-task-morning']" },
  },
  {
    page: "schedule",
    arm: "tasks",
    width: NARROW,
    evidence: "The task list in a 420 px window: rows wrap, the surface keeps the only scrollbar.",
    kinds: ["narrow"],
    expect: { selector: "[data-testid='schedule-task-task-morning']" },
  },
  {
    page: "schedule",
    arm: "tasks",
    variant: "keyboard",
    width: NARROW,
    evidence:
      "First Tab stop of the schedule page: the toolbar's refresh button draws the focus ring.",
    kinds: ["keyboard"],
    expect: { selector: "[data-testid='schedule-task-task-morning']" },
    focus: { selector: ".hz-surface__toolbar button", label: "refresh button" },
  },
  {
    page: "schedule",
    arm: "empty",
    width: WIDE,
    evidence:
      "No scheduled task: the empty state names what creates one rather than reading as an error.",
    kinds: ["empty-or-loading"],
    expect: { selector: ".hz-schedule .ui-state" },
  },
  {
    page: "schedule",
    arm: "loading",
    width: WIDE,
    evidence: "A read that has not answered: the loading sentence and the shared skeleton.",
    kinds: ["empty-or-loading"],
    expect: { selector: ".hz-schedule__loading" },
  },
  {
    page: "schedule",
    arm: "error",
    width: WIDE,
    evidence:
      "A read the engine refused: the error state with the engine's own text as its detail.",
    kinds: ["error-or-refusal"],
    expect: { selector: ".hz-schedule .ui-state[role='alert']" },
  },
  {
    page: "schedule",
    arm: "trigger-unknown",
    width: WIDE,
    evidence:
      "After Run now the engine did not confirm the run: one status line says so and the run-records entry sits beside it, while the trigger stays disabled.",
    kinds: ["unknown-result"],
    expect: { selector: "[data-testid='schedule-task-task-morning']" },
    interact: {
      click: { role: "button", name: /^Run now: Morning brief$/ },
      waitFor: "[data-testid='schedule-task-task-morning'] [role='status']",
    },
  },
  {
    page: "schedule",
    arm: "long",
    width: WIDE,
    evidence:
      "A long task name and a long schedule expression, both wrapped rather than truncated.",
    kinds: ["long-text"],
    expect: { selector: "[data-testid='schedule-task-task-long']" },
  },
  {
    page: "schedule",
    arm: "long",
    width: NARROW,
    evidence: "The same long task in a 420 px window: the expression wraps inside the row.",
    kinds: ["long-text", "narrow"],
    expect: { selector: "[data-testid='schedule-task-task-long']" },
  },

  /* Memory ---------------------------------------------------------------- */
  {
    page: "memory",
    arm: "ready",
    width: WIDE,
    evidence:
      "A folder, the selected file's editor, and its commit history. The file is longer than the editor's box, so it scrolls inside the control rather than growing the page.",
    kinds: ["normal", "wide", "long-text"],
    expect: { selector: "[data-testid='memory-file-editor']" },
  },
  {
    page: "memory",
    arm: "ready",
    width: NARROW,
    evidence:
      "The memory page in a 420 px window: the two columns stack and the surface scrolls once.",
    kinds: ["narrow"],
    expect: { selector: "[data-testid='memory-file-editor']" },
  },
  {
    page: "memory",
    arm: "ready",
    variant: "keyboard",
    width: NARROW,
    evidence: "Tab reaches the file editor: the textarea draws the shared focus ring.",
    kinds: ["keyboard"],
    expect: { selector: "[data-testid='memory-file-editor']" },
    focus: { selector: "[data-testid='memory-file-editor']", label: "file editor" },
  },
  {
    page: "memory",
    arm: "empty",
    width: WIDE,
    evidence:
      "An empty memory folder: the empty state, with no editor and no history for a file that is not there.",
    kinds: ["empty-or-loading"],
    expect: { selector: "[data-testid='memory-list-empty']" },
  },
  {
    page: "memory",
    arm: "error",
    width: WIDE,
    evidence:
      "A folder and a file the engine refused: the folder column and the reader column each draw the error state, with the engine's sentence as the detail.",
    kinds: ["error-or-refusal"],
    expect: { selector: "[data-testid='memory-list-error']" },
  },

  /* Dream ----------------------------------------------------------------- */
  {
    page: "dream",
    arm: "ready",
    width: WIDE,
    evidence: "A live run, settings with three tiers, and a queued note long enough to wrap.",
    kinds: ["normal", "wide", "long-text"],
    expect: {
      selector: "[data-testid='dream-notes']",
      text: "Prefer the derived next-run value",
    },
  },
  {
    page: "dream",
    arm: "ready",
    width: NARROW,
    evidence: "The dream page in a 420 px window: sections stack, no second scrollbar.",
    kinds: ["narrow"],
    expect: {
      selector: "[data-testid='dream-notes']",
      text: "Prefer the derived next-run value",
    },
  },
  {
    page: "dream",
    arm: "ready",
    variant: "keyboard",
    width: NARROW,
    evidence: "First Tab stop of the dream page: the status refresh button draws the focus ring.",
    kinds: ["keyboard"],
    expect: {
      selector: "[data-testid='dream-notes']",
      text: "Prefer the derived next-run value",
    },
    focus: { selector: ".hz-dream__section button", label: "status refresh button" },
  },
  {
    page: "dream",
    arm: "empty",
    width: WIDE,
    evidence: "No run recorded and no note queued: the page's two measured-empty states.",
    kinds: ["empty-or-loading"],
    expect: { selector: "[data-testid='dream-notes'] .ui-state" },
  },
  {
    page: "dream",
    arm: "error",
    width: WIDE,
    evidence: "Every dream read failed over the transport: one error arm per section.",
    kinds: ["error-or-refusal"],
    expect: { selector: "[data-testid='dream-status'] [role='alert']" },
  },
  {
    page: "dream",
    arm: "refused",
    width: WIDE,
    evidence:
      "After Run now the engine declined the run: no run started, and the page says so instead of reporting progress.",
    kinds: ["unknown-result"],
    expect: { selector: "[data-testid='dream-run-now']" },
    interact: {
      click: { selector: "[data-testid='dream-run-now']" },
      waitFor: "[data-testid='dream-run-notice']",
    },
  },
  {
    page: "dream",
    arm: "started",
    width: WIDE,
    evidence:
      "After Run now the engine confirmed the run: the receipt names the run id and says nothing was left unread.",
    kinds: [],
    expect: { selector: "[data-testid='dream-run-now']" },
    interact: {
      click: { selector: "[data-testid='dream-run-now']" },
      waitFor: "[data-testid='dream-run-notice']",
    },
  },

  /* Topic ----------------------------------------------------------------- */
  {
    page: "topic",
    arm: "blocks",
    width: WIDE,
    evidence:
      "Five blocks including an absorbed title and a sparse one, plus a long preview whose text was cut to its byte budget.",
    kinds: ["normal", "wide", "long-text"],
    expect: { selector: "[data-testid='topic-block-row']" },
  },
  {
    page: "topic",
    arm: "blocks",
    width: NARROW,
    evidence:
      "The topic page in a 420 px window: the mode switch and the rows fit one reading column.",
    kinds: ["narrow"],
    expect: { selector: "[data-testid='topic-block-row']" },
  },
  {
    page: "topic",
    arm: "blocks",
    variant: "keyboard",
    width: NARROW,
    evidence: "Tab reaches the marker title field: the input draws the shared focus ring.",
    kinds: ["keyboard"],
    expect: { selector: "[data-testid='topic-block-row']" },
    focus: { selector: "[data-testid='topic-mark-form'] input", label: "marker title field" },
  },
  {
    page: "topic",
    arm: "all",
    width: WIDE,
    evidence:
      "The agent-wide shape: markers from two conversations, the caveats that say it is assembled, and the one conversation whose read failed.",
    kinds: [],
    expect: { selector: "[data-testid='topic-all-row']" },
  },
  {
    page: "topic",
    arm: "empty",
    width: WIDE,
    evidence: "A conversation with no marker: the empty state, named per list shape.",
    kinds: ["empty-or-loading"],
    expect: { selector: "[data-testid='topic-empty']" },
  },
  {
    page: "topic",
    arm: "failure",
    width: WIDE,
    evidence: "A read the engine refused: the refusal heading with the engine's sentence.",
    kinds: ["error-or-refusal"],
    expect: { selector: "[data-testid='topic-error']" },
  },
  {
    page: "topic",
    arm: "readonly",
    width: WIDE,
    evidence:
      "A conversation the host marked read-only: the write form is absent and the reason is stated in text.",
    kinds: ["error-or-refusal"],
    expect: { selector: "[data-testid='topic-mark-readonly']" },
  },
]);

/**
 * The image name one scenario produces: page, state, optional variant, width.
 *
 * @param {Scenario} scenario the scenario
 * @returns {string} the file name
 */
export function scenarioName(scenario) {
  return [scenario.page, scenario.arm, scenario.variant, String(scenario.width)]
    .filter((part) => part !== undefined && part !== "")
    .join("-")
    .concat(".png");
}

/**
 * The query string that asks the entry to mount one scenario's page and arm.
 *
 * The width and the variant are not in it on purpose: the document is the same
 * and only the viewport changes, so a capture can never disagree with its own
 * file name about which arm it drew.
 *
 * @param {Scenario} scenario the scenario
 * @returns {string} the query string, without the leading `?`
 */
export function scenarioQuery(scenario) {
  return `scenario=${scenario.page}:${scenario.arm}`;
}

/**
 * Group the matrix by page, in the declared page order.
 *
 * @returns {Array<{ page: string, scenarios: Scenario[] }>} the groups
 */
export function scenariosByPage() {
  return PAGES.map((page) => ({
    page,
    scenarios: SCENARIOS.filter((scenario) => scenario.page === page),
  }));
}
