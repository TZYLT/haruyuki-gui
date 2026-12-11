/**
 * 生产用的帧读取器：把一条入站帧解码到内核能路由的程度。
 *
 * ## 为什么这个文件必须存在
 *
 * `channel.ts` 的 `DEFAULT_READER.responseOf` **恒返回 `undefined`**——那是个安全
 * 默认，代价是**任何期待答复的 `send` 都会走到 `TIMEOUT`**。内核能发、能看事件，
 * 但收不到任何结果。
 *
 * 接线时发现了这一点：真实栈里**没有任何生产版 `EngineFrameReader`**，
 * 只有测试替身。没有它，整个引擎客户端无法「真的收发」。这个文件补上那一块。
 *
 * ## 为什么 wire 字段名在这里，而 `client/` 别处没有
 *
 * `client/` 里禁止出现 wire **词汇**（命令名、事件名），因为它意味着有人绕过
 * 能力名映射表自拼报文。但**读回复帧必然要知道相关字段叫什么**——那是协议事实，
 * 不是绕过。
 *
 * **本文件没有豁免。** `capability-names.test.ts` 的全目录扫描照常扫它，
 * 而它之所以通得过，是因为**它读的字段名不在 wire 词汇表里**：`request_id`、
 * `success`、`accepted` 是信封/判定字段，不是能力名或事件类型名。
 *
 * **这个区别很重要，所以写清楚**：如果将来有人在这个文件里写下一个 wire **类型名**
 * （比如某个 `*_response` 或某个事件类型），门禁**会红**——它没有被放行。**不要**
 * 把它当成豁免点，也不要为了让它通过而往豁免名单里加它：那会把「读协议字段」
 * 和「自拼报文」混为一谈，而这个约定的理由正是区分这两件事。
 *
 * 本文件的范围是**窄的**：只读两个字段（相关 id、判定标志），不解码任何载荷，
 * 不认识任何具体命令名。「哪个命令的答复长什么样」不是它的事——载荷原样交给
 * 调用方。
 *
 * Scope note (added with the command result text): the reader also exposes the
 * engine's own words for one reply - the command dispatcher's `output` - because
 * a rejected slash command carries its reason only there. It gains no wire id
 * for that: the reply's name comes from the capability table (`replyWireOf`), so
 * the containment rule above still holds, and every other reply keeps its
 * payload untouched. `output` is read for display (`detail` / `engineText`), not
 * decoded as a payload.
 *
 * Scope note (added with the refusal code): a refusal also carries the engine's
 * own code (`error.code`, or a flat `code`) onto `EngineClientError.engineCode`,
 * and the sentence from a service refusal's error object (`error.message`) onto
 * `engineText`, because a service-layer refusal names its reason there while the
 * client's own code is `REJECTED` for every refusal alike. The reader still does
 * not know the code set and still resolves no command name: it copies two fields,
 * and the layer that maps codes owns the vocabulary (`chatgpt-usage.ts`).
 *
 * ## 字段名的依据（不是猜的）
 *
 * 两个字段来自 `fixtures/engine/recordings/*.jsonl` 的**全部**回复帧实测：7 种
 * 键集，每一种都含这两个字段。语料本身没有字段级 schema（`snapshot.json` 的
 * 136 条 message 全是 `fieldLevel:false`），所以用过实测枚举而非文档声明作依据。
 */

import type { DecodedResponse, EngineFrameReader } from "./channel";
import { replyWireOf } from "./capability-names";
import { refusedByEngineError } from "./channel-errors";

/** The correlation field on a reply frame; present on every recorded reply. */
const CORRELATION_FIELD = "request_id";

/**
 * The booleans that say whether the engine accepted the command.
 *
 * Two spellings, both measured in the corpus rather than guessed:
 *
 * - `success` on all seven `<command>_response` shapes;
 * - `accepted` on that acknowledgement, the one acknowledgement whose type does
 *   not follow the reply naming rule.
 *
 * **A correlation id alone is not enough to call a frame a reply.** The engine
 * also *sends* requests that carry a `request_id` - the recorded engine-initiated frame was
 * one recorded - and treating one of those as an answer would settle an
 * unrelated in-flight command with the wrong result. The verdict flag is what
 * separates "your command's answer" from "my request to you".
 *
 * The order matters only for frames that carry both, which none does today; the
 * first present flag wins so a future frame with both is read consistently.
 */
const VERDICT_FIELDS = ["success", "accepted"] as const;

