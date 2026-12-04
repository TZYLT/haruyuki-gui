/**
 * The horizontal fixture: the test data both shells' regressions share.
 *
 * ## Why this file exists
 *
 * The three pages are one body each, mounted by two shells. A regression test in
 * the desktop package and one in the editor package can both pass while the
 * shells draw different things, because each test would be grading its own
 * hand-written data. The fixture below is the one description of a settings
 * catalogue, a conversation model, an attachment and a context target that both
 * packages' tests import, and {@link readSettingsDrawing},
 * {@link readConversationDrawing} and {@link readContextDrawing} are the one
 * reading of the DOM both use to compare what was drawn. Two shells that draw
 * differently therefore fail on the same expected value, not on two fixtures
 * that happen to agree.
 *
 * The reader functions are DOM readers, not assertions: this package has no test
 * runner dependency, so each shell's test asserts the value it reads against the
 * exported expectation. That keeps the comparison in the shell where the real
 * entry was mounted and the expectation in the one place both shells read.
 *
 * ## What is deliberately not here
 *
 * Nothing in this file is imported by production code; `@haruyuki/ui/testing` is
 * a subpath the package publishes only for tests. The expectable values are
 * spelled from the shared data (the fixture's own labels, the catalogue's English
 * wording) rather than from a rendered snapshot, so a translation change fails
 * the same way in both shells instead of being blessed by one of them.
 */

import type { Block } from "@haruyuki/protocol";

import type { ContextPageView } from "../page/context/contract.js";
import {
  CONTEXT_VIEW_FIXTURE,
  CONTEXT_VIEW_FIXTURE_LIMIT,
  CONTEXT_VIEW_FIXTURE_SHARE,
  CONTEXT_VIEW_FIXTURE_TOKENS,
} from "../page/context/test-fixtures.js";
import type {
  ConversationModel,
  ConversationModelOption,
  ModelSelection as ConversationModelSelection,
} from "../page/conversation-model.js";
import type { AgentRow, ModelEntry, ProviderRow } from "../page/settings-main/contract.js";

/* ------------------------------------------------------------------------- */
/* Conversation history                                                      */
/* ------------------------------------------------------------------------- */

/** Shape of the one conversation both shells render. */
export interface ConversationFixture {
  /** The conversation the fixture describes. */
  readonly conversationId: string;
  /** The agent that conversation belongs to. */
  readonly agentId: string;
  /** The history, oldest first, as the feed would hold it. */
  readonly blocks: readonly Block[];
}

/** The one conversation both shells render. */
export const CONVERSATION_FIXTURE: ConversationFixture = {
  conversationId: "conversation-fixture",
  agentId: "agent-fixture",
  blocks: [
    {
      id: "block-question",
      messageId: "message-question",
      runId: null,
      role: "user",
      type: "text",
      text: "What does the shared conversation body draw?",
      flavor: "markdown",
      status: "complete",
    },
    {
      id: "block-tool-call",
      messageId: "message-answer",
      runId: "run-fixture",
      role: "assistant",
      type: "tool_call",
      toolCallId: "call-fixture",
      name: "Bash",
      argumentsText: '{"command":"ls"}',
      result: "Exit code: 0\nsrc",
      status: "success",
      orphan: false,
    },
    {
      id: "block-answer",
      messageId: "message-answer",
      runId: "run-fixture",
      role: "assistant",
      type: "text",
      text: "One reading column, shared by the desktop dock and the editor panel.",
      flavor: "markdown",
      status: "complete",
    },
  ],
};

/* ------------------------------------------------------------------------- */
/* Conversation model, attachments and draft                                 */
/* ------------------------------------------------------------------------- */

/** The model catalogue and write both shells drive through the same transport. */
export interface ConversationModelFixture {
  /** The reading the engine states before anything is written. */
  readonly reading: ConversationModel;
  /** The catalogue rows the picker offers. */
  readonly options: readonly ConversationModelOption[];
  /** The selection a reader makes, spelled once for both shells. */
  readonly selection: ConversationModelSelection;
  /** The reading the engine states after the write was applied. */
  readonly written: ConversationModel;
}

/**
 * One model catalogue, one selection and the reading a real write returns.
 *
 * The second option is the one written: it has an effort, so an assertion can
 * tell "the model changed" from "the effort changed" instead of accepting either.
 */
