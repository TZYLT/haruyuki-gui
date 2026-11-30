/**
 * Tests for the engine token file.
 *
 * Every case builds its own `mkdtemp` directory and the shared `afterEach` only
 * unlinks the two known file names before removing the directory (no recursive
 * removal).
 *
 * The ACL cases are split by platform on purpose: POSIX asserts the exact mode,
 * Windows asserts the real `icacls` output, so a degrading environment fails the
 * "exact" expectation instead of silently passing. The degraded branch is
 * exercised through the documented `applyAcl` test seam, never by replacing the
 * platform command in production code.
 */

import { execFile } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rmdir,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  generateToken,
  isTokenFilePresent,
  removeTokenFile,
  TOKEN_FILE_NAME,
  writeTokenFile,
} from "./token";

/** Kept outside the assertions so `applyAcl` failures are deterministic. */
const runCommand = promisify(execFile);

const tempDirs: string[] = [];

/** Create a tracked temp directory that `afterEach` removes point by point. */
async function createTempDir(prefix = "haruyuki-token-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/** Known final path for a temp directory, without calling the unit under test. */
function tokenPath(dir: string): string {
  return join(dir, TOKEN_FILE_NAME);
}

/**
 * Build the error a filesystem call rejects with.
 *
 * A case that needs "the platform refused" must supply that answer itself: a fake
 * call rejects with this, so the branch under test is reached on every machine
 * instead of only where the local ACLs happen to refuse.
 *
 * @param code the platform error code the fake answers with
 */
function fsError(code: string): NodeJS.ErrnoException {
  const error = new Error(`${code}: produced by this test`) as NodeJS.ErrnoException;

  error.code = code;

  return error;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0).reverse()) {
    for (const name of [TOKEN_FILE_NAME, `${TOKEN_FILE_NAME}.tmp`]) {
      await unlink(join(dir, name)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") {
          throw error;
        }
      });
    }

    await rmdir(dir);
  }

  for (const dir of evidenceDirs.splice(0).reverse()) {
    try {
      for (const name of await readdir(dir)) await unlink(join(dir, name));
      await rmdir(dir);
    } catch (error) {
      // Not a test failure: the tree may inherit a delete denial on this machine.
      // The path is printed so a run that leaves something behind says where.
      console.warn(`token evidence left at ${dir}: ${String(error)}`);
    }
  }
});

describe("generateToken", () => {
  it("returns 64 lowercase hex characters", () => {
    const token = generateToken();

    expect(token).toHaveLength(64);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
  });

  it("returns a different token on every call", () => {
    const tokens = Array.from({ length: 8 }, () => generateToken());

    expect(new Set(tokens).size).toBe(tokens.length);
  });
});

describe("writeTokenFile", () => {
  it("writes the token plus a trailing newline and reports an exact ACL", async () => {
    const dir = await createTempDir();
    const token = generateToken();

    const result = await writeTokenFile(dir, token);

    expect(result.path).toBe(tokenPath(dir));
    expect(result.acl).toBe("exact");
    expect(result.reason).toBeUndefined();

    const content = await readFile(result.path, "utf8");
    expect(content).toBe(`${token}\n`);
    // The engine trims before comparing, so the trimmed value must be the token.
    expect(content.trim()).toBe(token);
  });

  it("leaves no temporary file behind", async () => {
    const dir = await createTempDir();

    await writeTokenFile(dir, generateToken());

    expect(await readdir(dir)).toEqual([TOKEN_FILE_NAME]);
    await expect(isTokenFilePresent(join(dir, `${TOKEN_FILE_NAME}.tmp`))).resolves.toBe(false);
  });

  it("replaces an existing token file without a random suffix", async () => {
    const dir = await createTempDir();
    const firstToken = generateToken();
    const secondToken = generateToken();

    const first = await writeTokenFile(dir, firstToken);
    const second = await writeTokenFile(dir, secondToken);

    expect(second.path).toBe(first.path);
    expect((await readFile(second.path, "utf8")).trim()).toBe(secondToken);
    expect(await readdir(dir)).toEqual([TOKEN_FILE_NAME]);
  });

  it("throws when the target directory does not exist", async () => {
    const dir = await createTempDir();
    const missingDir = join(dir, "missing");

    await expect(writeTokenFile(missingDir, generateToken())).rejects.toThrow();
    await expect(isTokenFilePresent(join(missingDir, TOKEN_FILE_NAME))).resolves.toBe(false);
  });
});

