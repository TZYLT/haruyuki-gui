/**
 * The bare `/agent system` prompt editor: what the reader writes, and what the
 * four answers to it do to that text.
 *
 * Why the bare form needs a box of its own
 *   The command takes free text, and the composer is one line. A system prompt is
 *   several lines of prose, and a reader editing it against a single line has no
 *   way to see what they are changing. The command tree already accepts the bare
 *   path, so the page's job is only to open a box for the argument instead of
 *   sending an empty one.
 *
 * Why this is not a second command surface
 *   Apply calls the same host verb the typed form calls, with the same confirmed
 *   binding, so a prompt applied from this box and one typed after the path are
 *   one operation with one receipt. Nothing here knows an engine, a capability or
 *   a channel: it owns one string, whether it is sending, and nothing else.
 *
 * What the box is not allowed to do
 *   Send the prompt as a message. A prompt that becomes a user turn would be the
 *   page talking to the agent on the reader's behalf; the write belongs to the
 *   agent record, and the conversation gains nothing. So this module never calls
 *   send, never touches the draft store, and never writes the prompt anywhere:
 *   the text lives in React state for as long as the page holds it, which is also
 *   why a target switch, a refusal, an unknown answer or a cancel cannot lose it.
 *
 * What the box does with its text
 *   Cancel closes it and keeps the text; a refusal and an unknown answer keep it
 *   too, because every one of those answers is "not applied yet" and the reader
 *   is the one who decides whether to retry or retype. Only a completed write
 *   empties it, for the same reason a sent message empties the composer: the text
 *   was spent.
 *
 * Where the words about the result come from
 *   Nowhere here. The run is filed in the page's shared command store, so the
 *   line under the composer is the row the host answered with -- a read-back the
 *   shell supplied, or the shell's refusal. This module draws no receipt and
 *   invents no sentence about an effect nobody read back.
 *
 * Source check: selection and input are not the same interaction
 *   The frozen terminal client presented this command as a choice among the
 *   system prompts it shipped: the reader picked one, and that preset's text was
 *   the argument. The GUI cannot copy that, for two checkable reasons, and this
 *   module is written around them.
 *
 *   1. There is no preset vocabulary in this repository to pick from. The only
 *      prompt-preset list the agent commands carry is the personality one, and no
 *      module exports a reading of an agent's current system prompt; the write
 *      path exists and reads the record back, the read-alone path does not.
 *   2. A box prefilled from a preset or from a guess would tell the reader they
 *      are editing text that may not be there. So the box opens with the reader's
 *      own text and nothing else, applies exactly that text, and lets the host's
 *      read-back be the only statement about what the record now holds.
 *
 *   Verified in this repository: the command table states the argument is free
 *   text and that the change takes effect after a recompile; the shell's agent
 *   dispatch refuses an empty argument and writes the text verbatim; the core
 *   write action re-reads the record and reports whether a recompile is required.
 *   Not verified, and therefore not reproduced: what the frozen preset list
 *   contained.
 */

import { useCallback, useState } from "react";

import type { ReloadCommandResult } from "../conversation-transport.js";

/** The box's own state: whether it is open, what it holds, and whether it sends. */
export interface SystemPromptEditState {
  /** Whether the box is on screen. */
  readonly open: boolean;
  /** The text the reader has written. Never derived from a preset or a guess. */
  readonly prompt: string;
  /** Whether one apply is in flight. */
  readonly busy: boolean;
}

/** What the page draws and the two keys it binds. */
export interface SystemPromptEdit extends SystemPromptEditState {
  /** Whether Apply would do anything right now. */
  readonly canApply: boolean;
  /** Open the box; a second open keeps the text already in it. */
  readonly openEditor: () => void;
  /** Replace the text. */
  readonly setPrompt: (next: string) => void;
  /** Close the box and keep the text. */
  readonly cancel: () => void;
  /** Send the text as the command's argument. */
  readonly apply: () => void;
}

/** What the page supplies to the box. */
export interface SystemPromptEditOptions {
  /** Whether this binding can apply a prompt at all. */
  readonly available: boolean;
  /** Whether the page is read-only right now. */
  readonly locked: boolean;
  /**
   * Run one apply through the page's command store.
   *
   * The page builds this beside its own binding, exactly as it builds a typed
   * command, so the prompt and the host facts it is applied under cannot drift
   * apart. `null` means the page could not start the run -- no transport, or one
   * already in flight -- and the box stays as it was.
   */
  readonly run: (prompt: string) => Promise<ReloadCommandResult> | null;
}

/** Nothing open, nothing written. */
const CLOSED: SystemPromptEditState = { open: false, prompt: "", busy: false };

/**
 * The bare prompt box, filed under nothing but the page instance.
 *
 * Deliberately no binding key in the state: a box keyed by the agent would be
 * emptied by the switch the reader made while typing, which is the one moment
 * the text matters most. The binding a submission lands on is decided by the
 * page's run closure, not by which box the reader typed into.
 *
 * @param options the page's availability, its read-only state and its run verb
 * @returns the box's state and its four verbs
 */
export function useConversationSystemPromptEdit(
  options: SystemPromptEditOptions,
): SystemPromptEdit {
  const { available, locked, run } = options;
  const [state, setState] = useState<SystemPromptEditState>(CLOSED);

  const openEditor = useCallback((): void => {
    // A read-only pane's box is a mirror, not a second writer: it may not open a
    // prompt the page could not send.
    if (locked) return;

    setState((current) => (current.open ? current : { ...current, open: true }));
  }, [locked]);

  const setPrompt = useCallback((next: string): void => {
    setState((current) => (current.open && !current.busy ? { ...current, prompt: next } : current));
  }, []);

  const cancel = useCallback((): void => {
    // The text stays: a reader who cancels a box they opened by typing the path
    // still has both the path in the composer and their draft here.
    setState((current) => ({ open: false, prompt: current.prompt, busy: false }));
  }, []);

  const apply = useCallback((): void => {
    if (!state.open || state.busy || locked || !available) return;
    if (state.prompt.trim() === "") return;

    const submitted = state.prompt;
    const settled = run(submitted);

    if (settled === null) return;

    setState((current) => ({ ...current, busy: true }));

    void settled.then((reply) => {
      // Only a completed write spent the text. A refusal and an unknown answer
      // are both "not applied", and the reader keeps the sentence they wrote.
      setState((current) =>
        reply.kind === "completed"
          ? { open: false, prompt: "", busy: false }
          : { ...current, busy: false },
      );
    });
  }, [available, locked, run, state.busy, state.open, state.prompt]);

  return {
    ...state,
    canApply: state.open && available && !locked && !state.busy && state.prompt.trim() !== "",
    openEditor,
    setPrompt,
    cancel,
    apply,
  };
}
