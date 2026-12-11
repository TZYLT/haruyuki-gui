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
 *
 * The profile tests below assert the properties each opt-in tree is generated
 * for, and nothing more: the two-agent session lists are distinguishable, the
 * dated transcripts fall in the years the date filter needs, the deletable
 * conversation leaves no dangling record, the hidden sessions carry the
 * provenance the engine reads, the four scheduled tasks project to the four run
 * states, and the two contention homes hold a stale holder lock. They must not
 * duplicate the generator's own file list; `checkHome` remains the byte oracle.
 */

import { existsSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  AGENT_ID,
  AGENT_PLAN_CONVERSATION_ID,
  AGENT_REVIEW_CONVERSATION_ID,
  CONVERSATION_ID,
  CONTENTION_HOMES,
  DATED_CONVERSATION_IDS,
  DELETABLE_CONVERSATION_ID,
  FixtureHomeRefusal,
  HIDDEN_CONVERSATIONS,
  HOME_LOCK_DIRECTORY,
  PROFILE_NAMES,
  SCHEDULE_FIXTURES,
  SECOND_AGENT_ID,
  checkHome,
  conversationDirectoryPath,
  homeFiles,
  profileFiles,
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

/** Every parsed `conversation.json` below one written tree. */
function conversationRecords(tree: Record<string, string>): Array<Record<string, unknown>> {
  const records: Array<Record<string, unknown>> = [];
  for (const [relative, content] of Object.entries(tree)) {
    if (!relative.endsWith("/conversation.json")) continue;
    records.push(JSON.parse(content) as Record<string, unknown>);
  }
  return records;
}

/** One conversation's transcript rows, oldest first. */
function transcriptRows(
  tree: Record<string, string>,
  agentId: string,
  conversationId: string,
): unknown[] {
  const directory = conversationDirectoryPath(agentId, conversationId);
  const content = tree[`${directory}/messages.jsonl`];
  if (content === undefined) throw new Error(`no transcript for ${conversationId}`);
  return content
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
}

/** Scan a conversations directory the way the local backend does. */
async function findConversationById(
  conversationsDir: string,
  conversationId: string,
): Promise<Record<string, unknown> | null> {
  for (const entry of await readdir(conversationsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    try {
      const record = JSON.parse(
        await readFile(path.join(conversationsDir, entry.name, "conversation.json"), "utf8"),
      ) as Record<string, unknown>;
      if (record.id === conversationId) return record;
    } catch {
      continue;
    }
  }
  return null;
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

  it("keeps base the default profile and lists no extra file", () => {
    expect(profileFiles()).toEqual(profileFiles("base"));
    expect(homeFiles()).toEqual(profileFiles("base"));
    expect(profileFiles("base")).toHaveLength(5);
    for (const profile of PROFILE_NAMES) {
      expect(profileFiles(profile).length).toBeGreaterThan(0);
    }
  });

  it("writes every profile deterministically and without a harness path", async () => {
    for (const profile of PROFILE_NAMES) {
      const first = path.join(work!, `${profile}-first`);
      const second = path.join(work!, `${profile}-second`);

      const firstResult = writeHome({ out: first, profile });
      const secondResult = writeHome({ out: second, profile });

      expect(firstResult.profile).toBe(profile);
      expect(firstResult.files).toEqual(secondResult.files);
      await expect(readTree(first)).resolves.toEqual(await readTree(second));

      for (const content of Object.values(await readTree(first))) {
        expect(content).not.toContain(work!);
        expect(content).not.toContain(first);
      }
    }
  });

  it("refuses an unknown profile", () => {
    const out = path.join(work!, "unknown");
    expect(() => profileFiles("no-such-profile")).toThrow(FixtureHomeRefusal);
    expect(() => writeHome({ out, profile: "no-such-profile" })).toThrow(/unknown profile/);
    expect(existsSync(out)).toBe(false);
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

describe("agents profile", () => {
  it("gives each agent its own default and listed session", async () => {
    const out = path.join(work!, "agents");
    writeHome({ out, profile: "agents" });

    const tree = await readTree(out);
    const agentFiles = Object.keys(tree).filter((relative) =>
      relative.startsWith("lc-local-backend/agents/"),
    );
    expect(agentFiles).toHaveLength(2);
    const agentIds = agentFiles
      .map((relative) =>
        decodePathSegment((relative.split("/").at(-1) ?? "").replace(/\.json$/, "")),
      )
      .sort();
    expect(agentIds).toEqual([AGENT_ID, SECOND_AGENT_ID].sort());

    const records = conversationRecords(tree);
    expect(records).toHaveLength(4);
    expect(records.map((record) => record.id).sort()).toEqual(
      [
        AGENT_PLAN_CONVERSATION_ID,
        AGENT_REVIEW_CONVERSATION_ID,
        CONVERSATION_ID,
        CONVERSATION_ID,
      ].sort(),
    );

    // Both agents own a default conversation, and each agent's non-default
    // session is listed only under that agent.
    expect(records.filter((record) => record.id === CONVERSATION_ID)).toHaveLength(2);
    const listedForFirst = records.filter(
      (record) => record.agent_id === AGENT_ID && record.id !== CONVERSATION_ID,
    );
    const listedForSecond = records.filter(
      (record) => record.agent_id === SECOND_AGENT_ID && record.id !== CONVERSATION_ID,
    );
    expect(listedForFirst.map((record) => record.id)).toEqual([AGENT_PLAN_CONVERSATION_ID]);
    expect(listedForSecond.map((record) => record.id)).toEqual([AGENT_REVIEW_CONVERSATION_ID]);
    expect(listedForFirst[0]?.summary).not.toBe(listedForSecond[0]?.summary);
    expect(listedForFirst[0]?.hidden).toBeUndefined();
    expect(listedForSecond[0]?.hidden).toBeUndefined();
  });
});

describe("sessions profile", () => {
  it("keeps each dated transcript inside its own year and orders the list by date", async () => {
    const out = path.join(work!, "sessions");
    writeHome({ out, profile: "sessions" });

    const tree = await readTree(out);
    const dated = DATED_CONVERSATION_IDS.map((id) => {
      const directory = conversationDirectoryPath(AGENT_ID, id);
      return {
        id,
        record: JSON.parse(tree[`${directory}/conversation.json`] ?? "{}") as Record<
          string,
          unknown
        >,
        rows: transcriptRows(tree, AGENT_ID, id) as Array<Record<string, unknown>>,
      };
    });

    // Oldest first in the generator; the list itself sorts newest first.
    const dates = dated.map((session) => String(session.record.last_message_at));
    expect(dates).toEqual([...dates].sort());
    expect(Date.parse(dates[2] ?? "") - Date.parse(dates[0] ?? "")).toBeGreaterThan(
      365 * 24 * 60 * 60 * 1000,
    );

    const eraWords = ["kiln", "harbor", "lamp"];
    for (const [index, session] of dated.entries()) {
      expect(session.rows.length).toBe(3);
      const [header, ...entries] = session.rows;
      expect(header).toMatchObject({ type: "session", id: session.id });
      for (const entry of entries) {
        const message = entry.message as Record<string, unknown>;
        const metadata = message.metadata as Record<string, unknown>;
        expect(entry.type).toBe("message");
        expect(entry.timestamp).toBe(metadata.created_at);
        expect(String(entry.timestamp).slice(0, 10)).toBe(
          String(session.record.last_message_at).slice(0, 10),
        );
      }
      expect(JSON.stringify(session.rows)).toContain(eraWords[index]);
    }
  });
});

describe("deletable profile", () => {
  it("leaves the target unreferenced and reports it missing after deletion", async () => {
    const out = path.join(work!, "deletable");
    writeHome({ out, profile: "deletable" });

    const targetDirectory = conversationDirectoryPath(AGENT_ID, DELETABLE_CONVERSATION_ID);
    const targetPath = path.join(out, ...targetDirectory.split("/"));
    expect(existsSync(targetPath)).toBe(true);

    const before = await readTree(out);
    for (const [relative, content] of Object.entries(before)) {
      if (relative.startsWith(`${targetDirectory}/`)) continue;
      expect(content).not.toContain(DELETABLE_CONVERSATION_ID);
    }

    // The engine deletes a conversation by removing its directory; a fresh scan
    // of the store afterwards must find no record for that id.
    const conversationsDir = path.join(out, "lc-local-backend", "conversations");
    expect(await findConversationById(conversationsDir, DELETABLE_CONVERSATION_ID)).not.toBeNull();
    await removeTree(targetPath);
    expect(existsSync(targetPath)).toBe(false);
    expect(await findConversationById(conversationsDir, DELETABLE_CONVERSATION_ID)).toBeNull();

    // The generator's own check now names exactly the deleted files as missing;
    // no other record has to change, so the rest of the home stays clean.
    const report = checkHome({ out, profile: "deletable" });
    expect(report.ok).toBe(false);
    expect(report.changed).toEqual([]);
    expect(report.missing).toHaveLength(3);
    expect(report.missing.every((relative) => relative.startsWith(`${targetDirectory}/`))).toBe(
      true,
    );
  });
});

describe("hidden profile", () => {
  it("stamps one hidden session per origin with the provenance the engine reads", async () => {
    const out = path.join(work!, "hidden");
    writeHome({ out, profile: "hidden" });

    const tree = await readTree(out);
    const records = conversationRecords(tree);
    const hidden = records.filter((record) => record.hidden === true);
    expect(hidden.map((record) => record.id).sort()).toEqual(
      HIDDEN_CONVERSATIONS.map((entry) => entry.id).sort(),
    );
    expect(records.filter((record) => record.hidden !== true)).toHaveLength(1);

    for (const entry of HIDDEN_CONVERSATIONS) {
      const record = hidden.find((candidate) => candidate.id === entry.id);
      expect(record?.origin).toBe(entry.origin);
      expect(record?.context_mode).toBeTruthy();
      const directory = conversationDirectoryPath(AGENT_ID, entry.id);
      const manifest = JSON.parse(tree[`${directory}/manifest.json`] ?? "{}");
      expect(manifest.schema_version).toBe(2);
      expect(transcriptRows(tree, AGENT_ID, entry.id)).toHaveLength(3);
    }

    const dream = hidden.find((record) => record.origin === "dream");
    expect(dream?.dream).toMatchObject({
      runId: "dream-fixture-0001",
      agentId: AGENT_ID,
      status: "succeeded",
      triggerSource: "manual",
    });
    const reflection = hidden.find((record) => record.origin === "reflection");
    expect(reflection?.context_mode).toBe("inherited-history");
    expect(reflection?.parent_conversation_id).toBe(CONVERSATION_ID);
    expect(reflection?.reflection).toMatchObject({
      parentConversationId: CONVERSATION_ID,
      triggerSource: "user-messages",
      status: "succeeded",
    });
    const scheduled = hidden.find((record) => record.origin === "background");
    expect(scheduled?.context_mode).toBe("standalone");
    expect(scheduled?.tags).toEqual(["origin:schedule"]);
  });
});

describe("schedules profile", () => {
  it("covers the four run states with three run logs and one empty history", async () => {
    const out = path.join(work!, "schedules");
    writeHome({ out, profile: "schedules" });

    const tree = await readTree(out);
    const store = JSON.parse(tree["schedules.json"] ?? "{}");
    expect(store).toMatchObject({ version: 3, scheduler_owner: null, scheduler_owners: {} });
    expect(store.tasks).toHaveLength(4);

    const tasks = store.tasks as Array<Record<string, unknown>>;
    for (const fixture of SCHEDULE_FIXTURES) {
      const task = tasks.find((candidate) => candidate.id === fixture.id);
      expect(task).toBeDefined();
      expect(task?.last_outcome_v2).toBe(fixture.outcome);
      const runLogPath = `runs/${fixture.id}.jsonl`;
      if (fixture.recorded) {
        expect(typeof task?.last_run_at).toBe("string");
        expect(tree[runLogPath]).toBeDefined();
        const entry = JSON.parse((tree[runLogPath] ?? "").trim());
        expect(entry).toMatchObject({
          action: "finished",
          jobId: fixture.id,
          runOutcome: fixture.outcome,
        });
      } else {
        expect(task?.last_run_at).toBeNull();
        expect(task?.last_outcome_v2).toBeNull();
        expect(tree[runLogPath]).toBeUndefined();
      }
    }

    // The skipped task says why: an unattended run asked for approval and the
    // request was denied, so the tool never ran.
    const skipped = tasks.find((task) => task.last_outcome_v2 === "skipped");
    expect(String(skipped?.last_run_error)).toContain("unattended approval");
    expect(String(skipped?.last_run_error)).toContain("denied");
    const failed = tasks.find((task) => task.last_outcome_v2 === "failed");
    expect(failed?.last_run_reason_v2).toBe("runtime_unavailable");

    // Every target names the seeded default conversation, which exists.
    for (const task of tasks) {
      const target = task.target as Record<string, unknown>;
      expect(target.kind).toBe("existing");
      const directory = conversationDirectoryPath(AGENT_ID, String(target.conversation_id));
      expect(tree[`${directory}/conversation.json`]).toBeDefined();
    }
  });
});

describe("contention profile", () => {
  it("seeds two independent homes with a stale holder claim and no key", async () => {
    const out = path.join(work!, "contention");
    writeHome({ out, profile: "contention" });

    const tree = await readTree(out);
    expect(Object.keys(tree).sort()).toEqual(
      CONTENTION_HOMES.flatMap((home) => [
        `${home}/${HOME_LOCK_DIRECTORY}/holder.json`,
        `${home}/${HOME_LOCK_DIRECTORY}/heartbeat`,
      ]).sort(),
    );

    const nonces: string[] = [];
    for (const home of CONTENTION_HOMES) {
      const record = JSON.parse(tree[`${home}/${HOME_LOCK_DIRECTORY}/holder.json`] ?? "{}");
      // The claim record the shell writes: nonce, pid and startedAt are the
      // mandatory fields, and the fixture keeps the legacy three-field shape.
      expect(typeof record.nonce).toBe("string");
      expect(String(record.nonce).length).toBeGreaterThan(0);
      expect(Number.isInteger(record.pid)).toBe(true);
      expect(record.pid).toBeGreaterThan(0);
      expect(typeof record.startedAt).toBe("number");
      expect(record.startedAt).toBeLessThan(Date.now());
      expect(Object.keys(record).sort()).toEqual(["nonce", "pid", "startedAt"]);

      // The heartbeat is the empty file the claim layout defines, and its mtime
      // is pinned with the record so the claim is stale by construction: the
      // fixed pid is not expected to be alive either.
      expect(tree[`${home}/${HOME_LOCK_DIRECTORY}/heartbeat`]).toBe("");
      const beat = statSync(path.join(out, home, HOME_LOCK_DIRECTORY, "heartbeat"));
      expect(Math.abs(beat.mtimeMs - Number(record.startedAt))).toBeLessThan(2000);
      nonces.push(String(record.nonce));
    }
    expect(new Set(nonces).size).toBe(CONTENTION_HOMES.length);

    for (const content of Object.values(tree)) {
      expect(content).not.toMatch(/\bsk-[A-Za-z0-9_-]{16,}/);
      expect(content).not.toMatch(/(?<![0-9A-Za-z])[0-9a-fA-F]{64}(?![0-9A-Za-z])/);
    }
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

  it("reports drift inside a profile tree", async () => {
    const out = path.join(work!, "schedules");
    writeHome({ out, profile: "schedules" });
    expect(checkHome({ out, profile: "schedules" }).ok).toBe(true);

    const recorded = SCHEDULE_FIXTURES.find((fixture) => fixture.recorded);
    expect(recorded).toBeDefined();
    const relative = `runs/${recorded?.id}.jsonl`;
    await unlink(path.join(out, ...relative.split("/")));

    expect(checkHome({ out, profile: "schedules" })).toMatchObject({
      ok: false,
      missing: [relative],
      changed: [],
    });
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
