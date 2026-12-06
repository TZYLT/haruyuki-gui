/**
 * The vector-index command family's printable text: its six stored keys, its
 * receipts, its parsers and its `--json` serialiser.
 *
 * Why this is split from the section
 *   The section owns the dispatch and the routes; this module owns the words a
 *   reader sees. Splitting them keeps both files under the size ceiling and lets
 *   a receipt be tested against a decoded answer without a bridge, which is what
 *   the section's own test would otherwise have to fake.
 *
 * Why a key the engine did not send prints as unset
 *   The config verb is the only source for these values. A resolved default in
 *   the settings read is not the engine stating that the key is stored, so an
 *   absent row says so instead of borrowing a number nobody reported.
 *
 * Why `--json` serialises the route's value
 *   The flag exists so a script reads what the shell read: the document is the
 *   value the route answered, with nothing added here.
 */

import type {
  EmbeddingConfigReadingView,
  EmbeddingConfigWriteReadingView,
  EmbeddingConnectReadingView,
  EmbeddingDeviceView,
  EmbeddingProfileView,
  EmbeddingResetReadingView,
  EmbeddingResetTargetView,
  EmbeddingSelectReadingView,
  EmbeddingTestReadingView,
  RecallAck,
  RecallStatusView,
} from "@haruyuki/ui";

export interface EmbeddingConfigKeyRow {
  /** The word `/recall embedding config` accepts, as the terminal spells it. */
  readonly word: string;
  /** The engine's key, as the config verb answers it. */
  readonly key: string;
}

/**
 * The six keys the index stores, in the terminal's order.
 *
 * The engine's config verb answers these keys with underscores and the terminal
 * spells them with hyphens; the table is the one place the two spellings meet, so
 * a read row and a write request cannot disagree about which key they mean.
 */
export const EMBEDDING_CONFIG_KEYS: readonly EmbeddingConfigKeyRow[] = [
  { word: "chunk-target", key: "chunk_target" },
  { word: "chunk-max", key: "chunk_max" },
  { word: "chunk-overlap", key: "chunk_overlap" },
  { word: "max-chunks", key: "max_chunks_per_message" },
  { word: "threads", key: "threads" },
  { word: "gpu", key: "gpu" },
];

/** The config value a key accepts. */
export type EmbeddingConfigValue = number | string;

/** Sentence naming the six keys the index stores. */
export const EMBEDDING_CONFIG_KEY_LIST = EMBEDDING_CONFIG_KEYS.map((row) => row.word).join(", ");

/** The sentence one absent key is answered with. */
export const UNSET_CELL = "unset (the engine did not report this key in this read)";

/** Whether a word names one of the six keys. */
export function isEmbeddingConfigWord(value: string | undefined): boolean {
  return value !== undefined && EMBEDDING_CONFIG_KEYS.some((row) => row.word === value);
}

/** The row for one terminal spelling, or `undefined` when the word is not a key. */
function configKeyRow(word: string): EmbeddingConfigKeyRow | undefined {
  return EMBEDDING_CONFIG_KEYS.find((row) => row.word === word);
}

/**
 * Read one config value out of the six keys.
 *
 * @param reading the config read the route answered
 * @param key the engine's key spelling
 * @returns the number, the string, or `undefined` when the engine did not report it
 */
export function configValueOf(
  reading: EmbeddingConfigReadingView,
  key: string,
): EmbeddingConfigValue | undefined {
  return reading.keys.find((row) => row.key === key)?.value;
}

/** How one stored key prints, stating an unset key instead of a default. */
export function configCell(
  reading: EmbeddingConfigReadingView,
  row: EmbeddingConfigKeyRow,
): string {
  const value = configValueOf(reading, row.key);

  return value === undefined ? UNSET_CELL : `${value}`;
}

/**
 * A non-negative whole number, or `null` when the text is not one.
 *
 * `0` is accepted here because the engine accepts it for some keys; the range
 * each key allows is decided by {@link parseConfigWrite}, which knows which keys
 * require a positive count.
 */
