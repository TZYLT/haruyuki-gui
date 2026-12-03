/**
 * Attachments: what a message may carry, and what the main process is handed.
 *
 * The rule this module exists to hold is one sentence: **the preview is the body
 * that is sent**. An image's data URL draws the thumbnail and the same image
 * bytes, base64-encoded, are the value the IPC boundary validates; a text file's
 * decoded characters are exactly what the scrollable preview shows and exactly
 * the `text` the boundary receives. The boundary line that introduces a text file
 * is added by the main process (`Attachment: <name>` and a blank line), so this
 * module adds none -- one owner, no double prefix. Any step that re-encodes,
 * trims or normalises between "shown" and "handed over" would make the sentence
 * false, and the reader would have approved one thing while sending another.
 *
 * Why the outgoing shape is the IPC shape and not the engine's content parts
 *   The main process is where an attachment becomes `message.send` content: it
 *   validates the base64 alphabet, decodes it to check the round trip, refuses
 *   names with separators, and adds the text boundary. Producing the engine's
 *   parts here would be a second place that spells the engine's content model,
 *   and the two would drift on the first schema change. So {@link AttachmentPayload}
 *   mirrors what crosses the IPC boundary, and the conversion belongs to the side
 *   that actually writes the message.
 *
 * Why the limits are stated here and enforced twice
 *   The front end refuses what it already knows is too large -- before a reader
 *   spends a minute on a 40 MiB screenshot -- and the main process refuses the
 *   same shapes again, because the renderer's check is an optimisation and the
 *   main process is the boundary. Both sides measure the same three things: the
 *   byte caps, the count caps, and the long edge read from the image header. The
 *   two copies must agree; the constants below are the front end's half of that
 *   agreement, and each side's test pins the same numbers and each boundary at
 *   exactly the limit and one byte (or one pixel) over.
 *
 * Why a rejection is structured and named, not a sentence
 *   This package translates its own strings; a module that returned English
 *   would be a second place the wording lives. Every refusal carries a code, the
 *   file it is about, and the limit it crossed, and the panel renders the sentence
 *   from its own catalogue. A send failure carries the sender's own words in
 *   `detail`, because the engine's explanation is not one of our codes.
 *
 * Why a text file must be confirmed and an image need not
 *   An image has no hidden part: the thumbnail is the whole content. A text file
 *   can be a log with a token in it or a `.env` chosen by mistake, and the part
 *   that matters may be at line 900 of a preview nobody scrolled. So a text
 *   attachment starts unconfirmed, `contentParts` refuses to prepare a send while
 *   one is unconfirmed, and the confirmation is the reader's statement that they
 *   read it.
 *
 * Why a send that is not confirmed keeps the list
 *   "Accepted" is not the same fact as "arrived". A receipt that never came back
 *   (a dropped channel), a refusal, and a failure all leave the reader's files in
 *   the list with a visible reason, so retrying is one click and a claim of
 *   success is never made on no evidence. Only `confirmed` empties the list.
 *
 * What this module cannot know: whether the model can see an image
 *   The engine's `agent.llm_config` carries a model name, an endpoint and a
 *   context window; it does not carry a vision flag. Vision is declared in the
 *   provider's discovery metadata (a local runtime's model listing, for one) and
 *   that metadata never reaches this renderer. So an accepted `message.send` is
 *   not evidence that an image was understood: for a non-vision model the engine
 *   silently replaces the image with the text `(image omitted: model does not
 *   support images)`, and no frame on this side reports that substitution. The
 *   attachment layer therefore carries the caller's best knowledge as
 *   {@link VisionSupport} and never upgrades "unknown" to "seen". A surface that
 *   told the reader their screenshot had been read would be inventing a fact
 *   nobody in this process is entitled to.
 *
 * Why images are measured as well as counted
 *   The engine re-encodes an image that exceeds its own byte or pixel limits and
 *   files the transcoded JPEG in history; the bytes the reader chose are gone and
 *   this side is told nothing. The byte rule alone is not enough: the engine
 *   compares the long edge, so a 2500x100 screenshot stays far under every byte
 *   cap and still comes back from history as 2000x80. The pixel edges are read
 *   from the file header here and an image whose width or height exceeds
 *   {@link MAX_IMAGE_EDGE} is refused while it is still the reader's own file.
 *   That is what keeps "the preview is the body that is sent" true: a preview of
 *   the original can only promise what was measured.
 *
 * Why there is no path anywhere
 *   A reader chooses files; they do not choose to tell an agent where their
 *   home directory is. The records carry a name, a media type, a size and the
 *   content, and nothing else -- `File` itself never leaves this module.
 */

