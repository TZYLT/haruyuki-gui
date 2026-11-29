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

import { useCallback, useState, type ReactElement } from "react";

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
import { failureSentence } from "./failure-copy.js";

/** Props of {@link ProviderConnectForm}. */
export interface ProviderConnectFormProps {
  /** The provider this form connects. Its fields and name come from here. */
  readonly row: ProviderRow;
  /** The injected wording. */
  readonly copy: SettingsMainCopy;
  /** The host's narrow actions. */
  readonly actions: SettingsMainActions;
  /** Called with the catalogue after a successful connect. */
  readonly onConnected: (rows: readonly ProviderRow[]) => void;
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
}: ProviderConnectFormProps): ReactElement {
  const t = useT();
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<SettingsFailure | null>(null);
  const fields = credentialFields(row);
  const complete = credentialsComplete(row, values);

  const submit = useCallback(async () => {
    if (busy || !complete) return;

    setBusy(true);
    setFailure(null);

    const settled = await actions.connectProvider({ providerId: row.id, fields: values });

    setBusy(false);

    if (settled.ok) {
      setValues({});
      setFailure(null);
      onConnected(settled.value);
      return;
    }

    setFailure(settled.failure);
  }, [actions, busy, complete, onConnected, row.id, values]);

  const headingId = `settings-main-connect-name-${row.id}`;

  return (
    <div className="hz-settings-main__provider">
      <h4 className="hz-settings-main__provider-name" id={headingId}>
        {row.displayName}
      </h4>

      <form
        className="hz-settings-main__controls"
        data-testid={`settings-main-connect-form-${row.id}`}
        aria-labelledby={headingId}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {fields.map((field) => {
          const fieldId = `${row.id}-${field.key}`;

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
                    setValues((current) => ({ ...current, [field.key]: next }));
                  }}
                />
              </div>
            </div>
          );
        })}

        <Button type="submit" variant="primary" disabled={!complete} loading={busy}>
          {busy ? copy.connecting : copy.connect}
        </Button>

        {failure === null ? null : (
          <p className="hz-settings-main__status" data-tone="danger" role="alert">
            {failureSentence(failure, copy)}
          </p>
        )}

        {complete ? null : (
          <p className="hz-settings-main__status" data-testid="settings-main-connect-incomplete">
            {t("component.form.required")}
          </p>
        )}
      </form>
    </div>
  );
}
