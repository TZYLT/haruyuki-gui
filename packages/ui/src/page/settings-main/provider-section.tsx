/**
 * The provider section of the settings body: what is stored, what is not, and how
 * to connect or disconnect each one.
 *
 * ## Why every catalogue row is drawn, not only the stored ones
 *
 * A section that lists only configured providers has no way back: disconnecting the
 * last one leaves an empty section and no control to reconnect, which is exactly the
 * dead end an independent review found. So the section draws the catalogue the
 * engine reported, and each row is one of two things -- a stored connection with its
 * disconnect, or a connect form. Disconnecting flips a row from the first kind to
 * the second, because the re-read that follows says nothing is stored.
 *
 * ## Why the connect form is the first-run form
 *
 * Both bodies connect a provider, and the rules that must not drift are the secret
 * ones: password box, never pre-filled, cleared on success, one action. So the form
 * is a shared component and this section mounts it; a second copy would be a second
 * chance to get the secret handling wrong.
 *
 * ## Why a stored row is not presented as working
 *
 * `configured` is a fact about a file. The verification badge is the host's verdict,
 * and it is drawn beside the stored fact, never inferred from it.
 */

import { useCallback, useState, type ReactElement } from "react";

import { Button } from "../../components/Button.js";
import { EmptyState } from "../../components/EmptyState.js";
import { ErrorState } from "../../components/ErrorState.js";
import { useT } from "../../i18n/index.js";

import type {
  ProviderRow,
  SettingsFailure,
  SettingsMainActions,
  SettingsMainCopy,
} from "./contract.js";
import { failureSentence } from "./failure-copy.js";
import type { Section } from "./first-run.js";
import { ProviderConnectForm } from "./provider-connect-form.js";

/** Props of {@link ProviderSection}. */
export interface ProviderSectionProps {
  /** The catalogue and its stored rows. */
  readonly providers: Section<readonly ProviderRow[]>;
  /** The host's narrow actions. */
  readonly actions: SettingsMainActions;
  /** The injected wording. */
  readonly copy: SettingsMainCopy;
  /** Called with the catalogue after a connect or a disconnect. */
  readonly onRows: (rows: readonly ProviderRow[]) => void;
  /** Called to read the catalogue again. */
  readonly onRetry: () => void;
}

/**
 * One provider row that already has a stored connection.
 *
 * Disconnecting is a two-step act: the first press states what it would change, the
 * second sends it. The surface has no dialog of its own -- a floating confirm would
 * be an overlay inside a page that has to stay scrollable -- so the warning is a
 * statement in the flow with its own confirm control.
 */
function StoredProviderRow({
  row,
  copy,
  actions,
  onChanged,
}: {
  readonly row: ProviderRow;
  readonly copy: SettingsMainCopy;
  readonly actions: SettingsMainActions;
  readonly onChanged: (rows: readonly ProviderRow[]) => void;
}): ReactElement {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<SettingsFailure | null>(null);
  const [confirming, setConfirming] = useState(false);

  const disconnect = useCallback(async () => {
    if (busy) return;

    setBusy(true);
    setFailure(null);

    const settled = await actions.disconnectProvider({ providerId: row.id });

    setBusy(false);
    setConfirming(false);

    if (settled.ok) {
      onChanged(settled.value);
      return;
    }

    setFailure(settled.failure);
  }, [actions, busy, onChanged, row.id]);

  return (
    <div className="hz-settings-main__row" data-testid={`settings-main-provider-${row.id}`}>
      <span className="hz-settings-main__label">{row.displayName}</span>
      <div className="hz-settings-main__value hz-settings-main__value--text">
        <p
          className="hz-settings-main__status"
          data-testid={`settings-main-provider-${row.id}-state`}
        >
          {copy.configuredStored}
          {row.verification === "verified" ? ` · ${copy.verifiedLive}` : ""}
          {row.verification === "failed" ? ` · ${copy.verificationFailed}` : ""}
          {row.verification === "unchecked" ? ` · ${copy.verificationUnchecked}` : ""}
        </p>

        {confirming ? (
          <>
            <p className="hz-settings-main__warning">{copy.disconnectWarning}</p>
            <div className="hz-settings-main__controls">
              <Button variant="danger" loading={busy} onClick={() => void disconnect()}>
                {busy ? copy.disconnecting : copy.disconnectConfirm}
              </Button>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  setConfirming(false);
                }}
              >
                {copy.cancel}
              </Button>
            </div>
          </>
        ) : (
          <div className="hz-settings-main__controls">
            <Button variant="secondary" onClick={() => setConfirming(true)}>
              {copy.disconnect}
            </Button>
          </div>
        )}

        {failure === null ? null : (
          <p className="hz-settings-main__status" data-tone="danger" role="alert">
            {failureSentence(failure, copy)}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * The provider section.
 *
 * @param props the catalogue, actions, wording and callbacks
 * @returns the section
 */
export function ProviderSection({
  providers,
  actions,
  copy,
  onRows,
  onRetry,
}: ProviderSectionProps): ReactElement {
  const t = useT();

  const rows = providers.state === "ready" ? providers.value : null;
  const stored = rows?.filter((row) => row.configured) ?? [];
  const connectable = rows?.filter((row) => !row.configured) ?? [];

  return (
    <section className="hz-settings-main__section" data-testid="settings-main-providers">
      <h3 className="hz-settings-main__section-title">{copy.providerTitle}</h3>
      <p className="hz-settings-main__hint">{copy.providerHint}</p>

      {providers.state === "failed" ? (
        <ErrorState title={failureSentence(providers.failure, copy)} onRetry={onRetry} />
      ) : null}

      {providers.state === "loading" ? (
        <p className="hz-settings-main__status">{t("common.state.loading")}</p>
      ) : null}

      {rows === null ? null : rows.length === 0 ? (
        <EmptyState title={copy.providersEmpty} />
      ) : (
        <>
          {stored.map((row) => (
            <StoredProviderRow
              key={row.id}
              row={row}
              copy={copy}
              actions={actions}
              onChanged={onRows}
            />
          ))}

          {/* A form for every row the catalogue lists without a stored connection:
              this is also the state a row is in right after it was disconnected, so
              reconnecting needs no second control. */}
          {connectable.map((row) => (
            <ProviderConnectForm
              key={row.id}
              row={row}
              copy={copy}
              actions={actions}
              onConnected={onRows}
            />
          ))}
        </>
      )}
    </section>
  );
}
