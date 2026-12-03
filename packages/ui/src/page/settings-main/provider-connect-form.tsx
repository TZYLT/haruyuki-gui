/**
 * The credential form for one provider, shared by the first-run body and the
 * settings body.
 *
 * ## Why it is a component of its own
 *
 * Both bodies can connect a provider, and they must connect it the same way: the
 * same required-field rule, the same secret lifetime, the same one action. Two
 * copies would drift on the rules that matter most, and the first thing to drift
 * would be the secret handling. So the form lives here and each body mounts it.
 *
 * ## Why every form carries its provider's name
 *
 * The fields are identical across providers -- the first batch is one API key --
 * so several forms on one screen would otherwise read as several unlabelled "API
 * key" boxes with a Connect button each. A measured editor first-run did exactly
 * that. The name is drawn above the form and is the form's accessible name, so a
 * reader who is not looking at the layout still hears which provider a field
 * belongs to. The field ids already carry the provider id, so two forms never
 * share a DOM id either.
 *
 * ## Why the secret is short-lived
 *
 * A secret field is a password box whose value lives in this component's state and
 * nowhere else. It is never filled from a stored row -- the page cannot obtain the
 * stored value, and a box that looked filled would misstate what would be sent. It
 * is cleared when the provider changes (this component unmounts), when the connect
 * succeeds, and when the form goes away. A failed attempt keeps the typed value:
 * the attempt did not consume it, and retyping a long key to fix one character is
 * how a reader ends up pasting the wrong thing twice.
 */

import { useCallback, useEffect, useId, useRef, useState, type ReactElement } from "react";

import { Button } from "../../components/Button.js";
import { Input } from "../../components/Input.js";
import { useT } from "../../i18n/index.js";

import type {
  ProviderRow,
  SettingsFailure,
  SettingsMainActions,
  SettingsMainCopy,
} from "./contract.js";
import { credentialsComplete, credentialFields } from "./first-run.js";
import { FailureDetail } from "./failure-detail.js";
import { failureSentence } from "./failure-copy.js";

/** Props of {@link ProviderConnectForm}. */
export interface ProviderConnectFormProps {
  readonly disabled?: boolean;
  /** The provider this form connects. Its fields and name come from here. */
  readonly row: ProviderRow;
  /** The injected wording. */
  readonly copy: SettingsMainCopy;
  /** The host's narrow actions. */
  readonly actions: SettingsMainActions;
  /** Called with the catalogue after a successful connect. */
  readonly onConnected: (rows: readonly ProviderRow[], ticket?: number) => void;
  /**
   * Notes that this form is waiting for the host, and that it has stopped.
   *
   * The section that lists several providers disables its disclosure controls
   * while a connect is travelling, so a press cannot unmount the busy form and
   * leave its outcome unseen. Omitted: nothing is observed, which is the default
   * the first-run step and a single-form surface want.
   */
  readonly onBusyChange?: (busy: boolean) => void;
  /**
   * Starts a write and answers with its ticket.
   *
   * The ticket is handed back with the rows so a list that accepts several
   * submissions can drop a catalogue that a newer submission already replaced.
   * Omitted: no ticket, and the answer is accepted as it comes.
   */
  readonly beginWrite?: () => number;
  /**
   * When the required-field sentence appears.
   *
   * `always` is the default the first-run step and the settings section share: the
   * sentence is in view from the first render, so an empty required form says why
   * its action is unavailable. `after-interaction` waits until the reader has
   * typed in a field or pressed the action, so a form that was opened by a
   * deliberate gesture does not open already marked as wrong. The sentence itself
   * is the same; only its moment changes.
   */
  readonly requiredTiming?: "always" | "after-interaction";
  /**
   * An element outside this form that already names the provider.
   *
   * When supplied the form draws no heading of its own and takes that element as
   * its accessible name. A compact list names each provider on the row that
   * opens its form, and drawing the name a second time inside the form would
   * read as two providers. Omitted draws the heading, which is the form's own
   * name and the default.
   */
  readonly labelledBy?: string;
}

/**
 * The label for one field, in the engine's own terms.
 *
 * The two fields the first provider batch uses get their injected wording; anything
 * else keeps the engine's own key rather than being given a caption this build made
 * up, so a provider that needs a third field is legible without a code change and
 * without a wrong label.
 *
 * @param key the engine's field name
 * @param copy the injected wording
 * @returns the visible label
 */