/** Narrow an unknown to a plain record, without trusting its prototype. */
function asRecord(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return undefined;
  }

  return raw as Record<string, unknown>;
}

/**
 * Read a string field without coercing anything.
 *
 * Coercion is the temptation here and it is wrong: a numeric `request_id` would
 * become `"7"` and then match a caller id of `"7"` that was never sent. Only a
 * string can correlate.
 */
function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * The engine's reply type suffix, as recorded.
 *
 * Not used to decide whether a frame is a reply - the correlation field is the
 * only reliable signal, since one command's acknowledgement does not follow this
 * suffix (`capability-names.ts` names that exception). Kept out of this file
 * entirely: the reader accepts any frame carrying a correlation id.
 */

/**
 * Build the reader the channel needs to settle commands.
 *
 * `typeOf` is the same rule `channel.ts` uses by default: a non-empty string in
 * `type`. It is repeated rather than imported because the default is private to
 * that module, and because a reader that disagrees with it about what an event
 * is would be worse than a duplicated two-line function.
 *
 * @returns a total reader: every input answers, none throws
 */
export function createFrameReader(): EngineFrameReader {
  return {
    typeOf(raw: unknown): string | undefined {
      const record = asRecord(raw);
      if (record === undefined) {
        return undefined;
      }

      return stringField(record, "type");
    },

    responseOf(raw: unknown): DecodedResponse | undefined {
      const record = asRecord(raw);
      if (record === undefined) {
        return undefined;
      }

      const requestId = stringField(record, CORRELATION_FIELD);
      if (requestId === undefined) {
        // No correlation id: this is an event, not an answer. A command whose
        // wire has no id can never be correlated, and that is by design - the
        // channel never puts those in its in-flight table.
        return undefined;
      }

      const verdict = verdictOf(record);
      if (verdict === undefined) {
        // Correlated but no verdict: the engine is *asking*, not answering -
        // the engine-initiated frame is the recorded shape. Returning a decode here would
        // let it settle whichever command happens to share the id - exactly the
        // "a foreign id must not be mis-matched" case arriving through the back
        // door.
        return undefined;
      }

      if (verdict) {
        // The payload is whatever else the frame carried. The reader does not
        // know the shape and must not invent one: which fields are meaningful is
        // the command's business, not the transport's.
        return { requestId, ok: true, data: payloadOf(record) };
      }

      const type = stringField(record, "type");
      const base = refusedByEngineError(requestId, detailOf(record, type), refusalCodeOf(record));
      const engineText = engineTextOf(record, type);

      // `detail` keeps its one spelling - "the engine refused request X: ..." -
      // for every capability. The engine's own words travel beside it on
      // `engineText`, which already exists for exactly this purpose, so a page
      // can show the dispatcher's sentence without parsing `detail`.
      return {
        requestId,
        ok: false,
        error: engineText === undefined ? base : { ...base, engineText },
      };
    },
  };
}

/**
 * The engine's yes/no about a command, or `undefined` when the frame carries no
 * verdict at all.
 *
 * Only a real boolean counts. `"true"` and `1` are not verdicts: the first is a
 * string the engine never sends, and accepting it would turn a malformed frame
 * into a confident answer.
 *
 * @param record the decoded frame
 * @returns the verdict, or `undefined` when the frame is not an answer
 */
function verdictOf(record: Record<string, unknown>): boolean | undefined {
  for (const key of VERDICT_FIELDS) {
    const value = record[key];
    if (typeof value === "boolean") {
      return value;
    }
  }

  return undefined;
}

/**
 * The part of a successful reply that belongs to the caller.
 *
 * Everything except the fields this module reads. Dropping them is not tidiness:
 * the correlation id and the type are transport facts the caller already has, and
 * handing them back invites a caller to branch on them again.
 *
 * @param record the decoded frame
 * @returns the payload fields, or `undefined` when the reply carried none
 */
function payloadOf(record: Record<string, unknown>): unknown {
  const payload: Record<string, unknown> = {};
  let count = 0;

  for (const [key, value] of Object.entries(record)) {
    if (key === CORRELATION_FIELD || key === "type" || VERDICT_FIELDS.includes(key as never)) {
      continue;
    }
    payload[key] = value;
    count += 1;
  }

  return count === 0 ? undefined : payload;
}

