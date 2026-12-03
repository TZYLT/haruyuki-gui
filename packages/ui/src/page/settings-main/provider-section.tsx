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
 *
 * ## Why there are two presentations of the connectable rows
 *
 * A surface with one short provider list can afford a form per provider. A
 * settings panel that has grown into a long column of sections cannot: several
 * open credential forms push every section below them off the first screen. So
 * the host chooses. `forms` is the default and what this section has always
 * drawn -- one form per connectable provider, all open. `compact` draws one
 * disclosure row per connectable provider and opens a single form at a time;
 * the row keeps the provider's real name and its `aria-expanded` state, and the
 * open form is the same shared component with the same actions and the same
 * failures. Neither presentation invents a connection state, and the stored rows
 * above them are identical in both.
 */

import { useCallback, useEffect, useId, useRef, useState, type ReactElement } from "react";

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
import { FailureDetail, failureDetailProps } from "./failure-detail.js";
import { failureSentence } from "./failure-copy.js";
import type { Section } from "./first-run.js";
import { ProviderConnectForm } from "./provider-connect-form.js";

/** How {@link ProviderSection} presents the providers that are not configured. */
export type ProviderPresentation = "forms" | "compact" | "search";

/**
 * The row that stays open once a write finishes.
 *
 * A write can finish after the reader moved on, and a completion that closed the
 * row in front of them would erase a form they were filling in. Only the write
 * that started from the open row closes it.
 *
 * @param current the row the reader has open, if any
 * @param origin the provider whose write just finished
 * @returns the row to keep open
 */
export function openIdAfterWrite(current: string | null, origin: string): string | null {
  return current === origin ? null : current;
}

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
  /**
   * How the connectable providers are drawn.
   *
   * `forms` (the default, and what every existing mount draws) mounts one
   * credential form per connectable provider, all open at once. `compact` mounts
   * one disclosure row per provider and opens a single form at a time. The stored
   * rows, their disconnect confirmation and every failure sentence are the same
   * in both.
   */
  readonly presentation?: ProviderPresentation;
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
  beginWrite,
  mutationPending = false,
  onBusyChange,
}: {
  readonly row: ProviderRow;
  readonly copy: SettingsMainCopy;
  readonly actions: SettingsMainActions;
  readonly onChanged: (rows: readonly ProviderRow[], ticket?: number) => void;
  /**
   * Starts a write and answers with its ticket.
   *
   * Omitted by the default presentation, which accepts every catalogue answer as
   * it arrives -- the rule this row has always followed. The compact list passes
   * it so a write that started earlier cannot replace a newer one there.
   */
  readonly beginWrite?: () => number;
  readonly mutationPending?: boolean;
  readonly onBusyChange?: (busy: boolean) => void;
}): ReactElement {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<SettingsFailure | null>(null);
  const [confirming, setConfirming] = useState(false);

  const disconnect = useCallback(async () => {
    if (busy || mutationPending) return;

    const ticket = beginWrite?.();

    setBusy(true);
    onBusyChange?.(true);
    setFailure(null);

    const settled = await actions.disconnectProvider({ providerId: row.id }).finally(() => {
      setBusy(false);
      onBusyChange?.(false);
    });

    setConfirming(false);

    if (settled.ok) {
      onChanged(settled.value, ticket);
      return;
    }

    setFailure(settled.failure);
  }, [actions, beginWrite, busy, mutationPending, onBusyChange, onChanged, row.id]);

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
              <Button
                variant="danger"
                loading={busy}
                disabled={mutationPending}
                onClick={() => void disconnect()}
              >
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
            <Button
              variant="secondary"
              disabled={mutationPending}
              onClick={() => setConfirming(true)}
            >
              {copy.disconnect}
            </Button>
          </div>
        )}

        {failure === null ? null : (
          <>
            <p className="hz-settings-main__status" data-tone="danger" role="alert">
              {failureSentence(failure, copy)}
            </p>
            <FailureDetail failure={failure} />
          </>
        )}
      </div>
    </div>
  );
}

