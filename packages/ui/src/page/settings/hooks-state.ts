/**
 * One layer of hook configuration as an editable value: what the store holds,
 * what the reader is changing, and what a save is allowed to claim.
 *
 * ## Why a flat entry list
 *
 * The stored layer is an object keyed by event, with matcher entries for the
 * four tool events and matcher-less entries for the seven lifecycle events. An
 * editor that mirrored that object would have to invent and delete event keys
 * while the reader works. The draft is therefore a flat, ordered list of
 * `{event, matcher, hooks}`, and the serialiser groups it back into the stored
 * shape on the way out. Reading a layer back flattens it the same way, so the
 * round trip is one representation rather than two.
 *
 * ## Why saving is configuration only
 *
 * This module never runs a hook, resolves a command or previews a prompt: the
 * save path serialises rows and hands them to the host. Whether a hook may run
 * later is a consent decision the host owns, which is why the section routes the
 * save through a host-supplied confirmation rather than asking here. A declined
 * confirmation changes nothing: no save is sent and the draft stays where it was.
 *
 * ## Why the draft and the stored layer stay apart
 *
 * A save answers with the layer the store holds afterwards, and only that answer
 * replaces the baseline. A refused save leaves the draft untouched so the reader
 * does not lose their work, and a successful one replaces both the baseline and
 * the draft with the answer, so the surface never shows a draft it has decided
 * was saved.
 */

import type { SettingsFailure, Settled } from "../settings-main/contract.js";

/** Identifies this module in diagnostics. */
export const HOOKS_STATE_LAYER = "page/settings/hooks-state" as const;

/** The three stored configuration layers, from broadest to narrowest. */
export type HooksLayer = "user" | "project" | "project-local";

/** Every layer, in selector order. */
export const HOOKS_LAYERS: readonly HooksLayer[] = ["user", "project", "project-local"];

/** The four events whose entries carry a tool-name matcher. */
export const HOOK_TOOL_EVENTS = [
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionRequest",
] as const;

/** The seven lifecycle events whose entries carry no matcher. */
export const HOOK_SIMPLE_EVENTS = [
  "UserPromptSubmit",
  "Notification",
  "Stop",
  "SubagentStop",
  "PreCompact",
  "SessionStart",
  "SessionEnd",
] as const;

/** Every event key the stored layer may hold. */
export const HOOK_EVENT_NAMES = [...HOOK_TOOL_EVENTS, ...HOOK_SIMPLE_EVENTS] as const;

/** One stored event key. */
export type HooksEventName = (typeof HOOK_EVENT_NAMES)[number];

/** One command hook. */
export interface HooksCommandItem {
  readonly type: "command";
  readonly command: string;
  /** Milliseconds before the engine kills it; omitted means the engine default. */
  readonly timeout?: number;
  /** Suppress the hook's output in the terminal. */
  readonly quiet?: boolean;
}

/** One prompt hook: the model answers, no shell runs. */
export interface HooksPromptItem {
  readonly type: "prompt";
  readonly prompt: string;
  /** Model override; omitted means the session model. */
  readonly model?: string;
  readonly timeout?: number;
  readonly quiet?: boolean;
}

/** One stored hook. */
export type HooksHookItem = HooksCommandItem | HooksPromptItem;

/** One matcher entry of a tool event. */
export interface HooksToolEntry {
  /** A tool-name pattern; the empty string matches every tool. */
  readonly matcher: string;
  readonly hooks: readonly HooksHookItem[];
}

/** One entry of a lifecycle event; it carries no matcher. */
export interface HooksSimpleEntry {
  readonly hooks: readonly HooksHookItem[];
}