import type {
  AttachmentKey,
  AttachmentNotice,
  AttachmentNoticeCode,
  AttachmentState,
  ConversationAttachment,
  ConversationAttachmentStore,
  ImageAttachment,
  ImageMediaType,
  TextAttachment,
} from "../drafts/conversation-attachments.js";
import {
  NO_ATTACHMENTS,
  attachmentKeyId,
  createConversationAttachmentStore,
} from "../drafts/conversation-attachments.js";
import {
  readImageDimensions,
  type ImageDimensions,
} from "./conversation-attachment-image-header.js";

/** How many images one message may carry. */
export const MAX_IMAGE_COUNT = 4;

/** How large one image may be, in bytes. */
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

/** How large all images of one message may be together, in bytes. */
export const MAX_IMAGE_TOTAL_BYTES = 8 * 1024 * 1024;

/** How many text files one message may carry. */
export const MAX_TEXT_COUNT = 4;

/** How large all text of one message may be, in decoded bytes. */
export const MAX_TEXT_TOTAL_BYTES = 128 * 1024;

/**
 * The largest long edge an image may have.
 *
 * The engine's own ceiling, compared against the longer side: a 2500x100 PNG is
 * 1221 bytes and passes every byte rule, and the engine still re-encodes it to
 * 2000x80 and files that version in history -- with no error and no signal to
 * this side. A 2000x100 image passes unchanged. So the rule here is the same one
 * the engine applies: refuse when either edge is longer than this value.
 */
export const MAX_IMAGE_EDGE = 2000;

/**
 * How much is known about whether the model behind a conversation reads images.
 *
 * `unknown` is the default and the honest resting state: the engine's agent
 * configuration carries no vision flag, and the provider metadata that does is
 * not visible from here. A surface must draw `unknown` as "attached", never as
 * "sent" or "read".
 */
export type VisionSupport = "unknown" | "supported" | "unsupported";

/** The image media types a message may carry. */
export const IMAGE_MEDIA_TYPES: readonly ImageMediaType[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
];

/**
 * The file extensions the control offers as text.
 *
 * An operating system does not agree with itself about a document's media type:
 * a `.md` arrives as `text/markdown` on one machine and as an empty type on
 * another, and `application/json` is not `text/*` at all. The extension is the
 * only thing a picker and the validator can both see, so it is stated once here
 * and both halves read this list.
 */
export const TEXT_ATTACHMENT_EXTENSIONS = [
  "txt",
  "md",
  "markdown",
  "log",
  "json",
  "yaml",
  "yml",
] as const;

/** The structured types a picker reports for JSON and YAML, which are not `text/*`. */
export const TEXT_ATTACHMENT_MIME_TYPES = [
  "application/json",
  "application/yaml",
  "application/x-yaml",
] as const;

/**
 * The `accept` the file control offers.
 *
 * Built from the same lists {@link prepareFile} decides with, so the control
 * cannot offer a format the validator refuses, or hide one it accepts.
 */
export const ATTACHMENT_ACCEPT = [
  ...IMAGE_MEDIA_TYPES,
  "text/*",
  ...TEXT_ATTACHMENT_MIME_TYPES,
  ...TEXT_ATTACHMENT_EXTENSIONS.map((extension) => `.${extension}`),
].join(",");

