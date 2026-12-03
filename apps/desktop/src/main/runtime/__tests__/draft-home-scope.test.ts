/**
 * The home ledger and the draft channel adapter it scopes.
 *
 * The claims under test are the ones the acceptance says must hold on disk: two
 * real homes keep two independent records for one conversation id, a scope the
 * ledger does not know is refused rather than written, a request with no scope is
 * refused rather than routed to whatever home is current, a late write from an
 * older activation of the same home cannot overwrite the newer one, and a draft
 * written before scoping existed is taken over exactly once by the one home the
 * durable owner record names.
 */

import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  archiveDraftFile,
  canonicalDraftHome,
  claimDraftLegacyOwner,
  createDraftHomeLedger,
  createScopedDraftChannel,
  readDraftLegacyOwner,
  type DraftChannelLike,
  type ScopedDraftChannel,
} from "../draft-home-scope.js";
import { DRAFT_HOME_ARCHIVE_SUFFIX, DRAFT_HOME_OWNER_SUFFIX } from "../../../shared/draft-home.js";

/** The refusal code a fenced request gets; it is the protocol's own code. */
const DRAFT_INVALID = "DRAFT_INVALID";

/** A channel over a map, with the paths a test can make fail or hold. */
interface FakeChannel extends DraftChannelLike {
  readonly drafts: Map<string, string>;
  failSet: boolean;
  failClear: boolean;
  /** Resolved by the test to let one read continue. */
  hold: { readonly key: string; readonly gate: Promise<void> } | null;
  readonly writes: [string, string][];
}

/**
 * Build one channel over a map.
 *
 * @param drafts the starting entries
 * @returns the channel and the effects it recorded
 */
function fakeChannel(drafts: Record<string, string> = {}): FakeChannel {
  const stored = new Map<string, string>(Object.entries(drafts));
  const writes: [string, string][] = [];

  const channel: FakeChannel = {
    drafts: stored,
    failSet: false,
    failClear: false,
    hold: null,
    writes,
    async handleDraftGet(conversationId: string): Promise<{ text: string | null }> {
      if (channel.hold?.key === conversationId) await channel.hold.gate;

      return { text: stored.get(conversationId) ?? null };
    },
    async handleDraftSet(conversationId: string, text: string): Promise<unknown> {
      if (channel.failSet) return { ok: false, code: "DRAFT_IO_ERROR" };

      writes.push([conversationId, text]);
      stored.set(conversationId, text);

      return { ok: true };
    },
    async handleDraftClear(conversationId: string): Promise<unknown> {
      if (channel.failClear) return { ok: false, code: "DRAFT_IO_ERROR" };

      stored.delete(conversationId);

      return { ok: true };
    },
  };

  return channel;
}

/** A refusal shape narrowed for assertions. */
function refusal(value: unknown): { ok: false; code: string } | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as { ok?: unknown; code?: unknown };

  return record.ok === false && typeof record.code === "string"
    ? { ok: false, code: record.code }
    : null;
}

const temporaryDirectories: string[] = [];

/** One real directory, removed after the test. */
async function homeDirectory(name: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "draft-home-"));
  const home = join(root, name);

  await mkdir(home, { recursive: true });
  temporaryDirectories.push(root);

  return home;
}

/** One real store path in a fresh directory, for the sidecar files. */
async function storePath(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "draft-store-"));
  const dir = join(root, "layout");

  await mkdir(dir, { recursive: true });
  temporaryDirectories.push(root);

  return join(dir, "drafts-desktop.json");
}

afterEach(async () => {
  while (temporaryDirectories.length > 0) {
    await rm(temporaryDirectories.pop() as string, { recursive: true, force: true });
  }
});