export function wholeNumber(text: string | undefined): number | null {
  if (text === undefined || !/^\d+$/u.test(text)) return null;

  const value = Number(text);

  return Number.isSafeInteger(value) ? value : null;
}

/** One parsed config write: the engine key, the value, and the word typed. */
export interface EmbeddingConfigWrite {
  readonly word: string;
  readonly key: string;
  readonly value: EmbeddingConfigValue;
  readonly label: string;
}

/** The per-key rules the engine applies, mirrored so a typo costs no round trip. */
export function parseConfigWrite(
  words: readonly string[],
):
  | { readonly ok: true; readonly write: EmbeddingConfigWrite }
  | { readonly ok: false; readonly detail: string } {
  const [word, rawValue, ...rest] = words;

  if (word === undefined) {
    return { ok: false, detail: "usage: /recall embedding config [<key>] [<value>]" };
  }

  const row = configKeyRow(word);

  if (row === undefined) {
    return {
      ok: false,
      detail: `unknown index config key: ${word}. Keys: ${EMBEDDING_CONFIG_KEY_LIST}.`,
    };
  }

  if (rawValue === undefined || rest.length > 0) {
    return {
      ok: false,
      detail: `/recall embedding config ${word} needs one value: /recall embedding config ${word} <value>.`,
    };
  }

  if (row.key === "gpu") {
    if (rawValue !== "auto" && rawValue !== "off") {
      return { ok: false, detail: "/recall embedding config gpu needs one of: auto, off." };
    }

    return { ok: true, write: { word, key: row.key, value: rawValue, label: "GPU role" } };
  }

  const count = wholeNumber(rawValue);

  if (count === null) {
    return {
      ok: false,
      detail: `/recall embedding config ${word} needs a whole number: /recall embedding config ${word} <n>.`,
    };
  }

  // The engine's own rules: a zero chunk window or a zero cap would build an
  // index nothing can be embedded from, while zero threads means "automatic"
  // and zero overlap is a legitimate choice.
  if (row.key === "threads") {
    return { ok: true, write: { word, key: row.key, value: count, label: "threads" } };
  }

  if (row.key === "chunk_overlap") {
    return { ok: true, write: { word, key: row.key, value: count, label: "chunk overlap" } };
  }

  if (count === 0) {
    return {
      ok: false,
      detail: `/recall embedding config ${word} needs a number greater than zero.`,
    };
  }

  const labels: Readonly<Record<string, string>> = {
    chunk_target: "chunk target",
    chunk_max: "chunk ceiling",
    max_chunks_per_message: "chunks per message cap",
  };

  return {
    ok: true,
    write: { word, key: row.key, value: count, label: labels[row.key] ?? row.key },
  };
}

/* Formatting ---------------------------------------------------------------- */

/** One engine string kept to one bounded line. */
function oneLine(value: string): string {
  const flattened = value.replace(/[\u0000-\u001f\u007f]+/gu, " ").trim();

  return flattened.length <= 160 ? flattened : `${flattened.slice(0, 157)}...`;
}

/** A nullable engine number, with absence stated rather than drawn as zero. */
function amount(value: number | null): string {
  return value === null ? "unreported" : `${value}`;
}

/** A nullable engine timestamp, with absence stated. */
function stamp(value: string | null): string {
  return value === null ? "not reported" : value;
}

/** The line naming the switch and the readiness of the index. */
function statusHeader(status: RecallStatusView, scope: string): string {
  const switchWord = status.enabled ? "on" : "off";
  const readyWord = status.ready
    ? "ready to answer queries"
    : "not ready; the next query falls back to lexical recall";

  return `vector recall for ${scope}: ${switchWord}, ${readyWord}`;
}

/**
 * The receipt for `/recall embedding status`.
 *
 * Every line is a member of the status view the route decoded. A member the
 * engine left out prints as unreported, because the route carries no defaults to
 * fall back on and a page must not draw a measurement nobody made.
 */
