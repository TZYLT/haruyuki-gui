/**
 * The composer: the one control a user types into.
 *
 * Why the value is controlled
 *   The draft belongs to the conversation, not to this box: the visual and
 *   interaction spec makes it a shared store keyed by conversation id, because
 *   the same conversation can be open twice and both copies must show the same
 *   unsent text. A composer that kept the text in its own `useState` would have to be taught to mirror it, and
 *   the mirror is where the two copies drift.
 *
 * Why `Enter` sends and `Shift+Enter` breaks
 *   The dominant convention for a chat box, and the one a reader arrives with.
 *   The cost is that a multi-line paragraph needs a modifier key; the benefit is
 *   that the ordinary case -- type one line, send -- is one keystroke.
 *
 * Why `Enter` never accepts a candidate
 *   It is the send key first. The candidate list can be open for a draft the
 *   reader is about to send -- a bare command one letter short, a line that
 *   already carries an argument whose next word happens to prefix a child -- and
 *   an Enter that rewrote that line instead of sending it was the list taking a
 *   keystroke the reader had aimed at the conversation. Accepting a row is a
 *   different intent and has its own keys: Tab, a click, and the arrow keys that
 *   move the highlight before either. `Shift+Enter` keeps the line break.
 *
 * Why composition is tracked
 *   An IME composes a candidate before it commits characters, and the `Enter`
 *   that picks a candidate arrives as an ordinary keydown. Sending on it would
 *   turn "pick 你好" into "sent a half-typed word", which is the loudest possible
 *   failure for the majority of this product's users. `isComposing` and the
 *   `keyCode 229` fallback both report the same state; both are checked because
 *   either can be missing depending on the browser build.
 *
 * Why the buttons are a plain `<button>` rather than the component layer's
 *   `Button`: the shared `Button` renders its own surface with its own states,
 *   and a page that embeds it inside a composer ends up styling two layers of
 *   chrome around one 32-pixel control. The composer's own two controls are
 *   drawn here so their type, spacing and disabled states come from the same
 *   rules as the box they sit beside.
 *
 * Why a locked composer says nothing about being locked
 *   Two panels can show one conversation, and only the focused one may write:
 *   they share one draft, and two writers would either merge two cursors (a
 *   guess) or overwrite each other. The unfocused box is read-only, and that is
 *   the whole explanation. A label such as "the input is in another panel" would
 *   describe a focus the reader can see, so it is not drawn.
 *
 * Why the draft arrives as three states rather than as a string
 *   A draft can be unread, known to be absent, or known text (possibly empty).
 *   The composer must not turn "we have not read it yet" into an empty box that
 *   invites typing as if the reader had cleared it: the first has not been
 *   answered, the second is a fact. It therefore takes the state as it is, marks
 *   the unread case, and never invents a value.
 *
 * Why composition does not reach the draft
 *   An IME holds a candidate (half-typed pinyin, a kana run) before it commits.
 *   Mirroring that intermediate string would put it in the shared draft and
 *   therefore in every other panel, which then flashes a word that was never
 *   written. Only committed text is handed on; the candidate stays in this box,
 *   which is where the IME is drawing it anyway.
 *
 * Why the box takes a ref
 *   A surface drawn above the composer can be dismissed, and dismissing it
 *   unmounts the control that held the focus. The document is then left with no
 *   focused element, so the reader's next keystroke goes to the body: the box
 *   looks unresponsive until they click it, which reads as an intermittent
 *   fault rather than as a lost focus. The page hands the keyboard back through
 *   {@link returnFocusToComposer} using this ref.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type Ref,
} from "react";

import { useT } from "../../i18n/index.js";
import { commandCopyOf } from "../conversation-command-copy.js";
import type { DraftValue } from "../drafts/index.js";
import {
  completeConversationCommand,
  type ConversationCommandCandidate,
  type RuntimeCommandWord,
} from "../conversation-command-tree.js";
import {
  availabilityFromSupport,
  availableCommands,
  COMMAND_REGISTRY,
  hasCommandArgs,
  UNKNOWN_COMMAND_AVAILABILITY,
  type CommandAvailability,
  type CommandName,
  type CommandSupportMap,
} from "../conversation-commands.js";
import { commandOptionId, SlashCommandMenu } from "./SlashCommandMenu.js";
import { ensureComposerStyles } from "./styles.js";

/** How tall the box may grow before it scrolls, in lines. */
export const COMPOSER_MAX_ROWS = 8;