/**
 * One image as the IPC boundary receives it.
 *
 * `dataBase64` is the bare base64 alphabet, without the `data:` prefix: the
 * main process validates it with `^[A-Za-z0-9+/]+={0,2}$`, decodes it to check
 * the round trip, and builds the engine's own image content from the decoded
 * bytes. The data URL lives on the record and is drawn by the tray; it is not a
 * wire shape.
 */
export interface ImageAttachmentPayload {
  readonly kind: "image";
  readonly name: string;
  readonly mimeType: ImageMediaType;
  readonly dataBase64: string;
}

/**
 * One text file as the IPC boundary receives it.
 *
 * `text` is the decoded body exactly as the preview draws it. The main process
 * introduces it with its own `Attachment: <name>\n\n` boundary line, so this
 * module must not add one: two prefixes would mean the model reads a heading
 * the reader never saw twice over.
 */
export interface TextAttachmentPayload {
  readonly kind: "text";
  readonly name: string;
  readonly mimeType: "text/plain";
  readonly text: string;
}

/** One attachment as a send hands it to the main process. */
export type AttachmentPayload = ImageAttachmentPayload | TextAttachmentPayload;

/**
 * The bare base64 of an image, without its data URL prefix.
 *
 * The record stores one string -- the data URL the thumbnail draws -- and this
 * module is the only producer of it, so the bytes after the first comma are the
 * image's base64 by construction. Keeping one string means a large preview and a
 * large payload cannot disagree, and no second copy of a four mebibyte image is
 * held in memory.
 *
 * @param attachment the image, as previewed
 * @returns the bare base64 the IPC boundary validates
 */
export function imageDataBase64(attachment: ImageAttachment): string {
  return attachment.dataUrl.slice(attachment.dataUrl.indexOf(",") + 1);
}

/**
 * Turn one image attachment into its IPC payload.
 *
 * @param attachment the image, as previewed
 * @returns the payload, with bare base64 rather than a data URL
 */
export function imagePayload(attachment: ImageAttachment): ImageAttachmentPayload {
  return {
    kind: "image",
    name: attachment.name,
    mimeType: attachment.mediaType,
    dataBase64: imageDataBase64(attachment),
  };
}

/**
 * Turn one text attachment into its IPC payload.
 *
 * @param attachment the text file, as previewed
 * @returns the payload, whose `text` is the previewed body unchanged
 */
export function textPayload(attachment: TextAttachment): TextAttachmentPayload {
  return {
    kind: "text",
    name: attachment.name,
    mimeType: "text/plain",
    text: attachment.text,
  };
}

/** What one call to {@link ConversationAttachments.addFiles} did. */
export interface AddFilesOutcome {
  /** The records now in the list, in the order they were chosen. */
  readonly accepted: readonly ConversationAttachment[];
  /** The files that were refused, each with its reason. */
  readonly rejected: readonly AttachmentNotice[];
}

/** What a send attempt may hand over, or why it may not. */
export type AttachmentPreparation =
  | { readonly ok: true; readonly parts: readonly AttachmentPayload[] }
  | { readonly ok: false; readonly notice: AttachmentNotice };

/**
 * How a send attempt ended, as the page reports it back.
 *
 * Four arms, because "we do not know" is a different fact from "it failed": a
 * dropped channel leaves the reader's message in an unknown state, and treating
 * that as success would tell them a message arrived when nobody said it did.
 * Only `confirmed` clears the list.
 */
export type AttachmentSendOutcome =
  | { readonly kind: "confirmed" }
  | { readonly kind: "rejected"; readonly reason: string }
  | { readonly kind: "failed"; readonly reason: string }
  | { readonly kind: "unknown"; readonly reason: string };