export function embeddingStatusReceipt(status: RecallStatusView, scope: string): string {
  const lines = [
    statusHeader(status, scope),
    `  backend ${status.backend} · model ${status.model} · query text ${status.egress ? "leaves this machine (endpoint)" : "stays on this machine"}`,
  ];

  if (status.space === null) {
    lines.push("  space: none recorded for this agent; run /recall embedding build");
  } else {
    const coverage =
      status.space.coverage === null
        ? "coverage unreported"
        : `coverage ${Math.round(status.space.coverage * 100)}%`;

    lines.push(
      `  space: ${status.space.model} · ${amount(status.space.dimensions)}d · ${amount(status.space.chunks)} chunks · ${amount(status.space.conversations)} conversations · ${coverage} · built ${stamp(status.space.builtAt)}`,
    );
  }

  if (status.build === null) {
    lines.push("  build: no build recorded for this agent");
  } else {
    lines.push(
      `  build: ${status.build.phase} · ${status.build.processedChunks}/${status.build.totalChunks} chunks${status.build.failure === null ? "" : ` · ${oneLine(status.build.failure)}`}`,
    );
  }

  lines.push(
    status.device === null
      ? "  device: the engine reported no configured device"
      : `  device: ${status.device.gpu ?? "gpu unreported"} gpu · ${status.device.threads === null ? "threads unreported" : `${status.device.threads} threads`} · ${status.device.quantization ?? "quantization unreported"}`,
  );

  lines.push(
    status.calibration === null
      ? "  calibration: not measured"
      : `  calibration: ${stamp(status.calibration.measuredAt)} · p50 ${status.calibration.queryLatencyP50Ms === null ? "unreported" : `${status.calibration.queryLatencyP50Ms}ms`} · ${status.calibration.batchThroughputPerS === null ? "throughput unreported" : `${status.calibration.batchThroughputPerS}/s`}`,
  );

  if (status.failure !== null) lines.push(`  failure: ${oneLine(status.failure)}`);

  return lines.join("\n");
}

/** The receipt for one switch word: the read-back the route took afterwards. */
export function embeddingSwitchReceipt(
  path: string,
  ack: RecallAck,
  status: RecallStatusView,
  scope: string,
): string {
  const lines = [
    `${path} for ${scope}: the engine accepted the switch`,
    `  ${statusHeader(status, scope)}`,
  ];

  if (ack.started === true) lines.push("  the switch also started a build");
  if (ack.started === false && ack.reason !== undefined && ack.reason !== null) {
    lines.push(`  the engine did not start a build: ${oneLine(ack.reason)}`);
  }

  return lines.join("\n");
}

/**
 * The receipt for `/recall embedding build`.
 *
 * The build route answers whether a build started and the engine's reason when it
 * declined; the status read that follows is the state a reader may act on, so the
 * receipt prints both and never calls the request a finished build.
 *
 * `keepAfterExit` is the reader's request, not the engine's answer: the build
 * acknowledgement has no field that repeats the opt-in, so the receipt states
 * what was asked and does not paint it as applied. A declined build states that
 * the option was not applied at all.
 */
export function embeddingBuildReceipt(
  ack: RecallAck,
  status: RecallStatusView,
  scope: string,
  keepAfterExit: boolean,
): string {
  const lines = [
    `recall embedding build for ${scope}: the engine ${ack.started === false ? "declined to start a build" : "accepted the build request"}`,
  ];

  if (keepAfterExit) {
    lines.push(
      ack.started === false
        ? "  the request carried keep_after_exit, and the engine declined the build, so that option was not applied"
        : "  the request carried keep_after_exit; the build acknowledgement has no field that repeats it, so this receipt does not claim the build outlives this window",
    );
  }

  if (ack.reason !== undefined && ack.reason !== null) {
    lines.push(`  engine reason: ${oneLine(ack.reason)}`);
  }

  lines.push(
    status.build === null
      ? "  the read that followed reports no build yet; /recall embedding status shows what the engine records next"
      : `  build ${status.build.phase}: ${status.build.processedChunks}/${status.build.totalChunks} chunks`,
  );

  return lines.join("\n");
}