/** The list's element id, so the textarea can name the list it controls. */
const COMMAND_LIST_ID = "hz-composer-commands";

/**
 * The flat-table names, for the transition filter below.
 *
 * Kept as a set beside the tree so dropping the old support property is one
 * deletion: the filter asks "did the flat table know this root, and did it hide
 * it", and the tree does not have to grow a second availability concept.
 */
const FLAT_COMMAND_NAMES: ReadonlySet<string> = new Set(
  COMMAND_REGISTRY.map((definition) => definition.name),
);

/** No names hidden, for the path where the caller owns availability. */
const EMPTY_NAMES: ReadonlySet<string> = new Set();

/**
 * The two reason codes that keep the engine command out of the root list.
 *
 * The flat table never offered `/reload` until the runtime advertised it, and the
 * tree would otherwise show it with the reason. The public behaviour stays the
 * same: while the runtime has not confirmed the command, the menu does not offer
 * it -- but typing the word still reaches the submit path, which explains why it
 * cannot run.
 */
const HIDDEN_RELOAD_REASONS: ReadonlySet<string> = new Set([
  "reload-unconfirmed",
  "reload-unsupported",
]);

/** The draft an accepted row produces, and where the caret belongs. */
interface AcceptedCandidate {
  readonly text: string;
  readonly caret: number;
}

/**
 * Apply a candidate to the draft.
 *
 * The replacement is a range, not a prefix: only the word the caret is being
 * typed into is written over, and the rest of the line -- arguments already
 * settled, text the reader parked after the caret -- survives. Accepting a row
 * asks for the separating space, which is what opens the next level; the space
 * is skipped when the text already continues with whitespace, so a caret parked
 * mid-line cannot gain a second one.
 *
 * @param text the draft as typed
 * @param candidate the row being accepted
 * @returns the new draft and the caret offset inside it
 */
function acceptCandidate(text: string, candidate: ConversationCommandCandidate): AcceptedCandidate {
  const tail = text.slice(candidate.replaceEnd);
  const space = /^\s/.test(tail) ? "" : " ";
  const inserted = `${candidate.insertText}${space}`;

  return {
    text: `${text.slice(0, candidate.replaceStart)}${inserted}${tail}`,
    caret: candidate.replaceStart + inserted.length,
  };
}

/**
 * What the composer is doing right now.
 *
 * `sending` is the moment between the keystroke and the engine's acknowledgement;
 * `streaming` is a turn that is running and can be stopped. They are separate
 * states because the two buttons differ: one is disabled, the other is live.
 */
export type ComposerState = "idle" | "sending" | "streaming" | "stopped";

