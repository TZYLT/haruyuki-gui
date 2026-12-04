import { useCallback, useEffect, useId, useRef, useState, type ReactElement } from "react";

import { useT } from "../../i18n/index.js";
import type {
  ConversationModel,
  ConversationModelOption,
  ConversationModelTransport,
  ModelEffort,
  ModelSelection,
} from "../conversation-model.js";

interface Props {
  readonly model: ConversationModelTransport;
  readonly legacy: boolean;
  readonly locked: boolean;
  readonly request?: { readonly complete: () => void } | null;
}

function selectionOf(
  options: readonly ConversationModelOption[],
  effort: ModelEffort | null,
): ModelSelection | null {
  const option =
    options.find((row) => row.effort === effort) ??
    options.find((row) => row.effortOverrides.includes(effort) && row.isDefault) ??
    options.find((row) => row.effortOverrides.includes(effort));
  if (option === undefined) return null;
  return {
    model_id: option.id,
    model_handle: option.handle,
    ...(option.effort === effort ? {} : { reasoning_effort: effort }),
  };
}

export function ConversationModelPicker({ model, legacy, locked, request }: Props): ReactElement {
  const t = useT();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState<ConversationModel | null>(null);
  const [catalogue, setCatalogue] = useState<readonly ConversationModelOption[] | null>(null);
  const [handle, setHandle] = useState("");
  const [effort, setEffort] = useState<ModelEffort | null>(null);
  const [pending, setPending] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [readRevision, setReadRevision] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const listTicket = useRef(0);
  const lastRequest = useRef(request);
  const activeRequest = useRef<Props["request"]>(null);

  useEffect(() => {
    let live = true;
    let ticket = 0;
    const refresh = () => {
      const readTicket = ++ticket;
      if (model.isWriting()) return;
      void model.read().then((reply) => {
        if (!live || readTicket !== ticket) return;
        setReadError(reply.ok ? null : reply.reason);
        if (reply.ok) setCurrent(reply.value);
      });
    };
    refresh();
    const unsubscribe = model.subscribe(refresh);
    return () => {
      live = false;
      unsubscribe();
    };
  }, [model, readRevision]);

  useEffect(
    () => () => {
      listTicket.current += 1;
    },
    [model],
  );

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && root.current?.contains(event.target) !== true) {
        activeRequest.current = null;
        setOpen(false);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      activeRequest.current = null;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  const modelRows = new Map<string, ConversationModelOption[]>();
  for (const option of catalogue ?? []) {
    const choices = modelRows.get(option.handle) ?? [];
    if (!choices.some((row) => row.id === option.id)) choices.push(option);
    modelRows.set(option.handle, choices);
  }
  const choices = modelRows.get(handle) ?? [];
  const availableEfforts = [
    ...new Set(choices.flatMap((option) => [option.effort, ...option.effortOverrides])),
  ];
  const selected = selectionOf(choices, effort);
  const effortLabels: Record<ModelEffort, string> = {
    none: t("page.conversation.model.effortNone"),
    minimal: t("page.conversation.model.effortMinimal"),
    low: t("page.conversation.model.effortLow"),
    medium: t("page.conversation.model.effortMedium"),
    high: t("page.conversation.model.effortHigh"),
    xhigh: t("page.conversation.model.effortXhigh"),
    max: t("page.conversation.model.effortMax"),
  };
  const effortName = (value: ModelEffort | null) =>
    value === null ? t("page.conversation.model.defaultEffort") : effortLabels[value];

  const load = useCallback(() => {
    const ticket = ++listTicket.current;
    setCatalogue(null);
    setError(null);
    void model.list().then((reply) => {
      if (ticket !== listTicket.current) return;
      if (reply.ok) setCatalogue(reply.value);
      else setError(reply.reason);
    });
  }, [model]);

  const showPicker = useCallback(() => {
    setHandle(current?.handle ?? "");
    setEffort(current?.effort ?? null);
    setOpen(true);
    load();
  }, [current, load]);

  useEffect(() => {
    if (request === lastRequest.current) return;
    lastRequest.current = request;
    if (request === null || request === undefined || locked || pending) return;
    activeRequest.current = request;
    showPicker();
  }, [locked, pending, request, showPicker]);

  const apply = async () => {
    if (selected === null || locked || pending) return;
    const submittedRequest = activeRequest.current;
    setPending(true);
    setError(null);
    try {
      const reply = await model.write(selected);
      if (!reply.ok) {
        setError(reply.reason);
        return;
      }
      setCurrent(reply.value);
      if (reply.value.handle !== handle || (effort !== null && reply.value.effort !== effort)) {
        setError(t("page.conversation.model.kept"));
        return;
      }
      activeRequest.current = null;
      submittedRequest?.complete();
      setOpen(false);
      trigger.current?.focus();
    } finally {
      setPending(false);
    }
  };

  const currentLabel =
    current?.handle === null || current?.handle === undefined
      ? null
      : (modelRows.get(current.handle)?.[0]?.label ?? current.handle);

  return (
    <div className="hz-conversation-model" ref={root}>
      <button
        ref={trigger}
        type="button"
        disabled={locked || pending}
        className="hz-conversation-model__trigger"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title={t("page.conversation.model.title")}
        onClick={() => {
          if (open) {
            activeRequest.current = null;
            setOpen(false);
            return;
          }
          showPicker();
        }}
      >
        <span>{currentLabel ?? t("page.conversation.model.title")}</span>
        {current?.effort === null || current?.effort === undefined ? null : (
          <span>{effortName(current.effort)}</span>
        )}
        <span aria-hidden="true">▾</span>
      </button>
      {open ? (
        <div
          id={id}
          role="group"
          aria-label={t("page.conversation.model.title")}
          className="hz-conversation-model__panel"
        >
          <strong>{t("page.conversation.model.title")}</strong>
          <p>
            {legacy
              ? t("page.conversation.model.agentScope")
              : t("page.conversation.model.sessionScope")}
          </p>
          {readError === null ? null : (
            <div>
              <p role="status">{readError}</p>
              <button type="button" onClick={() => setReadRevision((value) => value + 1)}>
                {t("page.conversation.model.retryCurrent")}
              </button>
            </div>
          )}
          {error === null ? null : <p role="alert">{error}</p>}
          {catalogue === null ? (
            error === null ? (
              <p role="status">{t("common.state.loading")}</p>
            ) : (
              <button type="button" onClick={load}>
                {t("page.frame.conversations.retry")}
              </button>
            )
          ) : modelRows.size === 0 ? (
            <p>{t("page.conversation.model.empty")}</p>
          ) : (
            <>
              <label>
                {t("page.conversation.model.modelLabel")}
                <select
                  value={modelRows.has(handle) ? handle : ""}
                  disabled={locked || pending}
                  onChange={(event) => {
                    const next = event.currentTarget.value;
                    const options = modelRows.get(next) ?? [];
                    setHandle(next);
                    setEffort((options.find((row) => row.isDefault) ?? options[0])?.effort ?? null);
                  }}
                >
                  <option value="" disabled>
                    {t("page.conversation.model.select")}
                  </option>
                  {[...modelRows].map(([key, rows]) => (
                    <option key={key} value={key}>
                      {rows[0]?.label} · {key}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t("page.conversation.model.effortLabel")}
                <select
                  value={effort ?? ""}
                  disabled={locked || pending || availableEfforts.length < 2}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    setEffort(availableEfforts.find((option) => option === value) ?? null);
                  }}
                >
                  {availableEfforts.length === 0 ? (
                    <option value="">{effortName(null)}</option>
                  ) : null}
                  {effort !== null && !availableEfforts.includes(effort) ? (
                    <option value={effort} disabled>
                      {effortName(effort)}
                    </option>
                  ) : null}
                  {availableEfforts.map((option) => (
                    <option key={option ?? ""} value={option ?? ""}>
                      {effortName(option)}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                disabled={locked || pending || current === null || selected === null}
                onClick={() => void apply()}
              >
                {pending
                  ? t("page.conversation.model.applying")
                  : t("page.conversation.model.apply")}
              </button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