/**
 * What a conversation's list held when a send started.
 *
 * A receipt comes back after the boundary has had the message for a while, and a
 * reader may have dropped more files while they waited. Recording what left lets
 * the success arm remove exactly that -- and the reasons that were on screen at
 * that moment -- so the retry that succeeds does not also throw away a file the
 * reader chose a second ago.
 */
export interface SentSnapshot {
  /** The ids that were prepared for this send. */
  readonly attachmentIds: readonly string[];
  /** The reasons that were on screen when the send started. */
  readonly notices: readonly AttachmentNotice[];
}

/**
 * The attachment service a page drives.
 *
 * All methods take the conversation key: one instance serves every conversation
 * a window shows, so the page never has to build a service per panel.
 */
export interface ConversationAttachments {
  /** The underlying table, for a shell that wants to share it between pages. */
  readonly store: ConversationAttachmentStore;

  /** Read one conversation's list. */
  readonly snapshot: (key: AttachmentKey) => AttachmentState;

  /** Watch one conversation's list; the unsubscribe is idempotent. */
  readonly subscribe: (key: AttachmentKey, listener: () => void) => () => void;

  /** Keep a conversation's list alive while a panel shows it. Idempotent. */
  readonly retain: (key: AttachmentKey) => void;

  /** Let a conversation's list go; the last release clears it. */
  readonly release: (key: AttachmentKey) => void;

  /**
   * Read, validate and accept the files a reader chose.
   *
   * Each file is decided on its own: one oversized image does not discard the
   * three that fit, and every refusal is reported. Calls for one conversation are
   * serialised, so two drops cannot both spend the same room.
   *
   * A batch that was still reading when the last view released the conversation
   * writes nothing and reports nothing accepted: the release cleared the list, and
   * a batch that outlived its panel would otherwise leave an ownerless list
   * behind. A batch started after the release -- a genuinely new view -- lands
   * normally.
   */
  readonly addFiles: (key: AttachmentKey, files: readonly File[]) => Promise<AddFilesOutcome>;

  /** Remove one attachment by id. */
  readonly remove: (key: AttachmentKey, id: string) => void;

  /**
   * Record the reader's confirmation of one text attachment.
   *
   * @param confirmed false to take the confirmation back
   */
  readonly confirm: (key: AttachmentKey, id: string, confirmed?: boolean) => void;

  /** Empty the list and its notices, keeping the conversation retained. */
  readonly clear: (key: AttachmentKey) => void;

  /** Forget the current reasons without touching the attachments. */
  readonly dismissNotices: (key: AttachmentKey) => void;

  /**
   * The IPC payload a send would carry, or the reason it may not start.
   *
   * The arm is `{kind, name, mimeType, dataBase64 | text}`: the shape the main
   * process validates and turns into the engine's own content parts. The main
   * process also adds the text boundary line, so `text` here is the previewed
   * body alone.
   *
   * An empty list prepares an empty message: attachments are optional, so
   * "nothing attached" is not a refusal.
   */
  readonly contentParts: (key: AttachmentKey) => AttachmentPreparation;

  /**
   * Apply the send's receipt.
   *
   * `confirmed` clears what the send carried; every other arm keeps the list and
   * leaves a visible reason. When the send recorded what it started with
   * ({@link SentSnapshot}), a confirmed receipt removes only those attachments and
   * only the reasons that were on screen then -- anything the reader added while
   * the receipt was in flight is still theirs. Without a snapshot, `confirmed`
   * clears the whole list, which is the same fact for a send that carried all of
   * it. A receipt that arrives for a conversation with nothing attached records
   * nothing -- the composer already shows its own failure, and a second copy with
   * no attachment beside it would be noise.
   */
  readonly settleSend: (
    key: AttachmentKey,
    outcome: AttachmentSendOutcome,
    sent?: SentSnapshot,
  ) => void;
}