/**
 * The one reply whose own result text is a field of its own.
 *
 * The command dispatcher answers with `{success, output}`, so a refused command
 * carries the engine's reason in `output` and nowhere else. Every other reply
 * has no such field: reading `output` from them would turn an unrelated result
 * value into an error message the engine never meant as one, which is why this
 * is a type check rather than another entry in a list.
 *
 * The name comes from the capability table instead of being written here: this
 * directory holds no wire id literals, and that table is the one place that
 * resolves the slash-command capability to the frame the engine answers it with.
 * A literal here would trip the vocabulary gate, and adding an exemption would
 * blur the line between reading protocol fields and assembling wire frames.
 */
const COMMAND_RESULT_TYPE = replyWireOf("slash.exec");

/**
 * The command dispatcher's own result text, when this frame carries it.
 *
 * Only the command result type counts, and only a non-empty string: an absent or
 * empty `output` means "the engine did not say", not "the engine said nothing
 * useful", and a non-string is not a message.
 *
 * @param record the decoded frame
 * @param type the frame's own type, when it has one
 * @returns the text, or `undefined`
 */
function commandOutputOf(
  record: Record<string, unknown>,
  type: string | undefined,
): string | undefined {
  if (COMMAND_RESULT_TYPE === undefined || type !== COMMAND_RESULT_TYPE) {
    return undefined;
  }

  const value = record["output"];

  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * The engine's own words about the refusal, when the frame carried them.
 *
 * Two sources, in precedence order: the sentence inside the error object a
 * service refusal answers with (`{ error: { code, message } }`), and the command
 * dispatcher's own result text, which is the one field a refused slash command
 * carries its reason in. Both are display strings - `detail` already quotes the
 * same sentence for a human - so `engineText` is what a product surface draws
 * when it wants the engine's words without the client's own prefix.
 *
 * A top-level string (`error: "agent not found"`) is not read here: it is already
 * quoted in `detail`, and promoting every top-level refusal field to an engine
 * sentence would turn an ordinary result value into a message the engine never
 * meant as a message.
 *
 * @param record the decoded frame
 * @param type the frame's own type, when it has one
 * @returns the engine's sentence, or `undefined` when it wrote none
 */
function engineTextOf(
  record: Record<string, unknown>,
  type: string | undefined,
): string | undefined {
  const error = asRecord(record["error"]);
  const message = error === undefined ? undefined : stringField(error, "message");

  return message ?? commandOutputOf(record, type);
}

/**
 * The engine's own refusal code, when the reply states one.
 *
 * Two spellings are read, both field names rather than vocabulary: `error.code`
 * inside the object that already carries the engine's sentence (the service
 * layer answers a refused read with `{ error: { code, message } }`), and a
 * top-level `code` for a reply that states it flat. Nothing else is read - a
 * reply without either simply has no specific reason and the client error's
 * `engineCode` stays absent.
 *
 * The value is carried verbatim and untrusted. This module does not know which
 * codes exist and must not learn: a consumer that maps them owns the set and
 * treats an unknown word exactly like an absent one (see
 * {@link EngineClientError.engineCode}). Folding it into `detail` instead would
 * make the reason prose a caller has to match, which is the defect this reading
 * exists to prevent.
 *
 * @param record the decoded frame
 * @returns the engine's code, or `undefined` when it did not state one
 */
function refusalCodeOf(record: Record<string, unknown>): string | undefined {
  const error = asRecord(record["error"]);
  const nested = error === undefined ? undefined : stringField(error, "code");

  return nested ?? stringField(record, "code");
}

/**
 * The engine's own words about a rejection, when it offered any.
 *
 * Several spellings are recorded, so this looks in the places a message has been
 * seen rather than pinning one. Order is the precedence: a frame that carries
 * more than one of these is read from the most specific (`error`) to the
 * command-dispatcher's result text (`output`), and an earlier spelling always
 * wins.
 *
 * `output` is last and is not a general spelling: only the command result type
 * carries it. A rejection of any other command has no `output` field, and one
 * that happens to carry a result value must not have it read as the reason.
 *
 * It stays a *display* string: the branch key is the verdict field, and
 * `engineText` is quoted for humans.
 *
 * @param record the decoded frame
 * @param type the frame's own type, when it has one
 * @returns the message, or `undefined` when the frame said nothing
 */
function detailOf(record: Record<string, unknown>, type: string | undefined): string | undefined {
  for (const key of ["error", "detail", "message", "reason"]) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0) {
      return value;
    }
    const nested = asRecord(value);
    if (nested !== undefined) {
      const inner = stringField(nested, "message") ?? stringField(nested, "detail");
      if (inner !== undefined) {
        return inner;
      }
    }
  }

  return commandOutputOf(record, type);
}
