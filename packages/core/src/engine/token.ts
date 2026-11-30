/**
 * Engine capability token: generation, atomic write, exact ACL and single-point removal.
 *
 * The engine only accepts a `--ws-token-file <path>` argument, so this module
 * deliberately hands the caller a PATH and never returns a spawn argument list.
 * That is what keeps the secret out of `process.argv`, where any local process
 * could read it.
 *
 * Two failure classes are treated differently on purpose:
 *
 * - A failure to WRITE the token file is thrown. Without a token file the engine
 *   would reject every socket handshake, so the start path must stop here.
 * - A failure to HARDEN the file (chmod / icacls) is not fatal. The token still
 *   works, only its on-disk protection is weaker, so the call succeeds and
 *   reports `acl: "degraded"` with a raw diagnostic for the host to register.
 *   The case this covers is a Windows ACL failure on localized or spaced paths.
 *
 * ## Why the owner keeps DELETE
 *
 * Replacing a file on Windows is a rename whose target already exists, and that
 * needs DELETE on the target. An ACL that grants the owner only read therefore
 * makes the SECOND run of one profile fail with EPERM while the first succeeds --
 * which is exactly what a restart is. The owner is granted `(R,D)`: still only
 * the owner, still no inherited ACEs, plus the right that makes an atomic replace
 * and an honest cleanup possible. A file an older build hardened to read-only is
 * repaired in place before the replace, so an existing installation heals on its
 * next start instead of needing a manual delete.
 */

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, rename, stat, unlink, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { resolve } from "node:path";

/**
 * Fixed file name inside the caller-provided directory.
 *
 * It has no random suffix so the host can delete the known path after the engine
 * exits without having to remember a generated name.
 */
export const TOKEN_FILE_NAME = "engine-token";

/**
 * Temporary sibling prefix used to make the write atomic.
 *
 * The full name carries the process id and a random suffix: two hosts that write
 * into the same directory at the same time must not share one temporary file,
 * because the loser of that race would delete the winner's half-written secret.
 */
const TOKEN_TEMP_FILE_PREFIX = `${TOKEN_FILE_NAME}.`;

/** 32 random bytes rendered as hex: 64 characters, 256 bits of entropy. */
const TOKEN_BYTE_LENGTH = 32;

/** Owner-only read/write on POSIX. */
const POSIX_TOKEN_MODE = 0o600;

/** Upper bound of the diagnostic copied into `TokenFile.reason`. */
const ACL_REASON_LIMIT = 300;

/**
 * Result of {@link writeTokenFile}.
 *
 * `path` is absolute. `acl` is `"exact"` only when the platform ACL step
 * succeeded; `"degraded"` means the file exists and is usable but its effective
 * permissions are whatever the directory gave it. `reason` carries the raw
 * command stderr (or the thrown message) when the ACL step degraded.
 */
export type TokenFile = {
  path: string;
  acl: "exact" | "degraded";
  reason?: string;
};

/**
 * Optional dependency overrides.
 *
 * Production callers pass nothing, so the real platform command and the real
 * rename run. Tests use `applyAcl` to exercise the degraded path deterministically
 * without replacing `icacls` with a fake command inside production code, and
 * `rename` to make the blocked replace happen on purpose instead of hoping the
 * local filesystem refuses one.
 */
export type TokenFileOptions = {
  applyAcl?: (filePath: string) => Promise<void>;
  rename?: (from: string, to: string) => Promise<void>;
};

/**
 * Optional dependency overrides for {@link removeTokenFile}.
 *
 * `repair` exists for the same reason as `TokenFileOptions.applyAcl`: the
 * interesting Windows case is a file that a concurrent cleaner removes while the
 * ACL is being repaired, and a test can produce that deterministically by
 * removing it inside this hook.
 *
 * `unlink` replaces the syscall itself. The branch this function exists for starts
 * with a REMOVAL THAT FAILS, and no test can ask a machine to refuse one -- a
 * filesystem without ACLs, an elevated account or a permissive directory simply
 * deletes the file, and the case would then grade the machine instead of the code.
 * A fake that answers `EPERM` once makes that precondition a fact of the test.
 *
 * Production callers pass nothing.
 */
export type TokenRemovalOptions = {
  repair?: (filePath: string) => Promise<void>;
  unlink?: (filePath: string) => Promise<void>;
};

/** Error shape surfaced by the platform permission command. */
type AclCommandFailure = Error & {
  code?: number | string;
};

/**
 * Generate a fresh capability token.
 *
 * 32 cryptographically random bytes as lowercase hex. Callers must pass the
 * result to {@link writeTokenFile}; it must never be placed on a command line.
 */
