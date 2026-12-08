/**
 * The completion list above the composer.
 *
 * Why this is a list rather than a keyboard handler
 *   Moving the highlight, picking a row and closing the list are one thing: a
 *   cursor over a fixed set of rows. The composer owns the keystrokes because
 *   the textarea owns the focus, and the composer owns the draft because the
 *   draft is controlled. What is left -- rows, highlight, accessible state -- is
 *   this module, so the composer's key handling stays a handful of lines and the
 *   list can be rendered in a test without a textarea.
 *
 * Why it draws no copy
 *   Every row shows its canonical name, which is the string the reader will
 *   submit and the only part that cannot be translated. The list's accessible
 *   name and each row's description are drawn only when the caller injects one,
 *   because the catalogue is the caller's: a key invented here would be a key
 *   the catalogues do not have, and rendering it would put a missing-translation
 *   marker in front of the reader.
 *
 * Why the accessible state lives here
 *   A screen-reader user has to hear three things: that a list of candidates is
 *   open, which row is highlighted, and that picking one only fills the box. The
 *   listbox/option pairing with `aria-selected` and `aria-activedescendant` is
 *   the vocabulary for exactly that, and it belongs to the element that renders
 *   the rows.
 */

import { useEffect, useRef, type ReactElement } from "react";

import { installTokens } from "../../tokens/index.js";

/**
 * One offerable row.
 *
 * The row carries the words, the secondary line and the reason a row cannot be
 * run -- nothing else. What the row inserts and where it is inserted belongs to
 * the composer: a list that knew how to edit a draft would need a copy of the
 * draft, and the copy is where the two would drift.
 */
export interface SlashCommandItem {
  /** Stable identity of the row within this list, also its test handle. */
  readonly id: string;
  /** The words the row prints. The caller already spelled them. */
  readonly label: string;
  /** The extra line under the label, when the caller has one for this row. */
  readonly detail?: string;
  /**
   * Why this row cannot be run right now.
   *
   * Drawn under the detail in the secondary slot, never as a badge or a second
   * bar: the row still describes a word the reader may type, and the reason is
   * the explanation rather than the whole row.
   */
  readonly unavailableReason?: string;
}

/** Props of {@link SlashCommandMenu}. */
export interface SlashCommandMenuProps {
  /** Rows to draw, in menu order. Never empty: the composer hides the list then. */
  readonly items: readonly SlashCommandItem[];
  /** Index of the highlighted row. */
  readonly activeIndex: number;
  /** Pick a row by its position. The caller fills the box; nothing is submitted. */
  readonly onPick: (index: number) => void;
  /** Move the highlight, for the pointer entering a row. */
  readonly onActivate: (index: number) => void;
  /** A stable id for the list, so the textarea can name it. */
  readonly id: string;
  /**
   * Turn a row's reason code into the reader's language.
   *
   * The composer owns the catalogue and passes its translator in; a list rendered
   * alone falls back to the code itself, which is still text a reader can see.
   */
  readonly reasonText?: (reason: string) => string;
  /**
   * The list's accessible name, already translated by the caller.
   *
   * Absent when the caller has no translation, in which case the list carries
   * none rather than an English guess: the textarea that controls it is itself
   * labelled, and a second, untranslated name is worse than none.
   */
  readonly label?: string;
}

/** Marks the style element these rules live in, so injection stays idempotent. */
export const SLASH_COMMAND_MENU_STYLE_ELEMENT_ID = "haruyuki-ui-page-composer-commands";

/**
 * The list's rules.
 *
 * Here rather than in the composer's stylesheet because this module owns the
 * markup these selectors name: a stylesheet in another file is a second place
 * that has to be edited whenever a row gains an element, and the two drift the
 * first time somebody renames one. Every value is a token -- a bare colour would
 * be the one rule the theme switch cannot reach.
 *
 * The composer's own stylesheet is still installed by `ensureComposerStyles`,
 * which the composer calls on every render; the list only needs its own rules
 * because it is also rendered by tests without a composer around it.
 */