/** The receipt for `/recall embedding build --cancel`: the request, not the outcome. */
export function embeddingCancelReceipt(path: string, scope: string): string {
  return [
    `${path} for ${scope}: the engine accepted the request to stop the build`,
    "  the acknowledgement is not the terminal state, and this shell's cancel route carries no outcome of its own; /recall embedding status shows what the engine records next",
  ].join("\n");
}

/* The reset word ------------------------------------------------------------ */

/** One parsed reset line: the target, the model it names, and the confirm form. */
export interface ParsedReset {
  readonly target: EmbeddingResetTargetView;
  readonly model: string | null;
  readonly confirm: boolean;
}

/** The sentence an unusable reset line is refused with. */
export const RESET_USAGE =
  "a reset names one target -- current, model or all -- with --model <id> for the model target, and --confirm to delete.";

/** The sentence a declined confirmation answers with; it deletes nothing. */
export const RESET_DECLINED =
  "the confirmation was declined, so nothing was deleted; the preview above deleted nothing either.";

/** One list of matched ids, in the engine's order. */
function resetIdsOf(ids: readonly string[]): string {
  return ids.length === 0 ? "none" : ids.join(", ");
}

/** The spaces one preview matched, each with the model it recorded. */
function resetMatchedOf(reading: EmbeddingResetReadingView): string {
  if (reading.matched.length === 0) return "none";

  return reading.matched
    .map((fact) => `${fact.spaceId}${fact.model === null ? "" : ` (${fact.model})`}`)
    .join(", ");
}

/**
 * Parse the reset word's line.
 *
 * The target is a positional word rather than a flag, because the terminal's
 * same word names it that way. A model id is accepted only for the model target:
 * the engine refuses the other combinations, and a typo is better answered here
 * than by a round trip that deleted nothing.
 *
 * @param words the words after the path, with `--json` already removed
 * @returns the parsed line, or its refusal
 */
export function parseResetWords(
  words: readonly string[],
):
  | { readonly ok: true; readonly reset: ParsedReset }
  | { readonly ok: false; readonly detail: string } {
  const targets: ReadonlySet<string> = new Set(["current", "model", "all"]);
  let target: EmbeddingResetTargetView | null = null;
  let model: string | null = null;
  let confirm = false;

  for (let cursor = 0; cursor < words.length; cursor += 1) {
    const word = words[cursor];

    if (word === undefined) break;

    if (word === "--confirm") {
      confirm = true;
      continue;
    }

    if (word === "--model") {
      const raw = words[cursor + 1];

      if (raw === undefined || raw === "") {
        return {
          ok: false,
          detail: `--model needs the model it addresses, e.g. --model bge-m3. ${RESET_USAGE}`,
        };
      }

      model = raw;
      cursor += 1;
      continue;
    }

    if (targets.has(word)) {
      target = word as EmbeddingResetTargetView;
      continue;
    }

    return { ok: false, detail: `unknown reset word "${word}". ${RESET_USAGE}` };
  }

  const chosen = target ?? "current";

  if (chosen === "model" && model === null) {
    return {
      ok: false,
      detail: `the model target needs the model it addresses, e.g. /recall embedding reset model --model <id>. ${RESET_USAGE}`,
    };
  }

  if (chosen !== "model" && model !== null) {
    return {
      ok: false,
      detail: `a model id is only meaningful for the model target, e.g. /recall embedding reset model --model <id>. ${RESET_USAGE}`,
    };
  }

  return { ok: true, reset: { target: chosen, model, confirm } };
}