describe("canonicalDraftHome", () => {
  it("gives one home one token however the path is spelled", async () => {
    const home = await homeDirectory("engine-home");

    const plain = canonicalDraftHome(home);
    const trailing = canonicalDraftHome(`${home}${sep}`);
    const dot = canonicalDraftHome(join(home, "."));
    const parent = canonicalDraftHome(join(home, "..", "engine-home"));
    const flipped = canonicalDraftHome(
      process.platform === "win32" ? home.replace(/[A-Za-z]/, (c) => c.toUpperCase()) : home,
    );

    expect(plain).toMatch(/^dh-[0-9a-f]{16}$/);
    for (const spelling of [trailing, dot, parent, flipped]) expect(spelling).toBe(plain);
  });

  it("keeps two real directories apart", async () => {
    expect(canonicalDraftHome(await homeDirectory("a"))).not.toBe(
      canonicalDraftHome(await homeDirectory("b")),
    );
  });

  it("still derives a token for a directory that does not exist", () => {
    const missing = join(tmpdir(), "draft-home-does-not-exist", "engine");

    expect(canonicalDraftHome(missing)).toMatch(/^dh-[0-9a-f]{16}$/);
  });
});

describe("the home ledger", () => {
  it("activates the first ready home once and never a second time", async () => {
    const a = await homeDirectory("a");
    const b = await homeDirectory("b");
    const ledger = createDraftHomeLedger();

    expect(ledger.active()).toBeNull();
    expect(ledger.ready(a)).toEqual({ home: canonicalDraftHome(a), generation: 1 });
    expect(ledger.ready(b)).toEqual({ home: canonicalDraftHome(a), generation: 1 });
  });

  it("moves the generation only on a committed change of home", async () => {
    const a = await homeDirectory("a");
    const b = await homeDirectory("b");
    const ledger = createDraftHomeLedger();

    ledger.ready(a);

    const committed = ledger.commit(b);

    expect(committed).toEqual({ home: canonicalDraftHome(b), generation: 2 });
    expect(ledger.active()).toEqual(committed);

    // A commit of the home already active is not a new activation.
    expect(ledger.commit(b)).toEqual(committed);
  });

  it("refuses a request with no scope instead of routing it to the home in force", async () => {
    const a = await homeDirectory("a");
    const ledger = createDraftHomeLedger();

    ledger.ready(a);

    expect(ledger.route(undefined)).toBeNull();
    expect(ledger.route(null)).toBeNull();
    expect(ledger.writable(undefined)).toBe(false);
  });

  it("routes a known home at a generation it issued and refuses the rest", async () => {
    const a = await homeDirectory("a");
    const b = await homeDirectory("b");
    const ledger = createDraftHomeLedger();

    ledger.ready(a);
    ledger.commit(b);

    const old = { home: canonicalDraftHome(a), generation: 1 };
    const current = { home: canonicalDraftHome(b), generation: 2 };

    expect(ledger.route(old)).toEqual({ home: old.home, active: false });
    expect(ledger.route(current)).toEqual({ home: current.home, active: true });
    expect(ledger.route({ home: "dh-0000000000000000", generation: 1 })).toBeNull();
    expect(ledger.route({ home: old.home, generation: 0 })).toBeNull();
    expect(ledger.route({ home: old.home, generation: 99 })).toBeNull();
    expect(ledger.route({ home: old.home, generation: 2 })).toBeNull();
  });

  it("fences a write from an activation older than the home's current one", async () => {
    const a = await homeDirectory("a");
    const b = await homeDirectory("b");
    const ledger = createDraftHomeLedger();

    ledger.ready(a);
    const g1 = { home: canonicalDraftHome(a), generation: 1 };

    expect(ledger.writable(g1)).toBe(true);

    // A late write while B is in force still belongs to A, so it is allowed.
    ledger.commit(b);
    expect(ledger.writable(g1)).toBe(true);

    // The reload of A starts a new activation, and from then on the old one is
    // stale whether or not the reloaded page has typed anything yet.
    const g3 = ledger.commit(a);

    expect(g3.generation).toBe(3);
    expect(ledger.writable(g3)).toBe(true);
    expect(ledger.writable(g1)).toBe(false);
  });
});

