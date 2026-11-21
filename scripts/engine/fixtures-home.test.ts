/**
 * Fixture home generator tests.
 *
 * The generated home is the fixed input for the later fixture work, so the tests
 * pin the three properties that make it usable: the bytes do not change between
 * runs, the tree is in the engine's own home format (checked structurally, the
 * way the engine's reader sees it, without starting an engine), and the write
 * modes stay safe (refusal, `--force`, drift detection).
 *
 * "The engine's own format" here means: the agent record is a base64url-named
 * JSON file under `lc-local-backend/agents/`, the conversation directory is
 * named by `default:<agent id>`, and `messages.jsonl` is the version-3
 * `pi-session-entry-jsonl` transcript whose rows carry the same message shapes
 * `LocalStore` persists. A rename, a missing manifest field or a message shape
 * the projection would drop fails here rather than in the walkthrough.
 */

import { mkdir, mkdtemp, readdir, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  AGENT_ID,
  CONVERSATION_ID,
  FixtureHomeRefusal,
  checkHome,
  homeFiles,
  writeHome,
} from "./fixtures-home.mjs";

let work: string | null = null;

beforeEach(async () => {
  work = await mkdtemp(path.join(tmpdir(), "fixtures-home-"));
});

afterEach(async () => {
  if (work !== null) await removeTree(work);
  work = null;
});

/** Remove one tree pointwise: unlink every file, then rmdir bottom-up. */
async function removeTree(root: string): Promise<void> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const target = path.join(root, entry.name);
    if (entry.isDirectory()) {
      await removeTree(target);
    } else {
      await unlink(target);
    }
  }
  await rmdir(root);
}

/** Every regular file below `root`, keyed by its `/`-separated relative path. */
async function readTree(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      const target = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(target, relative);
      } else {
        files[relative] = await readFile(target, "utf8");
      }
    }
  };
  await walk(root, "");
  return files;
}

/** Read one generated file from a written home. */
async function readGenerated(root: string, relative: string): Promise<string> {
  return readFile(path.join(root, ...relative.split("/")), "utf8");
}

/** The generated paths, as the generator itself lists them. */
const GENERATED_PATHS = homeFiles().map((file) => file.path);

/** The one generated path inside `directory` whose last segment is `name`. */
function generatedPathIn(directory: string, name: string): string {
  const match = GENERATED_PATHS.find(
    (candidate) => candidate.startsWith(`${directory}/`) && candidate.endsWith(`/${name}`),
  );
  if (match === undefined) throw new Error(`no generated file ${directory}/${name}`);
  return match;
}

/** `decodePathSegment`: the engine base64url-encodes ids before using them as names. */
function decodePathSegment(value: string): string {
  return Buffer.from(value, "base64url").toString("utf8");
}

