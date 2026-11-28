import { useEffect, useState, type ReactElement } from "react";
import type { ConversationListPage, ConversationListRow } from "@haruyuki/protocol";

import { Button } from "../components/Button.js";
import { Dialog } from "../components/Dialog.js";
import { useT } from "../i18n/index.js";

export interface ConversationColumn {
  readonly groupId: string;
  readonly newColumn: boolean;
}

interface ConversationPickerProps {
  readonly columns: readonly ConversationColumn[];
  readonly origin: string;
  readonly load: (after: string | null) => Promise<ConversationListPage>;
  readonly onClose: () => void;
  readonly onOpen: (row: ConversationListRow, column: ConversationColumn) => void;
}

/** Choose a conversation before opening it as a new tab in the selected group. */
export function ConversationPicker({
  columns,
  origin,
  load,
  onClose,
  onOpen,
}: ConversationPickerProps): ReactElement {
  const t = useT();
  const [column, setColumn] = useState(() =>
    Math.max(
      0,
      columns.findIndex((item) => item.groupId === origin),
    ),
  );
  const [rows, setRows] = useState<readonly ConversationListRow[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(true);
  const [request, setRequest] = useState<{ readonly after: string | null }>({ after: null });

  useEffect(() => {
    let current = true;

    async function read(): Promise<void> {
      let result: ConversationListPage;

      try {
        result = await load(request.after);
      } catch (error) {
        result = { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }

      if (!current) return;

      setPending(false);
      setFailure(result.ok ? null : result.reason);

      if (result.ok) {
        setRows((held) =>
          request.after === null
            ? result.rows
            : [
                ...held,
                ...result.rows.filter(
                  (row) => !held.some((known) => known.conversationId === row.conversationId),
                ),
              ],
        );
        setNext(result.next);
      }
    }

    void read();

    return () => {
      current = false;
    };
  }, [load, request]);

  function fetch(after: string | null): void {
    setFailure(null);
    setPending(true);
    setRequest({ after });
  }

  const target = columns[column];

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("page.frame.conversations.title")}
    >
      <label>
        {t("page.frame.conversations.target")}
        <select value={column} onChange={(event) => setColumn(Number(event.target.value))}>
          {columns.map((item, index) => (
            <option key={`${item.groupId}:${String(item.newColumn)}`} value={index}>
              {item.newColumn
                ? t("page.frame.conversations.newColumn")
                : t("page.frame.conversations.column", { number: index + 1 })}
            </option>
          ))}
        </select>
      </label>
      <ul className="hz-conversation-picker__list">
        {rows.map((row) => (
          <li key={row.conversationId}>
            <Button
              variant="ghost"
              size="sm"
              disabled={target === undefined}
              onClick={() => {
                if (target !== undefined) onOpen(row, target);
              }}
            >
              {row.title ??
                (row.conversationId === "default"
                  ? t("page.frame.conversations.primary")
                  : row.conversationId)}
            </Button>
          </li>
        ))}
      </ul>
      {pending ? <p role="status">{t("page.frame.conversations.loading")}</p> : null}
      {!pending && failure === null && rows.length === 0 ? (
        <p>{t("page.frame.conversations.empty")}</p>
      ) : null}
      {failure === null ? null : (
        <>
          <p role="alert">{failure}</p>
          <Button variant="secondary" size="sm" onClick={() => fetch(request.after)}>
            {t("page.frame.conversations.retry")}
          </Button>
        </>
      )}
      {next !== null && failure === null ? (
        <Button variant="secondary" size="sm" onClick={() => fetch(next)} disabled={pending}>
          {t("page.frame.conversations.more")}
        </Button>
      ) : null}
    </Dialog>
  );
}