/** Props of {@link Composer}. */
export interface ComposerProps {
  /**
   * The draft this conversation holds: text, `null` when the read found none,
   * or `undefined` when it has not been read yet.
   *
   * Deliberately not coerced to a string before it arrives. The three states
   * decide different things below, and a default `""` applied here would erase
   * the difference before any render could show it.
   */
  readonly value: DraftValue;
  /** Called on every keystroke with the committed text, so the draft can follow. */
  readonly onChange: (next: string) => void;
  /** Send the current text. Not called for empty or whitespace-only input. */
  readonly onSend: () => void;
  /** Ask the engine to stop the running turn. */
  readonly onStop: () => void;
  /** What the composer is doing; drives the buttons and the hint row. */
  readonly state: ComposerState;
  /**
   * Whether this instance may write.
   *
   * `true` renders the box read-only and disables both actions. It adds no
   * sentence: the focused panel is the only one that accepts text, and the
   * reader can see which one that is.
   */
  readonly locked?: boolean;
  readonly hasAttachments?: boolean;
  /** Wait for a pending model change before sending the next turn. */
  readonly sendDisabled?: boolean;
  /**
   * Why the last attempt failed, in the engine's own words.
   *
   * A string rather than a boolean: "it did not work" is the one message an
   * error state must never carry, and the page has the engine's text already.
   */
  readonly error?: string | null;
  /**
   * A notice that is neither an error nor a state, such as "已排队".
   *
   * Drawn in the hint row above the box, where the reader is looking, rather
   * than as a toast that they may miss.
   */
  readonly notice?: string | null;
  /**
   * The box itself, so the page can give it the focus back.
   *
   * A page cannot reach into this component, and the one act it has to perform
   * on the box -- handing the keyboard back after a surface above it is
   * dismissed -- needs the element. A prop rather than a look-up by test id,
   * because a query would make the page depend on how the box is marked up.
   */
  readonly inputRef?: Ref<HTMLTextAreaElement | null>;
  /**
   * What is known about each command, from the flat table's era.
   *
   * Kept for a caller that has not moved to `commandReadiness` yet: it still
   * decides whether the engine command may be offered at all. A caller that
   * passes readiness has taken that decision over, and this property no longer
   * filters anything.
   */
  readonly commandSupport?: CommandSupportMap;
  /**
   * Why a command path cannot run right now, asked one path at a time.
   *
   * The caller owns this answer and hands back the runtime's own **reason code**
   * rather than a sentence: the same code must mean one sentence per language,
   * and the composer is not the layer that knows the wording. The code is
   * offered in the economy slot beneath the word; see `commandReasonText` for
   * how it becomes text. `undefined` means nothing is known against the path.
   * During the transition the `commandSupport` property above is still honoured
   * for the flat table's engine command.
   */
  readonly commandReadiness?: (path: string) => string | undefined;
  readonly runtimeCommandWords?: readonly RuntimeCommandWord[];
  /**
   * Turn a reason code into the reader's language.
   *
   * The host supplies this because the catalogue is the host's: a reason code is
   * a stable identifier, not a sentence, and a code this function cannot translate
   * is still drawn (the generic "unavailable" wording) rather than dropped --
   * a row with no explanation is worse than a vague one.
   */
  readonly commandReasonText?: (reason: string) => string;
  /**
   * The list's accessible name, already translated by the caller.
   *
   * The composer does not invent this text: a catalogue key is the caller's
   * decision, and this component must stay renderable with none.
   */
  readonly commandMenuLabel?: string;
  readonly commandDescriptions?: Partial<Record<CommandName, string>>;
  /**
   * Bump this number to open the candidate list without typing a slash.
   *
   * `/help` is the reason: the command opens the same list the reader would get
   * from `/`, and by the time the command is recognised the draft no longer
   * looks like a prefix. A counter rather than a boolean because two opens in a
   * row are two events, and a boolean that stayed `true` would be one event.
   */
  readonly openCommandMenuSignal?: number;
}

/** How a draft looks at this moment, for the markup and for a test. */
function draftStateOf(value: DraftValue): "unread" | "absent" | "empty" | "text" {
  if (value === undefined) return "unread";
  if (value === null) return "absent";

  return value === "" ? "empty" : "text";
}

/** Whether the box may grow a line rather than scroll. */
function rowsFor(text: string): number {
  const lines = text.split("\n").length;

  return Math.min(Math.max(lines, 1), COMPOSER_MAX_ROWS);
}

/**
 * Render the composer.
 *
 * @param props the draft, the two verbs and the state
 * @returns the composer element
 */
