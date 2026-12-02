import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import type { AntigravityAccount } from "@rakazo/adapters";
import {
  AntigravityAccountError,
  activeAntigravityAccount,
  antigravityAccountEnv,
  listAntigravityAccounts,
} from "@rakazo/adapters";
import type {
  AgyAccount,
  AgyAccounts,
  AgyAccountUsage,
  AgyUsage,
  AgyUsageEntry,
} from "@rakazo/contracts";
import { getLogger } from "@rakazo/logging";

const RUN_TIMEOUT_MS = 30_000;
const OK_CACHE_MS = 60_000;
const ERROR_CACHE_MS = 10_000;
const MAX_OUTPUT_BYTES = 64 * 1024;
/** Pause between one account's CLI run and the next, so a refresh does not start them together. */
export const AGY_ACCOUNT_GAP_MS = 1_500;

/** Runs the CLI and returns what it printed; replaced in tests. */
export type AgyRunner = (binary: string, account?: AntigravityAccount) => Promise<string>;

export interface AgyUsageSettings {
  /** AGY_BIN: an explicit path to the CLI. */
  binaryPath?: string;
  /** PI_DEFAULT_PROVIDER: the CLI is expected whenever it is antigravity-cli. */
  defaultProvider: string;
  /** An account folder to read, used as the CLI's HOME; unset reads the server user's own. */
  account?: AntigravityAccount;
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The configured path, else `agy` on PATH, else ~/.local/bin/agy; null when none exists. */
export function findAgyBinary(
  binaryPath: string | undefined,
  pathVariable: string | undefined = process.env.PATH,
  home: string = homedir(),
): string | null {
  if (binaryPath) return isExecutable(binaryPath) ? binaryPath : null;
  const candidates = [
    ...(pathVariable ?? "")
      .split(delimiter)
      .filter(Boolean)
      .map((dir) => join(dir, "agy")),
    join(home, ".local", "bin", "agy"),
  ];
  return candidates.find(isExecutable) ?? null;
}

/** Reads lines like `Gemini Models<TAB>Weekly Limit Remaining<TAB>97%<TAB>2026-12-08T15:40:33Z`. */
export function parseAgyUsage(output: string): AgyUsageEntry[] {
  const entries: AgyUsageEntry[] = [];
  for (const line of output.split(/\r?\n/)) {
    const [group, rawLimit, rawPercent, rawReset] = line.split("\t").map((part) => part.trim());
    const percent = /^(\d{1,3}(?:\.\d+)?)\s*%$/.exec(rawPercent ?? "");
    if (!group || !rawLimit || !percent) continue;
    const percentRemaining = Math.min(100, Number(percent[1]));
    const reset = rawReset ? new Date(rawReset) : null;
    entries.push({
      group,
      limit: rawLimit.replace(/\s+Remaining$/i, ""),
      percentRemaining,
      resetsAt: reset && !Number.isNaN(reset.getTime()) ? reset.toISOString() : null,
    });
  }
  return entries;
}

const runAgy: AgyRunner = (binary, account) =>
  new Promise((resolve, reject) => {
    execFile(
      binary,
      ["-p", "/usage"],
      {
        ...(account ? { env: accountProcessEnv(account) } : {}),
        timeout: RUN_TIMEOUT_MS,
        killSignal: "SIGKILL",
        maxBuffer: MAX_OUTPUT_BYTES,
        windowsHide: true,
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });

function accountProcessEnv(account: AntigravityAccount): NodeJS.ProcessEnv {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
  return antigravityAccountEnv(env, account);
}

/** Reads the CLI's quota at most once a minute; callers share one run at a time. */
export function createAgyUsageReader(
  settings: AgyUsageSettings,
  options: { run?: AgyRunner; now?: () => number } = {},
) {
  const run = options.run ?? runAgy;
  const now = options.now ?? Date.now;
  let cached: { value: AgyUsage; expiresAt: number; generation: number } | null = null;
  let inFlight: Promise<AgyUsage> | null = null;

  async function read(): Promise<AgyUsage> {
    const binary = findAgyBinary(settings.binaryPath);
    if (!binary) {
      if (settings.defaultProvider !== "antigravity-cli") {
        return { status: "disabled", entries: [], fetchedAt: null, message: null };
      }
      return {
        status: "error",
        entries: [],
        fetchedAt: null,
        message: "The agy command was not found for the API user.",
      };
    }
    try {
      const entries = parseAgyUsage(await run(binary, settings.account));
      if (entries.length === 0) {
        return {
          status: "error",
          entries: [],
          fetchedAt: new Date(now()).toISOString(),
          message: "agy returned no quota lines. It may need to be signed in.",
        };
      }
      return { status: "ok", entries, fetchedAt: new Date(now()).toISOString(), message: null };
    } catch (error) {
      getLogger().warn("agy usage read failed", {
        "error.message": error instanceof Error ? error.message : String(error),
      });
      return {
        status: "error",
        entries: [],
        fetchedAt: null,
        message: "agy did not answer in time or failed to run.",
      };
    }
  }

  return {
    isFresh(): boolean {
      return Boolean(cached && cached.expiresAt > now());
    },
    isInFlight(): boolean {
      return inFlight !== null;
    },
    /** The last reading, even after its cache has expired; null if this account has not been run. */
    peek(): AgyUsage | null {
      return cached?.value ?? null;
    },
    /** Rises each time a reading is stored, so a walk can tell a mid-walk refresh from an older cache. */
    generation(): number {
      return cached?.generation ?? 0;
    },
    async get(refresh = false): Promise<AgyUsage> {
      if (!refresh && cached && cached.expiresAt > now()) return cached.value;
      inFlight ??= read()
        .then((value) => {
          const ttl = value.status === "error" ? ERROR_CACHE_MS : OK_CACHE_MS;
          cached = {
            value,
            expiresAt: now() + ttl,
            generation: (cached?.generation ?? 0) + 1,
          };
          return value;
        })
        .finally(() => {
          inFlight = null;
        });
      return inFlight;
    },
  };
}

/** The account folders, which one runs every bot's turns, and the saved one when it can't. */
export function readAgyAccounts(
  env: NodeJS.ProcessEnv = process.env,
  folders: AntigravityAccount[] = listAntigravityAccounts(env),
): AgyAccounts {
  const active = activeAntigravityAccount(env, folders);
  const activeName = active.kind === "account" ? active.account.name : undefined;
  return {
    accounts: folders.map(({ name, signedIn, email }) => ({
      name,
      signedIn,
      active: name === activeName,
      email: email ?? null,
    })),
    requestedAccount: active.kind !== "home" && active.requested ? active.requested : null,
  };
}

/**
 * Every account folder's quota, one account at a time, each cached as `createAgyUsageReader`
 * caches. A signed-out account is not run, since the CLI would wait for a sign-in. Without account
 * folders this reads the server user's own sign-in, as before accounts existed.
 */
export function createAgyAccountsUsageReader(
  settings: AgyUsageSettings,
  options: {
    run?: AgyRunner;
    now?: () => number;
    env?: NodeJS.ProcessEnv;
    /** Pause after a CLI run before the next account; tests pass 0. */
    gapMs?: number;
    sleep?: (ms: number) => Promise<void>;
  } = {},
) {
  const env = options.env ?? process.env;
  const gapMs = options.gapMs ?? AGY_ACCOUNT_GAP_MS;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const own = createAgyUsageReader(settings, options);
  const readers = new Map<string, ReturnType<typeof createAgyUsageReader>>();
  const readerFor = (folder: AntigravityAccount) => {
    let reader = readers.get(folder.home);
    if (!reader) {
      reader = createAgyUsageReader({ ...settings, account: folder }, options);
      readers.set(folder.home, reader);
    }
    return reader;
  };
  let inFlight: Promise<AgyUsage> | null = null;

  function usageFromAccounts(
    accounts: AgyAccountUsage[],
    requestedAccount: string | null,
  ): AgyUsage {
    const active = accounts.find((account) => account.active);
    return {
      status: active?.status ?? "error",
      entries: active?.entries ?? [],
      fetchedAt: active?.fetchedAt ?? null,
      message: active ? active.message : "No Antigravity account is signed in.",
      accounts,
      requestedAccount,
    };
  }

  function unsignedReading(account: AgyAccount): AgyAccountUsage {
    return {
      ...account,
      status: "error",
      entries: [],
      fetchedAt: null,
      message: "Not signed in.",
    };
  }

  async function readAll(refresh: boolean): Promise<AgyUsage> {
    const folders = listAntigravityAccounts(env);
    if (folders.length === 0) return own.get(refresh);
    const started = new Map(
      folders
        .filter((folder) => folder.signedIn)
        .map((folder) => [folder.home, readerFor(folder).generation()]),
    );
    const { accounts: listed, requestedAccount } = readAgyAccounts(env, folders);
    const accounts: AgyAccountUsage[] = [];
    let ran = false;
    for (const [index, folder] of folders.entries()) {
      const account = listed[index]!;
      if (!folder.signedIn) {
        accounts.push(unsignedReading(account));
        continue;
      }
      const reader = readerFor(folder);
      // A per-account refresh may already be running, or may have finished since this walk
      // started; share that result instead of starting a second CLI run.
      if (reader.isInFlight()) {
        accounts.push({ ...account, ...(await reader.get(true)) });
        continue;
      }
      if (reader.generation() > (started.get(folder.home) ?? 0)) {
        accounts.push({ ...account, ...(await reader.get(false)) });
        continue;
      }
      const willRun = refresh || !reader.isFresh();
      if (willRun && ran && gapMs > 0) await sleep(gapMs);
      accounts.push({ ...account, ...(await reader.get(refresh)) });
      if (willRun) ran = true;
    }
    return usageFromAccounts(accounts, requestedAccount);
  }

  async function getAccount(name: string): Promise<AgyUsage> {
    const folders = listAntigravityAccounts(env);
    const folder = folders.find((candidate) => candidate.name === name);
    if (!folder) throw new AntigravityAccountError(`There is no Antigravity account "${name}".`);
    const { accounts: listed, requestedAccount } = readAgyAccounts(env, folders);
    const accounts: AgyAccountUsage[] = [];
    for (const [index, current] of folders.entries()) {
      const account = listed[index]!;
      if (!current.signedIn) {
        accounts.push(unsignedReading(account));
        continue;
      }
      const reader = readerFor(current);
      if (current.name === name) {
        accounts.push({ ...account, ...(await reader.get(true)) });
        continue;
      }
      // Other accounts come from cache, even if it has expired; never start a run for them.
      const cached = reader.peek();
      accounts.push({
        ...account,
        ...(cached ?? { status: "ok", entries: [], fetchedAt: null, message: null }),
      });
    }
    return usageFromAccounts(accounts, requestedAccount);
  }

  return {
    async get(refresh = false): Promise<AgyUsage> {
      // Callers share one walk, including an explicit refresh, so a second click does not start
      // another sequence while the first is still going.
      inFlight ??= readAll(refresh).finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
    /** Re-reads one account and returns every account, the others from cache, with no pause. */
    getAccount,
  };
}