/** The counters a batch of files is validated against. */
interface AttachmentBudget {
  imageCount: number;
  imageBytes: number;
  textCount: number;
  textBytes: number;
}

/** Whether a media type is one of the images a message may carry. */
function isImageMediaType(type: string): type is ImageMediaType {
  return (IMAGE_MEDIA_TYPES as readonly string[]).includes(type);
}

/** The lower-case extension of a name, or `null` when it has none to read. */
function extensionOf(name: string): string | null {
  const dot = name.lastIndexOf(".");

  if (dot <= 0 || dot === name.length - 1) return null;

  return name.slice(dot + 1).toLowerCase();
}

/**
 * Whether a file is a text candidate for {@link prepareFile}.
 *
 * The media type decides first, because it is what the platform said; the
 * extension is the fallback for the two cases a platform gets wrong -- an empty
 * type for a document it does not know, and a structured type such as
 * `application/json` that is text a reader can preview. The content rules
 * (strict UTF-8, no binary control bytes) still decide whether it is accepted, so
 * this answers "may be read as text", never "is safe".
 */
function isTextCandidate(name: string, type: string): boolean {
  if (type === "" || type.startsWith("text/")) return true;
  if ((TEXT_ATTACHMENT_MIME_TYPES as readonly string[]).includes(type)) return true;

  const extension = extensionOf(name);

  return (
    extension !== null && (TEXT_ATTACHMENT_EXTENSIONS as readonly string[]).includes(extension)
  );
}

/**
 * Strip what a file name must never carry into a message.
 *
 * The name is shown in the preview and crosses the IPC boundary, where the main
 * process refuses a separator, a line break or a NUL -- those are the three ways
 * a "name" becomes a claim about a path or about where a boundary line ends. A
 * name chosen through the OS file picker cannot hold them; a dropped or
 * constructed file can, and a file this side accepted must not be one the
 * boundary is known to refuse.
 *
 * @param name the raw name
 * @returns a single-line, separator-free name, or a neutral one when nothing
 *   usable is left
 */
export function sanitizeAttachmentName(name: string): string {
  const cleaned = name.replace(/[\\/\u0000-\u001f\u007f]/g, " ").trim();

  return cleaned === "" ? "attachment" : cleaned.slice(0, 255);
}

/**
 * Read a file's bytes through `FileReader`.
 *
 * @param file the chosen file
 * @returns the bytes
 */
function readBytes(file: File): Promise<Uint8Array> {
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();

    reader.onerror = () => reject(new Error("the file could not be read"));

    reader.onload = () => {
      const result = reader.result;

      if (result instanceof ArrayBuffer) {
        resolve(new Uint8Array(result));
        return;
      }

      reject(new Error("the file was read as an unexpected shape"));
    };

    reader.readAsArrayBuffer(file);
  });
}

/** Encode bytes as base64, in chunks so a large image does not overflow a call. */
function toBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = "";

  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + CHUNK));
  }

  return btoa(binary);
}

/**
 * The header readers, which live in their own module.
 * Re-exported because this module's callers name the reader here.
 */
export { readImageDimensions };
export type { ImageDimensions };

/**
 * Decode bytes as UTF-8, strictly.
 *
 * `fatal` is what makes this a validation rather than a repair: the default
 * decoder replaces an invalid sequence with U+FFFD, which would let a binary file
 * through as "text with a few odd characters".
 *
 * @param bytes the file's bytes
 * @returns the text, or `null` when the bytes are not valid UTF-8
 */
function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Whether decoded text still looks like a binary file.
 *
 * Valid UTF-8 is not enough: a small archive or an executable can happen to be
 * well-formed. Control characters other than tab, newline and carriage return do
 * not occur in text anybody meant to attach, and NUL is the classic marker.
 *
 * @param text the decoded text
 * @returns whether the text should be refused as binary
 */
function looksBinary(text: string): boolean {
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;

    if (code === 0) return true;
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return true;
    if (code === 0x7f) return true;
  }

  return false;
}

