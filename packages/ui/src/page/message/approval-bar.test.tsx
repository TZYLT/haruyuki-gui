// @vitest-environment jsdom
/**
 * The approval bar, rule by rule.
 *
 * Each `describe` below is one of the rules the bar exists to keep, and each test
 * asserts the DOM fact that separates a correct bar from a plausible-looking one.
 * The two that matter most are structural rather than textual:
 *
 * - the suggestion buttons are compared **by set and by order** against the engine's
 *   own list, so a hard-coded allow/deny pair cannot pass by happening to be
 *   labelled the same way the engine would have labelled it;
 * - the refusal control is asserted to be *outside* the suggestion container and to
 *   report a different answer shape, so "deny" cannot quietly become one more
 *   suggestion.
 *
 * The copy itself is never restated here. A test that hard-coded the English
 * sentence would go red on a translation and prove nothing about the bar; what is
 * asserted instead is the fact the sentence has to carry (which call, how much was
 * hidden), read from the entity the test built.
 */

import type { ApprovalEntity, ApprovalSuggestion } from "@haruyuki/protocol";
import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  APPROVAL_INPUT_PREVIEW_LIMIT,
  APPROVAL_STANDING_SUGGESTION_ID,
  ApprovalBar,
  approvalInputText,
  previewOf,
  type ApprovalAnswer,
} from "./approval-bar.js";
import {
  APPROVAL_BAR_CSS,
  APPROVAL_BAR_STYLE_ELEMENT_ID,
  ensureApprovalBarStyles,
} from "./approval-bar-styles.js";
import { ALL_TOKEN_SLOTS } from "../../tokens/index.js";

/**
 * Build one approval request.
 *
 * Every field is written out rather than spread from a shared base, for the same
 * reason the block fixtures are: a builder that forwarded half of itself would
 * make "what does this test's entity actually contain" unanswerable at the call
 * site. Overrides come last and cannot remove a field.
 *
 * @param overrides fields to replace
 * @returns the entity
 */
function approval(overrides: Partial<ApprovalEntity> = {}): ApprovalEntity {
  const entity: ApprovalEntity = {
    requestId: "request-1",
    agentId: "agent-1",
    conversationId: "conversation-1",
    toolName: "Bash",
    input: { command: "rm -rf build" },
    toolCallId: "call-1",
    suggestions: [
      { id: "allow-once", text: "Allow once" },
      { id: "allow-always", text: "Always allow this command" },
    ],
    blockedPath: null,
    state: "pending",
    requestedAt: 1_700_000_000_000,
  };

  return Object.assign(entity, overrides);
}

/**
 * Render one bar with a lookup that knows the entity's own call, unless told
 * otherwise.
 *
 * @param entity the request
 * @param options overrides for the callback and the card lookup
 * @returns the render result and the recorded answers
 */
function mount(
  entity: ApprovalEntity,
  options: {
    readonly visible?: boolean;
    readonly onAnswer?: (answer: ApprovalAnswer) => void;
  } = {},
): {
  readonly container: HTMLElement;
  readonly answers: ApprovalAnswer[];
  readonly onAnswer: (answer: ApprovalAnswer) => void;
} {
  const answers: ApprovalAnswer[] = [];
  const onAnswer = options.onAnswer ?? ((answer: ApprovalAnswer) => answers.push(answer));
  const visible = options.visible ?? true;

  const { container } = render(
    <ApprovalBar
      approval={entity}
      onAnswer={onAnswer}
      isToolCallVisible={(toolCallId) => visible && toolCallId === entity.toolCallId}
    />,
  );

  return { container, answers, onAnswer };
}

/**
 * The suggestion buttons of one bar, in document order.
 *
 * @param container the render root
 * @param index which bar, when more than one is on screen
 * @returns the buttons
 */
function suggestionButtons(container: HTMLElement, index = 0): HTMLButtonElement[] {
  const bar = container.querySelectorAll<HTMLElement>('[data-testid="approval-bar"]')[index];

  if (bar === undefined) throw new Error(`no approval bar at index ${index}`);

  return [...bar.querySelectorAll<HTMLButtonElement>(".hz-approval-bar__suggestion")];
}