describe("removeTokenFile", () => {
  it("removes the file and tolerates a second removal", async () => {
    const dir = await createTempDir();
    const { path: filePath } = await writeTokenFile(dir, generateToken());

    await expect(isTokenFilePresent(filePath)).resolves.toBe(true);

    await removeTokenFile(filePath);

    await expect(isTokenFilePresent(filePath)).resolves.toBe(false);
    await expect(removeTokenFile(filePath)).resolves.toBeUndefined();
  });

  it("does not delete a directory it is pointed at", async () => {
    const dir = await createTempDir();

    await expect(removeTokenFile(dir)).rejects.toThrow();
    expect((await stat(dir)).isDirectory()).toBe(true);
  });

  it("reports absence for a path that never existed", async () => {
    const dir = await createTempDir();

    await expect(isTokenFilePresent(tokenPath(dir))).resolves.toBe(false);
  });
});

describe("platform ACL", () => {
  it.skipIf(process.platform === "win32")("sets mode 0o600 on POSIX", async () => {
    const dir = await createTempDir();

    const result = await writeTokenFile(dir, generateToken());

    expect(result.acl).toBe("exact");
    const info = await stat(result.path);
    expect(info.mode & 0o777).toBe(0o600);
  });

  it.skipIf(process.platform !== "win32")(
    "grants read access to the current user only on Windows",
    async () => {
      const dir = await createTempDir();

      const result = await writeTokenFile(dir, generateToken());
      expect(result.acl).toBe("exact");

      const { stdout } = await runCommand("icacls", [result.path], { windowsHide: true });
      // Access entries only: the mandatory-integrity label is an inherited label
      // ACE, present even on a hardened file, and it is not a reader.
      const acl = aclOf(stdout);

      // icacls normalizes a bare account name to "MACHINE\\user", so a substring
      // match on the current user is the stable assertion.
      expect(acl).toContain(userInfo().username.toLowerCase());
      // The decisive assertion is the absence of the inherited flag: every ACE
      // that came from the directory carries "(I)", so a file that kept them is
      // not owner-only no matter which account names the localized output uses.
      // A username substring alone would also be satisfied by the temp path the
      // command echoes back.
      expect(acl).not.toContain("(i)");
      // /inheritance:r must remove the directory's inherited groups.
      expect(acl).not.toContain("everyone");
      expect(acl).not.toContain("builtin\\users");
      // The owner keeps DELETE beside READ: without it a second start cannot
      // replace this file, which is the restart this lifecycle has to survive.
      expect(acl).toMatch(/\(r,d\)|\(d,r\)/);
    },
  );

  it.skipIf(process.platform !== "win32")(
    "keeps the ACL exact for a directory with spaces and non-ASCII characters",
    async () => {
      // Escapes keep this source file ASCII while the real path exercises the
      // degraded ACL branch.
      const dir = await createTempDir("haruyuki-token-\u6d4b\u8bd5 ");
      const token = generateToken();

      const result = await writeTokenFile(dir, token);

      expect(result.acl).toBe("exact");
      expect((await readFile(result.path, "utf8")).trim()).toBe(token);

      const { stdout } = await runCommand("icacls", [result.path], { windowsHide: true });
      const acl = aclOf(stdout);

      // Group names stay readable ASCII even when the console encoding mangles
      // the localized path portion of the output.
      // Read is still granted, now beside delete; icacls renders the pair.
      expect(acl).toMatch(/\(r,d\)|\(d,r\)|\(r\)/);
      expect(acl).not.toContain("(i)");
      expect(acl).not.toContain("everyone");
      expect(acl).not.toContain("builtin\\users");
      expect(stdout.toLowerCase()).toContain(userInfo().username.toLowerCase());
    },
  );
});