/** One stored layer, exactly as the engine reads and writes it. */
export interface HooksLayerConfig {
  /** Disables every hook of this layer. */
  readonly disabled?: boolean;
  readonly PreToolUse?: readonly HooksToolEntry[];
  readonly PostToolUse?: readonly HooksToolEntry[];
  readonly PostToolUseFailure?: readonly HooksToolEntry[];
  readonly PermissionRequest?: readonly HooksToolEntry[];
  readonly UserPromptSubmit?: readonly HooksSimpleEntry[];
  readonly Notification?: readonly HooksSimpleEntry[];
  readonly Stop?: readonly HooksSimpleEntry[];
  readonly SubagentStop?: readonly HooksSimpleEntry[];
  readonly PreCompact?: readonly HooksSimpleEntry[];
  readonly SessionStart?: readonly HooksSimpleEntry[];
  readonly SessionEnd?: readonly HooksSimpleEntry[];
}

/** One hook in the draft; the timeout is text until it parses. */
export type HooksHookDraft =
  | {
      readonly id: string;
      readonly type: "command";
      readonly command: string;
      readonly timeoutText: string;
      readonly quiet: boolean;
    }
  | {
      readonly id: string;
      readonly type: "prompt";
      readonly prompt: string;
      readonly model: string;
      readonly timeoutText: string;
      readonly quiet: boolean;
    };

/** One event entry in the draft. */
export interface HooksEntryDraft {
  /** Client identity; the event and matcher may change while editing. */
  readonly id: string;
  readonly event: HooksEventName;
  /** A tool event's pattern; always empty for a lifecycle event. */
  readonly matcher: string;
  readonly hooks: readonly HooksHookDraft[];
}

/** The whole editable layer. */
export interface HooksEditorDraft {
  readonly disabled: boolean;
  readonly entries: readonly HooksEntryDraft[];
}

/** One request to store a layer; it is the whole layer, not a merge. */
export interface HooksSaveRequest {
  readonly layer: HooksLayer;
  readonly hooks: HooksLayerConfig;
}

/** What a save would change, for the host's consent prompt. */
export interface HooksChangeSummary {
  /** Entries the stored layer does not have. */
  readonly added: number;
  /** Entries the draft removes. */
  readonly removed: number;
  /** Whether the layer-wide `disabled` flag changes. */
  readonly disabledChanged: boolean;
}

/** One request for the host's consent before a save is sent. */
export interface HooksConfirmRequest extends HooksSaveRequest {
  /** What the save would change; a host may show it before asking. */
  readonly changes: HooksChangeSummary;
}

/**
 * One layer the host can address, and whether it may be written.
 *
 * A read-only layer is still read: the reader sees the stored hooks and the
 * host's reason, and no save control is drawn. `reason` is the host's sentence
 * because only the host knows why the layer is protected.
 */
export interface HooksLayerAccess {
  readonly layer: HooksLayer;
  readonly readOnly: boolean;
  /** The host's reason, drawn instead of a save control. */
  readonly reason?: string;
}

/** The verbs a host injects for this surface. */
export interface HooksActions {
  /** Read one layer. A host that cannot reach the store rejects. */
  readonly readConfig: (layer: HooksLayer) => Promise<Settled<HooksLayerConfig>>;
  /**
   * Store one layer and answer with what the store holds afterwards.
   *
   * Optional so a host can mount the section read-only; the save control is
   * then not drawn at all, because a disabled write has no state to explain.
   */
  readonly saveConfig?: (request: HooksSaveRequest) => Promise<Settled<HooksLayerConfig>>;
  /**
   * Ask the host user to agree before a hook is stored.
   *
   * Resolves `false` when they decline; the section then sends nothing. The
   * decision about whether a hook may run at all belongs to the host, not here.
   */
  readonly confirm: (request: HooksConfirmRequest) => Promise<boolean>;
}

/** What the layer read is doing. */
export interface HooksReadState {
  readonly phase: "idle" | "loading" | "ready" | "failed";
  readonly failure: SettingsFailure | null;
}

/** What the save is doing, in the order it moves through. */
export type HooksWriteState =
  | { readonly kind: "idle" }
  | { readonly kind: "confirming" }
  | { readonly kind: "saving" }
  | { readonly kind: "confirmed" }
  | { readonly kind: "failed"; readonly failure: SettingsFailure };