export function generateToken(): string {
  return randomBytes(TOKEN_BYTE_LENGTH).toString("hex");
}

/**
 * Write `token` to `<dir>/engine-token` and apply the exact platform ACL.
 *
 * The file is first written beside it under a name unique to this process and
 * attempt, with mode 0o600, and then renamed, so a concurrent reader sees either
 * no file or the complete secret, never a partially written one, and two hosts
 * writing at once cannot delete each other's temporary file. The content is `token + "\n"` because the
 * engine reads it with `readTrimmedSecret`, which trims before comparing.
 *
 * On POSIX the file is chmodded to 0o600. On Windows the inherited ACEs are
 * removed and only the current account is granted read access. An ACL failure
 * degrades the result instead of throwing; a write failure throws.
 *
 * @param dir Existing directory that will hold the token file.
 * @param token Value from {@link generateToken} (or an externally supplied one).
 * @param options Test-only overrides; omit in production.
 */
export async function writeTokenFile(
  dir: string,
  token: string,
  options: TokenFileOptions = {},
): Promise<TokenFile> {
  const filePath = resolve(dir, TOKEN_FILE_NAME);
  const tempPath = resolve(
    dir,
    `${TOKEN_TEMP_FILE_PREFIX}${String(process.pid)}.${randomBytes(6).toString("hex")}.tmp`,
  );

  let acl: TokenFile["acl"] = "exact";
  let reason: string | undefined;

  try {
    // Mode is set at creation so the visible file never spends time with the
    // directory's default (inherited) permissions on POSIX; chmod below makes
    // the mode exact even when the process umask would have masked it.
    await writeFile(tempPath, `${token}\n`, { encoding: "utf8", mode: POSIX_TOKEN_MODE });

    // The ACL is applied to the temporary file, before it has a final name. A
    // rename keeps the file's ACL, so the name `engine-token` never exists with
    // weaker permissions than the result reports -- and the window between the
    // rename and a later hardening call is gone.
    try {
      await (options.applyAcl ?? applyPlatformAcl)(tempPath);
    } catch (error) {
      // Hardening is best effort by contract: the token works, the protection is
      // weaker, and the caller is told so.
      acl = "degraded";
      reason = summarizeAclFailure(error);
    }

    await replaceExisting(
      tempPath,
      filePath,
      options.applyAcl ?? applyPlatformAcl,
      options.rename ?? rename,
    );
  } catch (error) {
    // Best effort: a failed write or rename must not leave a stray temp file.
    await unlink(tempPath).catch(() => undefined);
    throw error;
  }

  return reason === undefined ? { path: filePath, acl } : { path: filePath, acl, reason };
}

/**
 * Rename the temporary file onto the final name, repairing a read-only target.
 *
 * A file written by an older build carries `(R)` without DELETE, and Windows
 * refuses to replace such a target with EPERM. The repair grants the owner the
 * delete right on THAT FILE only -- never on its directory -- and retries the
 * rename once. A target the process cannot repair is reported as the rename's own
 * failure, so the caller sees one error rather than two.
 *
 * @param tempPath the complete, hardened secret waiting for its name
 * @param filePath the final path inside the caller's directory
 * @param harden applies the platform ACL to one path
 * @param renameFile the rename syscall; a test supplies the refusal
 */
async function replaceExisting(
  tempPath: string,
  filePath: string,
  harden: (target: string) => Promise<void>,
  renameFile: (from: string, to: string) => Promise<void>,
): Promise<void> {
  try {
    await renameFile(tempPath, filePath);

    return;
  } catch (error) {
    if (!isReplaceBlockedError(error)) throw error;

    await repairDeleteRight(filePath, harden);
    await renameFile(tempPath, filePath);
  }
}

/**
 * Add the owner's delete right to one existing token file.
 *
 * Best effort: a file that is already gone, or one whose ACL cannot be changed,
 * leaves the caller's next step to report the truth. Only `filePath` is named.
 *
 * @param filePath the token file to repair
 */
async function repairDeleteRight(
  filePath: string,
  harden: (target: string) => Promise<void> = applyPlatformAcl,
): Promise<void> {
  // POSIX has no ACL to repair: the error is the caller's to see, not a command
  // to run. The retried operation reports it again.
  if (process.platform !== "win32") return;

  try {
    await harden(filePath);
  } catch {
    // The retried rename reports the real failure.
  }
}

/**
 * Remove a token file with a single `unlink`.
 *
 * A missing file is not an error: the engine may already have exited and a
 * previous cleanup attempt may have won the race. This intentionally does not
 * recurse, so a wrong path can never delete a directory tree.
 */