export const CONVERSATION_MODEL_FIXTURE: ConversationModelFixture = {
  reading: { handle: "fixture-standard-1", effort: null, scope: "conversation" },
  options: [
    {
      id: "fixture-standard",
      handle: "fixture-standard-1",
      label: "Fixture Standard",
      effort: null,
      effortOverrides: ["low", "high"],
      isDefault: true,
    },
    {
      id: "fixture-reasoning",
      handle: "fixture-reasoning-1",
      label: "Fixture Reasoning",
      effort: "high",
      effortOverrides: ["low", "high"],
      isDefault: false,
    },
  ],
  selection: {
    model_id: "fixture-reasoning",
    model_handle: "fixture-reasoning-1",
  },
  written: { handle: "fixture-reasoning-1", effort: "high", scope: "conversation" },
};

/** One attachment both shells hand to the same send path. */
export interface AttachmentFixture {
  /** The file name the reader sees. */
  readonly name: string;
  /** The MIME type the shell validates against. */
  readonly mimeType: string;
  /** The file body; text so the prepared part is the preview the page shows. */
  readonly text: string;
}

/** One small text attachment: the arm both shells can prepare without a browser. */
export const ATTACHMENT_FIXTURE: AttachmentFixture = {
  name: "fixture-notes.txt",
  mimeType: "text/plain",
  text: "one shared attachment",
};

/** The draft a failed send must keep, spelled once. */
export const DRAFT_FIXTURE = "the draft a failed send keeps";

/* ------------------------------------------------------------------------- */
/* Settings catalogue                                                        */
/* ------------------------------------------------------------------------- */

/** One settings catalogue both shells draw and write. */
export interface SettingsFixture {
  /** The catalogue the provider route lists, one stored and one connectable. */
  readonly providers: readonly ProviderRow[];
  /** The models the agent route offers. */
  readonly models: readonly ModelEntry[];
  /** The agents the route lists. */
  readonly agents: readonly AgentRow[];
  /** The catalogue after the connectable provider was stored. */
  readonly connected: readonly ProviderRow[];
}

/** The stored provider every settings case draws. */
export const SETTINGS_STORED_PROVIDER: ProviderRow = {
  id: "fixture-stored",
  displayName: "Fixture Stored",
  fields: [{ key: "apiKey", secret: true, required: true }],
  configured: true,
  verification: "unchecked",
};

/** The connectable provider every settings case connects. */
export const SETTINGS_CONNECTABLE_PROVIDER: ProviderRow = {
  id: "fixture-connectable",
  displayName: "Fixture Connectable",
  fields: [{ key: "baseUrl", secret: false, required: true }],
  configured: false,
  verification: "unchecked",
};

/** The settings catalogue both shells' settings regressions drive. */
export const SETTINGS_HORIZONTAL_FIXTURE: SettingsFixture = {
  providers: [SETTINGS_STORED_PROVIDER, SETTINGS_CONNECTABLE_PROVIDER],
  models: [
    {
      handle: "fixture-standard-1",
      label: "Fixture Standard",
      description: null,
      isDefault: true,
    },
  ],
  agents: [{ id: "agent-fixture", name: "Fixture Agent" }],
  connected: [SETTINGS_STORED_PROVIDER, { ...SETTINGS_CONNECTABLE_PROVIDER, configured: true }],
};

/** The two field values a connect writes, as both shells send them. */
export const SETTINGS_CONNECT_VALUES = { baseUrl: "https://fixture.invalid" } as const;

/* ------------------------------------------------------------------------- */
/* Context target                                                            */
/* ------------------------------------------------------------------------- */

/** One (agent, conversation) pair the context page can be scoped to. */
export interface ContextTargetPair {
  readonly agentId: string;
  readonly conversationId: string;
}

/** The context target data both shells' context regressions drive. */
export interface ContextFixture {
  /** The reading the engine reports for the target pair. */
  readonly reading: ContextPageView;
  /** A reading with different figures, used to prove attribution. */
  readonly otherReading: ContextPageView;
  /** The implicit id every agent calls its primary conversation. */
  readonly implicitId: string;
  /** The first agent's implicit conversation. */
  readonly first: ContextTargetPair;
  /** The second agent's implicit conversation: same id, another owner. */
  readonly second: ContextTargetPair;
  /** A named conversation the first agent owns. */
  readonly named: ContextTargetPair;
  /** The connection epoch the frames belong to. */
  readonly epoch: number;
  /** A connection epoch that has been replaced. */
  readonly staleEpoch: number;
}

/**
 * The context target both shells read from.
 *
 * `first` and `second` share the id on purpose: the implicit conversation is the
 * one case an id cannot attribute, so a reading for one must never be drawn under
 * the other. `otherReading` carries different figures so an assertion can tell
 * which reading was drawn instead of only that some reading was.
 */