describe("the scoped draft channel", () => {
  /** Two real homes, one ledger, one channel: the two-home fixture. */
  async function twoHomes(): Promise<{
    ledger: ReturnType<typeof createDraftHomeLedger>;
    channel: FakeChannel;
    scopeA: { home: string; generation: number };
    scopeB: { home: string; generation: number };
    scoped: ScopedDraftChannel;
  }> {
    const ledger = createDraftHomeLedger();
    const channel = fakeChannel();
    const scopeA = ledger.ready(await homeDirectory("a"));
    const scopeB = ledger.commit(await homeDirectory("b"));

    return {
      ledger,
      channel,
      scopeA,
      scopeB,
      scoped: createScopedDraftChannel({ ledger, channel }),
    };
  }

  it("keeps two homes' records for one conversation id apart", async () => {
    const { channel, scopeA, scopeB, scoped } = await twoHomes();

    await scoped.handleDraftSet("conv-7", "A's words", scopeA);
    await scoped.handleDraftSet("conv-7", "B's words", scopeB);

    expect([...channel.drafts.keys()]).toHaveLength(2);
    await expect(scoped.handleDraftGet("conv-7", scopeA)).resolves.toEqual({ text: "A's words" });
    await expect(scoped.handleDraftGet("conv-7", scopeB)).resolves.toEqual({ text: "B's words" });
  });

  it("reads both records back after a restart", async () => {
    const a = await homeDirectory("a");
    const b = await homeDirectory("b");
    const store = fakeChannel();

    const first = createDraftHomeLedger();
    const scopeA = first.ready(a);
    const scopeB = first.commit(b);
    const before = createScopedDraftChannel({ ledger: first, channel: store });

    await before.handleDraftSet("conv-7", "typed in A", scopeA);
    await before.handleDraftSet("conv-7", "typed in B", scopeB);

    const second = createDraftHomeLedger();
    const bootA = second.ready(a);
    const after = createScopedDraftChannel({ ledger: second, channel: store });

    await expect(after.handleDraftGet("conv-7", bootA)).resolves.toEqual({ text: "typed in A" });
  });

  it("lets a late write from an old activation land in its own home", async () => {
    const { channel, scopeA, scopeB, scoped } = await twoHomes();

    await expect(scoped.handleDraftSet("conv-7", "last words in A", scopeA)).resolves.toEqual({
      ok: true,
    });

    expect(channel.drafts.get(`${scopeA.home}\u0000conv-7`)).toBe("last words in A");
    expect(channel.drafts.has(`${scopeB.home}\u0000conv-7`)).toBe(false);
  });

  it("fences old writes and clears once the newer activation of A wrote", async () => {
    const a = await homeDirectory("a");
    const b = await homeDirectory("b");
    const ledger = createDraftHomeLedger();
    const channel = fakeChannel();
    const scoped = createScopedDraftChannel({ ledger, channel });

    const g1 = ledger.ready(a);

    await scoped.handleDraftSet("conv-7", "old A words", g1);
    ledger.commit(b);

    const g3 = ledger.commit(a);

    await scoped.handleDraftSet("conv-7", "new A words", g3);

    // The old activation's debounce or clear arrives after the reload typed.
    await expect(scoped.handleDraftSet("conv-7", "stale A words", g1)).resolves.toEqual({
      ok: false,
      code: DRAFT_INVALID,
    });
    await expect(scoped.handleDraftClear("conv-7", g1)).resolves.toEqual({
      ok: false,
      code: DRAFT_INVALID,
    });

    await expect(scoped.handleDraftGet("conv-7", g3)).resolves.toEqual({ text: "new A words" });
  });

  it("refuses a request with no scope and writes nothing", async () => {
    const { channel, scoped } = await twoHomes();

    expect(refusal(await scoped.handleDraftGet("conv-7"))).toEqual({
      ok: false,
      code: DRAFT_INVALID,
    });
    expect(refusal(await scoped.handleDraftSet("conv-7", "orphan"))).toEqual({
      ok: false,
      code: DRAFT_INVALID,
    });
    expect(channel.writes).toEqual([]);
  });

  it("refuses a write whose scope the ledger never issued, and writes nothing", async () => {
    const a = await homeDirectory("a");
    const ledger = createDraftHomeLedger();
    const channel = fakeChannel();

    ledger.ready(a);

    const scoped = createScopedDraftChannel({ ledger, channel });

    for (const scope of [
      { home: "dh-0000000000000000", generation: 1 },
      { home: canonicalDraftHome(a), generation: 0 },
      { home: canonicalDraftHome(a), generation: 9 },
    ]) {
      expect(refusal(await scoped.handleDraftSet("conv-7", "orphan", scope))).toEqual({
        ok: false,
        code: DRAFT_INVALID,
      });
    }

    expect(channel.writes).toEqual([]);
  });

  it("scopes a clear to one home only", async () => {
    const { scopeA, scopeB, scoped } = await twoHomes();

    await scoped.handleDraftSet("conv-7", "A's words", scopeA);
    await scoped.handleDraftSet("conv-7", "B's words", scopeB);
    await scoped.handleDraftClear("conv-7", scopeB);

    await expect(scoped.handleDraftGet("conv-7", scopeA)).resolves.toEqual({ text: "A's words" });
    await expect(scoped.handleDraftGet("conv-7", scopeB)).resolves.toEqual({ text: null });
  });
});