describe("degraded ACL", () => {
  it("reports degraded with the raw diagnostic when the ACL step fails", async () => {
    const dir = await createTempDir();
    const token = generateToken();

    const result = await writeTokenFile(dir, token, {
      applyAcl: async () => {
        const failure = new Error("account lookup failed") as Error & {
          code: number;
          stderr: string;
        };
        failure.code = 1332;
        failure.stderr = "no-such-user-zzz: no mapping between account names and SIDs.";
        throw failure;
      },
    });

    expect(result.acl).toBe("degraded");
    expect(result.reason).toBeDefined();
    expect(result.reason).toContain("no-such-user-zzz");
    expect(result.reason).toContain("exit 1332");
    // A degraded ACL must not damage the secret itself.
    expect((await readFile(result.path, "utf8")).trim()).toBe(token);
  });

  it("compacts a multi-line diagnostic into one bounded line", async () => {
    const dir = await createTempDir();
    const longStderr = `first line ${"x".repeat(400)}\nsecond line`;

    const result = await writeTokenFile(dir, generateToken(), {
      applyAcl: async () => {
        const failure = new Error("acl failed") as Error & { stderr: string };
        failure.stderr = longStderr;
        throw failure;
      },
    });

    expect(result.acl).toBe("degraded");
    expect(result.reason).toBeDefined();
    expect(result.reason).not.toContain("\n");
    expect(result.reason?.length ?? 0).toBeLessThanOrEqual(303);
  });
});

/** Evidence directories created by this run; cleaned best effort afterwards. */
const evidenceDirs: string[] = [];

/**
 * A directory of this run's own, under the repository-local ignored tree.
 *
 * The name is unique per run on purpose: a previous run's directory can be
 * undeletable on this machine (the tree inherits a delete-child denial), and a
 * fixed name would make the next run fail for a reason that has nothing to do
 * with the code under test. Keeping the path also keeps the two real writes of a
 * restart available for inspection instead of existing only for one assertion.
 *
 * @param name a short case label, used as the name's prefix
 * @returns the new directory, which `afterEach` tries to remove
 */
async function evidenceDir(name: string): Promise<string> {
  const base = resolve("_research", "a2-token-live");

  await mkdir(base, { recursive: true });

  const dir = await mkdtemp(join(base, `${name}-`));
  evidenceDirs.push(dir);

  return dir;
}

/**
 * Deny this account the right to delete any child of `dir`.
 *
 * This is the condition the real profile directory has. With it in place a
 * replace only succeeds when the target file itself grants DELETE, which is the
 * fact these cases grade; without it the parent's delete-child right would hide
 * a missing DELETE on the file.
 *
 * @param dir the directory to constrain
 */
async function denyChildDelete(dir: string): Promise<void> {
  await runCommand("icacls", [dir, "/deny", `${userInfo().username}:(DC)`]);
}

/** @param stdout raw icacls output @returns the ACE lines, without the label line */
function aceLines(stdout: string): string[] {
  return stdout
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "" && !/mandatory label/i.test(line));
}

/** @param stdout raw icacls output @returns the lowercased ACE lines */
function aclOf(stdout: string): string {
  return aceLines(stdout).join("\n").toLowerCase();
}

/** Rewrite one existing file's ACL to the legacy owner-read-only shape. */
async function makeLegacyReadOnly(filePath: string): Promise<void> {
  await runCommand("icacls", [filePath, "/inheritance:r", "/grant:r", `${userInfo().username}:R`]);
}