/**
 * The approve-once control of one bar.
 *
 * Throws rather than returning `null`: every caller is asserting something about
 * the control that exists, and a missing one is a failure of the case rather than
 * an answer to it.
 *
 * @param container the render root
 * @param index which bar, when more than one is on screen
 * @returns the button
 */
function allowOnceButton(container: HTMLElement, index = 0): HTMLButtonElement {
  const bar = container.querySelectorAll<HTMLElement>('[data-testid="approval-bar"]')[index];

  if (bar === undefined) throw new Error(`no approval bar at index ${index}`);

  const button = bar.querySelector<HTMLButtonElement>('[data-testid="approval-bar-allow-once"]');

  if (button === null) throw new Error("the bar has no approve-once control");

  return button;
}

/**
 * The refusal button of one bar.
 *
 * @param container the render root
 * @param index which bar
 * @returns the button
 */
function denyButton(container: HTMLElement, index = 0): HTMLButtonElement {
  const bar = container.querySelectorAll<HTMLElement>('[data-testid="approval-bar"]')[index];

  if (bar === undefined) throw new Error(`no approval bar at index ${index}`);

  const deny = bar.querySelector<HTMLButtonElement>('[data-testid="approval-bar-deny"]');

  if (deny === null) throw new Error("the bar offered no way to refuse");

  return deny;
}

/**
 * Every declaration that applies to one class, across all of its rules.
 *
 * The bar shares one geometry rule between the two controls and gives each a
 * second rule for its own treatment, so a helper that returned only the first
 * matching block would answer "what does an offer look like" with the shared
 * metrics and prove nothing about the fill. Selector lists are split, so the
 * shared rule contributes to both controls and a selector that merely *contains*
 * the class as a prefix contributes to neither.
 *
 * @param css the stylesheet text
 * @param className the class to collect, with its leading dot
 * @returns the declarations, space-normalised and joined
 */
function declarationsFor(css: string, className: string): string {
  // Comments are stripped first: they sit between rules, so without this the
  // comment text becomes part of the next rule's selector and the class is never
  // matched exactly.
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const flattened = stripped.replace(/\s+/g, " ");
  const blocks = flattened.matchAll(/([^{}]+)\{([^}]*)\}/g);
  const parts: string[] = [];

  for (const block of blocks) {
    const selectors = (block[1] ?? "").split(",").map((selector) => selector.trim());

    if (!selectors.includes(className)) continue;

    parts.push((block[2] ?? "").trim());
  }

  return parts.join(" ");
}

/** Read one rule's declarations out of a stylesheet, by its exact selector list. */
function ruleOf(css: string, selector: string): string {
  const flattened = css.replace(/\s+/g, " ");
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(flattened);

  if (match === null) throw new Error(`the stylesheet has no ${selector} rule`);

  return (match[1] ?? "").replace(/\s+/g, " ").trim();
}