/**
 * One connectable provider as a single compact row.
 *
 * The row keeps the same shape as a stored one -- the provider's real name in the
 * label column, an action in the value column -- so a reader scans the whole
 * section as one list. It says nothing about the provider beyond its name: an
 * unconfigured provider has no connection state to report, and the surface does
 * not invent one. The action is the disclosure control: it names both the
 * provider and the step it starts, carries `aria-expanded`, and owns the one
 * region below it that the open form mounts into.
 */
function CompactProviderRow({
  row,
  copy,
  actions,
  open,
  mutationPending,
  busyLabel,
  onToggle,
  onConnected,
  onBusyChange,
  beginWrite,
}: {
  readonly row: ProviderRow;
  readonly copy: SettingsMainCopy;
  readonly actions: SettingsMainActions;
  readonly open: boolean;
  readonly mutationPending: boolean;
  readonly busyLabel: string;
  readonly onToggle: () => void;
  readonly onConnected: (rows: readonly ProviderRow[], ticket?: number) => void;
  readonly onBusyChange: (busy: boolean) => void;
  /**
   * Starts a write and answers with its ticket.
   *
   * Omitted by a list whose owner does not order answers: the write lands as it
   * comes, which is the rule the first-run guide has always followed.
   */
  readonly beginWrite?: () => number;
}): ReactElement {
  // A settings surface can be open in two panes, so an id built from the provider
  // id alone would appear twice in one document; the instance id keeps every
  // `aria-controls` pointing at its own region.
  const instanceId = useId();
  const nameId = `${instanceId}-name`;
  const regionId = `${instanceId}-region`;
  const action = open ? copy.cancel : copy.connect;

  return (
    <li className="hz-settings-main__row" data-testid={`settings-main-provider-${row.id}`}>
      <span className="hz-settings-main__label" id={nameId}>
        {row.displayName}
      </span>
      <div className="hz-settings-main__value hz-settings-main__value--text">
        <div className="hz-settings-main__controls">
          <Button
            variant="secondary"
            size="sm"
            // The visible word is the step the press starts; the accessible name
            // says which provider it belongs to, so two rows never read alike.
            aria-label={`${row.displayName}: ${action}`}
            aria-expanded={open}
            aria-controls={regionId}
            disabled={mutationPending}
            title={mutationPending ? busyLabel : undefined}
            onClick={onToggle}
          >
            {action}
          </Button>
        </div>
        {/* The region is always in the document so `aria-controls` resolves in both
            states; the form itself is mounted only while open, so a closed row costs
            nothing and holds no typed secret. */}
        <div id={regionId} data-testid={`settings-main-provider-region-${row.id}`}>
          {open ? (
            <ProviderConnectForm
              row={row}
              copy={copy}
              actions={actions}
              onConnected={onConnected}
              onBusyChange={onBusyChange}
              {...(beginWrite === undefined ? {} : { beginWrite })}
              disabled={mutationPending}
              // The row's name already labels this provider, and the required
              // sentence waits for the reader's own act on the form they opened.
              labelledBy={nameId}
              requiredTiming="after-interaction"
            />
          ) : null}
        </div>
      </div>
    </li>
  );
}

/** Props of {@link CompactProviderList}. */
export interface CompactProviderListProps {
  /** The providers that are not configured, in catalogue order. */
  readonly rows: readonly ProviderRow[];
  /** The injected wording. */
  readonly copy: SettingsMainCopy;
  /** The host's narrow actions. */
  readonly actions: SettingsMainActions;
  /**
   * Report a catalogue a row's write returned.
   *
   * @param next the catalogue the host answered with
   * @param ticket the write's ticket, when the owner hands them out
   * @returns whether the catalogue was accepted; a rejected answer leaves the open
   *   row exactly where the reader left it
   */
  readonly commitRows: (next: readonly ProviderRow[], ticket?: number) => boolean;
  /**
   * Starts a write and answers with its ticket.
   *
   * Omitted when the owner does not order answers: the write lands as it comes.
   */
  readonly beginWrite?: () => number;
  /** Set while another write of the same list is travelling. */
  readonly mutationPending?: boolean;
  /**
   * Notes that a row's connect started or stopped travelling.
   *
   * Omitted by a surface where one open form is the only writer, which is the
   * first-run guide: there is no sibling control to disable while a request is out.
   */
  readonly onBusyChange?: (providerId: string, busy: boolean) => void;
  /**
   * The word a disabled action would be doing.
   *
   * Defaults to the injected connecting label, which is the only write a row
   * starts on its own.
   */
  readonly busyLabel?: string;
  readonly searchable?: boolean;
}

