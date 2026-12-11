/**
 * The schedule page's edit form: the fields an update may change, and only those.
 *
 * ## Why the form is structured instead of a flag line
 *
 * A create is one typed `/schedule add` line, because the engine client owns one
 * grammar for that flag set and a second one here would drift. An update has no
 * such grammar in this repository: its input is the engine's own partial patch
 * (`taskId` plus the members that changed), so the form states those members
 * directly and hands the host a plain object. It invents no field the update
 * input does not have and sends no member the reader left alone.
 *
 * ## Why nothing unchanged is sent
 *
 * An absent member means "the engine keeps this value". The form therefore
 * starts from the task's current values, compares each field with them, and
 * builds a patch that names only the ones that differ. An empty text field is
 * left alone too: a reader who cleared a box has not necessarily asked to erase
 * the value, and the engine distinguishes "absent" from "empty text" only for
 * the description.
 *
 * ## Why a refusal keeps the form open
 *
 * The host validates before it writes -- the time zone against the runtime's IANA
 * list, the minutes as whole numbers -- and a refused patch was never sent. The
 * form keeps the reader's edit and draws the engine's or the validator's own
 * sentence beside it, so the reader can fix the one field that was refused.
 */

import { useId, useState, type ReactElement } from "react";

import { Alert, Button, Dialog } from "../../components/index.js";
import { SCHEDULE_FAILURE_KEYS } from "./copy.js";
import type { SchedulePageTranslate } from "./copy.js";
import type {
  SchedulePageActions,
  SchedulePageFailure,
  SchedulePagePermission,
  SchedulePageTask,
  SchedulePageUpdateInput,
  SchedulePageWriteReceipt,
} from "./types.js";

/** Every field the form edits, as text plus the two toggles. */
export interface ScheduleEditDraft {
  readonly name: string;
  readonly description: string;
  readonly cron: string;
  readonly timezone: string;
  readonly recurring: boolean;
  readonly conversationId: string;
  /** The chosen tier, or `""` for "keep the current one". */
  readonly permission: SchedulePagePermission | "";
  readonly catchUp: boolean;
  readonly timeoutMinutes: string;
  readonly waitMinutes: string;
  /** The prompt or the command, according to the task's kind. */
  readonly body: string;
}

/** The permission list, in the engine client's own order. */
const PERMISSIONS = ["standard", "acceptEdits", "unrestricted"] as const;

/**
 * The draft a task starts from.
 *
 * A member the host did not narrow starts blank, which the diff treats as
 * "unchanged"; the fields every record carries (name, expression, zone) start
 * filled, so the reader sees what the engine holds.
 *
 * @param task the task being edited
 * @returns the initial draft
 */
export function scheduleEditDraftOf(task: SchedulePageTask): ScheduleEditDraft {
  const edit = task.edit;
  const existing = task.target?.kind === "existing" ? task.target.conversationId : "";
  const body = task.type === "command" ? (edit?.payload ?? "") : (edit?.prompt ?? "");

  return {
    name: task.name,
    description: edit?.description ?? "",
    cron: task.cron,
    timezone: task.timezone,
    recurring: edit?.recurring ?? true,
    conversationId: edit?.conversationId ?? existing,
    permission: "",
    catchUp: edit?.catchUp ?? false,
    timeoutMinutes: edit?.timeoutMinutes === null ? "" : String(edit?.timeoutMinutes ?? ""),
    waitMinutes: edit?.waitMinutes === null ? "" : String(edit?.waitMinutes ?? ""),
    body,
  };
}

/**
 * Read a minutes field.
 *
 * @param text the field's text
 * @returns the whole number, `null` when the field is empty, or `nan` when the
 *   text is not a non-negative whole number
 */
export function scheduleMinutesOf(text: string): number | null {
  const trimmed = text.trim();

  if (trimmed === "") return null;
  if (!/^\d+$/.test(trimmed)) return Number.NaN;

  return Number.parseInt(trimmed, 10);
}

/**
 * Build the patch a draft describes.
 *
 * Every member is compared with the task as the engine last reported it, so the
 * patch names only what the reader changed. `null` means there is nothing to
 * send: the action layer refuses an update that names only its task.
 *
 * @param task the task being edited
 * @param draft the reader's draft
 * @returns the update input, or `null` when nothing changed
 */