/** The whole editable surface. */
export interface HooksState {
  /** The layer this surface is mounted for. */
  readonly layer: HooksLayer;
  /** The layer the store was last read back as; `null` before a read. */
  readonly baseline: HooksLayerConfig | null;
  /** The layer the reader is editing. */
  readonly draft: HooksEditorDraft;
  readonly read: HooksReadState;
  readonly write: HooksWriteState;
}

/** One event the surface applies to its state. */
export type HooksEvent =
  | { readonly type: "read-begin" }
  | { readonly type: "read-settle"; readonly outcome: Settled<HooksLayerConfig> }
  | { readonly type: "draft"; readonly draft: HooksEditorDraft }
  | { readonly type: "confirm-begin" }
  | { readonly type: "confirm-declined" }
  | { readonly type: "save-begin" }
  | { readonly type: "save-settle"; readonly outcome: Settled<HooksLayerConfig> }
  | { readonly type: "notice-dismiss" };

/** Why the draft cannot be saved yet. */
export type HooksDraftProblem =
  | { readonly kind: "emptyEntry"; readonly event: HooksEventName }
  | { readonly kind: "missingCommand"; readonly event: HooksEventName }
  | { readonly kind: "missingPrompt"; readonly event: HooksEventName }
  | {
      readonly kind: "duplicateMatcher";
      readonly event: HooksEventName;
      readonly matcher: string;
    };

/** Why the save control is out of reach. */
export type HooksSaveBlocker =
  | { readonly kind: "notRead" }
  | { readonly kind: "noVerb" }
  | { readonly kind: "busy" }
  | { readonly kind: "unchanged" }
  | { readonly kind: "invalid"; readonly problem: HooksDraftProblem };

/** The state before any read. */
export function initialHooksState(layer: HooksLayer): HooksState {
  return {
    layer,
    baseline: null,
    draft: { disabled: false, entries: [] },
    read: { phase: "idle", failure: null },
    write: { kind: "idle" },
  };
}

/** Whether one event key carries matcher entries. */
export function isToolEvent(event: HooksEventName): boolean {
  return (HOOK_TOOL_EVENTS as readonly string[]).includes(event);
}

/** The draft item a reader adds. */
export function emptyHookItem(id: string, type: HooksHookDraft["type"]): HooksHookDraft {
  return type === "command"
    ? { id, type, command: "", timeoutText: "", quiet: false }
    : { id, type, prompt: "", model: "", timeoutText: "", quiet: false };
}

/** The draft entry a reader adds. */
export function emptyHooksEntry(id: string, event: HooksEventName): HooksEntryDraft {
  return { id, event, matcher: isToolEvent(event) ? "*" : "", hooks: [] };
}

/** The optional integer a timeout field may hold. */
function timeoutOf(text: string): number | undefined {
  const trimmed = text.trim();

  if (trimmed === "") return undefined;

  const value = Number(trimmed);

  return Number.isInteger(value) && value > 0 ? value : undefined;
}

/** One command hook with its `readonly` markers removed, for field-by-field building. */
type MutableCommandItem = { -readonly [K in keyof HooksCommandItem]: HooksCommandItem[K] };

/** One prompt hook with its `readonly` markers removed. */
type MutablePromptItem = { -readonly [K in keyof HooksPromptItem]: HooksPromptItem[K] };

/**
 * One draft hook as the stored shape.
 *
 * Each required field is named in the literal that carries `type`, and the
 * optional fields are applied afterwards. A spread inside that literal is a
 * shape the frame gate reads as an envelope whose channel it cannot resolve,
 * while a hook type is not a frame type at all. Writing `timeout: undefined` or
 * `quiet: undefined` in the literal instead would change the value this returns:
 * the key would be present, so `"timeout" in hook`, `Object.keys(hook)` and every
 * `toStrictEqual` comparison would see a field the stored layer does not have.
 *
 * @param draft the hook being edited
 * @returns the stored hook
 */