describe("legacy draft adoption", () => {
  it("takes over a pre-scope draft in the home the owner record names, once", async () => {
    const draftsPath = await storePath();
    const home = await homeDirectory("a");
    const owner = canonicalDraftHome(home);
    const ledger = createDraftHomeLedger();
    const channel = fakeChannel({ "conv-7": "words from before" });
    const scope = ledger.ready(home);

    expect(claimDraftLegacyOwner(draftsPath, owner)).toBe(true);
    expect(readDraftLegacyOwner(draftsPath)).toBe(owner);

    // The raw file exists because the legacy entry came from it.
    const raw = '{"version":1,"drafts":{"conv-7":{"text":"words from before","updatedAt":"t"}}}';

    await writeFile(draftsPath, raw, "utf8");

    const scoped = createScopedDraftChannel({
      ledger,
      channel,
      draftsPath,
      archive: (path) => archiveDraftFile(path, DRAFT_HOME_ARCHIVE_SUFFIX),
    });

    await expect(scoped.handleDraftGet("conv-7", scope)).resolves.toEqual({
      text: "words from before",
    });

    expect(channel.drafts.get(`${scope.home}\u0000conv-7`)).toBe("words from before");
    expect(channel.drafts.has("conv-7")).toBe(false);

    const archivePath = `${draftsPath.slice(0, -5)}${DRAFT_HOME_ARCHIVE_SUFFIX}`;

    expect(existsSync(archivePath)).toBe(true);
    // The archive is the recovery path, so it holds the bytes before the move.
    await expect(readFile(archivePath, "utf8")).resolves.toBe(raw);

    // The second read finds the scoped record; nothing is adopted twice.
    await expect(scoped.handleDraftGet("conv-7", scope)).resolves.toEqual({
      text: "words from before",
    });
  });

  it("does not let a different home adopt a legacy draft, even when it reads first", async () => {
    const draftsPath = await storePath();
    const homeA = await homeDirectory("a");
    const owner = canonicalDraftHome(homeA);
    const channel = fakeChannel({ "conv-7": "words from before" });

    // A became ready and recorded the owner, and never opened the draft.
    const ledger = createDraftHomeLedger();
    ledger.ready(homeA);
    claimDraftLegacyOwner(draftsPath, owner);

    // The user switches to B and opens the same id there first.
    const scopeB = ledger.commit(await homeDirectory("b"));
    const scoped = createScopedDraftChannel({
      ledger,
      channel,
      draftsPath,
      archive: (path) => archiveDraftFile(path, DRAFT_HOME_ARCHIVE_SUFFIX),
    });

    await expect(scoped.handleDraftGet("conv-7", scopeB)).resolves.toEqual({ text: null });
    expect(channel.drafts.get("conv-7")).toBe("words from before");
    expect(channel.drafts.has(`${scopeB.home}\u0000conv-7`)).toBe(false);
  });

  it("keeps the owner across a restart, so A adopts later and B still cannot", async () => {
    const draftsPath = await storePath();
    const homeA = await homeDirectory("a");
    const homeB = await homeDirectory("b");
    const channel = fakeChannel({ "conv-7": "words from before" });

    const first = createDraftHomeLedger();
    first.ready(homeA);
    claimDraftLegacyOwner(draftsPath, canonicalDraftHome(homeA));

    // A restart: the ledger is new, the record is the same file.
    const second = createDraftHomeLedger();
    const bootA = second.ready(homeA);
    const scoped = createScopedDraftChannel({
      ledger: second,
      channel,
      draftsPath,
      archive: (path) => archiveDraftFile(path, DRAFT_HOME_ARCHIVE_SUFFIX),
    });

    await expect(scoped.handleDraftGet("conv-7", bootA)).resolves.toEqual({
      text: "words from before",
    });

    const scopeB = second.commit(homeB);

    await expect(scoped.handleDraftGet("conv-7", scopeB)).resolves.toEqual({ text: null });
  });

  it("adopts nothing without an owner record, and leaves the raw entry alone", async () => {
    const draftsPath = await storePath();
    const ledger = createDraftHomeLedger();
    const channel = fakeChannel({ "conv-7": "words from before" });
    const scope = ledger.ready(await homeDirectory("a"));

    const scoped = createScopedDraftChannel({
      ledger,
      channel,
      draftsPath,
      archive: (path) => archiveDraftFile(path, DRAFT_HOME_ARCHIVE_SUFFIX),
    });

    await expect(scoped.handleDraftGet("conv-7", scope)).resolves.toEqual({ text: null });
    expect(channel.drafts.get("conv-7")).toBe("words from before");
  });

  it("takes over several legacy drafts, and keeps each one's text", async () => {
    const draftsPath = await storePath();
    const home = await homeDirectory("a");
    const ledger = createDraftHomeLedger();
    const channel = fakeChannel({
      "conv-1": "first legacy",
      "conv-2": "second legacy",
      default: "legacy default",
    });
    const scope = ledger.ready(home);

    claimDraftLegacyOwner(draftsPath, canonicalDraftHome(home));

    const scoped = createScopedDraftChannel({
      ledger,
      channel,
      draftsPath,
      archive: (path) => archiveDraftFile(path, DRAFT_HOME_ARCHIVE_SUFFIX),
    });

    await expect(scoped.handleDraftGet("conv-1", scope)).resolves.toEqual({ text: "first legacy" });
    await expect(scoped.handleDraftGet("conv-2", scope)).resolves.toEqual({
      text: "second legacy",
    });
    await expect(scoped.handleDraftGet("default", scope)).resolves.toEqual({
      text: "legacy default",
    });

    expect(channel.drafts.has("conv-1")).toBe(false);
    expect(channel.drafts.has("conv-2")).toBe(false);
    expect(channel.drafts.has("default")).toBe(false);
  });

  it("archives once when two first adoptions race for the same raw file", async () => {
    const draftsPath = await storePath();
    const home = await homeDirectory("a");
    const ledger = createDraftHomeLedger();
    const channel = fakeChannel({
      "conv-1": "first legacy",
      "conv-2": "second legacy",
      "conv-3": "third legacy",
      "conv-4": "fourth legacy",
    });
    const scope = ledger.ready(home);
    const raw =
      '{"version":1,"drafts":{"conv-1":{"text":"first legacy"},"conv-2":{"text":"second legacy"},' +
      '"conv-3":{"text":"third legacy"},"conv-4":{"text":"fourth legacy"}}}';

    claimDraftLegacyOwner(draftsPath, canonicalDraftHome(home));
    await writeFile(draftsPath, raw, "utf8");

    const scoped = createScopedDraftChannel({
      ledger,
      channel,
      draftsPath,
      archive: (path) => archiveDraftFile(path, DRAFT_HOME_ARCHIVE_SUFFIX),
    });

    // Different conversations are different keys, so their first reads are not
    // serialised against each other: several adoptions reach the archive at the
    // same time, and every loser's exclusive copy has to read as success. If it
    // did not, that adoption would leave its raw entry behind -- the assertions
    // below are what tells the two behaviours apart.
    const legacy = ["conv-1", "conv-2", "conv-3", "conv-4"] as const;
    const answers = await Promise.all(
      legacy.map((hostKey) => scoped.handleDraftGet(hostKey, scope)),
    );

    expect(answers).toEqual([
      { text: "first legacy" },
      { text: "second legacy" },
      { text: "third legacy" },
      { text: "fourth legacy" },
    ]);

    const key = (hostKey: string): string => `${scope.home}\u0000${hostKey}`;

    expect(channel.drafts.get(key("conv-1"))).toBe("first legacy");
    expect(channel.drafts.get(key("conv-4"))).toBe("fourth legacy");
    for (const hostKey of legacy) expect(channel.drafts.has(hostKey)).toBe(false);

    const archivePath = `${draftsPath.slice(0, -5)}${DRAFT_HOME_ARCHIVE_SUFFIX}`;
    const archives = (await readdir(join(draftsPath, ".."))).filter((name) =>
      name.endsWith(DRAFT_HOME_ARCHIVE_SUFFIX),
    );

    expect(archives).toHaveLength(1);
    // The single archive is the raw file from before either move.
    await expect(readFile(archivePath, "utf8")).resolves.toBe(raw);
  });

  it("finishes an interrupted adoption by clearing the legacy entry later", async () => {
    const draftsPath = await storePath();
    const home = await homeDirectory("a");
    const ledger = createDraftHomeLedger();
    const channel = fakeChannel({ "conv-7": "words from before" });
    const scope = ledger.ready(home);

    claimDraftLegacyOwner(draftsPath, canonicalDraftHome(home));

    const scoped = createScopedDraftChannel({
      ledger,
      channel,
      draftsPath,
      archive: (path) => archiveDraftFile(path, DRAFT_HOME_ARCHIVE_SUFFIX),
    });

    // The write landed and the clear did not (a crash between the two).
    channel.failClear = true;
    await scoped.handleDraftGet("conv-7", scope);

    expect(channel.drafts.has(`${scope.home}\u0000conv-7`)).toBe(true);
    expect(channel.drafts.has("conv-7")).toBe(true);

    channel.failClear = false;
    await scoped.handleDraftGet("conv-7", scope);

    expect(channel.drafts.has("conv-7")).toBe(false);
  });

  it("keeps the legacy draft when the scoped write fails, and retries later", async () => {
    const draftsPath = await storePath();
    const home = await homeDirectory("a");
    const ledger = createDraftHomeLedger();
    const channel = fakeChannel({ "conv-7": "words from before" });
    const scope = ledger.ready(home);

    claimDraftLegacyOwner(draftsPath, canonicalDraftHome(home));

    const scoped = createScopedDraftChannel({
      ledger,
      channel,
      draftsPath,
      archive: (path) => archiveDraftFile(path, DRAFT_HOME_ARCHIVE_SUFFIX),
    });

    channel.failSet = true;
    await expect(scoped.handleDraftGet("conv-7", scope)).resolves.toEqual({
      text: "words from before",
    });
    expect(channel.drafts.get("conv-7")).toBe("words from before");

    channel.failSet = false;
    await expect(scoped.handleDraftGet("conv-7", scope)).resolves.toEqual({
      text: "words from before",
    });
    expect(channel.drafts.has(`${scope.home}\u0000conv-7`)).toBe(true);
    expect(channel.drafts.has("conv-7")).toBe(false);
  });

  it("never overwrites a newer scoped write with an adoption in flight", async () => {
    const draftsPath = await storePath();
    const home = await homeDirectory("a");
    const ledger = createDraftHomeLedger();
    const channel = fakeChannel({ "conv-7": "words from before" });
    const scope = ledger.ready(home);

    claimDraftLegacyOwner(draftsPath, canonicalDraftHome(home));

    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    channel.hold = { key: "conv-7", gate };

    const scoped = createScopedDraftChannel({
      ledger,
      channel,
      draftsPath,
      archive: (path) => archiveDraftFile(path, DRAFT_HOME_ARCHIVE_SUFFIX),
    });

    // The adoption is reading the legacy entry when the reader's next keystroke
    // is written for the same conversation.
    const adoption = scoped.handleDraftGet("conv-7", scope);
    const typed = scoped.handleDraftSet("conv-7", "newer words", scope);

    release();

    await adoption;
    await typed;

    // Whatever the order, the reader's own text is what the scoped key ends with.
    await expect(scoped.handleDraftGet("conv-7", scope)).resolves.toEqual({
      text: "newer words",
    });
  });
});