export const CONTEXT_HORIZONTAL_FIXTURE: ContextFixture = {
  reading: CONTEXT_VIEW_FIXTURE,
  otherReading: Object.freeze({
    tokens: 80,
    limit: 200,
    source: "conversation-override",
    percentage: 20,
    parts: Object.freeze({ system: 10, tools: 10, messages: 60 }),
    estimated: false,
  }),
  implicitId: "default",
  first: { agentId: "agent-fixture-a", conversationId: "default" },
  second: { agentId: "agent-fixture-b", conversationId: "default" },
  named: { agentId: "agent-fixture-a", conversationId: "conversation-fixture" },
  epoch: 2,
  staleEpoch: 1,
};

/* ------------------------------------------------------------------------- */
/* Readings of the rendered DOM                                             */
/* ------------------------------------------------------------------------- */

/** One provider row as the settings body draws it. */
export interface DrawnProviderRow {
  /** The engine's provider id, from the row's test id. */
  readonly id: string;
  /** The provider's display name. */
  readonly label: string;
  /** The stored-state sentence, or `null` for a connectable row. */
  readonly state: string | null;
}

/** What the grouped settings body drew, read from the shell's document. */
export interface SettingsDrawing {
  /** Whether the grouped page is mounted at all. */
  readonly page: boolean;
  /** How many scroll regions the layout drew: the product rule is exactly one. */
  readonly scrollCount: number;
  /** The route title the layout drew. */
  readonly heading: string | null;
  /** How many level-one headings the page drew: the body repeats no title. */
  readonly headingCount: number;
  /** The routes the workspace navigation column offers. */
  readonly workspaceRoutes: readonly string[];
  /** The provider rows the provider route drew, in fixture order. */
  readonly providers: readonly DrawnProviderRow[];
  /** The engine-home headings drawn, wherever they were supplied from. */
  readonly engineHomeCount: number;
}

/** @param value arbitrary text @returns its words separated by single spaces */
function compact(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const words = value
    .trim()
    .split(/\s+/u)
    .filter((word) => word !== "");

  return words.length === 0 ? null : words.join(" ");
}

/**
 * Read the grouped settings body from one shell's document.
 *
 * The provider rows are read by the shared fixture's ids, so a shell that draws
 * another catalogue fails rather than passing on a row that happens to exist.
 *
 * @param root the document or container the shell mounted the page into
 * @returns what the page drew
 */
export function readSettingsDrawing(root: ParentNode): SettingsDrawing {
  const page = root.querySelector('[data-testid="settings-page"]');
  const scrolls = root.querySelectorAll('[data-testid="settings-scroll"]');
  const headings = page === null ? [] : Array.from(page.querySelectorAll("h1"));
  const nav = root.querySelector(".hz-settings-layout__nav");
  const workspaceGroup = nav?.querySelector("section");
  const workspaceRoutes =
    workspaceGroup === null || workspaceGroup === undefined
      ? []
      : Array.from(workspaceGroup.querySelectorAll("button")).map(
          (button) => compact(button.textContent) ?? "",
        );
  const providers = SETTINGS_HORIZONTAL_FIXTURE.providers.map((provider) => {
    const row = page?.querySelector(`[data-testid="settings-main-provider-${provider.id}"]`);
    const label = row?.querySelector(".hz-settings-main__label");
    const state = row?.querySelector(`[data-testid="settings-main-provider-${provider.id}-state"]`);

    return {
      id: provider.id,
      label: compact(label?.textContent) ?? "",
      state: compact(state?.textContent),
    };
  });

  return {
    page: page !== null,
    scrollCount: scrolls.length,
    heading: compact(headings[0]?.textContent),
    headingCount: headings.length,
    workspaceRoutes,
    providers,
    engineHomeCount: countEngineHome(root),
  };
}

/**
 * The grouped settings drawing both shells must produce for
 * {@link SETTINGS_HORIZONTAL_FIXTURE}, on the route the page opens on.
 *
 * The stored row states what the host's own check said, which is the sentence a
 * shell that invented its own copy would misspell.
 */
export const SETTINGS_HORIZONTAL_DRAWING: SettingsDrawing = {
  page: true,
  scrollCount: 1,
  heading: "Providers",
  headingCount: 1,
  workspaceRoutes: ["Providers", "Engine home", "Manage agents", "Experiments"],
  providers: [
    {
      id: SETTINGS_STORED_PROVIDER.id,
      label: SETTINGS_STORED_PROVIDER.displayName,
      state: "Stored configuration · Not checked by the host",
    },
    {
      id: SETTINGS_CONNECTABLE_PROVIDER.id,
      label: SETTINGS_CONNECTABLE_PROVIDER.displayName,
      state: null,
    },
  ],
  engineHomeCount: 0,
};