export function hookItemOfDraft(draft: HooksHookDraft): HooksHookItem {
  const timeout = timeoutOf(draft.timeoutText);

  if (draft.type === "command") {
    const item: MutableCommandItem = { type: "command", command: draft.command.trim() };
    if (timeout !== undefined) item.timeout = timeout;
    if (draft.quiet) item.quiet = true;
    return item;
  }

  const model = draft.model.trim();

  const item: MutablePromptItem = { type: "prompt", prompt: draft.prompt.trim() };
  if (model !== "") item.model = model;
  if (timeout !== undefined) item.timeout = timeout;
  if (draft.quiet) item.quiet = true;
  return item;
}

/**
 * Serialise the draft layer.
 *
 * Event keys are written in {@link HOOK_EVENT_NAMES} order so two equal layers
 * serialise to the same JSON regardless of the order the reader added entries.
 *
 * @param draft the layer being edited
 * @returns the stored shape
 */
export function hooksConfigOfDraft(draft: HooksEditorDraft): HooksLayerConfig {
  const config: Record<string, unknown> = {};

  if (draft.disabled) config.disabled = true;

  for (const event of HOOK_EVENT_NAMES) {
    const entries = draft.entries.filter((entry) => entry.event === event);

    if (entries.length === 0) continue;

    config[event] = entries.map((entry) => {
      const hooks = entry.hooks.map(hookItemOfDraft);

      return isToolEvent(event) ? { matcher: entry.matcher, hooks } : { hooks };
    });
  }

  return config as HooksLayerConfig;
}

/** One draft hook from the stored shape. */
function hookDraftOf(item: HooksHookItem, index: number): HooksHookDraft {
  const id = `hook-item-${index}`;
  const timeoutText = item.timeout === undefined ? "" : String(item.timeout);
  const quiet = item.quiet === true;

  return item.type === "command"
    ? { id, type: "command", command: item.command, timeoutText, quiet }
    : {
        id,
        type: "prompt",
        prompt: item.prompt,
        model: item.model ?? "",
        timeoutText,
        quiet,
      };
}

/**
 * Flatten a stored layer into the draft.
 *
 * @param config the stored layer
 * @returns the editable layer
 */
export function hooksDraftOfConfig(config: HooksLayerConfig): HooksEditorDraft {
  const entries: HooksEntryDraft[] = [];
  let itemIndex = 0;
  let entryIndex = 0;

  for (const event of HOOK_EVENT_NAMES) {
    const stored = config[event];

    if (stored === undefined) continue;

    for (const entry of stored) {
      const hooks = entry.hooks.map((item) => {
        const draft = hookDraftOf(item, itemIndex);
        itemIndex += 1;

        return draft;
      });

      entries.push({
        id: `hook-entry-${entryIndex}`,
        event,
        matcher: isToolEvent(event) ? (entry as HooksToolEntry).matcher : "",
        hooks,
      });
      entryIndex += 1;
    }
  }

  return { disabled: config.disabled === true, entries };
}

/**
 * Find the first problem that keeps the draft from being saved.
 *
 * @param draft the layer being edited
 * @returns the first problem, or `null`
 */
export function hooksDraftProblem(draft: HooksEditorDraft): HooksDraftProblem | null {
  const matchers = new Set<string>();

  for (const entry of draft.entries) {
    if (entry.hooks.length === 0) {
      return { kind: "emptyEntry", event: entry.event };
    }

    for (const hook of entry.hooks) {
      if (hook.type === "command" && hook.command.trim() === "") {
        return { kind: "missingCommand", event: entry.event };
      }

      if (hook.type === "prompt" && hook.prompt.trim() === "") {
        return { kind: "missingPrompt", event: entry.event };
      }
    }

    if (!isToolEvent(entry.event)) continue;

    const key = `${entry.event}\u0000${entry.matcher}`;

    if (matchers.has(key)) {
      return { kind: "duplicateMatcher", event: entry.event, matcher: entry.matcher };
    }

    matchers.add(key);
  }

  return null;
}

/**
 * Whether the draft differs from the stored layer.
 *
 * @param state the surface state
 * @returns `true` when a save would store a different layer
 */