/** The preview: what a confirmed call would delete, and that it deleted nothing. */
export function embeddingResetPreviewReceipt(
  path: string,
  reading: EmbeddingResetReadingView,
  scope: string,
): string {
  const lines = [
    `${path} for ${scope}: the engine matched ${String(reading.matched.length)} stored vector space${reading.matched.length === 1 ? "" : "s"}`,
    `  matched: ${resetMatchedOf(reading)}`,
    `  nothing was deleted: this is the preview, and the engine removed ${String(reading.removedSpaces)}`,
  ];

  if (reading.preview !== null) lines.push(`  engine preview: ${oneLine(reading.preview)}`);

  if (reading.requiresRebuild) {
    lines.push(
      "  this would remove the space the current settings address, so a later build has to rebuild it",
    );
  }

  lines.push("  run the word again with --confirm to delete exactly these spaces");

  return lines.join("\n");
}

/** The confirmed call's receipt: what was removed, what failed, what remains. */
export function embeddingResetConfirmedReceipt(
  path: string,
  reading: EmbeddingResetReadingView,
  scope: string,
): string {
  const lines = [
    `${path} for ${scope}: the engine removed ${String(reading.removedSpaces)} of ${String(reading.matched.length)} matched space${reading.matched.length === 1 ? "" : "s"}`,
  ];

  if (reading.nothingDeleted) {
    lines.push("  nothing was deleted: the target addressed nothing, or nothing could be removed");
  }

  if (reading.failedSpaces > 0) {
    lines.push(
      `  ${String(reading.failedSpaces)} space${reading.failedSpaces === 1 ? "" : "s"} could not be removed: ${resetIdsOf(reading.failedSpaceIds)}; run the word again to finish the cleanup`,
    );
  }

  lines.push(`  spaces still stored for this agent: ${String(reading.remainingSpaces)}`);

  if (reading.requiresRebuild) {
    lines.push(
      "  the space the current settings address was removed: /recall embedding build --full rebuilds it",
    );
  }

  return lines.join("\n");
}

/** The confirm form's answer when the preview matched nothing to delete. */
export function embeddingResetNothingReceipt(
  path: string,
  reading: EmbeddingResetReadingView,
  scope: string,
): string {
  return [
    `${path} for ${scope}: the engine matched no stored space for this target`,
    "  nothing was deleted, and no destructive call was sent",
    `  spaces still stored for this agent: ${String(reading.remainingSpaces)}`,
  ].join("\n");
}

/**
 * The engine's changed-target refusal, printed as the two id sets it stated.
 *
 * The confirmation is refused rather than silently retried: the reader accepted
 * one set and the engine now addresses another, so the next step is a fresh
 * preview.
 */
export function embeddingResetChangedReceipt(
  path: string,
  answer: {
    readonly expectedSpaces: readonly string[];
    readonly currentSpaces: readonly string[];
    readonly message: string;
  },
  scope: string,
): string {
  return [
    `${path} for ${scope}: the engine deleted nothing because the target changed since the preview`,
    `  the ids the preview named: ${resetIdsOf(answer.expectedSpaces)}`,
    `  the ids the target addresses now: ${resetIdsOf(answer.currentSpaces)}`,
    `  engine reason: ${oneLine(answer.message)}`,
    "  preview again, then confirm with the set the new preview returns",
  ].join("\n");
}

/**
 * The six-key table for `/recall embedding config`.
 *
 * The engine's config verb is the only source: a key it did not send prints as
 * unset rather than as the settings read's resolved value, because a resolved
 * default is not the engine stating that the key is stored.
 */
export function embeddingConfigTableReceipt(
  reading: EmbeddingConfigReadingView,
  scope: string,
): string {
  const width = Math.max(...EMBEDDING_CONFIG_KEYS.map((row) => row.word.length));

  return [
    `recall embedding config for ${scope}: the six build keys stored with the index`,
    ...EMBEDDING_CONFIG_KEYS.map(
      (row) => `  ${row.word.padEnd(width)}  ${configCell(reading, row)}`,
    ),
    `  read or write one with /recall embedding config <key> [<value>]. Keys: ${EMBEDDING_CONFIG_KEY_LIST}.`,
  ].join("\n");
}

