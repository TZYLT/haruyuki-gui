import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgentPendingProbe, createPendingAgents } from "../settings-pending";

describe("pending agent markers", () => {
  let root: string;
  let file: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "settings-pending-"));
    file = join(root, "pending.json");
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("preserves concurrent first additions across a process restart", async () => {
    const store = createPendingAgents(file);
    const ids = ["agent-a", "agent-b", "agent-c", "agent-d"];
    expect(await Promise.all(ids.map((id) => store.add(id)))).toEqual([true, true, true, true]);

    const reopened = createPendingAgents(file);
    expect(await Promise.all(ids.map((id) => reopened.read(id)))).toEqual(ids.map(() => "pending"));
    expect(await reopened.clear(ids[0]!)).toBe(true);
    expect(await createPendingAgents(file).read(ids[0]!)).toBe("configured");
    expect(await createPendingAgents(file).read(ids[1]!)).toBe("pending");
  });

  it("preserves unreadable contents and retries after the store is repaired", async () => {
    const store = createPendingAgents(file);
    await writeFile(file, "broken", "utf8");
    expect(await store.read("agent-a")).toBe("unreadable");
    expect(await store.add("agent-a")).toBe(false);
    expect(await store.clear("agent-a")).toBe(false);
    expect(await readFile(file, "utf8")).toBe("broken");

    await writeFile(file, '{"pending":[]}', "utf8");
    expect(await store.add("agent-a")).toBe(true);
    expect(await createPendingAgents(file).read("agent-a")).toBe("pending");
  });

  it("treats an unreadable store as pending so the send path fails closed", async () => {
    const store = createPendingAgents(file);
    const probe = createAgentPendingProbe(store);

    expect(await probe("agent-a")).toBe(false);

    await store.add("agent-b");
    expect(await probe("agent-b")).toBe(true);

    await writeFile(file, "broken", "utf8");
    expect(await createAgentPendingProbe(createPendingAgents(file))("agent-c")).toBe(true);
  });
});