export function hooksDraftChanged(state: HooksState): boolean {
  if (state.baseline === null) return false;

  return JSON.stringify(hooksConfigOfDraft(state.draft)) !== JSON.stringify(state.baseline);
}

/**
 * Whether the save control may be pressed.
 *
 * @param state the surface state
 * @param hasSaveVerb whether the host supplied a save action at all
 * @returns what keeps the control out of reach, or `null` when it is live
 */
export function hooksSaveBlocker(state: HooksState, hasSaveVerb: boolean): HooksSaveBlocker | null {
  if (state.baseline === null) return { kind: "notRead" };
  if (!hasSaveVerb) return { kind: "noVerb" };
  if (state.write.kind === "confirming" || state.write.kind === "saving") {
    return { kind: "busy" };
  }

  const problem = hooksDraftProblem(state.draft);

  if (problem !== null) return { kind: "invalid", problem };

  return hooksDraftChanged(state) ? null : { kind: "unchanged" };
}

/** One entry as an identity plus its hooks, for the change summary. */
function entrySignature(entry: {
  readonly event: HooksEventName;
  readonly matcher: string;
  readonly hooks: readonly HooksHookItem[];
}): string {
  return JSON.stringify([entry.event, isToolEvent(entry.event) ? entry.matcher : "", entry.hooks]);
}

/**
 * Count what one save would change.
 *
 * @param baseline the stored layer
 * @param next the layer to be stored
 * @returns the added and removed entry counts, and whether `disabled` flips
 */
export function hooksChangeSummary(
  baseline: HooksLayerConfig,
  next: HooksLayerConfig,
): HooksChangeSummary {
  const flatten = (config: HooksLayerConfig): readonly string[] =>
    hooksDraftOfConfig(config).entries.map((entry) =>
      entrySignature({
        event: entry.event,
        matcher: entry.matcher,
        hooks: entry.hooks.map(hookItemOfDraft),
      }),
    );

  const before = new Map<string, number>();
  for (const signature of flatten(baseline)) {
    before.set(signature, (before.get(signature) ?? 0) + 1);
  }

  let removed = 0;
  let added = 0;

  for (const signature of flatten(next)) {
    const count = before.get(signature) ?? 0;

    if (count > 0) before.set(signature, count - 1);
    else added += 1;
  }

  for (const count of before.values()) removed += count;

  return {
    added,
    removed,
    disabledChanged: (baseline.disabled === true) !== (next.disabled === true),
  };
}

/**
 * Apply one event to the surface state.
 *
 * @param state the current state
 * @param event the event
 * @returns the next state
 */
export function hooksReducer(state: HooksState, event: HooksEvent): HooksState {
  switch (event.type) {
    case "read-begin":
      return { ...state, read: { phase: "loading", failure: null } };

    case "read-settle":
      if (!event.outcome.ok) {
        return { ...state, read: { phase: "failed", failure: event.outcome.failure } };
      }

      return {
        ...state,
        baseline: event.outcome.value,
        draft: hooksDraftOfConfig(event.outcome.value),
        read: { phase: "ready", failure: null },
        write: { kind: "idle" },
      };

    case "draft":
      return {
        ...state,
        draft: event.draft,
        // The previous save's read back stops describing what is on screen once
        // the reader edits again. A save in flight is left alone so its own
        // answer is the one that lands.
        write:
          state.write.kind === "saving" || state.write.kind === "confirming"
            ? state.write
            : { kind: "idle" },
      };

    case "confirm-begin":
      return { ...state, write: { kind: "confirming" } };

    case "confirm-declined":
      // A declined confirmation is not a change: the draft stays, and the
      // surface returns to the state it had before the save was asked for.
      return { ...state, write: { kind: "idle" } };

    case "save-begin":
      return { ...state, write: { kind: "saving" } };

    case "save-settle":
      if (!event.outcome.ok) {
        return { ...state, write: { kind: "failed", failure: event.outcome.failure } };
      }

      return {
        ...state,
        baseline: event.outcome.value,
        draft: hooksDraftOfConfig(event.outcome.value),
        write: { kind: "confirmed" },
      };

    case "notice-dismiss":
      return { ...state, write: { kind: "idle" } };
  }
}