/** The UTF-8 byte length of decoded text, which is the size the caps count. */
function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Build one refusal. */
function reject(
  code: AttachmentNoticeCode,
  fileName: string | null,
  limit: number | null,
): AttachmentNotice {
  return { code, fileName, limit, detail: null };
}

/** Count what a list already spends, so the next batch is checked against it. */
function budgetOf(state: AttachmentState): AttachmentBudget {
  const budget: AttachmentBudget = { imageCount: 0, imageBytes: 0, textCount: 0, textBytes: 0 };

  for (const attachment of state.attachments) {
    if (attachment.kind === "image") {
      budget.imageCount += 1;
      budget.imageBytes += attachment.byteSize;
      continue;
    }

    budget.textCount += 1;
    budget.textBytes += attachment.byteSize;
  }

  return budget;
}

/** Record an accepted attachment in the budget. */
function admit(budget: AttachmentBudget, attachment: ConversationAttachment): void {
  if (attachment.kind === "image") {
    budget.imageCount += 1;
    budget.imageBytes += attachment.byteSize;
    return;
  }

  budget.textCount += 1;
  budget.textBytes += attachment.byteSize;
}

/** One file, decided. */
type PreparedFile =
  | { readonly ok: true; readonly attachment: ConversationAttachment }
  | { readonly ok: false; readonly notice: AttachmentNotice };

/**
 * Decide one file against the limits and the room left.
 *
 * @param file the chosen file
 * @param budget what the list already spends; updated by the caller on success
 * @param id the id the record will carry if it is accepted
 * @returns the record, or the reason there is none
 */
async function prepareFile(
  file: File,
  budget: AttachmentBudget,
  id: string,
): Promise<PreparedFile> {
  const name = sanitizeAttachmentName(file.name);

  if (file.size === 0) return { ok: false, notice: reject("file-empty", name, null) };

  if (isImageMediaType(file.type)) {
    if (file.size > MAX_IMAGE_BYTES) {
      return { ok: false, notice: reject("image-too-large", name, MAX_IMAGE_BYTES) };
    }

    if (budget.imageCount >= MAX_IMAGE_COUNT) {
      return { ok: false, notice: reject("image-count-exceeded", name, MAX_IMAGE_COUNT) };
    }

    if (budget.imageBytes + file.size > MAX_IMAGE_TOTAL_BYTES) {
      return { ok: false, notice: reject("image-total-exceeded", name, MAX_IMAGE_TOTAL_BYTES) };
    }

    let bytes: Uint8Array;

    try {
      bytes = await readBytes(file);
    } catch {
      return { ok: false, notice: reject("file-unreadable", name, null) };
    }

    const dimensions = readImageDimensions(bytes, file.type);

    // A header this module cannot read is not a size it can vouch for; the
    // engine's own resizing would then silently change what the preview showed.
    if (dimensions === null) {
      return { ok: false, notice: reject("image-dimensions-unreadable", name, null) };
    }

    if (dimensions.width > MAX_IMAGE_EDGE || dimensions.height > MAX_IMAGE_EDGE) {
      return { ok: false, notice: reject("image-dimensions-exceeded", name, MAX_IMAGE_EDGE) };
    }

    return {
      ok: true,
      attachment: {
        id,
        kind: "image",
        name,
        mediaType: file.type,
        byteSize: bytes.byteLength,
        dataUrl: `data:${file.type};base64,${toBase64(bytes)}`,
        confirmed: true,
      },
    };
  }

  if (isTextCandidate(name, file.type)) {
    if (budget.textCount >= MAX_TEXT_COUNT) {
      return { ok: false, notice: reject("text-count-exceeded", name, MAX_TEXT_COUNT) };
    }

    // A single file larger than the whole text budget can never fit, and reading
    // it first would spend the memory the cap exists to protect.
    if (file.size > MAX_TEXT_TOTAL_BYTES) {
      return { ok: false, notice: reject("text-total-exceeded", name, MAX_TEXT_TOTAL_BYTES) };
    }

    let bytes: Uint8Array;

    try {
      bytes = await readBytes(file);
    } catch {
      return { ok: false, notice: reject("file-unreadable", name, null) };
    }

    const text = decodeUtf8(bytes);

    if (text === null) return { ok: false, notice: reject("text-not-utf8", name, null) };
    if (looksBinary(text)) return { ok: false, notice: reject("text-binary", name, null) };

    const byteSize = utf8Length(text);

    if (byteSize === 0) return { ok: false, notice: reject("file-empty", name, null) };

    if (budget.textBytes + byteSize > MAX_TEXT_TOTAL_BYTES) {
      return { ok: false, notice: reject("text-total-exceeded", name, MAX_TEXT_TOTAL_BYTES) };
    }

    return {
      ok: true,
      attachment: {
        id,
        kind: "text",
        name,
        mediaType: "text/plain",
        byteSize,
        text,
        confirmed: false,
      },
    };
  }

  if (file.type.startsWith("image/")) {
    return { ok: false, notice: reject("image-type-unsupported", name, null) };
  }

  return { ok: false, notice: reject("file-type-unsupported", name, null) };
}