describe("writeHome", () => {
  it("writes the same file set with the same bytes on every run", async () => {
    const first = path.join(work!, "first");
    const second = path.join(work!, "second");

    const firstResult = writeHome({ out: first });
    const secondResult = writeHome({ out: second });

    expect(firstResult.files).toEqual(secondResult.files);
    expect(firstResult.files).toHaveLength(5);

    const firstTree = await readTree(first);
    const secondTree = await readTree(second);

    expect(Object.keys(firstTree).sort()).toEqual([...firstResult.files].sort());
    expect(firstTree).toEqual(secondTree);

    // Nothing in the bytes may name the directory the home was generated into.
    for (const content of Object.values(firstTree)) {
      expect(content).not.toContain(work!);
      expect(content).not.toContain(first);
    }
  });

  it("writes the agent, conversation and transcript in the engine's format", async () => {
    const out = path.join(work!, "home");
    writeHome({ out });

    const settings = JSON.parse(await readGenerated(out, "settings.json"));
    expect(settings.lastAgent).toBe(AGENT_ID);

    const agentFile = GENERATED_PATHS.find(
      (candidate) =>
        candidate.startsWith("lc-local-backend/agents/") && candidate.endsWith(".json"),
    );
    expect(agentFile).toBeDefined();
    const agentFileName = (agentFile ?? "").split("/").at(-1) ?? "";
    expect(decodePathSegment(agentFileName.replace(/\.json$/, ""))).toBe(AGENT_ID);

    const agent = JSON.parse(await readGenerated(out, agentFile ?? ""));
    expect(agent).toMatchObject({ id: AGENT_ID, tags: ["fixture"], model: "local/default" });

    const conversationPath = generatedPathIn("lc-local-backend/conversations", "conversation.json");
    const conversationDir = conversationPath.slice(0, conversationPath.lastIndexOf("/"));
    expect(conversationDir.startsWith("lc-local-backend/conversations/")).toBe(true);
    const directoryName = conversationDir.split("/").at(-1) ?? "";
    expect(decodePathSegment(directoryName)).toBe(`${CONVERSATION_ID}:${AGENT_ID}`);

    const conversation = JSON.parse(await readGenerated(out, conversationPath));
    expect(conversation).toMatchObject({ id: CONVERSATION_ID, agent_id: AGENT_ID });
    expect(conversation.archived).toBe(false);

    const manifest = JSON.parse(await readGenerated(out, `${conversationDir}/manifest.json`));
    expect(manifest).toEqual({
      schema_version: 2,
      message_format: "pi-session-entry-jsonl",
      provider_stack: "pi-ai",
      created_at: expect.any(String),
    });

    const rows = (await readGenerated(out, `${conversationDir}/messages.jsonl`))
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line));

    const [header, ...entries] = rows;
    expect(header).toMatchObject({ type: "session", version: 3, id: CONVERSATION_ID });
    expect(header.cwd).toBe(".");

    // The parent chain, the entry ids and the message ids are the format's own
    // invariants; a broken chain would make the transcript read as a repair case.
    const entryIds: string[] = [];
    let parentId: string | null = null;
    for (const entry of entries) {
      expect(entry.type).toBe("message");
      expect(entry.parentId).toBe(parentId);
      expect(typeof entry.id).toBe("string");
      expect(entry.id).toHaveLength(8);
      parentId = entry.id;
      entryIds.push(entry.message.id);
    }
    expect(entryIds).toEqual(conversation.in_context_message_ids);
    expect(new Set(entryIds).size).toBe(entryIds.length);

    // The block kinds the conversation page has to render, as the projection sees
    // them: user prose, assistant prose with a fence, reasoning, a tool call with
    // arguments, its result, and a user turn carrying a task notification.
    const [user, assistant, thinkingTurn, toolResult, notice] = entries.map(
      (entry) => entry.message,
    );
    expect(user.role).toBe("user");
    expect(user.content[0]).toMatchObject({ type: "text" });
    expect(assistant.role).toBe("assistant");
    expect(assistant.content[0].text).toContain("```json");
    expect(thinkingTurn.role).toBe("assistant");
    expect(thinkingTurn.content[0]).toMatchObject({ type: "thinking" });
    expect(thinkingTurn.content[1]).toMatchObject({ type: "toolCall", name: "read_file" });
    expect(typeof thinkingTurn.content[1].arguments).toBe("object");
    expect(toolResult).toMatchObject({
      role: "toolResult",
      toolCallId: thinkingTurn.content[1].id,
    });
    expect(notice.role).toBe("user");
    expect(notice.content[0].text).toContain("<task-notification>");

    // Every date is frozen, so a re-read cannot interpolate a new one.
    for (const entry of entries) {
      expect(entry.timestamp).toMatch(/^2026-03-02T09:\d{2}:00\.000Z$/);
      expect(entry.message.metadata.created_at).toBe(entry.timestamp);
    }
  });

  it("refuses a non-empty directory and leaves it untouched", async () => {
    const out = path.join(work!, "occupied");
    await mkdir(out, { recursive: true });
    const stranger = path.join(out, "caller-file.txt");
    await writeFile(stranger, "keep\n", "utf8");

    expect(() => writeHome({ out })).toThrow(FixtureHomeRefusal);
    expect(() => writeHome({ out })).toThrow(/refusing to write into a non-empty directory/);
    expect(await readdir(out)).toEqual(["caller-file.txt"]);
  });

  it("writes into a non-empty directory with force and keeps the caller's files", async () => {
    const out = path.join(work!, "occupied");
    await mkdir(out, { recursive: true });
    const stranger = path.join(out, "caller-file.txt");
    await writeFile(stranger, "keep\n", "utf8");

    const result = writeHome({ out, force: true });

    expect(result.files).toHaveLength(5);
    expect(await readFile(stranger, "utf8")).toBe("keep\n");
    expect(checkHome({ out }).ok).toBe(true);
  });

  it("accepts an existing empty directory without force", async () => {
    const out = path.join(work!, "empty");
    await mkdir(out, { recursive: true });

    expect(writeHome({ out }).files).toHaveLength(5);
  });
});

describe("checkHome", () => {
  it("reports a clean home", async () => {
    const out = path.join(work!, "home");
    writeHome({ out });

    expect(checkHome({ out })).toMatchObject({ ok: true, missing: [], changed: [] });
  });

  it("names the changed and the missing file", async () => {
    const out = path.join(work!, "home");
    writeHome({ out });
    const transcript = generatedPathIn("lc-local-backend/conversations", "messages.jsonl");
    const absolute = path.join(out, ...transcript.split("/"));

    await writeFile(absolute, `${await readFile(absolute, "utf8")}\n`, "utf8");
    expect(checkHome({ out })).toMatchObject({ ok: false, missing: [], changed: [transcript] });

    await unlink(absolute);
    expect(checkHome({ out })).toMatchObject({ ok: false, missing: [transcript], changed: [] });
  });

  it("ignores the derived files an engine run leaves behind", async () => {
    const out = path.join(work!, "home");
    writeHome({ out });

    // An engine start writes logs, caches and a memory repository; none of those
    // are part of the generated set, so none of them are drift.
    for (const relative of ["logs/engine.log", "cache/embedding/model.bin"]) {
      const target = path.join(out, ...relative.split("/"));
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, "derived\n", "utf8");
    }

    expect(checkHome({ out }).ok).toBe(true);
  });
});