/** The receipt for one config key read. */
export function embeddingConfigKeyReceipt(
  reading: EmbeddingConfigReadingView,
  word: string,
  scope: string,
): string {
  const row = configKeyRow(word);

  if (row === undefined) {
    return `unknown index config key: ${word}. Keys: ${EMBEDDING_CONFIG_KEY_LIST}.`;
  }

  return `recall embedding config ${word} for ${scope}: ${configCell(reading, row)}`;
}

/**
 * The receipt for one accepted config write.
 *
 * The write route re-reads the config and answers that read, so the value printed
 * is the engine's read-back. When the key is not in the read-back the effect is
 * stated as unconfirmed instead of being reported as applied.
 */
export function embeddingConfigWriteReceipt(
  write: EmbeddingConfigWriteReadingView,
  key: EmbeddingConfigWrite,
  scope: string,
): string {
  const row = configKeyRow(key.word);
  const readBack = row === undefined ? undefined : configValueOf(write, row.key);

  if (readBack === undefined) {
    return [
      `recall embedding config ${key.word} for ${scope}: the write was accepted, but the engine's read-back does not carry ${key.key}; the effect is unconfirmed`,
    ].join("\n");
  }

  const lines = [
    `recall embedding config ${key.word} for ${scope}: the engine read ${key.key} back as ${readBack}`,
  ];

  if (readBack !== key.value) {
    lines.push(
      `  the requested value was ${key.value}; the read-back is the state the engine keeps`,
    );
  }

  if (write.requiresRebuild) {
    lines.push(
      "  this changes the vector space: run /recall embedding build --full to rebuild it. The current space is untouched until then.",
    );
  }

  return lines.join("\n");
}

/** The receipt for one stored-space list. */
export function embeddingProfilesReceipt(
  profiles: readonly EmbeddingProfileView[],
  scope: string,
): string {
  const lines = [`stored vector spaces for ${scope}: the engine listed ${profiles.length}`];

  for (const profile of profiles) {
    const marks = [
      profile.active ? "active" : null,
      profile.pinned ? "pinned" : null,
      profile.legacy ? "legacy" : null,
    ].filter((mark): mark is string => mark !== null);

    lines.push(
      `  #${profile.index}  ${profile.spaceId} · ${profile.model} · ${amount(profile.dimensions)}d · ${profile.chunks} chunks · ${amount(profile.bytes)} bytes · built ${stamp(profile.builtAt)}${marks.length === 0 ? "" : ` · ${marks.join(", ")}`}`,
    );
  }

  if (profiles.length === 0) lines.push("  the engine listed no stored space for this agent");

  lines.push("  select one with /recall embedding model --select <n>; pin with --pin <n>");

  return lines.join("\n");
}

/** The receipt for `model --select`. */
export function embeddingSelectReceipt(
  reading: EmbeddingSelectReadingView,
  index: number,
  scope: string,
): string {
  const lines = [
    `recall embedding model --select ${index} for ${scope}: the engine accepted the selection and read back`,
    `  model ${reading.config.model} · weight ${reading.config.weight} · depth ${reading.config.candidateDepth} · backend ${reading.config.backend}`,
  ];

  if (reading.reason !== null) lines.push(`  engine reason: ${oneLine(reading.reason)}`);
  if (reading.requiresRebuild) {
    lines.push("  the read-back asks for a rebuild: /recall embedding build --full");
  }

  return lines.join("\n");
}

/** The receipt for a pin or unpin: the list the engine read back. */
export function embeddingPinReceipt(
  profiles: readonly EmbeddingProfileView[],
  index: number,
  pinned: boolean,
  scope: string,
): string {
  const row = profiles.find((profile) => profile.index === index);
  const lines = [
    `recall embedding model --${pinned ? "pin" : "unpin"} ${index} for ${scope}: the engine accepted the change`,
  ];

  if (row === undefined) {
    lines.push(
      `  the list the engine read back does not carry #${index}; the change is unconfirmed`,
    );
  } else {
    lines.push(
      `  #${row.index} ${row.spaceId} · ${row.model} is ${row.pinned ? "pinned" : "not pinned"} in the read-back`,
    );
  }

  return lines.join("\n");
}