function fieldLabel(key: string, copy: SettingsMainCopy): string {
  if (key === "apiKey") return copy.secretFieldLabel;
  if (key === "baseUrl") return copy.baseUrlFieldLabel;

  return key;
}

/**
 * The connect form for one provider.
 *
 * @param props the provider, actions, wording and completion callback
 * @returns the form
 */
export function ProviderConnectForm({
  row,
  copy,
  actions,
  onConnected,
  disabled = false,
  requiredTiming = "always",
  labelledBy,
  onBusyChange,
  beginWrite,
}: ProviderConnectFormProps): ReactElement {
  const t = useT();
  const formId = useId();
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<SettingsFailure | null>(null);
  // Whether the reader has done anything this form can call their own act: typed
  // in a field, or pressed the action. Only the opt-in timing reads these.
  const [touched, setTouched] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const fields = credentialFields(row);
  const complete = credentialsComplete(row, values);
  const showRequired = requiredTiming === "always" || touched || attempted;

  // The busy notice must survive a re-render without re-running: only the
  // unmount below is a reason to tell the section that nothing is travelling.
  const notifyBusy = useRef(onBusyChange);
  notifyBusy.current = onBusyChange;

  useEffect(
    () => () => {
      // A form removed while its request is still out leaves the section with a
      // stale "busy" flag otherwise, and every disclosure control would stay
      // disabled. The request keeps running; only the flag is withdrawn.
      notifyBusy.current?.(false);
    },
    [],
  );

  const submit = useCallback(async () => {
    // Recorded before the guard: pressing the action on an incomplete form is
    // exactly the moment the required sentence is supposed to appear.
    setAttempted(true);

    if (disabled || busy || !complete) return;

    const ticket = beginWrite?.();

    setBusy(true);
    notifyBusy.current?.(true);
    setFailure(null);

    const settled = await actions.connectProvider({ providerId: row.id, fields: values });

    setBusy(false);
    notifyBusy.current?.(false);

    if (settled.ok) {
      setValues({});
      setFailure(null);
      setTouched(false);
      setAttempted(false);
      onConnected(settled.value, ticket);
      return;
    }

    setFailure(settled.failure);
  }, [actions, beginWrite, busy, complete, disabled, onConnected, row.id, values]);

  const headingId = `${formId}-name`;

  return (
    <div className="hz-settings-main__provider">
      {labelledBy === undefined ? (
        <h4 className="hz-settings-main__provider-name" id={headingId}>
          {row.displayName}
        </h4>
      ) : null}

      <form
        className="hz-settings-main__controls"
        data-testid={`settings-main-connect-form-${row.id}`}
        aria-labelledby={labelledBy ?? headingId}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {fields.map((field) => {
          // The form's own instance id keeps two settings panes from sharing a
          // field id, which would make one pane's label point at the other's box.
          const fieldId = `${formId}-${field.key}`;

          return (
            <div className="hz-settings-main__field" key={field.key}>
              <label className="hz-settings-main__field-label" htmlFor={fieldId}>
                {fieldLabel(field.key, copy)}
              </label>
              <div className={field.secret ? "hz-settings-main__secret" : undefined}>
                <Input
                  id={fieldId}
                  // A secret is a password box for its whole life: not a mask a later
                  // render might drop, and never a value taken from the stored row.
                  type={field.secret ? "password" : "text"}
                  autoComplete={field.secret ? "new-password" : "off"}
                  spellCheck={false}
                  value={values[field.key] ?? ""}
                  disabled={busy}
                  onChange={(next) => {
                    setTouched(true);
                    setValues((current) => ({ ...current, [field.key]: next }));
                  }}
                />
              </div>
            </div>
          );
        })}

        <Button
          type="submit"
          variant="primary"
          // The default timing keeps the action unavailable until the form is
          // complete, because the sentence beside it explains why. The opt-in
          // timing keeps it pressable so the press itself can be what asks for
          // the sentence; the submit guard still refuses the request.
          disabled={disabled || (requiredTiming === "always" && !complete)}
          loading={busy}
        >
          {busy ? copy.connecting : copy.connect}
        </Button>

        {failure === null ? null : (
          <>
            <p className="hz-settings-main__status" data-tone="danger" role="alert">
              {failureSentence(failure, copy)}
            </p>
            <FailureDetail failure={failure} />
          </>
        )}

        {!complete && showRequired ? (
          <p className="hz-settings-main__status" data-testid="settings-main-connect-incomplete">
            {t("component.form.required")}
          </p>
        ) : null}
      </form>
    </div>
  );
}