describe("the archive sidecar", () => {
  it("is re-entrant: an archive left by an earlier run counts as the copy", async () => {
    const draftsPath = await storePath();
    const archivePath = `${draftsPath.slice(0, -5)}${DRAFT_HOME_ARCHIVE_SUFFIX}`;

    await mkdir(join(archivePath, ".."), { recursive: true });
    await writeFile(archivePath, '{"archived":true}', "utf8");

    await expect(archiveDraftFile(draftsPath, DRAFT_HOME_ARCHIVE_SUFFIX)).resolves.toBe(
      archivePath,
    );
    await expect(readFile(archivePath, "utf8")).resolves.toBe('{"archived":true}');
  });

  it("copies the raw file once and keeps the original bytes", async () => {
    const draftsPath = await storePath();
    const raw = '{"version":1,"drafts":{"conv-7":{"text":"raw","updatedAt":"t"}}}';

    await mkdir(join(draftsPath, ".."), { recursive: true });
    await writeFile(draftsPath, raw, "utf8");

    const first = await archiveDraftFile(draftsPath, DRAFT_HOME_ARCHIVE_SUFFIX);

    expect(first).toBe(`${draftsPath.slice(0, -5)}${DRAFT_HOME_ARCHIVE_SUFFIX}`);
    await expect(readFile(first as string, "utf8")).resolves.toBe(raw);

    // A second call returns the same credential instead of failing on EEXIST.
    await expect(archiveDraftFile(draftsPath, DRAFT_HOME_ARCHIVE_SUFFIX)).resolves.toBe(first);
  });

  it("answers a path even when the store file does not exist yet", async () => {
    const draftsPath = await storePath();

    await expect(archiveDraftFile(draftsPath, DRAFT_HOME_ARCHIVE_SUFFIX)).resolves.toBe(
      `${draftsPath.slice(0, -5)}${DRAFT_HOME_ARCHIVE_SUFFIX}`,
    );
  });
});

describe("the owner record", () => {
  it("is written once and never replaced by a later home", async () => {
    const draftsPath = await storePath();
    const first = canonicalDraftHome(await homeDirectory("a"));
    const second = canonicalDraftHome(await homeDirectory("b"));

    expect(claimDraftLegacyOwner(draftsPath, first)).toBe(true);
    expect(claimDraftLegacyOwner(draftsPath, second)).toBe(true);

    expect(readDraftLegacyOwner(draftsPath)).toBe(first);
    expect(existsSync(`${draftsPath.slice(0, -5)}${DRAFT_HOME_OWNER_SUFFIX}`)).toBe(true);
  });

  it("answers null for a record it cannot read, so nothing is adopted", async () => {
    const draftsPath = await storePath();
    const recordPath = `${draftsPath.slice(0, -5)}${DRAFT_HOME_OWNER_SUFFIX}`;

    await mkdir(join(recordPath, ".."), { recursive: true });
    await writeFile(recordPath, "{ not json", "utf8");

    expect(readDraftLegacyOwner(draftsPath)).toBeNull();
  });
});