/** The receipt for the device read. */
export function embeddingDeviceReceipt(device: EmbeddingDeviceView | null, scope: string): string {
  if (device === null) {
    return [
      `recall embedding device for ${scope}: the engine recorded no device block`,
      "  run /recall embedding build, or /recall embedding device --test for a read-only measurement",
    ].join("\n");
  }

  return [
    `recall embedding device for ${scope}: the device the last build recorded`,
    `  backend ${device.backend} · gpu ${device.gpu ? "yes" : "no"} · ${device.threads} threads · warmup ${device.warmupMs}ms · measured ${device.measuredAt}`,
    `  requested ${device.requested.length === 0 ? "none" : device.requested.join(", ")} · initialized ${device.initialized.length === 0 ? "none" : device.initialized.join(", ")}`,
    ...(device.degraded
      ? [
          `  degraded: ${device.degradedReason === null ? "the engine did not state a reason" : oneLine(device.degradedReason)}`,
        ]
      : []),
  ].join("\n");
}

/** The receipt for `device --test`. */
export function embeddingDeviceTestReceipt(
  reading: EmbeddingTestReadingView,
  scope: string,
): string {
  const calibration = reading.calibration;

  if (calibration === null) {
    return `recall embedding device --test for ${scope}: the engine measured no calibration pass, so nothing was recorded`;
  }

  return [
    `recall embedding device --test for ${scope}: the engine measured`,
    `  ${stamp(calibration.measuredAt)} · p50 ${calibration.latencyP50Ms === null ? "unreported" : `${calibration.latencyP50Ms}ms`} · p90 ${calibration.latencyP90Ms === null ? "unreported" : `${calibration.latencyP90Ms}ms`} · ${calibration.throughputPerSec === null ? "throughput unreported" : `${calibration.throughputPerSec}/s`}`,
    `  ${calibration.gpuRole ?? "gpu unreported"} gpu · ${calibration.threads === null ? "threads unreported" : `${calibration.threads} threads`} · ${calibration.quantization ?? "quantization unreported"}`,
  ].join("\n");
}

/**
 * The receipt for `/recall embedding connect`.
 *
 * The connect route merges the patch, then reads the config back; that read is
 * what prints here. A value the engine kept differently from the request is
 * called out, because the read-back is the state and the request is only an ask.
 */
export function embeddingConnectReceipt(
  reading: EmbeddingConnectReadingView,
  requested: { readonly weight?: number; readonly depth?: number },
  scope: string,
): string {
  const lines = [
    `recall embedding connect for ${scope}: the engine merged the patch and read back`,
    `  weight ${reading.config.weight} · depth ${reading.config.candidateDepth} · space ${reading.spaceId === null ? "no id resolved" : reading.spaceId}`,
  ];

  if (requested.weight !== undefined && requested.weight !== reading.config.weight) {
    lines.push(
      `  the requested weight was ${requested.weight}; the read-back is the state the engine keeps`,
    );
  }

  if (requested.depth !== undefined && requested.depth !== reading.config.candidateDepth) {
    lines.push(
      `  the requested depth was ${requested.depth}; the read-back is the state the engine keeps`,
    );
  }

  if (reading.requiresRebuild) {
    lines.push(
      "  this changes the vector space: run /recall embedding build --full. The current space is untouched until then.",
    );
  }

  return lines.join("\n");
}

/* Serialising --------------------------------------------------------------- */

/**
 * The machine-readable form of one route answer.
 *
 * `--json` exists so a script reads what the shell read: this is the value the
 * route answered, serialised, with nothing added here. The routes decode finite
 * numbers only, so a value cannot change meaning between the receipt and the
 * document.
 */