/** The token names a stylesheet references. */
function referencedTokens(css: string): Set<string> {
  const names = new Set<string>();

  for (const match of css.matchAll(/var\(\s*(--ui-[A-Za-z0-9-]+)/g)) {
    const name = match[1];

    if (name !== undefined) names.add(name);
  }

  return names;
}

describe("the buttons are the engine's suggestions", () => {
  it("renders exactly the engine's offers, in the engine's order and words", () => {
    const offers: ApprovalSuggestion[] = [
      { id: "always", text: "Always allow writes under src" },
      { id: "once", text: "Allow once" },
      { id: "session", text: "Allow for this session" },
    ];
    const { container } = mount(approval({ suggestions: offers }));
    const buttons = suggestionButtons(container);

    expect(buttons.map((button) => button.textContent)).toEqual(offers.map((offer) => offer.text));
    // The ids travel on the button, so "which offer is this" is answerable without
    // parsing the label a translator may have reworded.
    expect(buttons.map((button) => button.getAttribute("data-suggestion-id"))).toEqual(
      offers.map((offer) => offer.id),
    );
  });

  it("reports the engine's own id when a suggestion is chosen, and nothing else", () => {
    const { container, answers } = mount(approval());

    fireEvent.click(suggestionButtons(container)[1] as HTMLButtonElement);

    expect(answers).toEqual([
      { kind: "suggestion", requestId: "request-1", suggestionId: "allow-always" },
    ]);
  });

  it("invents no suggestion when the engine offered none", () => {
    const { container } = mount(approval({ suggestions: [] }));

    // No button claims to be one of the engine's offers. That is the rule this
    // case protects: a fabricated entry would look like the engine's own option
    // and could stand for a standing permission nobody granted. The separate
    // approve-once control is not one of these -- it carries no suggestion id, so
    // it cannot be mistaken for an offer the engine made.
    expect(suggestionButtons(container)).toHaveLength(0);

    for (const button of container.querySelectorAll("button")) {
      expect(button.hasAttribute("data-suggestion-id")).toBe(false);
    }
  });

  it("keeps a one-press allow when the engine only offered a standing rule", () => {
    // The arrangement a real run produced, and the defect it exposed: the engine's
    // offers are the answers it can persist a rule for, so an ordinary prompt
    // carries exactly the standing one. A bar that drew only the offers left the
    // reader choosing between a permanent rule and a refusal, with the common
    // answer -- allow this once -- unreachable.
    const { container, answers } = mount(
      approval({ suggestions: [{ id: "save-default", text: "Always allow this command" }] }),
    );

    expect(suggestionButtons(container)).toHaveLength(1);

    fireEvent.click(allowOnceButton(container));

    expect(answers).toEqual([{ kind: "allow", requestId: "request-1" }]);
  });

  it("still offers refusal when the engine offered nothing", () => {
    const { container, answers } = mount(approval({ suggestions: [] }));

    fireEvent.click(denyButton(container));

    expect(answers).toEqual([{ kind: "deny", requestId: "request-1" }]);
  });

  it("still lets the reader approve, once, when the engine offered no standing option", () => {
    // A request with no offers is not a request that can only be refused. The
    // engine accepts an approval that selects nothing, and it is the ordinary
    // answer for a request it did not attach a standing option to. Offering only
    // refusal here would force the reader to reject the very call they meant to
    // permit.
    const { container, answers } = mount(approval({ suggestions: [] }));
    const allowOnce = container.querySelector<HTMLButtonElement>(
      '[data-testid="approval-bar-allow-once"]',
    );

    expect(allowOnce).not.toBeNull();

    fireEvent.click(allowOnce as HTMLButtonElement);

    // Approving once is its own answer: no suggestion id travels with it, which is
    // what tells the engine this applies to this request alone.
    expect(answers).toEqual([{ kind: "allow", requestId: "request-1" }]);
  });

  it("keeps the approve-once control distinguishable from the engine's offers", () => {
    // The earlier version of this case asserted the control was *absent* whenever
    // the engine made an offer. That is what a real run turned into defect: the
    // engine's ordinary prompt offers only the standing rule, so the control's
    // absence removed the one-press allow entirely.
    //
    // What actually matters is that it cannot be confused with an offer. So it is
    // present, and it carries no suggestion id -- the marker every offer has.
    const { container } = mount(approval());

    const allowOnce = allowOnceButton(container);

    expect(allowOnce).not.toBeNull();
    expect(allowOnce.hasAttribute("data-suggestion-id")).toBe(false);
    expect(allowOnce.className).toContain("hz-approval-bar__allow-once");
  });
});

describe("refusal is not one of the offers", () => {
  it("keeps the refusal control outside the suggestion run and gives it no suggestion id", () => {
    const { container } = mount(approval());
    const offers = container.querySelector('[data-testid="approval-bar-suggestions"]');

    expect(offers).not.toBeNull();
    expect(offers?.contains(denyButton(container))).toBe(false);
    expect(denyButton(container).hasAttribute("data-suggestion-id")).toBe(false);
    expect(denyButton(container).className).toContain("hz-approval-bar__deny");
  });

  it("answers with a refusal that carries the request id and no suggestion", () => {
    const { container, answers } = mount(approval());

    fireEvent.click(denyButton(container));

    expect(answers).toEqual([{ kind: "deny", requestId: "request-1" }]);
    expect(answers[0]).not.toHaveProperty("suggestionId");
  });

  it("offers refusal even when an engine suggestion happens to be worded as one", () => {
    // The engine may well word an offer "Deny and stop". It is still one of its
    // offers, and it must not absorb the reader's own refusal: both controls exist
    // and they answer differently.
    const { container, answers } = mount(
      approval({ suggestions: [{ id: "abort", text: "Deny and stop the turn" }] }),
    );

    fireEvent.click(suggestionButtons(container)[0] as HTMLButtonElement);
    fireEvent.click(denyButton(container));

    expect(answers).toEqual([
      { kind: "suggestion", requestId: "request-1", suggestionId: "abort" },
      { kind: "deny", requestId: "request-1" },
    ]);
  });
});

describe("the action is visible", () => {
  it("shows the tool name and the arguments it would run with", () => {
    const { container } = mount(
      approval({ toolName: "WriteFile", input: { path: "src/a.ts", content: "x" } }),
    );

    expect(container.querySelector('[data-testid="approval-bar-tool"]')?.textContent).toBe(
      "WriteFile",
    );
    expect(container.querySelector('[data-testid="approval-bar-input"]')?.textContent).toContain(
      '"path": "src/a.ts"',
    );
  });

  it("says how much of a long input it hid, with both counts", () => {
    const input = { command: "x".repeat(APPROVAL_INPUT_PREVIEW_LIMIT * 2) };
    const full = approvalInputText(input);
    const { container } = mount(approval({ input }));
    const shown = container.querySelector('[data-testid="approval-bar-input"]')?.textContent ?? "";
    const note =
      container.querySelector('[data-testid="approval-bar-input-note"]')?.textContent ?? "";

    expect(shown.length).toBeLessThan(full.length);
    expect(
      container.querySelector('[data-testid="approval-bar-input"]')?.getAttribute("data-truncated"),
    ).toBe("true");
    expect(note).not.toBe("");
    // Both numbers are in the sentence: the reader is told how much they are
    // reading and how much they are not.
    expect(note).toContain(String(shown.length));
    expect(note).toContain(String(full.length));
  });

  it("states nothing about truncation when nothing was cut", () => {
    const { container } = mount(approval({ input: { command: "ls" } }));

    expect(
      container.querySelector('[data-testid="approval-bar-input"]')?.getAttribute("data-truncated"),
    ).toBe("false");
    expect(container.querySelector('[data-testid="approval-bar-input-note"]')).toBeNull();
  });
});

describe("the request says which call it belongs to", () => {
  it("names the call as present when the page drew its card", () => {
    const { container } = mount(approval({ toolCallId: "call-9" }), { visible: true });
    const context = container.querySelector('[data-testid="approval-bar-context"]')?.textContent;

    expect(context).toBeTruthy();
    // A relationship is claimed, so the id itself is not repeated as a mystery.
    expect(context).not.toContain("call-9");
  });

  it("says the call is not on screen, and names it, when it matches no card", () => {
    const { container } = mount(approval({ toolCallId: "call-9" }), { visible: false });
    const context = container.querySelector('[data-testid="approval-bar-context"]')?.textContent;

    expect(context).toContain("call-9");

    const { container: seen } = mount(approval({ toolCallId: "call-9" }), { visible: true });

    expect(seen.querySelector('[data-testid="approval-bar-context"]')?.textContent).not.toBe(
      context,
    );
  });

  it("says the request names no call when the engine named none", () => {
    const { container } = mount(approval({ toolCallId: null }), { visible: true });
    const unnamed = container.querySelector('[data-testid="approval-bar-context"]')?.textContent;

    const { container: named } = mount(approval({ toolCallId: "call-9" }), { visible: true });
    const known = named.querySelector('[data-testid="approval-bar-context"]')?.textContent;

    expect(unnamed).toBeTruthy();
    expect(unnamed).not.toBe(known);
  });
});

describe("the blocked path", () => {
  it("shows the path the engine reported as blocked", () => {
    const { container } = mount(approval({ blockedPath: "src/generated/output.ts" }));

    expect(
      container.querySelector('[data-testid="approval-bar-blocked-path"]')?.textContent,
    ).toContain("src/generated/output.ts");
  });

  it("renders no row at all when the engine reported no path", () => {
    const { container } = mount(approval({ blockedPath: null }));

    expect(container.querySelector('[data-testid="approval-bar-blocked-path"]')).toBeNull();
  });

  it("treats a blank path as the engine having said nothing", () => {
    const { container } = mount(approval({ blockedPath: "   " }));

    expect(container.querySelector('[data-testid="approval-bar-blocked-path"]')).toBeNull();
  });
});

describe("pending is not decided", () => {
  it("draws a live bar with live controls while the request awaits an answer", () => {
    const { container } = mount(approval({ state: "pending" }));
    const bar = container.querySelector('[data-testid="approval-bar"]');

    expect(bar?.getAttribute("data-state")).toBe("pending");
    expect(bar?.getAttribute("role")).toBe("group");
    expect(bar?.getAttribute("aria-labelledby")).toBeTruthy();
    expect(denyButton(container).disabled).toBe(false);
    expect(suggestionButtons(container).every((button) => !button.disabled)).toBe(true);
  });

  it("does not render a decided request as live", () => {
    const { container } = mount(approval({ state: "decided" }));

    expect(container.querySelector('[data-testid="approval-bar"]')).toBeNull();
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });

  it("does not render an expired request as live", () => {
    const { container } = mount(approval({ state: "expired" }));

    expect(container.querySelector('[data-testid="approval-bar"]')).toBeNull();
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });
});

describe("one bar per request", () => {
  it("draws two requests as two bars, each carrying its own id", () => {
    const { container } = render(
      <>
        <ApprovalBar
          approval={approval({ requestId: "request-1", toolCallId: "call-1" })}
          onAnswer={() => undefined}
          isToolCallVisible={() => true}
        />
        <ApprovalBar
          approval={approval({
            requestId: "request-2",
            toolCallId: "call-2",
            toolName: "WriteFile",
          })}
          onAnswer={() => undefined}
          isToolCallVisible={() => true}
        />
      </>,
    );
    const bars = container.querySelectorAll('[data-testid="approval-bar"]');

    expect(bars).toHaveLength(2);
    expect(bars[0]?.getAttribute("data-request-id")).toBe("request-1");
    expect(bars[1]?.getAttribute("data-request-id")).toBe("request-2");
  });

  it("leaves the other request live when one is answered", () => {
    const answers: ApprovalAnswer[] = [];
    const onAnswer = (answer: ApprovalAnswer): void => {
      answers.push(answer);
    };

    const { container, rerender } = render(
      <>
        <ApprovalBar
          approval={approval({ requestId: "request-1" })}
          onAnswer={onAnswer}
          isToolCallVisible={() => true}
        />
        <ApprovalBar
          approval={approval({ requestId: "request-2", toolName: "WriteFile" })}
          onAnswer={onAnswer}
          isToolCallVisible={() => true}
        />
      </>,
    );

    fireEvent.click(suggestionButtons(container, 0)[0] as HTMLButtonElement);

    // Answering the first is one answer, for the first request only.
    expect(answers).toEqual([
      { kind: "suggestion", requestId: "request-1", suggestionId: "allow-once" },
    ]);

    // The engine then decides the first one and the second is still waiting.
    rerender(
      <>
        <ApprovalBar
          approval={approval({ requestId: "request-1", state: "decided" })}
          onAnswer={onAnswer}
          isToolCallVisible={() => true}
        />
        <ApprovalBar
          approval={approval({ requestId: "request-2", toolName: "WriteFile" })}
          onAnswer={onAnswer}
          isToolCallVisible={() => true}
        />
      </>,
    );

    const bars = container.querySelectorAll('[data-testid="approval-bar"]');

    expect(bars).toHaveLength(1);
    expect(bars[0]?.getAttribute("data-request-id")).toBe("request-2");

    fireEvent.click(denyButton(container, 0));

    expect(answers[1]).toEqual({ kind: "deny", requestId: "request-2" });
  });

  it("answers with the request id even when two bars were rendered from one builder", () => {
    const answers: ApprovalAnswer[] = [];
    const onAnswer = vi.fn((answer: ApprovalAnswer) => answers.push(answer));

    const { container } = render(
      <>
        <ApprovalBar
          approval={approval({ requestId: "a" })}
          onAnswer={onAnswer}
          isToolCallVisible={() => true}
        />
        <ApprovalBar
          approval={approval({ requestId: "b" })}
          onAnswer={onAnswer}
          isToolCallVisible={() => true}
        />
      </>,
    );

    fireEvent.click(denyButton(container, 1));

    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(answers).toEqual([{ kind: "deny", requestId: "b" }]);
  });
});

describe("the input preview helper", () => {
  it("keeps text at or under the limit whole", () => {
    expect(previewOf("abc", 3)).toEqual({ text: "abc", truncated: false });
  });

  it("cuts text over the limit and says so", () => {
    expect(previewOf("abcdef", 3)).toEqual({ text: "abc", truncated: true });
  });

  it("reads an empty record as no preview rather than as a blank one", () => {
    expect(approvalInputText({})).toBe("{}");
    expect(previewOf("", 10)).toEqual({ text: "", truncated: false });
  });

  it("survives arguments that cannot be serialised, without losing the key names", () => {
    const cyclic: Record<string, unknown> = { path: "src/a.ts" };
    cyclic.self = cyclic;

    const text = approvalInputText(cyclic);

    expect(text).toContain("path");
  });
});

/**
 * The engine's standing offer, as the wire spells it.
 *
 * The text is the wording measured on the wire, punctuation and the nested single
 * quotes included: the confirmation has to reproduce it character for character,
 * so the fixture must be the real shape rather than a tidy stand-in.
 */
const STANDING_TEXT = "Yes, and don't ask again for 'New-Item …' in this project";

/** A request whose offers include the engine's standing rule, the way it arrives. */
function approvalWithStandingOffer(overrides: Partial<ApprovalEntity> = {}): ApprovalEntity {
  return approval({
    suggestions: [
      { id: "allow-once", text: "Allow once" },
      { id: APPROVAL_STANDING_SUGGESTION_ID, text: STANDING_TEXT },
      { id: "deny-and-stop", text: "Deny and stop the turn" },
    ],
    ...overrides,
  });
}

/**
 * One bar's confirmation container, or `null` when none is open.
 *
 * @param container the render root
 * @returns the container element
 */
function confirmationOf(container: HTMLElement): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-testid="approval-bar-confirm"]');
}