export function scheduleEditInputOf(
  task: SchedulePageTask,
  draft: ScheduleEditDraft,
): SchedulePageUpdateInput | null {
  const edit = task.edit;
  const existing = task.target?.kind === "existing" ? task.target.conversationId : "";
  const fields: Record<string, unknown> = { taskId: task.id };
  let changed = false;

  /**
   * Name one changed member.
   *
   * @param key the update input's member name
   * @param value its new value
   */
  const set = (key: keyof SchedulePageUpdateInput, value: unknown): void => {
    fields[key] = value;
    changed = true;
  };

  const name = draft.name.trim();
  if (name !== "" && name !== task.name) set("name", name);

  if (draft.description !== (edit?.description ?? "")) set("description", draft.description);

  const cron = draft.cron.trim();
  if (cron !== "" && cron !== task.cron) set("cron", cron);

  const timezone = draft.timezone.trim();
  if (timezone !== "" && timezone !== task.timezone) set("timezone", timezone);

  if (draft.recurring !== (edit?.recurring ?? true)) set("recurring", draft.recurring);

  const conversationId = draft.conversationId.trim();
  if (conversationId !== "" && conversationId !== (edit?.conversationId ?? existing)) {
    set("conversationId", conversationId);
  }

  if (draft.permission !== "" && draft.permission !== task.permission) {
    set("permission", draft.permission);
  }

  if (draft.catchUp !== (edit?.catchUp ?? false)) set("catchUp", draft.catchUp);

  const timeout = scheduleMinutesOf(draft.timeoutMinutes);
  if (timeout !== null && timeout !== edit?.timeoutMinutes) set("timeoutMinutes", timeout);

  const wait = scheduleMinutesOf(draft.waitMinutes);
  if (wait !== null && wait !== edit?.waitMinutes) set("waitMinutes", wait);

  const body = draft.body;
  if (body.trim() !== "") {
    if (task.type === "command") {
      if (body !== (edit?.payload ?? "")) set("payload", body);
    } else if (body !== (edit?.prompt ?? "")) {
      set("prompt", body);
    }
  }

  return changed ? (fields as unknown as SchedulePageUpdateInput) : null;
}

/** Props of {@link ScheduleEditForm}. */
export interface ScheduleEditFormProps {
  /** The injected translator. */
  readonly t: SchedulePageTranslate;
  /** The task this form edits; it must be one the list currently draws. */
  readonly task: SchedulePageTask;
  /** The injected update port. */
  readonly update: NonNullable<SchedulePageActions["update"]>;
  /** The write the host confirmed; the page follows its read-back pointer. */
  readonly onSaved: (receipt: SchedulePageWriteReceipt) => void;
  /** Close the form without writing anything. */
  readonly onCancel: () => void;
}

/**
 * Render the edit form.
 *
 * @param props form props
 * @returns the edit dialog
 */