export function jsonAnswer(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

/* Parsing ------------------------------------------------------------------- */

/** One parsed word line: the flag, and the words that are values. */
export interface ParsedEmbeddingArgs {
  /** True when `--json` appeared anywhere in the line. */
  readonly json: boolean;
  /** The remaining words, with `--json` removed. */
  readonly words: readonly string[];
}

/** Read `--json` out of a word line wherever it appears. */
export function parseEmbeddingArgs(args: string): ParsedEmbeddingArgs {
  const words = args.trim() === "" ? [] : args.trim().split(/\s+/);

  return { json: words.includes("--json"), words: words.filter((word) => word !== "--json") };
}

/** The build words one line asks for. */
export interface ParsedBuild {
  readonly full: boolean;
  readonly cancel: boolean;
  readonly keepAfterExit: boolean;
}

/** Parse the build flags; an unknown word is a refusal, not an ignored token. */
export function parseBuildWords(
  words: readonly string[],
):
  | { readonly ok: true; readonly build: ParsedBuild }
  | { readonly ok: false; readonly detail: string } {
  const build = { full: false, cancel: false, keepAfterExit: false };

  for (const word of words) {
    if (word === "--full") build.full = true;
    else if (word === "--cancel") build.cancel = true;
    else if (word === "--keep-after-exit") build.keepAfterExit = true;
    else {
      return {
        ok: false,
        detail: `/recall embedding build takes --full, --cancel or --keep-after-exit; not "${word}".`,
      };
    }
  }

  if (build.cancel && (build.full || build.keepAfterExit)) {
    return {
      ok: false,
      detail:
        "/recall embedding build --cancel cannot be combined with --full or --keep-after-exit.",
    };
  }

  return { ok: true, build };
}

/** One parsed model word. */
export type ParsedModel =
  | { readonly action: "list" }
  | { readonly action: "select" | "pin" | "unpin"; readonly index: number };

/** Parse `model`'s words: a bare invocation lists, one action names one row. */
export function parseModelWords(
  words: readonly string[],
):
  | { readonly ok: true; readonly model: ParsedModel }
  | { readonly ok: false; readonly detail: string } {
  const [flag, raw = "", ...rest] = words;

  if (flag === undefined) return { ok: true, model: { action: "list" } };

  const names = { "--select": "select", "--pin": "pin", "--unpin": "unpin" } as const;
  const named = names[flag as keyof typeof names];

  if (named === undefined) {
    return {
      ok: false,
      detail:
        "/recall embedding model takes --select <n>, --pin <n> or --unpin <n>; a bare word lists the stored spaces.",
    };
  }

  const index = wholeNumber(raw);

  if (index === null || index < 1 || rest.length > 0) {
    return {
      ok: false,
      detail: `/recall embedding model ${flag} needs a row number from the list, e.g. ${flag} 1.`,
    };
  }

  return { ok: true, model: { action: named, index } };
}

/** The parsed form of one vector-owned tuning value. */
export type VectorKnobWrite =
  | {
      readonly ok: true;
      readonly patch: { readonly weight?: number; readonly candidateDepth?: number };
      readonly label: string;
    }
  | { readonly ok: false; readonly detail: string };

/**
 * Parse `/recall config weight|depth` into the connect patch.
 *
 * Validation happens here so an out-of-range value costs no round trip; the
 * engine's read-back is what a receipt prints.
 */
export function parseVectorKnob(
  key: "weight" | "depth",
  words: readonly string[],
): VectorKnobWrite {
  const raw = words.length === 1 ? words[0] : undefined;

  if (key === "weight") {
    const value = raw === undefined ? Number.NaN : Number(raw);

    if (!Number.isFinite(value) || value < 0 || value > 1) {
      return { ok: false, detail: "`/recall config weight` needs a number from 0 to 1, e.g. 0.5." };
    }

    return { ok: true, patch: { weight: value }, label: "vector weight" };
  }

  const value = wholeNumber(raw);

  if (value === null || value < 1) {
    return {
      ok: false,
      detail: "`/recall config depth` needs a whole number greater than zero, e.g. 50.",
    };
  }

  return { ok: true, patch: { candidateDepth: value }, label: "candidate depth" };
}

/** Whether a key is one the vector index owns rather than the lexical record. */
export function isVectorOwnedKey(value: string | undefined): value is "weight" | "depth" {
  return value === "weight" || value === "depth";
}