/**
 * The offer button carrying one engine id.
 *
 * @param container the render root
 * @param suggestionId the engine's id
 * @returns the button, or `null` when it is not rendered
 */
function offerButton(container: HTMLElement, suggestionId: string): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>(`[data-suggestion-id="${suggestionId}"]`);
}

/**
 * One control inside the open confirmation.
 *
 * @param container the render root
 * @param control which of the two controls
 * @returns the button
 */
function confirmButton(container: HTMLElement, control: "accept" | "cancel"): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>(
    `[data-testid="approval-bar-confirm-${control}"]`,
  );

  if (button === null) throw new Error(`the confirmation has no ${control} control`);

  return button;
}

/**
 * Open the standing offer's confirmation, failing loudly if it did not open.
 *
 * @param container the render root
 * @returns the confirmation container
 */
function openConfirmation(container: HTMLElement): HTMLElement {
  const offer = offerButton(container, APPROVAL_STANDING_SUGGESTION_ID);

  if (offer === null) throw new Error("the bar offered no standing suggestion");

  fireEvent.click(offer);

  const confirmation = confirmationOf(container);

  if (confirmation === null) throw new Error("the standing offer opened no confirmation");

  return confirmation;
}

describe("the standing offer asks a second time", () => {
  it("opens a confirmation instead of answering, and sends nothing", () => {
    const { container, answers } = mount(approvalWithStandingOffer());

    openConfirmation(container);

    // The whole point of the step: pressing the engine's standing offer is not an
    // answer yet, so the callback must not have been called at all.
    expect(answers).toEqual([]);
    expect(confirmationOf(container)).not.toBeNull();
  });

  it("quotes the engine's text character for character and states the consequence", () => {
    const { container } = mount(approvalWithStandingOffer());

    openConfirmation(container);

    // Character for character, asserted against the entity this test built rather
    // than against a copy of the sentence: a trimmed, ellipsised or re-worded quote
    // fails here, and so does one that "helpfully" translated the engine's words.
    const quoted = container.querySelector('[data-testid="approval-bar-confirm-offer"]');

    expect(quoted?.textContent).toBe(STANDING_TEXT);

    // And the sentence about the rule being the engine's: present, and not the
    // engine's own words repeated back as if they were this interface's.
    const persisted = container.querySelector(".hz-approval-bar__confirm-note")?.textContent ?? "";

    expect(persisted).not.toBe("");
    expect(persisted).not.toBe(STANDING_TEXT);
  });

  it("sends the engine's own id once confirmed", () => {
    const { container, answers } = mount(approvalWithStandingOffer());

    openConfirmation(container);
    fireEvent.click(confirmButton(container, "accept"));

    expect(answers).toEqual([
      {
        kind: "suggestion",
        requestId: "request-1",
        suggestionId: APPROVAL_STANDING_SUGGESTION_ID,
      },
    ]);
  });

  it("sends nothing when cancelled, and brings the offers back", () => {
    const { container, answers } = mount(approvalWithStandingOffer());

    openConfirmation(container);
    fireEvent.click(confirmButton(container, "cancel"));

    expect(answers).toEqual([]);
    expect(confirmationOf(container)).toBeNull();
    // Every offer is back, in the engine's order: cancelling is not a decision, so
    // the bar has to be exactly where it was.
    expect(suggestionButtons(container).map((button) => button.dataset.suggestionId)).toEqual([
      "allow-once",
      APPROVAL_STANDING_SUGGESTION_ID,
      "deny-and-stop",
    ]);
  });

  it("still answers an offer it does not recognise on the first press", () => {
    // The case a confirmation-on-everything implementation breaks: only the id
    // whose meaning this component knows gets a second step. Every other offer the
    // engine sends is answered immediately, including ones added after this code.
    const { container, answers } = mount(
      approval({ suggestions: [{ id: "something-new", text: "Yes, and remember for this turn" }] }),
    );

    fireEvent.click(offerButton(container, "something-new") as HTMLButtonElement);

    expect(answers).toEqual([
      { kind: "suggestion", requestId: "request-1", suggestionId: "something-new" },
    ]);
    expect(confirmationOf(container)).toBeNull();
  });

  it("leaves no way to send a second answer while the confirmation is open", () => {
    const { container, answers } = mount(approvalWithStandingOffer());

    const confirmation = openConfirmation(container);

    // The offers are gone from the document, not merely disabled: there is no node
    // to click, so the other decisions cannot be sent from the same bar.
    expect(suggestionButtons(container)).toHaveLength(0);
    expect(offerButton(container, "allow-once")).toBeNull();
    expect(offerButton(container, "deny-and-stop")).toBeNull();

    // The only controls inside the confirmation are the two it drew: nothing that
    // carries a suggestion id survives in there to be clicked a second time.
    expect(
      confirmation.querySelectorAll("button[data-suggestion-id], button[data-testid]").length,
    ).toBe(2);

    fireEvent.click(confirmButton(container, "accept"));

    // Exactly one answer was sent across the whole interaction.
    expect(answers).toHaveLength(1);
  });

  it("keeps refusal available while the confirmation is open", () => {
    const { container, answers } = mount(approvalWithStandingOffer());

    const confirmation = openConfirmation(container);
    const deny = denyButton(container);

    // Refusing is outside the confirmation and still live: the second step must not
    // trap a reader who has decided against the whole request.
    expect(confirmation.contains(deny)).toBe(false);
    expect(deny.disabled).toBe(false);

    fireEvent.click(deny);

    expect(answers).toEqual([{ kind: "deny", requestId: "request-1" }]);
  });

  it("backs out on Escape without sending", () => {
    const { container, answers } = mount(approvalWithStandingOffer());

    const confirmation = openConfirmation(container);

    fireEvent.keyDown(confirmation, { key: "Escape" });

    expect(answers).toEqual([]);
    expect(confirmationOf(container)).toBeNull();
    expect(suggestionButtons(container)).toHaveLength(3);
  });

  it("can be operated from the keyboard, and starts focus on cancel", () => {
    const { container, answers } = mount(approvalWithStandingOffer());

    const confirmation = openConfirmation(container);
    const cancel = confirmButton(container, "cancel");
    const accept = confirmButton(container, "accept");

    // It is a real dialog with an accessible name, and both controls are native
    // buttons, so Tab and Enter operate it without a key handler of ours.
    expect(confirmation.getAttribute("role")).toBe("alertdialog");
    expect(confirmation.getAttribute("aria-labelledby")).toBeTruthy();
    expect(accept.tagName).toBe("BUTTON");
    expect(cancel.tagName).toBe("BUTTON");
    expect(accept.type).toBe("button");
    expect(cancel.type).toBe("button");

    // Focus lands on cancel: a reader who was already pressing Enter backs out
    // rather than persisting a rule.
    expect(document.activeElement).toBe(cancel);

    fireEvent.click(cancel);

    expect(answers).toEqual([]);
  });

  it("closes itself when the engine withdraws the offer under it", () => {
    // A host re-rendering the bar with the offer gone must not leave a confirmation
    // for an id the engine is no longer asking about. Rendered directly rather than
    // through `mount`, because this case needs `rerender` and `mount` records
    // answers by appending to a local array.
    const answers: ApprovalAnswer[] = [];
    const onAnswer = (answer: ApprovalAnswer): void => {
      answers.push(answer);
    };
    const { container, rerender } = render(
      <ApprovalBar
        approval={approvalWithStandingOffer()}
        onAnswer={onAnswer}
        isToolCallVisible={() => true}
      />,
    );

    openConfirmation(container);

    rerender(
      <ApprovalBar
        approval={approvalWithStandingOffer({
          suggestions: [{ id: "allow-once", text: "Allow once" }],
        })}
        onAnswer={onAnswer}
        isToolCallVisible={() => true}
      />,
    );

    expect(confirmationOf(container)).toBeNull();
    // And nothing was sent on the way out: withdrawing an offer is not an answer.
    expect(answers).toEqual([]);
  });
});