/** Map a send receipt's failure arm to the code the panel renders. */
function sendNoticeCode(
  kind: Exclude<AttachmentSendOutcome["kind"], "confirmed">,
): AttachmentNoticeCode {
  switch (kind) {
    case "rejected":
      return "send-rejected";
    case "failed":
      return "send-failed";
    case "unknown":
      return "send-unknown";
  }
}

/** A value key for one reason, used to recognise the ones a send started with. */
function noticeKey(notice: AttachmentNotice): string {
  return [notice.code, notice.fileName ?? "", notice.limit ?? "", notice.detail ?? ""].join(
    String.fromCharCode(0),
  );
}

/**
 * Create the attachment service.
 *
 * @param store the shared table; a private one when omitted, which keeps a single
 *   page correct and stops two pages from agreeing (the degraded path)
 * @returns the service the page drives
 */
export function createConversationAttachments(
  store: ConversationAttachmentStore = createConversationAttachmentStore(),
): ConversationAttachments {
  /** Ids only have to be unique inside a conversation; one counter serves all. */
  let nextId = 0;

  /** Per-conversation queues, so two drops cannot spend the same room. */
  const queues = new Map<string, Promise<void>>();

  /**
   * Run one batch after the previous batch for the same conversation.
   *
   * The queue is dropped once its tail settles and it is still the tail, so a
   * session that touches many conversations leaves one entry per conversation in
   * flight rather than one per conversation ever seen.
   *
   * @param id the encoded conversation identity
   * @param task the batch
   * @returns the batch's result
   */
  function serialize<T>(id: string, task: () => Promise<T>): Promise<T> {
    const previous = queues.get(id) ?? Promise.resolve();
    const next = previous.then(task, task);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );

    queues.set(id, settled);

    settled.then(() => {
      if (queues.get(id) === settled) queues.delete(id);
    });

    return next;
  }

  return {
    store,

    snapshot(key: AttachmentKey): AttachmentState {
      return store.get(key);
    },

    subscribe(key: AttachmentKey, listener: () => void): () => void {
      return store.subscribe(key, listener);
    },

    retain(key: AttachmentKey): void {
      store.retain(key);
    },

    release(key: AttachmentKey): void {
      store.release(key);
    },

    addFiles(key: AttachmentKey, files: readonly File[]): Promise<AddFilesOutcome> {
      const id = attachmentKeyId(key);

      // Read before the queue: a release that happens while this batch waits for
      // its turn still invalidates it.
      const revision = store.releaseRevision(key);

      return serialize(id, async () => {
        // The panel is already gone: nothing this batch reads can be shown.
        if (store.releaseRevision(key) !== revision) return { accepted: [], rejected: [] };

        const budget = budgetOf(store.get(key));
        const accepted: ConversationAttachment[] = [];
        const rejected: AttachmentNotice[] = [];

        for (const file of files) {
          nextId += 1;

          const prepared = await prepareFile(file, budget, `attachment-${nextId}`);

          if (prepared.ok) {
            accepted.push(prepared.attachment);
            admit(budget, prepared.attachment);
            continue;
          }

          rejected.push(prepared.notice);
        }

        // A release may have landed while the last file was being read. Writing
        // now would revive a list the release cleared, with no panel to own it.
        if (store.releaseRevision(key) !== revision) return { accepted: [], rejected: [] };

        if (accepted.length > 0 || rejected.length > 0) {
          store.update(key, (current) => ({
            attachments: [...current.attachments, ...accepted],
            // The latest batch owns the reasons: a refusal the reader has since
            // replaced by a successful choice should not stay on screen.
            notices: rejected,
          }));
        }

        return { accepted, rejected };
      });
    },

    remove(key: AttachmentKey, id: string): void {
      store.update(key, (current) => {
        const attachments = current.attachments.filter((attachment) => attachment.id !== id);

        if (attachments.length === current.attachments.length) return current;

        return { attachments, notices: current.notices };
      });
    },

    confirm(key: AttachmentKey, id: string, confirmed = true): void {
      store.update(key, (current) => {
        let changed = false;

        const attachments = current.attachments.map((attachment) => {
          if (attachment.id !== id || attachment.kind !== "text") return attachment;

          if (attachment.confirmed === confirmed) return attachment;

          changed = true;

          return { ...attachment, confirmed };
        });

        return changed ? { attachments, notices: current.notices } : current;
      });
    },

    clear(key: AttachmentKey): void {
      store.update(key, () => NO_ATTACHMENTS);
    },

    dismissNotices(key: AttachmentKey): void {
      store.update(key, (current) =>
        current.notices.length === 0 ? current : { attachments: current.attachments, notices: [] },
      );
    },

    contentParts(key: AttachmentKey): AttachmentPreparation {
      const state = store.get(key);

      if (state.attachments.length === 0) return { ok: true, parts: [] };

      for (const attachment of state.attachments) {
        if (attachment.kind === "text" && !attachment.confirmed) {
          return { ok: false, notice: reject("text-unconfirmed", attachment.name, null) };
        }
      }

      return {
        ok: true,
        parts: state.attachments.map((attachment) =>
          attachment.kind === "image" ? imagePayload(attachment) : textPayload(attachment),
        ),
      };
    },

    settleSend(key: AttachmentKey, outcome: AttachmentSendOutcome, sent?: SentSnapshot): void {
      if (outcome.kind === "confirmed") {
        if (sent === undefined) {
          store.update(key, () => NO_ATTACHMENTS);
          return;
        }

        const sentIds = new Set(sent.attachmentIds);
        const staleNotices = new Set(sent.notices.map(noticeKey));

        store.update(key, (current) => {
          const attachments = current.attachments.filter(
            (attachment) => !sentIds.has(attachment.id),
          );
          const notices = current.notices.filter((notice) => !staleNotices.has(noticeKey(notice)));

          if (
            attachments.length === current.attachments.length &&
            notices.length === current.notices.length
          )
            return current;

          return attachments.length === 0 && notices.length === 0
            ? NO_ATTACHMENTS
            : { attachments, notices };
        });
        return;
      }

      const notice: AttachmentNotice = {
        code: sendNoticeCode(outcome.kind),
        fileName: null,
        limit: null,
        detail: outcome.reason,
      };

      store.update(key, (current) =>
        current.attachments.length === 0
          ? current
          : { attachments: current.attachments, notices: [notice] },
      );
    },
  };
}
