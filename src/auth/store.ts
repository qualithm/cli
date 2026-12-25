import { execFile } from "node:child_process"

import { CliError } from "../envelope.ts"
import { fillText, textsOf } from "../text.ts"

const texts = textsOf("messages-auth")

/** A sign-in as the CLI keeps it: never written to a file, a log or the envelope. */
export type StoredLogin = {
  /** The `qm_oaa_…` access token. */
  accessToken: string
  /** The `qm_oar_…` refresh token; replaced on every refresh. */
  refreshToken: string
  /** When the access token lapses, in milliseconds since the epoch. */
  expiresAt: number
  /** The role granted at consent. */
  scope: string
}

/** Where sign-ins live, one per API origin; the OS secret store by default, tests pass their own. */
export type CredentialStore = {
  /** The sign-in for an API origin, or undefined when there is none. */
  read: (origin: string) => Promise<StoredLogin | undefined>
  /** Saves the sign-in for an API origin, replacing any earlier one. */
  write: (origin: string, login: StoredLogin) => Promise<void>
  /** Removes the sign-in for an API origin; a missing one is not an error. */
  clear: (origin: string) => Promise<void>
}

/** What the secret store runs on; the real OS by default. */
export type SecretHost = {
  platform: NodeJS.Platform
  /** Whether this CLI runs inside its own snap, where only the secret portal is in reach. */
  ownSnap?: boolean
  /** The App Sandbox container this CLI runs in on macOS, such as `com.qualithm.desktop`. */
  container?: string
  /**
   * Runs a command, writing `input` to its stdin, and returns its stdout. Rejects with the
   * process's exit `code` (a number, or `ENOENT` when the command is missing). With `timeoutMs`,
   * a command still running then is stopped and rejects with the code `ETIMEDOUT`.
   */
  run: (
    command: string,
    args: readonly string[],
    input?: string,
    timeoutMs?: number
  ) => Promise<string>
}

/** The name of the snap that carries this CLI. */
const SNAP = "qualithm"

/**
 * The environment `secret-tool` runs in. With `SNAP_NAME` set, libsecret leaves the Secret Service
 * for a file it encrypts with a key from the desktop's secret portal: right inside this CLI's own
 * snap. A terminal that belongs to another snap sets the name too, and there it would hide the
 * sign-in the CLI saved everywhere else.
 *
 * @param env - the CLI's environment
 * @returns the same, without another snap's name
 */
export function secretEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { SNAP_NAME, ...rest } = env
  return SNAP_NAME === SNAP ? env : rest
}

export const defaultSecretHost: SecretHost = {
  platform: process.platform,
  ownSnap: process.env.SNAP_NAME === SNAP,
  container: process.env.APP_SANDBOX_CONTAINER_ID,
  run: async (command, args, input, timeoutMs) =>
    new Promise<string>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const child = execFile(
        command,
        [...args],
        { env: secretEnv(process.env), maxBuffer: 1024 * 1024, windowsHide: true },
        (error, stdout, stderr) => {
          clearTimeout(timer)
          if (error === null) {
            resolve(stdout)
          } else {
            // Node's own message repeats the whole command line; the command's first line says why.
            const [why = ""] = stderr.trim().split(/\r?\n/)
            const message = why === "" ? `${command} exited with ${String(error.code)}` : why
            reject(Object.assign(new Error(message), { code: error.code }))
          }
        }
      )
      if (timeoutMs !== undefined) {
        // Rejects here rather than on the child's close: a grandchild can hold its pipes open.
        timer = setTimeout(() => {
          child.kill()
          child.stdout?.destroy()
          child.stderr?.destroy()
          child.unref()
          const message = `no answer in ${String(timeoutMs / 1000)} seconds`
          reject(Object.assign(new Error(message), { code: "ETIMEDOUT" }))
        }, timeoutMs)
      }
      // A command that exits before reading its stdin closes the pipe; its exit code says why.
      child.stdin?.on("error", () => undefined)
      child.stdin?.end(input ?? "")
    })
}

/** The secret store's service name; the account is the API origin. */
export const SERVICE = "qualithm"
const LABEL = "Qualithm CLI sign-in"

function exitOf(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined
}

function parse(text: string): StoredLogin | undefined {
  const trimmed = text.trim()
  if (trimmed === "") {
    return undefined
  }
  try {
    const value = JSON.parse(trimmed) as Partial<StoredLogin>
    if (
      typeof value.accessToken === "string" &&
      typeof value.refreshToken === "string" &&
      typeof value.expiresAt === "number" &&
      typeof value.scope === "string"
    ) {
      return {
        accessToken: value.accessToken,
        refreshToken: value.refreshToken,
        expiresAt: value.expiresAt,
        scope: value.scope
      }
    }
  } catch {
    // An entry this CLI didn't write reads as no sign-in; logging in again replaces it.
  }
  return undefined
}