/**
 * Ask the host for one layer, folding a rejection into the outcome the reducer
 * settles.
 *
 * @param actions the host's verbs
 * @param layer the layer to read
 * @returns the stored layer, or a failure naming the read phase
 */
export async function readHooksLayer(
  actions: HooksActions,
  layer: HooksLayer,
): Promise<Settled<HooksLayerConfig>> {
  try {
    return await actions.readConfig(layer);
  } catch (error) {
    return { ok: false, failure: { phase: "read", detail: messageOf(error) } };
  }
}

/**
 * Ask the host to store one layer, folding a rejection the same way.
 *
 * @param actions the host's verbs
 * @param request the whole layer
 * @returns the layer the store holds afterwards, or a failure naming the save phase
 */
export async function saveHooksLayer(
  actions: HooksActions,
  request: HooksSaveRequest,
): Promise<Settled<HooksLayerConfig>> {
  if (actions.saveConfig === undefined) {
    return { ok: false, failure: { phase: "save", detail: null } };
  }

  try {
    return await actions.saveConfig(request);
  } catch (error) {
    return { ok: false, failure: { phase: "save", detail: messageOf(error) } };
  }
}

/**
 * Ask the host's user to agree to a save, folding a rejection into "declined".
 *
 * A consent prompt that throws is not consent, so the caller cancels rather than
 * sending the write.
 *
 * @param actions the host's verbs
 * @param request the layer and what it would change
 * @returns whether the save may be sent
 */
export async function confirmHooksSave(
  actions: HooksActions,
  request: HooksConfirmRequest,
): Promise<boolean> {
  try {
    return await actions.confirm(request);
  } catch {
    return false;
  }
}

/** The message of a caught value, without rewriting it. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Update one entry in the draft, returning a new draft. */
export function updateHooksEntry(
  draft: HooksEditorDraft,
  entryId: string,
  patch: Partial<Pick<HooksEntryDraft, "event" | "matcher" | "hooks">>,
): HooksEditorDraft {
  return {
    ...draft,
    entries: draft.entries.map((entry) => (entry.id === entryId ? { ...entry, ...patch } : entry)),
  };
}

/** Remove one entry from the draft. */
export function removeHooksEntry(draft: HooksEditorDraft, entryId: string): HooksEditorDraft {
  return { ...draft, entries: draft.entries.filter((entry) => entry.id !== entryId) };
}

/** The fields an editor may change on either hook kind. */
export interface HooksHookPatch {
  readonly command?: string;
  readonly prompt?: string;
  readonly model?: string;
  readonly timeoutText?: string;
  readonly quiet?: boolean;
}

/** Update one hook inside one entry. */
export function updateHooksHook(
  draft: HooksEditorDraft,
  entryId: string,
  hookId: string,
  patch: HooksHookPatch,
): HooksEditorDraft {
  return {
    ...draft,
    entries: draft.entries.map((entry) =>
      entry.id === entryId
        ? {
            ...entry,
            hooks: entry.hooks.map((hook) =>
              hook.id === hookId ? ({ ...hook, ...patch } as HooksHookDraft) : hook,
            ),
          }
        : entry,
    ),
  };
}

/** Add one hook to one entry. */
export function addHooksHook(
  draft: HooksEditorDraft,
  entryId: string,
  hook: HooksHookDraft,
): HooksEditorDraft {
  return {
    ...draft,
    entries: draft.entries.map((entry) =>
      entry.id === entryId ? { ...entry, hooks: [...entry.hooks, hook] } : entry,
    ),
  };
}

/** Remove one hook from one entry. */
export function removeHooksHook(
  draft: HooksEditorDraft,
  entryId: string,
  hookId: string,
): HooksEditorDraft {
  return {
    ...draft,
    entries: draft.entries.map((entry) =>
      entry.id === entryId
        ? { ...entry, hooks: entry.hooks.filter((hook) => hook.id !== hookId) }
        : entry,
    ),
  };
}