/**
 * The connectable providers as one compact list.
 *
 * The settings section and the first-run guide both mount this list, so the two
 * surfaces cannot drift on the row shape, the one-open-form rule, or the rules
 * about which answer closes which row. The owner keeps the write order, because a
 * disconnect lives outside this list and competes with these writes; the list
 * keeps the open row and the two rules that are about it: only an accepted answer
 * closes the row its write started from, and an answer that no longer lists the
 * open provider closes it too.
 *
 * @param props the rows, actions, wording and the owner's completion callback
 * @returns the list
 */
export function CompactProviderList({
  rows,
  copy,
  actions,
  commitRows,
  beginWrite,
  mutationPending = false,
  onBusyChange,
  busyLabel = copy.connecting,
  searchable = false,
}: CompactProviderListProps): ReactElement {
  const t = useT();
  // The one provider whose form is open. A single id is the whole rule: opening a
  // second row replaces it, so two forms are never open at once.
  const [openId, setOpenId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLocaleLowerCase();
  const visibleRows = searchable
    ? rows.filter(
        (row) =>
          row.id === openId || `${row.displayName} ${row.id}`.toLocaleLowerCase().includes(needle),
      )
    : rows;

  // A re-read can drop the row whose form is open -- it was connected somewhere
  // else, or the catalogue changed. Keeping the id would silently reopen the form
  // if that provider came back as connectable later.
  useEffect(() => {
    if (openId === null) return;
    if (rows.some((row) => row.id === openId)) return;

    setOpenId(null);
  }, [openId, rows]);

  const list = (
    <ul className="hz-settings-main__list" data-testid="settings-main-providers-connectable">
      {visibleRows.map((row) => (
        <CompactProviderRow
          key={row.id}
          row={row}
          copy={copy}
          actions={actions}
          open={openId === row.id}
          mutationPending={mutationPending}
          busyLabel={busyLabel}
          onToggle={() => {
            setOpenId((current) => (current === row.id ? null : row.id));
          }}
          onConnected={(next, ticket) => {
            // A rejected answer is not this row's completion: it was overtaken,
            // and closing a form on an answer the owner dropped would erase state
            // the reader can still be filling in.
            if (!commitRows(next, ticket)) return;

            setOpenId((current) => openIdAfterWrite(current, row.id));
          }}
          onBusyChange={(busy) => {
            onBusyChange?.(row.id, busy);
          }}
          {...(beginWrite === undefined ? {} : { beginWrite })}
        />
      ))}
    </ul>
  );
  if (!searchable) return list;

  return (
    <details className="hz-desktop-settings__provider-picker">
      <summary>{t("page.settings.desktop.providerAdd")}</summary>
      <label>
        {t("page.settings.desktop.providerSearch")}
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
      </label>
      {visibleRows.length === 0 ? (
        <p role="status">{t("page.settings.desktop.providerNoMatches")}</p>
      ) : (
        list
      )}
    </details>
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
  presentation = "forms",
}: ProviderSectionProps): ReactElement {
  const t = useT();
  const compact = presentation !== "forms";
  // Compact mode keeps a single mutation in flight so a returned catalogue
  // cannot overwrite the result of a concurrent connect or disconnect.
  const [busyProvider, setBusyProvider] = useState<{
    id: string;
    action: "connect" | "disconnect";
  } | null>(null);
  const busyLabel = busyProvider?.action === "disconnect" ? copy.disconnecting : copy.connecting;
  const updateBusy = (id: string, action: "connect" | "disconnect", busy: boolean): void => {
    setBusyProvider((current) => (busy ? { id, action } : current?.id === id ? null : current));
  };
  // Tickets are handed out when a write starts, so a catalogue answer can be
  // compared with the ones that started after it.
  const writeSeq = useRef(0);
  const appliedWrite = useRef(0);

  const beginWrite = useCallback((): number => {
    writeSeq.current += 1;

    return writeSeq.current;
  }, []);

  /**
   * Take one write's catalogue.
   *
   * A write that started earlier but answered later must not overwrite a newer
   * one. The open row is not the section's to close: the compact list owns it, and
   * it closes only the row an accepted answer started from.
   *
   * @param next the catalogue the write answered with
   * @param ticket the write's ticket, when it was handed one
   * @returns whether the catalogue was accepted
   */
  const acceptRows = useCallback(
    (next: readonly ProviderRow[], ticket: number | undefined): boolean => {
      if (ticket !== undefined && ticket <= appliedWrite.current) return false;
      if (ticket !== undefined) appliedWrite.current = ticket;

      onRows(next);

      return true;
    },
    [onRows],
  );

  const rows = providers.state === "ready" ? providers.value : null;
  const stored = rows?.filter((row) => row.configured) ?? [];
  const connectable = rows?.filter((row) => !row.configured) ?? [];

  return (
    <section
      className={
        compact
          ? "hz-settings-main__section hz-settings-main__section--provider-compact"
          : "hz-settings-main__section"
      }
      data-testid="settings-main-providers"
    >
      <h3 className="hz-settings-main__section-title">
        {presentation === "search"
          ? t("page.settings.desktop.providerConfigured")
          : copy.providerTitle}
      </h3>
      {presentation === "forms" ? (
        <p className="hz-settings-main__hint">{copy.providerHint}</p>
      ) : null}

      {providers.state === "failed" ? (
        <ErrorState
          title={failureSentence(providers.failure, copy)}
          {...failureDetailProps(providers.failure, t)}
          onRetry={onRetry}
        />
      ) : null}

      {providers.state === "loading" ? (
        <p className="hz-settings-main__status">{t("common.state.loading")}</p>
      ) : null}

      {rows === null ? null : rows.length === 0 ? (
        <EmptyState title={copy.providersEmpty} />
      ) : (
        <>
          {/* The rows with a stored connection come first: what is already
              configured is the fact a reader opens this section to check, and a
              connectable row never pushes it down. */}
          {presentation === "search" && stored.length === 0 ? (
            <p className="hz-settings-main__status">
              {t("page.settings.desktop.providerNoneConfigured")}
            </p>
          ) : null}
          {stored.map((row) => (
            <StoredProviderRow
              key={row.id}
              row={row}
              copy={copy}
              actions={actions}
              // The default presentation keeps the rule it has always had: every
              // catalogue answer is drawn as it arrives. Only the compact list,
              // whose writes are serialised, orders them by ticket.
              onChanged={
                compact
                  ? (next, ticket) => {
                      acceptRows(next, ticket);
                    }
                  : onRows
              }
              {...(compact
                ? {
                    beginWrite,
                    mutationPending: busyProvider !== null && busyProvider.id !== row.id,
                    onBusyChange: (busy: boolean) => updateBusy(row.id, "disconnect", busy),
                  }
                : {})}
            />
          ))}

          {connectable.length === 0 ? null : compact ? (
            <CompactProviderList
              rows={connectable}
              copy={copy}
              actions={actions}
              commitRows={acceptRows}
              beginWrite={beginWrite}
              mutationPending={busyProvider !== null}
              onBusyChange={(providerId, busy) => {
                updateBusy(providerId, "connect", busy);
              }}
              busyLabel={busyLabel}
              searchable={presentation === "search"}
            />
          ) : (
            // A form for every row the catalogue lists without a stored connection:
            // this is also the state a row is in right after it was disconnected, so
            // reconnecting needs no second control. This branch is unchanged from
            // the baseline: no ticket, no ordering, every answer drawn as it lands.
            connectable.map((row) => (
              <ProviderConnectForm
                key={row.id}
                row={row}
                copy={copy}
                actions={actions}
                onConnected={onRows}
              />
            ))
          )}
        </>
      )}
    </section>
  );
}
