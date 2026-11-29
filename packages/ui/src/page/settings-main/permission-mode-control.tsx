/**
 * The permission-tier control: a closed list, an explicit apply, and a second
 * step for the one tier that removes every prompt.
 *
 * ## Why a closed list of the engine's own spellings
 *
 * The four tiers are the engine's, and the engine refuses anything else. A free
 * text field, or a translated label sent back as a value, would be a request that
 * cannot be confirmed by anything; the list is closed and each row shows the
 * engine's own spelling beside the injected label, so a reader can always tell
 * which value a sentence belongs to.
 *
 * ## Why the confirmation replaces the offers
 *
 * While the allow-everything pick is being confirmed, the tier list and the apply
 * action are gone rather than disabled beside it. A reader pressing Enter on a
 * still-present apply button would confirm a tier they have not read the warning
 * for, so there is nothing to press but the confirmation itself - the same
 * arrangement the approval bar uses for an always-allow rule.
 *
 * ## What this component does not do
 *
 * It never sends, never invents a value and never decides that the write landed.
 * `onApply` hands one tier to the body, which sends it scoped and waits for the
 * engine's own reading; this control is disabled while that travels and drops its
 * pick when the answer arrives, so the selected row always names a tier the
 * session is on.
 */

import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";

import { Button } from "../../components/Button.js";

import {
  applyableMode,
  cancelMode,
  chooseMode,
  confirmableMode,
  initialModeEditorState,
  modeEditorOffered,
  type ModeEditorState,
} from "./mode-editor-state.js";
import {
  PERMISSION_MODE_CHOICES,
  type PermissionModeChoice,
  type PermissionModeEditorCopy,
  type SessionModeLock,
  type SettingsMainCopy,
} from "./contract.js";

/** Props of {@link PermissionModeControl}. */
export interface PermissionModeControlProps {
  /** The tier the last confirmed reading named, or `null` when absent. */
  readonly confirmed: string | null;
  /** Whether the engine would accept a change here. */
  readonly lock: SessionModeLock;
  /** Whether a write is travelling; the whole section allows one at a time. */
  readonly busy: boolean;
  /** Changes whenever a write settles, which drops the pick. */
  readonly resetToken: number;
  /** The shared wording (labels the group and the way out). */
  readonly copy: SettingsMainCopy;
  /** The editor's own wording, supplied by a host that offers the control. */
  readonly editor: PermissionModeEditorCopy;
  /** Send one tier to the body, which owns the scoped write. */
  readonly onApply: (mode: PermissionModeChoice) => void;
}

/**
 * The tier control.
 *
 * @param props the reading's lock and tier, the wording, and the apply seam
 * @returns the control, or nothing when the engine would not accept a write
 */
export function PermissionModeControl({
  confirmed,
  lock,
  busy,
  resetToken,
  copy,
  editor,
  onApply,
}: PermissionModeControlProps): ReactElement | null {
  const [state, setState] = useState<ModeEditorState>(() => initialModeEditorState());

  const applyable = applyableMode(state, confirmed, busy);
  const confirmable = confirmableMode(state, busy);

  // The pick belongs to one reading: a new confirmed tier (or a write settling)
  // discards it, so a selection can never outlive the value it was made against.
  useEffect(() => {
    setState(initialModeEditorState());
  }, [confirmed, resetToken]);

  const cancelRef = useRef<HTMLButtonElement>(null);

  // Focus moves into the confirmation when it opens, so the primary action on the
  // keyboard is the way out rather than the way through.
  useEffect(() => {
    if (state.confirming) cancelRef.current?.focus();
  }, [state.confirming]);

  const apply = useCallback(() => {
    if (applyable === null) return;

    onApply(applyable);
  }, [applyable, onApply]);

  const confirm = useCallback(() => {
    if (confirmable === null) return;

    onApply(confirmable);
  }, [confirmable, onApply]);

  // The body already decides this, and this repeats it rather than trusting that
  // decision: a control that draws itself for a pinned tier would offer a write
  // the engine has said it will refuse.
  if (!modeEditorOffered(lock)) return null;

  return (
    <div className="hz-settings-main__value" data-testid="settings-main-mode-editor">
      {state.confirming ? (
        <div
          className="hz-settings-main__controls"
          data-testid="settings-main-mode-confirm"
          role="group"
          aria-label={copy.permissionModeLabel}
          onKeyDown={(event) => {
            // Esc backs out of the second step; it never sends anything.
            if (event.key === "Escape") {
              event.preventDefault();
              setState(cancelMode());
            }
          }}
        >
          <p className="hz-settings-main__warning">{editor.allowAllWarning}</p>
          <Button variant="danger" loading={busy} onClick={confirm}>
            {editor.allowAllConfirm}
          </Button>
          <Button
            ref={cancelRef}
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setState(cancelMode());
            }}
          >
            {copy.cancel}
          </Button>
        </div>
      ) : (
        <>
          <ul
            className="hz-settings-main__list"
            data-testid="settings-main-mode-choices"
            role="radiogroup"
            aria-label={copy.permissionModeLabel}
          >
            {PERMISSION_MODE_CHOICES.map((choice) => (
              <li className="hz-settings-main__choice" key={choice}>
                <label>
                  <input
                    type="radio"
                    name="settings-main-permission-mode"
                    value={choice}
                    checked={(state.choice ?? confirmed) === choice}
                    disabled={busy}
                    onChange={() => {
                      setState(chooseMode(choice));
                    }}
                  />{" "}
                  {editor.labels[choice]}
                </label>
                <span className="hz-settings-main__choice-handle">{choice}</span>
              </li>
            ))}
          </ul>

          <div className="hz-settings-main__controls">
            <Button
              variant="secondary"
              disabled={applyable === null}
              loading={busy}
              onClick={apply}
            >
              {busy ? editor.applying : editor.apply}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