describe.skipIf(process.platform !== "win32")("windows restart lifecycle", () => {
  it("writes, removes, writes and removes again in the same directory", async () => {
    const dir = await evidenceDir("cycle");

    await unlink(tokenPath(dir)).catch(() => undefined);

    const first = await writeTokenFile(dir, generateToken());

    expect(first.acl).toBe("exact");
    expect((await readFile(first.path, "utf8")).trim()).toHaveLength(64);
    await removeTokenFile(first.path);
    await expect(isTokenFilePresent(first.path)).resolves.toBe(false);

    // The second run is the restart: same path, same directory, no manual step.
    const second = await writeTokenFile(dir, generateToken());

    expect(second.acl).toBe("exact");
    expect((await readFile(second.path, "utf8")).trim()).toHaveLength(64);
    await removeTokenFile(second.path);
    await expect(isTokenFilePresent(second.path)).resolves.toBe(false);

    // No temp file survives either write.
    expect((await readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("replaces a token an older build hardened to read-only", async (context) => {
    const dir = await evidenceDir("legacy-replace");

    await denyChildDelete(dir);

    const target = tokenPath(dir);
    await unlink(target).catch(() => undefined);
    await writeFile(target, "legacy\n", "utf8");
    await makeLegacyReadOnly(target);

    // Control: the old shape really is the restart blocker in this directory.
    // Whether THIS machine refuses the replace is a property of the machine -- a
    // volume without ACLs, or an account that overrides the deny, replaces the
    // file -- so the case reports itself as not applicable there instead of
    // failing. The constructed replace case below grades the repair everywhere.
    const probe = join(dir, "probe.tmp");
    await writeFile(probe, "probe\n", "utf8");

    const refused = await rename(probe, target).then(
      () => false,
      (error: NodeJS.ErrnoException) => error.code === "EPERM" || error.code === "EACCES",
    );

    if (!refused) {
      context.skip();
      return;
    }

    // The probe was only there to prove the blocker; it is not the unit's job.
    await unlink(probe).catch(() => undefined);

    // The unit under test repairs that one file and completes the replace.
    const token = generateToken();
    const result = await writeTokenFile(dir, token);

    expect(result.acl).toBe("exact");
    expect((await readFile(result.path, "utf8")).trim()).toBe(token);

    const { stdout } = await runCommand("icacls", [result.path]);
    const acl = aclOf(stdout);

    expect(acl).toContain(userInfo().username.toLowerCase());
    expect(acl).toMatch(/\(r,d\)|\(d,r\)/);
    expect(acl).not.toContain("(i)");
    expect(acl).not.toContain("everyone");
  });

  it("repairs the target and retries when the replace is blocked", async () => {
    const dir = await createTempDir();
    const token = generateToken();

    // The refusal is produced here, not asked of the ACLs: the first rename
    // answers EPERM the way a legacy read-only target does, the second runs for
    // real. The repair names the TARGET file, never its directory.
    const renames: Array<{ from: string; to: string }> = [];
    const renameFile = vi.fn(async (from: string, to: string) => {
      renames.push({ from, to });

      if (renames.length === 1) throw fsError("EPERM");

      await rename(from, to);
    });
    const harden = vi.fn(async () => undefined);

    const result = await writeTokenFile(dir, token, { applyAcl: harden, rename: renameFile });

    expect(result.acl).toBe("exact");
    expect((await readFile(result.path, "utf8")).trim()).toBe(token);
    expect(renames.map((call) => call.to)).toEqual([result.path, result.path]);
    expect(renames[0]?.from).toContain(".tmp");
    // One call hardens the temporary file, the second one repairs the target.
    expect(harden).toHaveBeenCalledTimes(2);
    expect(harden).toHaveBeenNthCalledWith(2, result.path);
  });

  it("removes a token an older build hardened to read-only", async () => {
    const dir = await evidenceDir("legacy-remove");

    await denyChildDelete(dir);

    const target = tokenPath(dir);
    await unlink(target).catch(() => undefined);
    await writeFile(target, "legacy\n", "utf8");
    await makeLegacyReadOnly(target);

    await removeTokenFile(target);

    await expect(isTokenFilePresent(target)).resolves.toBe(false);
  });

  it("sees a real read-only target refuse the removal", async (context) => {
    const dir = await evidenceDir("legacy-refusal");

    await denyChildDelete(dir);

    const target = tokenPath(dir);
    await writeFile(target, "legacy\n", "utf8");
    await makeLegacyReadOnly(target);

    // Recorded on its own, never as another case's precondition: a volume without
    // ACLs, or an account that overrides the deny, deletes the file, and this
    // machine then has nothing to show. The constructed cases below are the ones
    // that grade the repair.
    const refused = await unlink(target).then(
      () => false,
      (error: NodeJS.ErrnoException) => error.code === "EPERM" || error.code === "EACCES",
    );

    if (!refused) {
      context.skip();
      return;
    }

    // A refused removal leaves the secret in place; that is the state the repair
    // has to handle.
    await expect(isTokenFilePresent(target)).resolves.toBe(true);

    // The file is still undeletable, so hand the delete right back before leaving:
    // otherwise this run's evidence directory cannot be removed either.
    await runCommand("icacls", [target, "/grant:r", `${userInfo().username}:(R,D)`]);
    await unlink(target).catch(() => undefined);
  });

  it("reaches the repair when the first removal is blocked", async () => {
    const dir = await evidenceDir("blocked-removal");
    const target = tokenPath(dir);

    await writeFile(target, "legacy\n", "utf8");

    // The blocked first attempt is produced here: the fake answers EPERM once and
    // every later attempt is the real syscall. No ACL of this machine takes part,
    // so the case grades the repair path and nothing else.
    const attempts: string[] = [];
    let repaired = false;
    const unlinkFile = vi.fn(async (path: string) => {
      attempts.push(path);

      // The fake models the file this case is about: undeletable until something
      // repairs it, so the retry can only succeed once the repair has run.
      if (!repaired) throw fsError("EPERM");

      await unlink(path);
    });
    const repair = vi.fn(async () => {
      repaired = true;
    });

    await expect(removeTokenFile(target, { unlink: unlinkFile, repair })).resolves.toBeUndefined();

    // Without the repair the retry answers EPERM again, so these are the
    // expectations that go red when the repair is taken out of the module.
    expect(repair).toHaveBeenCalledTimes(1);
    expect(repair).toHaveBeenCalledWith(target);
    expect(attempts).toEqual([target, target]);
    await expect(isTokenFilePresent(target)).resolves.toBe(false);
  });

  it("treats a removal that wins during the repair as success", async () => {
    const dir = await evidenceDir("raced-removal");
    const target = tokenPath(dir);

    await writeFile(target, "legacy\n", "utf8");

    // The first attempt is blocked by the fake, the way a legacy read-only file
    // blocks it. The repair below is the other cleaner and removes the REAL file,
    // so the retry meets a genuinely missing path: ENOENT is not simulated, only
    // the refusal is.
    const attempts: string[] = [];
    const unlinkFile = vi.fn(async (path: string) => {
      attempts.push(path);

      if (attempts.length === 1) throw fsError("EPERM");

      await unlink(path);
    });
    const repair = vi.fn(async (path: string) => {
      await unlink(path);
    });

    await expect(removeTokenFile(target, { unlink: unlinkFile, repair })).resolves.toBeUndefined();

    expect(repair).toHaveBeenCalledTimes(1);
    expect(attempts).toEqual([target, target]);
    await expect(isTokenFilePresent(target)).resolves.toBe(false);
  });

  it("lets two writers in one directory finish without losing either secret", async () => {
    const dir = await evidenceDir("race");

    await unlink(tokenPath(dir)).catch(() => undefined);

    const first = generateToken();
    const second = generateToken();
    const settled = await Promise.allSettled([
      writeTokenFile(dir, first),
      writeTokenFile(dir, second),
    ]);

    // Both writes are complete on their own: a rename is atomic, so the file is
    // never a mixture and the loser of the race is not an error.
    expect(settled.map((outcome) => outcome.status)).toEqual(["fulfilled", "fulfilled"]);

    const winner = (await readFile(tokenPath(dir), "utf8")).trim();

    expect([first, second]).toContain(winner);
    expect((await readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});

describe.skipIf(process.platform === "win32")("posix permission failures", () => {
  it("reports the error once, without a repair attempt", async () => {
    const dir = await createTempDir();
    const target = tokenPath(dir);

    await writeFile(target, "legacy\n", "utf8");

    // The refusal is produced here rather than asked of the directory mode: a
    // process allowed to override permissions -- root, most often -- unlinks from
    // a 0o500 directory, and the case would then grade that account.
    const unlinkFile = vi.fn(async () => {
      throw fsError("EACCES");
    });
    const repair = vi.fn(async () => undefined);

    // The original error is what the caller sees; there is no ACL to repair, so
    // a second attempt would only be a second failing syscall.
    await expect(removeTokenFile(target, { unlink: unlinkFile, repair })).rejects.toMatchObject({
      code: "EACCES",
    });
    expect(unlinkFile).toHaveBeenCalledTimes(1);
    expect(repair).not.toHaveBeenCalled();
  });

  it("sees a real directory mode refuse the removal", async (context) => {
    const dir = await createTempDir();
    const target = tokenPath(dir);
    const probe = join(dir, "probe.tmp");
    let refused = false;

    await writeFile(target, "legacy\n", "utf8");
    await writeFile(probe, "probe\n", "utf8");
    await chmod(target, 0o400);
    // Removing the file needs write permission on its directory on POSIX.
    await chmod(dir, 0o500);

    try {
      refused = await unlink(probe).then(
        () => false,
        () => true,
      );
    } finally {
      await chmod(dir, 0o700);
      await unlink(probe).catch(() => undefined);
    }

    // An account that overrides the mode, or a filesystem that ignores it, does
    // not refuse the probe. This machine then cannot show the real failure; the
    // case above is the one that grades the branch.
    if (!refused) {
      context.skip();
      return;
    }

    const repair = vi.fn(async () => undefined);

    await expect(removeTokenFile(target, { repair })).rejects.toMatchObject({
      code: expect.stringMatching(/^(EACCES|EPERM)$/),
    });
    expect(repair).not.toHaveBeenCalled();
  });
});
