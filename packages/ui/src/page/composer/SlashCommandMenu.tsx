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

import { useEffect, type ReactElement } from "react";

import { installTokens } from "../../tokens/index.js";
import type { CommandName } from "../conversation-commands.js";

/** One offerable row. */
export interface SlashCommandItem {
  /** Canonical spelling, which is also what picking the row inserts. */
  readonly name: CommandName;
  /** The extra line under the name, when the caller has a translation for it. */
  readonly description?: string;
}

/** Props of {@link SlashCommandMenu}. */
export interface SlashCommandMenuProps {
  /** Rows to draw, in menu order. Never empty: the composer hides the list then. */
  readonly items: readonly SlashCommandItem[];
  /** Index of the highlighted row. */
  readonly activeIndex: number;
  /** Pick a row. The caller fills the box; nothing is submitted here. */
  readonly onPick: (name: CommandName) => void;
  /** Move the highlight, for the pointer entering a row. */
  readonly onActivate: (index: number) => void;
  /** A stable id for the list, so the textarea can name it. */
  readonly id: string;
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
.hz-composer__commands {
  margin: var(--ui-space-0);
  padding: var(--ui-space-1);
  list-style: none;
  max-height: 12rem;
  overflow-y: auto;
  border: 1px solid var(--ui-color-neutral-3);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-1);
}

.hz-composer__command-name {
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
  color: var(--ui-color-neutral-1);
}

.hz-composer__command-desc {
  display: block;
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-2);
}

.hz-composer__commands [role="option"] {
  padding: var(--ui-space-1) var(--ui-space-2);
  border-radius: var(--ui-radius-1);
  cursor: pointer;
}

/* The highlight is the only thing that moves with the arrow keys, so it has to
   be unmistakable: a reader who cannot see which row Enter will pick is being
   asked to guess. */
.hz-composer__commands [role="option"][data-active="true"] {
  background-color: var(--ui-color-surface-2);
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
  // Injected here rather than by the composer: this is the module whose markup
  // the selectors name, so a copy rendered anywhere -- a test, another surface --
  // draws correctly without a second call site to remember.
  useEffect(() => {
    ensureSlashCommandMenuStyles();
  }, []);

  return (
    <ul
      className="hz-composer__commands"
      id={props.id}
      role="listbox"
      aria-label={props.label}
      data-testid="composer-commands"
    >
      {props.items.map((item, index) => (
        <li
          key={item.name}
          id={commandOptionId(props.id, index)}
          role="option"
          aria-selected={index === props.activeIndex}
          data-testid={`composer-command-${item.name}`}
          data-active={index === props.activeIndex ? "true" : undefined}
          // `onMouseDown` rather than `onClick`: the click's default action moves
          // focus to the row, and the box must keep the keyboard. Preventing the
          // default keeps the caret where the reader left it, which is the whole
          // requirement for a list drawn above a textarea.
          onMouseDown={(event) => {
            event.preventDefault();
            props.onPick(item.name);
          }}
          onMouseEnter={() => {
            props.onActivate(index);
          }}
        >
          <span className="hz-composer__command-name">/{item.name}</span>
          {item.description === undefined ? null : (
            <span className="hz-composer__command-desc">{item.description}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