function serialize(login: StoredLogin): string {
  return JSON.stringify({
    accessToken: login.accessToken,
    refreshToken: login.refreshToken,
    expiresAt: login.expiresAt,
    scope: login.scope
  })
}

/** An origin is only ever a URL origin; refusing anything else keeps it safe inside a command. */
function checkedOrigin(origin: string): string {
  if (!/^https?:\/\/[A-Za-z0-9.\-[\]:]+$/.test(origin)) {
    throw new CliError(fillText(texts["not-an-api-origin"], { origin }))
  }
  return origin
}

const keychainError =
  (failed: "keychain-read-failed" | "keychain-save-failed" | "keychain-clear-failed") =>
  (error: unknown): CliError =>
    new CliError(
      fillText(texts[failed], {
        reason: String(error instanceof Error ? error.message : error).toLowerCase()
      }),
      "error"
    )
const unreadable = keychainError("keychain-read-failed")
const unwritable = keychainError("keychain-save-failed")
const uncleared = keychainError("keychain-clear-failed")

/**
 * The keychain service name on macOS. A sandboxed app's CLI shares the login keychain with the
 * terminal's, but has a home folder of its own, and with it a refresh lock of its own. Two CLIs that
 * share an entry and not its lock can spend one refresh token twice, which ends the sign-in, so
 * each container has its own entry.
 *
 * @param container - the App Sandbox container, if any
 * @returns the service name, safe inside a `security` command
 */
function macService(container: string | undefined): string {
  return container === undefined || container === ""
    ? SERVICE
    : `${SERVICE}:${container.replaceAll(/[^A-Za-z0-9._-]/g, "-")}`
}

/** macOS: the login keychain, through `security`. Writes go over stdin, never argv. */
function macStore(host: SecretHost): CredentialStore {
  const service = macService(host.container)
  const item = (origin: string): string[] => ["-s", service, "-a", checkedOrigin(origin)]
  return {
    read: async (origin) => {
      try {
        return parse(await host.run("security", ["find-generic-password", ...item(origin), "-w"]))
      } catch (error) {
        // 44 is "not found"; a missing `security` means nothing was ever stored.
        if (exitOf(error) === 44 || exitOf(error) === "ENOENT") {
          return undefined
        }
        throw unreadable(error)
      }
    },
    write: async (origin, login) => {
      const hex = Buffer.from(serialize(login), "utf8").toString("hex")
      const line = `add-generic-password -U -s ${service} -a "${checkedOrigin(origin)}" -l "${LABEL}" -X ${hex}\n`
      try {
        await host.run("security", ["-i"], line)
      } catch (error) {
        throw unwritable(error)
      }
    },
    clear: async (origin) => {
      try {
        await host.run("security", ["delete-generic-password", ...item(origin)])
      } catch (error) {
        if (exitOf(error) !== 44) {
          throw uncleared(error)
        }
      }
    }
  }
}

/**
 * Linux: the Secret Service, through libsecret's `secret-tool`, which reads the secret on stdin. In
 * this CLI's own snap, `secret-tool` keeps an encrypted file in the snap's data folder instead.
 */
function linuxStore(host: SecretHost): CredentialStore {
  const attributes = (origin: string): string[] => ["service", SERVICE, "account", origin]
  return {
    read: async (origin) => {
      try {
        return parse(await host.run("secret-tool", ["lookup", ...attributes(origin)]))
      } catch (error) {
        // 1 is "not found"; no `secret-tool` means nothing was ever stored.
        if (exitOf(error) === 1 || exitOf(error) === "ENOENT") {
          return undefined
        }
        throw unreadable(error)
      }
    },
    write: async (origin, login) => {
      try {
        await host.run(
          "secret-tool",
          ["store", `--label=${LABEL}`, ...attributes(origin)],
          serialize(login)
        )
      } catch (error) {
        if (exitOf(error) === "ENOENT") {
          throw new CliError(texts["secret-tool-missing"], "error")
        }
        if (host.ownSnap === true) {
          throw new CliError(texts["secret-portal-unavailable"], "error")
        }
        throw unwritable(error)
      }
    },
    clear: async (origin) => {
      try {
        await host.run("secret-tool", ["clear", ...attributes(origin)])
      } catch (error) {
        if (exitOf(error) !== "ENOENT") {
          throw uncleared(error)
        }
      }
    }
  }
}

/** The helper's exit code when Windows has no logon session (`ERROR_NO_SUCH_LOGON_SESSION`). */
const NO_LOGON_SESSION = 13

/**
 * Well past the slowest start seen: the first run after a boot took most of a minute, while
 * Windows compiled and scanned the helper. Credential Manager itself answers at once.
 */
const WINDOWS_TIMEOUT_MS = 180_000

