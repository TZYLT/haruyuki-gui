import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { inspectEngineHome } from "./home-discovery-fs.js";

/** Every directory a case created, removed after the case ends. */
const created: string[] = [];

/** A fresh isolated directory; never the machine's real home. */
async function makeHome(prefix = "haruyuki-home-fs-"): Promise<string> {
  const home = await mkdtemp(path.join(tmpdir(), prefix));
  created.push(home);

  return home;
}

afterEach(async () => {
  await Promise.all(
    created.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("observing one candidate home", () => {
  it("reports a path that does not exist as missing", async () => {
    const home = await makeHome();

    await expect(inspectEngineHome(path.join(home, "absent"))).resolves.toEqual({
      entry: "absent",
      accessible: false,
      recognisable: false,
      claimed: false,
    });
  });

  it("reports a plain file as a file rather than as an empty directory", async () => {
    const home = await makeHome();
    const file = path.join(home, "not-a-home");

    await writeFile(file, "x", "utf8");

    await expect(inspectEngineHome(file)).resolves.toEqual({
      entry: "file",
      accessible: false,
      recognisable: false,
      claimed: false,
    });
  });

  it("keeps a new empty directory usable but unrecognised", async () => {
    const home = await makeHome();

    await expect(inspectEngineHome(home)).resolves.toEqual({
      entry: "directory",
      accessible: true,
      recognisable: false,
      claimed: false,
    });
  });

  it("recognises each marker only when it has the kind the engine writes", async () => {
    const expected = [
      ["settings.json", "file"],
      ["sessions.jsonl", "file"],
      ["schedules.json", "file"],
      ["channels", "directory"],
      ["transcripts", "directory"],
      ["worktrees", "directory"],
      ["lc-local-backend", "directory"],
    ] as const;

    for (const [name, kind] of expected) {
      const home = await makeHome(`haruyuki-marker-${name.replaceAll(".", "-")}-`);

      if (kind === "file") {
        await writeFile(path.join(home, name), "", "utf8");
      } else {
        await mkdir(path.join(home, name));
      }

      const observed = await inspectEngineHome(home);

      expect(observed.recognisable, name).toBe(true);
      expect(observed.claimed, name).toBe(false);
    }
  });

  it("does not mistake a same-named pseudo-marker for engine data", async () => {
    const home = await makeHome();

    // A directory where the engine writes a file, and a file where it keeps a
    // data directory: both names match, neither is something the engine wrote.
    await mkdir(path.join(home, "settings.json"));
    await writeFile(path.join(home, "channels"), "", "utf8");
    await writeFile(path.join(home, "settings.json.bak"), "{}", "utf8");

    const observed = await inspectEngineHome(home);

    expect(observed.recognisable).toBe(false);
  });

  it("reports the shared lock directory as an existing claim", async () => {
    const home = await makeHome();

    await mkdir(path.join(home, ".haruyuki-engine-home-lock"));

    const observed = await inspectEngineHome(home);

    expect(observed.claimed).toBe(true);
    expect(observed.entry).toBe("directory");
  });

  it("does not read a plain file with the lock name as an owner", async () => {
    const home = await makeHome();

    await writeFile(path.join(home, ".haruyuki-engine-home-lock"), "{}", "utf8");

    const observed = await inspectEngineHome(home);

    expect(observed.claimed).toBe(false);
  });

  it("follows the filesystem's own case identity for marker names", async () => {
    const home = await makeHome();

    await writeFile(path.join(home, "SETTINGS.JSON"), "{}", "utf8");

    // What the operating system resolves is the answer the engine would get.
    const aliasResolves = await stat(path.join(home, "settings.json")).then(
      () => true,
      () => false,
    );

    await expect(inspectEngineHome(home)).resolves.toMatchObject({
      recognisable: aliasResolves,
    });
  });

  it("tracks a marker read error instead of reporting an empty home", async (context) => {
    const home = await makeHome();

    try {
      await symlink("settings.json", path.join(home, "settings.json"));
    } catch {
      context.skip();
      return;
    }

    // The link points at itself, so `stat` fails with ELOOP. That is not
    // "absent": the directory has an entry this process could not read.
    await expect(inspectEngineHome(home)).resolves.toEqual({
      entry: "directory",
      accessible: false,
      recognisable: false,
      claimed: false,
    });
  });

  it("tracks a claim read error without claiming an owner or an empty home", async (context) => {
    const home = await makeHome();

    await writeFile(path.join(home, "settings.json"), "{}", "utf8");

    try {
      await symlink(".haruyuki-engine-home-lock", path.join(home, ".haruyuki-engine-home-lock"));
    } catch {
      context.skip();
      return;
    }

    const observed = await inspectEngineHome(home);

    expect(observed.recognisable).toBe(true);
    expect(observed.claimed).toBe(false);
    expect(observed.accessible).toBe(false);
  });

  it("rejects a relative path before resolving it against the wrong directory", async () => {
    await expect(inspectEngineHome("relative/home")).rejects.toBeInstanceOf(TypeError);
  });
});