export function Composer(props: ComposerProps): ReactElement {
  ensureComposerStyles();

  const t = useT();
  const input = useRef<HTMLTextAreaElement | null>(null);
  const inputRef = props.inputRef;

  // Two owners, one node: this component needs the element to set its row count,
  // and the page needs it to hand the keyboard back. A merging callback ref keeps
  // both current without a second copy of the element anywhere.
  const setInput = useCallback(
    (node: HTMLTextAreaElement | null): void => {
      input.current = node;

      if (typeof inputRef === "function") inputRef(node);
      else if (inputRef !== null && inputRef !== undefined) inputRef.current = node;
    },
    [inputRef],
  );

  // Composition is tracked in a ref as well as in state: the keydown handler
  // reads it in the same tick the IME commits, and a state update would not have
  // been flushed by then. The state is what keeps the *displayed* text alive:
  // the textarea is controlled by `props.value`, which does not move while the
  // IME is composing, so any render in that window (a streaming tick, a status
  // change) would write the old value back over the candidate text and the
  // reader's composition would vanish from the box. Holding the in-flight text
  // here keeps the box showing what the IME has, without sending it anywhere.
  const composing = useRef(false);
  const [composingText, setComposingText] = useState<string | null>(null);
  // The value this component last committed out of a composition. The input that
  // follows a `compositionend` can carry the same text, and committing it twice
  // would be a second write of one keystroke's worth of text.
  const committed = useRef<string | null>(null);

  const locked = props.locked === true;

  // Unread is not empty. The box shows no text because there is none to show
  // yet, so it does not offer the placeholder that an empty draft does; it stays
  // typeable all the same, because a host that never answers the read must not
  // leave the reader with a keyboard that goes nowhere.
  const unread = props.value === undefined;
  const text = props.value ?? "";
  // What the box draws: the reader's committed draft, or the IME's in-flight
  // text while there is one. `text` stays committed so the menu, the rows and
  // the submit path never see a candidate that was not chosen.
  const shown = composingText ?? text;

  const busy = props.state === "sending" || props.state === "streaming";
  const canSend =
    !locked &&
    props.sendDisabled !== true &&
    (text.trim() !== "" || props.hasAttachments === true) &&
    !busy;
  const streaming = props.state === "streaming";
  const canStop = streaming && !locked;

  /**
   * What the runtime answered, as the availability the shared table reads.
   *
   * Omitted props mean "nobody has answered", which is the unknown availability
   * rather than an empty list: the two produce the same menu today, but a
   * refusal message must not tell the reader the runtime said no when it has
   * not said anything.
   */
  const availability: CommandAvailability = useMemo(
    () =>
      props.commandSupport === undefined
        ? UNKNOWN_COMMAND_AVAILABILITY
        : availabilityFromSupport(props.commandSupport),
    [props.commandSupport],
  );

  // The list opens while the draft is a command prefix. Esc and a pick close it;
  // `closedFor` remembers the exact draft they closed it for, so the list stays
  // shut while that draft is unchanged and a further keystroke reopens it --
  // which is what a reader expects of a key that only dismisses.
  const [closedFor, setClosedFor] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  // The draft the caller's signal opened the list for, or `null`.
  //
  // Bound to the text rather than kept as a flag, because a flag outlives the
  // draft it was set for: the page clears the box after `/help`, the reader
  // types a sentence, and a leftover flag would keep the list open and turn
  // their Enter into a pick -- silently replacing what they wrote. Storing the
  // draft makes the opening expire the moment the draft is something else.
  const [boostedFor, setBoostedFor] = useState<string | null>(null);

  // The explicit open is for a draft with nothing to protect: a line that already
  // carries arguments would have its words replaced by the whole-list offer, so
  // the signal does not apply there. Typed completion itself is the tree's
  // business and works at every level.
  const argful = hasCommandArgs(text);
  const signal = props.openCommandMenuSignal;

  // Where the caret is in the committed draft. The completion table needs it to
  // know which word is being edited; the reader moves it without changing the
  // text (arrow keys, Home/End, a click), so it is tracked here rather than
  // assumed to sit at the draft's end.
  const [caret, setCaret] = useState(text.length);
  const caretRef = useRef(text.length);
  // The caret an accepted row asked for, applied once the caller hands the new
  // draft back: a controlled box cannot be moved before it renders the text the
  // caret belongs in.
  const [pendingCaret, setPendingCaret] = useState<AcceptedCandidate | null>(null);

  // The open signal is an event, not a state: it opens the list once, for the
  // draft that was in the box at that moment.
  useEffect(() => {
    if (signal === undefined || signal === 0) return;

    setBoostedFor(text);
    setClosedFor(null);
    setActiveIndex(0);
    // `text` is read, not watched: re-running on every keystroke would reopen
    // the list the reader has already typed away from. That is why it is not in
    // the dependency list below, and why the expiry effect after it exists.
  }, [signal]);

  // The opening has served its purpose once the draft moved on, so it is dropped
  // rather than left to match again: without this, clearing the box back to the
  // draft the signal arrived with would reopen a list the reader had typed away
  // from.
  useEffect(() => {
    if (boostedFor !== null && text !== boostedFor) setBoostedFor(null);
  }, [boostedFor, text]);

  const boosted = !argful && boostedFor !== null && text === boostedFor;

  /**
   * What the runtime refuses, as the tree asks for it.
   *
   * The caller answers with its own reason codes; without that knowledge the
   * tree's own barriers still apply. This is not the display wording: see
   * `reasonText` below.
   */
  const readiness = useCallback(
    (path: string): string | undefined => props.commandReadiness?.(path),
    [props.commandReadiness],
  );

  /**
   * The roots the transition property still hides.
   *
   * The flat table decided visibility by itself -- the engine command was absent
   * until the runtime advertised it -- and the tree instead keeps every root with
   * its reason. Until the page supplies `commandReadiness`, hiding is kept, so an
   * engine command does not appear runnable merely because the caller has not
   * moved to the new property yet. A caller that answers readiness has clearly
   * taken that decision over, and the filter steps aside.
   */
  const legacyHidden = useMemo((): ReadonlySet<string> => {
    if (props.commandReadiness !== undefined) return EMPTY_NAMES;

    const available = new Set(availableCommands(availability).map(({ name }) => name as string));

    return new Set([...FLAT_COMMAND_NAMES].filter((name) => !available.has(name)));
  }, [availability, props.commandReadiness]);

  // The rows the tree offers: the word under the caret, the next level after the
  // caret, and the flags of the command it belongs to. The table owns the range
  // and whether the typed slice already spells the row; the composer only decides
  // how an accept is written.
  const candidates: readonly ConversationCommandCandidate[] = useMemo(() => {
    const named = (candidate: ConversationCommandCandidate): ConversationCommandCandidate => {
      const root = candidate.insertText.startsWith("/");
      const path = root ? candidate.id : candidate.id.replaceAll(".", " ");
      const override = root ? props.commandDescriptions?.[path as CommandName] : undefined;
      const detail = override ?? commandCopyOf(path, t.locale)?.detail;
      return detail === undefined ? candidate : { ...candidate, detail };
    };
    const keep = (candidate: ConversationCommandCandidate): boolean => {
      const word = candidate.insertText.startsWith("/")
        ? candidate.insertText.slice(1)
        : candidate.insertText;

      if (legacyHidden.has(word)) return false;

      // The engine command is the one root whose runtime-incomplete state keeps
      // it out of the menu; every other reason is drawn on the row instead.
      return !(
        word === "reload" &&
        candidate.unavailableReason !== undefined &&
        HIDDEN_RELOAD_REASONS.has(candidate.unavailableReason)
      );
    };

    if (boosted) {
      // The explicit opening has no typed word to complete. The host asks the
      // tree for the root list with the synthetic slash the tree documents, then
      // rewrites the replacement over the whole draft so a pick cannot leave the
      // old words behind it.
      return completeConversationCommand("/", 1, readiness, props.runtimeCommandWords)
        .filter(keep)
        .map((candidate) => ({
          ...named(candidate),
          replaceStart: 0,
          replaceEnd: text.length,
          exact: text === candidate.insertText,
        }));
    }

    return completeConversationCommand(text, caret, readiness, props.runtimeCommandWords)
      .filter(keep)
      .map(named);
  }, [
    boosted,
    caret,
    legacyHidden,
    props.commandDescriptions,
    props.runtimeCommandWords,
    readiness,
    t.locale,
    text,
  ]);

  // How a reason code is drawn: the host translates it, and a host that has not
  // supplied a translator still gets a readable word rather than a raw code.
  const reasonText = useCallback(
    (reason: string): string => props.commandReasonText?.(reason) ?? t("common.about.unavailable"),
    [props.commandReasonText, t],
  );

  const openMenu = !locked && !busy && closedFor !== text && candidates.length > 0;

  // A shrinking list must not leave the highlight past its end.
  const active = candidates.length === 0 ? 0 : Math.min(activeIndex, candidates.length - 1);

  // Follow the caret the element actually has whenever the draft changes from
  // outside this box (the page clearing it, another instance's shared draft, a
  // test handing a new value back). A focused box reports the selection the
  // reader made; an unfocused one was never edited, so its caret belongs at the
  // end of the text the page just wrote. While an IME is composing the element
  // holds the candidate rather than the draft, so the two disagree by design and
  // nothing is read.
  useEffect(() => {
    const node = input.current;

    if (node === null || node.value !== text) return;

    const focused = node.ownerDocument.activeElement === node;
    const position = focused ? Math.min(node.selectionStart, text.length) : text.length;

    if (caretRef.current === position) return;

    caretRef.current = position;
    setCaret(position);
  }, [text]);

  // Apply the caret an accepted row asked for, now that the caller's new draft
  // is on screen. The pending pair is matched against the text rather than
  // applied unconditionally: a page that refused the change (a lock arriving at
  // the same moment) must not have its caret moved on the old draft.
  useEffect(() => {
    if (pendingCaret === null) return;
    if (text !== pendingCaret.text) return;

    const node = input.current;

    if (node === null) return;

    node.setSelectionRange(pendingCaret.caret, pendingCaret.caret);
    caretRef.current = pendingCaret.caret;
    setCaret(pendingCaret.caret);
    setPendingCaret(null);
  }, [pendingCaret, text]);

  /**
   * Read the caret out of the element.
   *
   * The completion table is called with a caret, not with the end of the draft,
   * so every way the reader can move it has to be reported here: typing, a
   * click, arrow keys, Home/End. The value is clamped into the draft because a
   * blur or a page rewrite can leave the element's selection past the text this
   * render knows about.
   *
   * @param node the box whose selection should be tracked
   */
  const syncCaret = (node: HTMLTextAreaElement | null): void => {
    if (node === null) return;

    // Clamped against the element's own value, not this render's prop: a change
    // event can describe text the page has not handed back yet, and clamping to
    // the older draft would report a caret the reader cannot see.
    const position = Math.min(node.selectionStart, node.value.length);

    if (caretRef.current === position) return;

    caretRef.current = position;
    setCaret(position);
  };

  /**
   * Accept a row.
   *
   * The row is written over its own replacement range and the rest of the draft
   * is kept. Accepting adds the separating space that opens the next level, so
   * the reader can keep typing the argument the row began. When the text would
   * not change -- the row is already typed -- only the caret moves, which keeps
   * a second Tab from rewriting the word it already wrote.
   *
   * @param candidate the row to accept
   */
  const accept = useCallback(
    (candidate: ConversationCommandCandidate): void => {
      const accepted = acceptCandidate(text, candidate);

      setBoostedFor(null);
      setActiveIndex(0);

      if (accepted.text === text) {
        const node = input.current;

        if (node === null) return;

        node.setSelectionRange(accepted.caret, accepted.caret);
        caretRef.current = accepted.caret;
        setCaret(accepted.caret);

        return;
      }

      setPendingCaret(accepted);
      caretRef.current = accepted.caret;
      setCaret(accepted.caret);
      props.onChange(accepted.text);
    },
    [props.onChange, text],
  );

  const send = useCallback((): void => {
    if (!canSend) return;

    props.onSend();
  }, [canSend, props.onSend]);

  useEffect(() => {
    // The box grows by whole lines, so the height is expressed as a row count
    // rather than a measured pixel height: a measured height would be a second
    // copy of the line height, which the density switch owns.
    if (input.current === null) return;

    input.current.rows = rowsFor(shown);
  }, [shown]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (locked) return;

    // An IME's Enter picks a candidate and is not a send. Both spellings of
    // "composing" are checked: the property is not present on every build, and
    // the legacy keyCode reports the same state for engines that never set it.
    // This guard runs before the menu's own keys: an IME's arrow keys move its
    // candidate window, and moving our highlight instead would make the
    // composition feel possessed.
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;

    if (openMenu) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();

        const step = event.key === "ArrowDown" ? 1 : -1;
        const next = (active + step + candidates.length) % candidates.length;

        setActiveIndex(next);

        return;
      }

      if (event.key === "Escape") {
        // Esc closes the list and keeps the text. The reader is editing, so the
        // caret stays where it is and the next keystroke goes to the box.
        event.preventDefault();
        setBoostedFor(null);
        setClosedFor(text);

        return;
      }

      const candidate = candidates[active];

      if (event.key === "Tab" && !event.shiftKey && candidate !== undefined) {
        // Tab fills the word and the separating space, which is what opens the
        // next level; the list reopens on whatever the table says next.
        event.preventDefault();
        accept(candidate);

        return;
      }

      // Deliberately no Enter branch: the send key sends, whatever the list is
      // showing. Accepting a row is Tab's job (and the pointer's), so a draft
      // this list would have rewritten still reaches the page as typed.
    }

    if (event.key !== "Enter") return;

    if (event.shiftKey) return;

    event.preventDefault();
    send();
  };

  const onChange = (event: React.ChangeEvent<HTMLTextAreaElement>): void => {
    // The candidate string is the IME's, not the draft's: it has not been
    // committed, so it must not reach the shared store where another panel
    // would read it as text the reader wrote. The native flag is probed rather
    // than read directly because a plain change event's native event is typed
    // as the base `Event`, and the property is not on every build anyway.
    const native = event.nativeEvent;
    // The event's own flag, not this component's bookkeeping. The ref is a
    // guess about the IME's state and it can be wrong for good -- a composition
    // that ends without `compositionend` (a blur, an outside focus change, an
    // IME that cancels itself) would leave it `true` and every later keystroke,
    // English included, would be refused. A change event that says it is not
    // composing is the reader's text, whatever the ref believed.
    const nativeComposing = "isComposing" in native && native.isComposing === true;
    const next = event.target.value;

    if (nativeComposing) {
      // Kept in this box only, so the candidate text survives the renders the
      // page makes while the IME is open, and so nothing downstream sees it.
      setComposingText(next);

      return;
    }

    // The reader typed over the draft, so a caret a candidate asked for no
    // longer describes this text: the page may accept the change and hand back
    // the value this render already replaced, and the stale caret must not land
    // in it.
    setPendingCaret(null);

    // A change with no composing flag while the IME still looks open is the
    // commit itself: some builds deliver the chosen text this way and never send
    // `compositionend` afterwards. Without this line that text was dropped and
    // the box fell back to the old draft -- the candidate closed and nothing was
    // inserted.
    const wasComposing = composing.current;

    composing.current = false;
    setComposingText(null);

    // The event that follows a `compositionend` carries the text that was just
    // committed. It is the same keystroke, so it is one write, not two.
    if (committed.current === next) {
      committed.current = null;
      // The commit still moved the caret, even though it wrote nothing here.
      syncCaret(event.target);

      return;
    }

    committed.current = null;
    props.onChange(next);
    syncCaret(event.target);

    // The reverse order some builds deliver: the commit arrived here first and
    // the `compositionend` follows it. Recording what this change carried lets
    // that event recognise the same keystroke instead of writing it again.
    if (wasComposing) committed.current = next;
  };

  /**
   * End whatever the box believed about the IME.
   *
   * A composition cannot outlive the focus it was typed in: if the reader
   * switches away mid-candidate, the text was never committed and the box must
   * stop waiting for a `compositionend` that is not coming. Without this the
   * flag stayed `true` and the box refused every later keystroke until the
   * panel was remounted.
   */
  const endComposition = (): void => {
    if (!composing.current && composingText === null) return;

    composing.current = false;
    setComposingText(null);
  };

  const onCompositionEnd = (event: React.CompositionEvent<HTMLTextAreaElement>): void => {
    composing.current = false;
    setComposingText(null);

    // Some builds commit the final text with the composition's last input event
    // rather than with one after it, and some report the box's *old* value here
    // (the commit arrives in the input that follows). Flushing what is really in
    // the box, and comparing against what was committed, covers both: the other
    // half of the keystroke is then either equal -- and skipped as the same one
    // -- or the only carrier of the text, and it writes it.
    const next = event.currentTarget.value;

    // The commit already went through as a change: this is the same keystroke,
    // and writing it here would be the second write of one candidate.
    if (committed.current === next) {
      committed.current = null;
      syncCaret(event.currentTarget);

      return;
    }

    // Nothing was chosen: a composition the reader cancelled ends with the box
    // where it started, and an empty box carries no text to write.
    if (next === text || next === "") {
      syncCaret(event.currentTarget);

      return;
    }

    committed.current = next;
    syncCaret(event.currentTarget);
    props.onChange(next);
  };

  const hint =
    props.error !== null && props.error !== undefined
      ? { tone: "danger", text: props.error }
      : props.notice !== null && props.notice !== undefined
        ? { tone: "warning", text: props.notice }
        : props.state === "stopped"
          ? { tone: "warning", text: t("page.composer.stopped") }
          : props.state === "streaming"
            ? { tone: undefined, text: t("page.composer.streaming") }
            : null;

  return (
    <div className="hz-composer" data-state={props.state} data-locked={locked ? "true" : undefined}>
      {hint === null ? null : (
        <p
          className="hz-composer__hint"
          data-tone={hint.tone}
          data-testid="composer-hint"
          // A failure and a notice are both announced: a reader who sent a
          // message with the screen reader focused elsewhere still has to learn
          // that it did not go.
          role={hint.tone === "danger" ? "alert" : "status"}
        >
          {hint.text}
        </p>
      )}
      {openMenu ? (
        <SlashCommandMenu
          id={COMMAND_LIST_ID}
          items={candidates}
          activeIndex={active}
          onPick={(index) => {
            // A composition owns both the keyboard and the pointer: writing a
            // candidate over a half-composed word would insert text the reader
            // never chose, and the IME's own window is still deciding.
            if (composing.current) return;

            const candidate = candidates[index];

            if (candidate === undefined) return;

            accept(candidate);
          }}
          onActivate={setActiveIndex}
          reasonText={reasonText}
          // Spread rather than passed as `undefined`: the renderer package
          // compiles with `exactOptionalPropertyTypes` off, while the shells that
          // check this file compile with it on, and an explicitly `undefined`
          // optional prop is an error in the stricter of the two.
          {...(props.commandMenuLabel === undefined ? {} : { label: props.commandMenuLabel })}
        />
      ) : null}
      <div className="hz-composer__field">
        <textarea
          ref={setInput}
          className="hz-composer__input"
          value={shown}
          rows={rowsFor(shown)}
          placeholder={unread ? undefined : t("page.composer.placeholder")}
          aria-label={t("page.composer.placeholder")}
          aria-busy={unread ? true : undefined}
          aria-autocomplete={openMenu ? "list" : undefined}
          aria-expanded={openMenu ? true : undefined}
          aria-controls={openMenu ? COMMAND_LIST_ID : undefined}
          aria-activedescendant={openMenu ? commandOptionId(COMMAND_LIST_ID, active) : undefined}
          data-testid="composer-input"
          data-draft-state={draftStateOf(props.value)}
          readOnly={locked}
          disabled={busy}
          onChange={onChange}
          onKeyDown={onKeyDown}
          // The caret is part of the completion input, so every way the reader
          // can move it is reported. `select` covers dragging, Home/End and the
          // caret moves the browser performs on click; `keyup` catches the arrow
          // keys, whose selection update lands after the keydown handler ran.
          onSelect={() => {
            syncCaret(input.current);
          }}
          onClick={() => {
            syncCaret(input.current);
          }}
          onKeyUp={() => {
            syncCaret(input.current);
          }}
          onCompositionStart={() => {
            composing.current = true;
            // A new composition is a new commit: whatever the last one recorded
            // as "already written" no longer describes this keystroke.
            committed.current = null;
            setComposingText(input.current?.value ?? text);
          }}
          onCompositionEnd={onCompositionEnd}
          onBlur={endComposition}
        />
        <div className="hz-composer__actions">
          {streaming ? (
            <button
              type="button"
              className="hz-composer__stop"
              data-testid="composer-stop"
              disabled={!canStop}
              onClick={props.onStop}
            >
              {t("page.composer.stop")}
            </button>
          ) : (
            <button
              type="button"
              data-testid="composer-send"
              aria-label={t("page.composer.send")}
              disabled={!canSend}
              onClick={send}
            >
              {t("page.composer.send")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