export async function removeTokenFile(
  filePath: string,
  options: TokenRemovalOptions = {},
): Promise<void> {
  const removeFile = options.unlink ?? unlink;

  try {
    await removeFile(filePath);

    return;
  } catch (error) {
    if (isMissingFileError(error)) {
      return;
    }

    // Windows is the only platform with a repair for this: a token file hardened
    // by an older build is read-only for its owner and cannot be unlinked. POSIX
    // has no ACL to repair, so the permission error is the answer -- retrying the
    // same call there would only add a second syscall and hide nothing.
    if (!isReplaceBlockedError(error) || process.platform !== "win32") throw error;
  }

  await (options.repair ?? repairDeleteRight)(filePath);

  try {
    await removeFile(filePath);
  } catch (error) {
    // The repair also lets another cleaner win: a file that is gone by the time
    // this call retries is removed, which is what the caller asked for. Only a
    // real failure is reported.
    if (isMissingFileError(error)) return;

    throw error;
  }
}

/**
 * Report whether `filePath` exists and is a regular file.
 *
 * Exposed for tests and for host self-checks; a missing path is `false` rather
 * than an exception so callers can use it as a pure predicate.
 */
export async function isTokenFilePresent(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile();
  } catch (error) {
    if (isMissingFileError(error)) {
      return false;
    }

    throw error;
  }
}

/**
 * Apply the exact ACL for the current platform.
 *
 * Synchronous throws from the Windows branch are turned into rejections by the
 * `async` keyword, so both branches share one failure contract.
 */
async function applyPlatformAcl(filePath: string): Promise<void> {
  if (process.platform === "win32") {
    await applyWindowsAcl(filePath);
    return;
  }

  await chmod(filePath, POSIX_TOKEN_MODE);
}

/**
 * Windows: strip inheritance, then grant read access to the current account only.
 *
 * The account comes from `os.userInfo()` rather than `%USERNAME%`: the command is
 * executed directly (no shell), so the user name is passed as one argv element
 * and survives spaces and localized characters without shell re-parsing.
 */
async function applyWindowsAcl(filePath: string): Promise<void> {
  const user = userInfo().username;

  // `(R,D)`: the owner reads the secret and may replace or remove it. Inheritance
  // is still cut, so no group and no `Everyone` ACE can read the file, and the
  // file's directory is never named.
  await runCommand("icacls", [filePath, "/inheritance:r", "/grant:r", `${user}:(R,D)`]);
}

/**
 * Run a command without a shell and reject with its stderr attached.
 *
 * `windowsHide` keeps a console window from flashing when the host application
 * starts the engine from a GUI process.
 */
function runCommand(command: string, args: string[]): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(command, args, { windowsHide: true }, (error, _stdout, stderr) => {
      if (error === null) {
        resolvePromise();
        return;
      }

      const code = error.code;
      const detail =
        typeof code === "number"
          ? `${command} exited with code ${code}`
          : `${command} failed${typeof code === "string" ? ` (${code})` : ""}`;
      const failure: AclCommandFailure = new Error(detail);

      if (typeof code === "number" || typeof code === "string") {
        failure.code = code;
      }

      // The callback hands stderr separately; attach it so the summary below has
      // the raw diagnostic even when the error message itself is generic.
      (failure as AclCommandFailure & { stderr?: string }).stderr = stderr;
      rejectPromise(failure);
    });
  });
}

/**
 * Turn an ACL failure into one short, single-line reason.
 *
 * Raw stderr wins over the message because it is what the platform command
 * actually said. Whitespace is compacted so the value fits a log line, and the
 * length is capped so a chatty failure cannot bloat the host's error record.
 */
function summarizeAclFailure(error: unknown): string {
  const record = error as { stderr?: unknown; message?: unknown; code?: unknown } | null;
  const stderr = typeof record?.stderr === "string" ? record.stderr : "";
  const message = typeof record?.message === "string" ? record.message : String(error);
  const raw = stderr.trim() === "" ? message : stderr;
  const compact = raw.replace(/\s+/g, " ").trim();
  const code = record?.code;
  const prefix = typeof code === "number" ? `exit ${code}: ` : "";
  const summary = `${prefix}${compact === "" ? "acl command failed" : compact}`;

  return summary.length > ACL_REASON_LIMIT ? `${summary.slice(0, ACL_REASON_LIMIT)}...` : summary;
}

/**
 * True when the platform refused to replace or remove a file it cannot delete.
 *
 * Windows reports the missing DELETE right as EPERM; some filesystems report it
 * as EACCES. Both are the read-only legacy case this module repairs.
 */
function isReplaceBlockedError(error: unknown): boolean {
  const code =
    typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;

  return code === "EPERM" || code === "EACCES";
}

/** True when the error is the platform's "file does not exist" signal. */
function isMissingFileError(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT"
  );
}