/** @param root the document @returns how many engine-home sections it drew */
function countEngineHome(root: ParentNode): number {
  const marked = root.querySelectorAll('[data-testid="settings-home"]').length;
  const headings = Array.from(root.querySelectorAll("h2")).filter(
    (heading) => compact(heading.textContent) === "Engine home",
  );

  return Math.max(marked, headings.length);
}

/** What the conversation body drew, read from the shell's document. */
export interface ConversationDrawing {
  /** The class of the one reading column. */
  readonly readingClass: string | null;
  /** The tag of the one scroller. */
  readonly scrollerTag: string | null;
  /** The alignment of the fixture's user turn. */
  readonly questionAlign: string | null;
  /** The alignment of the fixture's assistant turn. */
  readonly answerAlign: string | null;
  /** The fixture answer's visible text, when it was drawn. */
  readonly answerText: string | null;
  /** Whether the tool card claims it can fold. */
  readonly toolCollapsible: string | null;
  /** Whether the folded tool card still draws its arguments. */
  readonly toolHasArgs: boolean;
  /** Whether the shell drew a visible title band above the body. */
  readonly titleBand: boolean;
  /** The hidden level-one heading's text. */
  readonly screenReaderTitle: string | null;
}

/**
 * Read the shared conversation body from one shell's document.
 *
 * @param root the document or container the shell mounted the page into
 * @returns what the page drew
 */
export function readConversationDrawing(root: ParentNode): ConversationDrawing {
  const reading = root.querySelector('[data-testid="conversation-reading"]');
  const scroller = root.querySelector('[data-testid="conversation-scroller"]');
  const question = root.querySelector('[data-block-id="message-question"]');
  const answer = root.querySelector('[data-block-id="message-answer"]');
  const tool = root.querySelector('[data-testid="message-block-tool_call"]');
  const band = root.querySelector(".hz-surface__title");

  return {
    readingClass: reading?.getAttribute("class") ?? null,
    scrollerTag: scroller?.tagName ?? null,
    questionAlign: question?.getAttribute("data-align") ?? null,
    answerAlign: answer?.getAttribute("data-align") ?? null,
    answerText:
      compact(
        Array.from(root.querySelectorAll('[data-testid="message-block-text"]'))
          .map((node) => node.textContent ?? "")
          .join(" "),
      ) ?? null,
    toolCollapsible: tool?.getAttribute("data-collapsible") ?? null,
    toolHasArgs: tool?.querySelector("pre") !== null && tool?.querySelector("pre") !== undefined,
    titleBand: band !== null,
    screenReaderTitle: compact(
      root.querySelector("h1.hz-conversation__screen-reader-title")?.textContent,
    ),
  };
}

/**
 * The conversation drawing both shells must produce for
 * {@link CONVERSATION_FIXTURE}.
 *
 * Spelled from the fixture, not from one shell's render: a shell that stops
 * drawing the fixture's answer fails here even though its own snapshot looked
 * fine.
 */
export const CONVERSATION_HORIZONTAL_DRAWING: ConversationDrawing = {
  readingClass: "hz-reading",
  scrollerTag: "SECTION",
  questionAlign: "end",
  answerAlign: "start",
  answerText:
    "What does the shared conversation body draw? One reading column, shared by the desktop dock and the editor panel.",
  toolCollapsible: "true",
  toolHasArgs: false,
  titleBand: false,
  screenReaderTitle: "Conversation",
};

/** One label/value cell of a context section. */
export interface DrawnFigure {
  readonly label: string;
  readonly value: string;
}

/** One row of the estimate's legend. */
export interface DrawnPart {
  /** The fixture's category key, from the row's own marker. */
  readonly category: string;
  /** The category's visible name. */
  readonly label: string;
  /** The category's printed figure. */
  readonly value: string;
}

/** What the grouped context body drew, read from the shell's document. */
export interface ContextDrawing {
  /** The figures the share section printed, in document order. */
  readonly figures: readonly DrawnFigure[];
  /** The source sentence, when the reading named a ceiling. */
  readonly source: string | null;
  /** The estimate's legend rows, in document order. */
  readonly parts: readonly DrawnPart[];
  /** Whether the page drew its "could not ask" arm instead of figures. */
  readonly unavailable: boolean;
  /** Whether the page drew its "nothing reported" arm. */
  readonly empty: boolean;
  /** The level-two headings of the two sections read above, in order. */
  readonly headings: readonly string[];
}