const WINDOWS_CREDENTIALS = String.raw`
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
public static class QualithmCredential {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct CREDENTIAL {
    public int Flags; public int Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist;
    public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredWriteW(ref CREDENTIAL credential, int flags);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredReadW(string target, int type, int flags, out IntPtr credential);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredDeleteW(string target, int type, int flags);
  [DllImport("advapi32.dll")]
  static extern void CredFree(IntPtr credential);
  static void Fail(int e) {
    if (e == 1312) Environment.Exit(${String(NO_LOGON_SESSION)});
    throw new Win32Exception(e);
  }
  public static string Read(string target) {
    IntPtr p;
    if (!CredReadW(target, 1, 0, out p)) {
      int e = Marshal.GetLastWin32Error();
      if (e != 1168) Fail(e);
      return "";
    }
    try {
      CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
      byte[] b = new byte[c.CredentialBlobSize];
      Marshal.Copy(c.CredentialBlob, b, 0, b.Length);
      return Encoding.UTF8.GetString(b);
    } finally { CredFree(p); }
  }
  public static void Write(string target, string secret) {
    byte[] b = Encoding.UTF8.GetBytes(secret);
    CREDENTIAL c = new CREDENTIAL();
    c.Type = 1; c.TargetName = target; c.UserName = "qualithm"; c.Persist = 2;
    c.CredentialBlobSize = b.Length; c.CredentialBlob = Marshal.AllocHGlobal(b.Length);
    try {
      Marshal.Copy(b, 0, c.CredentialBlob, b.Length);
      if (!CredWriteW(ref c, 0)) Fail(Marshal.GetLastWin32Error());
    } finally { Marshal.FreeHGlobal(c.CredentialBlob); }
  }
  public static void Delete(string target) {
    if (!CredDeleteW(target, 1, 0)) {
      int e = Marshal.GetLastWin32Error();
      if (e != 1168) Fail(e);
    }
  }
}
`

/**
 * The PowerShell that reads, writes or deletes one Credential Manager entry. The secret
 * arrives on stdin, never in the script, so it never shows on a command line.
 *
 * @param action - what to do
 * @param origin - the API origin the entry is for
 * @returns the arguments for `powershell.exe`
 */
export function windowsArgs(action: "Read" | "Write" | "Delete", origin: string): string[] {
  const target = `${SERVICE}:${checkedOrigin(origin)}`
  const call =
    action === "Read"
      ? `[Console]::Out.Write([QualithmCredential]::Read('${target}'))`
      : action === "Write"
        ? `[QualithmCredential]::Write('${target}', [Console]::In.ReadToEnd())`
        : `[QualithmCredential]::Delete('${target}')`
  // Caught, so the error is its own one line and not PowerShell's report of the whole script.
  const script = `$ErrorActionPreference = 'Stop'\ntry {\nAdd-Type -TypeDefinition @'\n${WINDOWS_CREDENTIALS}\n'@\n${call}\n} catch {\n[Console]::Error.WriteLine($_.Exception.GetBaseException().Message)\nexit 1\n}\n`
  const encoded = Buffer.from(script, "utf16le").toString("base64")
  return ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded]
}

/** Windows: Credential Manager, through PowerShell calling `CredWriteW`/`CredReadW`. */
function windowsStore(host: SecretHost): CredentialStore {
  const call = async (
    action: "Read" | "Write" | "Delete",
    origin: string,
    failed: (error: unknown) => CliError,
    input?: string
  ): Promise<string> => {
    try {
      return await host.run(
        "powershell.exe",
        windowsArgs(action, origin),
        input,
        WINDOWS_TIMEOUT_MS
      )
    } catch (error) {
      if (exitOf(error) === NO_LOGON_SESSION) {
        throw new CliError(
          "this Windows session has no keychain, because it isn't a desktop sign-in: set QUALITHM_API_TOKEN",
          "error"
        )
      }
      if (exitOf(error) === "ETIMEDOUT") {
        throw new CliError(
          "this computer's keychain didn't answer: run the command from a desktop sign-in, or set QUALITHM_API_TOKEN",
          "error"
        )
      }
      throw failed(error)
    }
  }
  return {
    read: async (origin) => parse(await call("Read", origin, unreadable)),
    write: async (origin, login) => {
      await call("Write", origin, unwritable, serialize(login))
    },
    clear: async (origin) => {
      await call("Delete", origin, uncleared)
    }
  }
}

/**
 * The OS secret store: the macOS keychain, the Secret Service on Linux, or Windows Credential
 * Manager. Shared by `qualithm` and `qualithm mcp`.
 *
 * @param host - the OS
 * @returns the store; on another OS, one that holds nothing and refuses to save
 */
export function keychainStore(host: SecretHost = defaultSecretHost): CredentialStore {
  switch (host.platform) {
    case "darwin":
      return macStore(host)
    case "linux":
      return linuxStore(host)
    case "win32":
      return windowsStore(host)
    case "aix":
    case "android":
    case "freebsd":
    case "haiku":
    case "openbsd":
    case "sunos":
    case "cygwin":
    case "netbsd":
      return {
        read: async () => Promise.resolve(undefined),
        write: async () => Promise.reject(new CliError(texts["no-keychain"], "error")),
        clear: async () => Promise.resolve()
      }
  }
}