export function ScheduleEditForm({
  t,
  task,
  update,
  onSaved,
  onCancel,
}: ScheduleEditFormProps): ReactElement {
  const [draft, setDraft] = useState<ScheduleEditDraft>(() => scheduleEditDraftOf(task));
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<SchedulePageFailure | null>(null);
  const prefix = useId();

  const input = scheduleEditInputOf(task, draft);
  const timeout = scheduleMinutesOf(draft.timeoutMinutes);
  const wait = scheduleMinutesOf(draft.waitMinutes);
  const badMinutes = Number.isNaN(timeout) || Number.isNaN(wait);

  /** @param part one field of the draft @param value its new value */
  const edit = <Key extends keyof ScheduleEditDraft>(
    part: Key,
    value: ScheduleEditDraft[Key],
  ): void => {
    setDraft((previous) => ({ ...previous, [part]: value }));
  };

  /** Send the patch once; the in-flight state is what stops a second one. */
  const submit = (): void => {
    if (input === null || badMinutes || busy) return;

    setBusy(true);
    setFailure(null);

    void (async (): Promise<void> => {
      let answer: Awaited<ReturnType<typeof update>>;

      try {
        answer = await update(input);
      } catch {
        answer = {
          ok: false,
          error: {
            code: "unavailable",
            message: "the update action threw before it could answer",
            engineText: null,
          },
        };
      }

      setBusy(false);

      if (!answer.ok) {
        // Keep the draft: the refusal names one field, and the reader can fix it.
        setFailure(answer.error);
        return;
      }

      onSaved(answer.value);
    })();
  };

  const bodyLabel =
    task.type === "command" ? t("page.schedule.edit.payload") : t("page.schedule.edit.prompt");

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      title={t("page.schedule.edit.title", { name: task.name })}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onCancel}>
            {t("page.schedule.action.cancel")}
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={input === null || badMinutes}
            title={input === null ? t("page.schedule.edit.nothing") : undefined}
            onClick={submit}
          >
            {t("page.schedule.edit.submit")}
          </Button>
        </>
      }
    >
      <div className="hz-schedule__edit">
        <p className="hz-schedule__notice">{t("page.schedule.edit.body")}</p>
        <p className="hz-schedule__notice">{t("page.schedule.unattended.note")}</p>

        <label className="hz-schedule__createLabel" htmlFor={`${prefix}-name`}>
          {t("page.schedule.edit.name")}
        </label>
        <input
          id={`${prefix}-name`}
          className="hz-schedule__createLine"
          value={draft.name}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => {
            edit("name", event.target.value);
          }}
        />

        <label className="hz-schedule__createLabel" htmlFor={`${prefix}-description`}>
          {t("page.schedule.edit.description")}
        </label>
        <input
          id={`${prefix}-description`}
          className="hz-schedule__createLine"
          value={draft.description}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => {
            edit("description", event.target.value);
          }}
        />

        <label className="hz-schedule__createLabel" htmlFor={`${prefix}-cron`}>
          {t("page.schedule.edit.cron")}
        </label>
        <input
          id={`${prefix}-cron`}
          className="hz-schedule__createLine"
          value={draft.cron}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => {
            edit("cron", event.target.value);
          }}
        />

        <label className="hz-schedule__createLabel" htmlFor={`${prefix}-timezone`}>
          {t("page.schedule.edit.timezone")}
        </label>
        <input
          id={`${prefix}-timezone`}
          className="hz-schedule__createLine"
          value={draft.timezone}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => {
            edit("timezone", event.target.value);
          }}
        />

        <label className="hz-schedule__createLabel" htmlFor={`${prefix}-recurring`}>
          <input
            id={`${prefix}-recurring`}
            type="checkbox"
            checked={draft.recurring}
            onChange={(event) => {
              edit("recurring", event.target.checked);
            }}
          />{" "}
          {t("page.schedule.edit.recurring")}
        </label>

        <label className="hz-schedule__createLabel" htmlFor={`${prefix}-conversation`}>
          {t("page.schedule.edit.conversation")}
        </label>
        <input
          id={`${prefix}-conversation`}
          className="hz-schedule__createLine"
          value={draft.conversationId}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => {
            edit("conversationId", event.target.value);
          }}
        />

        <label className="hz-schedule__createLabel" htmlFor={`${prefix}-permission`}>
          {t("page.schedule.edit.permission")}
        </label>
        <select
          id={`${prefix}-permission`}
          className="hz-schedule__createLine"
          value={draft.permission}
          onChange={(event) => {
            edit(
              "permission",
              event.target.value === "" ? "" : (event.target.value as SchedulePagePermission),
            );
          }}
        >
          <option value="">{t("page.schedule.edit.permissionKeep")}</option>
          {PERMISSIONS.map((tier) => (
            <option key={tier} value={tier}>
              {t(`page.schedule.permission.${tier}`)}
            </option>
          ))}
        </select>

        <label className="hz-schedule__createLabel" htmlFor={`${prefix}-catchUp`}>
          <input
            id={`${prefix}-catchUp`}
            type="checkbox"
            checked={draft.catchUp}
            onChange={(event) => {
              edit("catchUp", event.target.checked);
            }}
          />{" "}
          {t("page.schedule.edit.catchUp")}
        </label>

        <label className="hz-schedule__createLabel" htmlFor={`${prefix}-timeout`}>
          {t("page.schedule.edit.timeout")}
        </label>
        <input
          id={`${prefix}-timeout`}
          className="hz-schedule__createLine"
          value={draft.timeoutMinutes}
          inputMode="numeric"
          autoComplete="off"
          aria-invalid={Number.isNaN(timeout)}
          aria-describedby={`${prefix}-minutes`}
          onChange={(event) => {
            edit("timeoutMinutes", event.target.value);
          }}
        />

        <label className="hz-schedule__createLabel" htmlFor={`${prefix}-wait`}>
          {t("page.schedule.edit.wait")}
        </label>
        <input
          id={`${prefix}-wait`}
          className="hz-schedule__createLine"
          value={draft.waitMinutes}
          inputMode="numeric"
          autoComplete="off"
          aria-invalid={Number.isNaN(wait)}
          aria-describedby={`${prefix}-minutes`}
          onChange={(event) => {
            edit("waitMinutes", event.target.value);
          }}
        />

        <p className="hz-schedule__notice" id={`${prefix}-minutes`}>
          {t("page.schedule.edit.minutesHint")}
        </p>

        <label className="hz-schedule__createLabel" htmlFor={`${prefix}-body`}>
          {bodyLabel}
        </label>
        <textarea
          id={`${prefix}-body`}
          className="hz-schedule__createLine"
          value={draft.body}
          rows={4}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => {
            edit("body", event.target.value);
          }}
        />

        <p className="hz-schedule__notice">{t("page.schedule.edit.hint")}</p>

        {failure === null ? null : (
          <Alert tone="danger" title={t(SCHEDULE_FAILURE_KEYS[failure.code])}>
            {failure.engineText ?? failure.message}
          </Alert>
        )}
      </div>
    </Dialog>
  );
}