/**
 * Read the grouped context body from one shell's document.
 *
 * Figures are read as label/value pairs rather than as one text blob, so the
 * expectation can name the share, the total and the ceiling separately: a shell
 * that printed the engine's contradictory `percentage` instead of `tokens/limit`
 * draws a different pair for the same fixture and fails.
 *
 * The usage section is deliberately not read: each shell supplies its own usage
 * store, and this file grades the reading the engine reported for one target, not
 * the shell's billing route.
 *
 * @param root the document or container the shell mounted the page into
 * @returns what the page drew
 */
export function readContextDrawing(root: ParentNode): ContextDrawing {
  const share = root.querySelector('[data-testid="context-share"]');
  const parts = root.querySelector('[data-testid="context-parts-section"]');

  return {
    figures: readFigures(share),
    source: compact(root.querySelector('[data-testid="context-share-source"]')?.textContent),
    parts: readParts(parts),
    unavailable: root.querySelector('[data-testid="context-unavailable"]') !== null,
    empty: root.querySelector('[data-testid="context-empty"]') !== null,
    headings: [share, parts].flatMap((section) => {
      const heading = compact(section?.querySelector(".hz-context__heading")?.textContent);

      return heading === null ? [] : [heading];
    }),
  };
}

/** @param section the estimate section @returns its legend rows */
function readParts(section: Element | null): DrawnPart[] {
  if (section === null) return [];

  return Array.from(section.querySelectorAll(".hz-context__legend-row")).flatMap((row) => {
    const category = row.getAttribute("data-category");
    const label = compact(row.querySelector(".hz-context__legend-label")?.textContent);
    const value = compact(row.querySelector(".hz-context__legend-value")?.textContent);

    return category === null || label === null || value === null
      ? []
      : [{ category, label, value }];
  });
}

/** @param section one context section @returns its printed figures */
function readFigures(section: Element | null): DrawnFigure[] {
  if (section === null) return [];

  return Array.from(section.querySelectorAll(".hz-context__figure")).flatMap((figure) => {
    const label = compact(figure.querySelector("dt")?.textContent);
    const value = compact(figure.querySelector("dd")?.textContent);

    return label === null || value === null ? [] : [{ label, value }];
  });
}

/**
 * The share section's figures for {@link CONTEXT_HORIZONTAL_FIXTURE}'s reading.
 *
 * The share is `tokens / limit` (30%), never the wire's own `percentage` (90):
 * a shell that forwards the field draws this row differently and fails.
 */
export const CONTEXT_HORIZONTAL_FIGURES: readonly DrawnFigure[] = [
  { label: "Reported total", value: CONTEXT_VIEW_FIXTURE_TOKENS },
  { label: "Upper limit", value: CONTEXT_VIEW_FIXTURE_LIMIT },
  { label: "Share of the limit", value: CONTEXT_VIEW_FIXTURE_SHARE },
];

/** The estimate section's rows for the same reading. */
export const CONTEXT_HORIZONTAL_PARTS: readonly DrawnPart[] = [
  { category: "system", label: "System (including memory)", value: "40 tokens" },
  { category: "tools", label: "Tools", value: "10 tokens" },
  { category: "messages", label: "Messages", value: "60 tokens" },
];

/**
 * The grouped context drawing both shells must produce for the fixture's
 * reading: the figures, the estimate rows, the source line and the two section
 * headings. The usage section is the shell's own route and is not part of this
 * comparison.
 */
/**
 * The other agent's drawing for {@link CONTEXT_HORIZONTAL_FIXTURE}'s second
 * reading.
 *
 * The ceilings differ on purpose (400 against 200), so a shell that drew one
 * pair's denominator under the other's conversation fails on the figure rather
 * than only on the label.
 */
export const CONTEXT_HORIZONTAL_OTHER_DRAWING: ContextDrawing = {
  figures: [
    { label: "Reported total", value: "80 tokens" },
    { label: "Upper limit", value: "200 tokens" },
    { label: "Share of the limit", value: "40%" },
  ],
  source: "Limit from·Conversation override",
  parts: [
    { category: "system", label: "System (including memory)", value: "10 tokens" },
    { category: "tools", label: "Tools", value: "10 tokens" },
    { category: "messages", label: "Messages", value: "60 tokens" },
  ],
  unavailable: false,
  empty: false,
  headings: ["Context (engine-reported)", "Where it goes"],
};

export const CONTEXT_HORIZONTAL_DRAWING: ContextDrawing = {
  figures: CONTEXT_HORIZONTAL_FIGURES,
  source: "Limit from·Agent configuration",
  parts: CONTEXT_HORIZONTAL_PARTS,
  unavailable: false,
  empty: false,
  headings: ["Context (engine-reported)", "Where it goes"],
};