export const SLASH_COMMAND_MENU_CSS = `
@keyframes hz-slash-menu-in {
  from {
    opacity: 0;
    transform: translateY(6px) scale(0.985);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

.hz-composer__commands {
  box-sizing: border-box;
  margin: var(--ui-space-0);
  max-width: 100%;
  padding: var(--ui-space-1);
  list-style: none;
  max-height: 12rem;
  overflow-y: auto;
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-3);
  background-color: var(--ui-color-surface-1);
  box-shadow:
    0 6px 20px var(--ui-color-shadow),
    0 1px 4px var(--ui-color-shadow-subtle);
  animation: hz-slash-menu-in var(--ui-motion-duration-2) var(--ui-motion-easing-3);
}

.hz-composer__command-name {
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
  color: var(--ui-color-neutral-1);
  transition: color var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.hz-composer__command-desc {
  display: block;
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-2);
}

.hz-composer__commands [role="option"] {
  min-width: var(--ui-space-0);
  padding: var(--ui-space-1) var(--ui-space-2);
  border-radius: var(--ui-radius-1);
  cursor: pointer;
  overflow-wrap: anywhere;
  scroll-margin-block: var(--ui-space-1);
  transition:
    background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    color var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

/* The highlight is the only thing that moves with the arrow keys, so it has to
   be unmistakable: a reader who cannot see which row Enter will pick is being
   asked to guess. */
.hz-composer__commands [role="option"][data-active="true"] {
  background-color: var(--ui-color-accent-3);
}

.hz-composer__commands [role="option"][data-active="true"] .hz-composer__command-name {
  color: var(--ui-color-accent-1);
  font-weight: var(--ui-font-weight-2);
}

/* An unavailable row is still a word the reader may type, so it keeps its name
   and only steps back into the secondary colour; the reason below it carries the
   explanation and wraps on a narrow panel instead of widening the list. */
.hz-composer__commands [role="option"][data-unavailable="true"] .hz-composer__command-name {
  color: var(--ui-color-neutral-2);
}

.hz-composer__command-reason {
  display: block;
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-warning-1);
  overflow-wrap: anywhere;
}
`;

/** Inject the list's rules once per document; the id makes it idempotent. */
export function ensureSlashCommandMenuStyles(): void {
  installTokens();

  const document_ = document;
  const existing = document_.getElementById(SLASH_COMMAND_MENU_STYLE_ELEMENT_ID);

  if (existing !== null) return;

  const element = document_.createElement("style");
  element.id = SLASH_COMMAND_MENU_STYLE_ELEMENT_ID;
  element.textContent = SLASH_COMMAND_MENU_CSS;
  document_.head.appendChild(element);
}

/** The id of one row, so the textarea can point at the highlighted one. */
export function commandOptionId(listId: string, index: number): string {
  return `${listId}-option-${String(index)}`;
}

/**
 * Render the candidate list.
 *
 * @param props rows, highlight and the two callbacks
 * @returns the listbox element
 */
export function SlashCommandMenu(props: SlashCommandMenuProps): ReactElement {
  const list = useRef<HTMLUListElement | null>(null);

  // Injected here rather than by the composer: this is the module whose markup
  // the selectors name, so a copy rendered anywhere -- a test, another surface --
  // draws correctly without a second call site to remember.
  useEffect(() => {
    ensureSlashCommandMenuStyles();
  }, []);

  // The list scrolls once it has more rows than fit, and the highlight can walk
  // past the edge. Scrolling only after the fact would leave the row Tab is
  // about to accept out of sight, so the highlighted row is kept in view
  // whenever the highlight or the rows change. `scrollIntoView` is probed
  // because the test DOM does not implement it.
  useEffect(() => {
    const active_ = list.current?.querySelector<HTMLElement>('[data-active="true"]');

    if (active_ === null || active_ === undefined) return;
    if (typeof active_.scrollIntoView !== "function") return;

    active_.scrollIntoView({ block: "nearest" });
  }, [props.activeIndex, props.items]);

  return (
    <ul
      ref={list}
      className="hz-composer__commands"
      id={props.id}
      role="listbox"
      aria-label={props.label}
      data-testid="composer-commands"
    >
      {props.items.map((item, index) => (
        <li
          key={item.id}
          id={commandOptionId(props.id, index)}
          role="option"
          aria-selected={index === props.activeIndex}
          data-testid={`composer-command-${item.id}`}
          data-active={index === props.activeIndex ? "true" : undefined}
          data-unavailable={item.unavailableReason === undefined ? undefined : "true"}
          // `onMouseDown` rather than `onClick`: the click's default action moves
          // focus to the row, and the box must keep the keyboard. Preventing the
          // default keeps the caret where the reader left it, which is the whole
          // requirement for a list drawn above a textarea.
          onMouseDown={(event) => {
            event.preventDefault();
            props.onPick(index);
          }}
          onMouseEnter={() => {
            props.onActivate(index);
          }}
        >
          <span className="hz-composer__command-name">{item.label}</span>
          {item.detail === undefined ? null : (
            <span className="hz-composer__command-desc">{item.detail}</span>
          )}
          {item.unavailableReason === undefined ? null : (
            <span className="hz-composer__command-reason">
              {props.reasonText === undefined
                ? item.unavailableReason
                : props.reasonText(item.unavailableReason)}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