describe("the stylesheet", () => {
  it("references only declared slots and never a var() fallback", () => {
    const known = new Set(ALL_TOKEN_SLOTS);

    for (const name of referencedTokens(APPROVAL_BAR_CSS)) {
      expect(known.has(name), name).toBe(true);
    }

    expect(APPROVAL_BAR_CSS).not.toMatch(/var\(\s*--ui-[A-Za-z0-9-]+\s*,/);
  });

  it("names no raw colour; every colour goes through a token", () => {
    expect(APPROVAL_BAR_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\s*\(/);
  });

  it("leaves both controls a visible focus ring", () => {
    const focus = ruleOf(
      APPROVAL_BAR_CSS,
      ".hz-approval-bar__suggestion:focus-visible, .hz-approval-bar__deny:focus-visible",
    );

    expect(focus).toContain("outline: 2px solid var(--ui-color-accent-1)");
    expect(focus).toContain("outline-offset");
  });

  it("draws refusal as a different control from an offer", () => {
    // The treatments differ in fill, which is what makes "these are my options" and
    // "this is me saying no" readable at a glance; the shared geometry is asserted
    // too, so the difference cannot drift into a size the layout did not plan for.
    const offer = declarationsFor(APPROVAL_BAR_CSS, ".hz-approval-bar__suggestion");
    const refuse = declarationsFor(APPROVAL_BAR_CSS, ".hz-approval-bar__deny");

    expect(offer).toContain("background-color: var(--ui-color-accent-1)");
    expect(refuse).toContain("background-color: var(--ui-color-surface-1)");
    expect(refuse).toContain("color: var(--ui-color-danger-1)");
    expect(refuse).toContain("margin-inline-start");
    // Both are the same size, because they are one row of equal halves; only the
    // treatment and the placement separate them.
    expect(offer).toContain("padding: var(--ui-space-2) var(--ui-space-4)");
    expect(refuse).toContain("padding: var(--ui-space-2) var(--ui-space-4)");
  });

  it("injects one sheet behind a stable id, beside the tokens it depends on", () => {
    document.getElementById(APPROVAL_BAR_STYLE_ELEMENT_ID)?.remove();

    const first = ensureApprovalBarStyles(document);
    const second = ensureApprovalBarStyles(document);

    expect(first.id).toBe(APPROVAL_BAR_STYLE_ELEMENT_ID);
    expect(second).toBe(first);
    expect(document.querySelectorAll(`#${APPROVAL_BAR_STYLE_ELEMENT_ID}`)).toHaveLength(1);
    expect(first.textContent).toBe(APPROVAL_BAR_CSS);
    expect(document.querySelectorAll("style").length).toBeGreaterThan(0);
  });
});
