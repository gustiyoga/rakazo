import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import type { AntigravityAccount } from "@rakazo/adapters";
import {
  AntigravityAccountError,
  activeAntigravityAccount,
  antigravityAccountEnv,
  antigravityAccountsDir,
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
import {
  isUncheckedAgyUsage,
  loadAgyQuotaCache,
  saveAgyQuotaCache,
  UNCHECKED_AGY_USAGE,
  usageFromCacheEntry,
} from "./agy-quota-cache.js";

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
    /** Stores a reading from disk or a test without starting a CLI run. */
    seed(value: AgyUsage): void {
      if (cached) return;
      cached = { value, expiresAt: now(), generation: 1 };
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
 * caches and also kept in `.quota-cache.json` under the accounts root. A signed-out account is
 * not run, since the CLI would wait for a sign-in. Without account folders this reads the server
 * user's own sign-in, as before accounts existed. An ordinary `get()` never starts the CLI: it
 * returns the memory or disk reading, or "Not checked yet." when neither exists.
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
  let loadedFromDisk = false;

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

  function hydrateFromDisk() {
    if (loadedFromDisk) return;
    loadedFromDisk = true;
    const root = antigravityAccountsDir(env);
    const file = loadAgyQuotaCache(root);
    if (!file) return;
    const folders = listAntigravityAccounts(env);
    if (folders.length === 0) {
      if (file.home) own.seed(usageFromCacheEntry(file.home));
      return;
    }
    const known = new Map(folders.map((folder) => [folder.name, folder]));
    let dropped = file.accounts.length;
    for (const entry of file.accounts) {
      const folder = known.get(entry.name);
      if (!folder) continue;
      readerFor(folder).seed(usageFromCacheEntry(entry));
      dropped -= 1;
    }
    // Folders that no longer exist are not seeded; rewrite the file if any were dropped, or if
    // a leftover home reading would be kept beside real account folders.
    if (dropped > 0 || file.home) persistToDisk();
  }

  function persistToDisk() {
    const root = antigravityAccountsDir(env);
    const folders = listAntigravityAccounts(env);
    if (folders.length === 0) {
      const home = own.peek();
      saveAgyQuotaCache(root, {
        version: 1,
        accounts: [],
        ...(home && !isUncheckedAgyUsage(home)
          ? {
              home: {
                status: home.status,
                entries: home.entries,
                checkedAt: home.fetchedAt,
                message: home.message,
              },
            }
          : {}),
      });
      return;
    }
    const { accounts: listed } = readAgyAccounts(env, folders);
    const accounts = folders.flatMap((folder, index) => {
      const reading = readerFor(folder).peek();
      if (!reading || isUncheckedAgyUsage(reading)) return [];
      const meta = listed[index]!;
      return [
        {
          name: folder.name,
          email: meta.email,
          status: reading.status,
          entries: reading.entries,
          checkedAt: reading.fetchedAt,
          message: reading.message,
        },
      ];
    });
    saveAgyQuotaCache(root, { version: 1, accounts });
  }

  function readCached(): AgyUsage {
    hydrateFromDisk();
    const folders = listAntigravityAccounts(env);
    if (folders.length === 0) return own.peek() ?? UNCHECKED_AGY_USAGE;
    const { accounts: listed, requestedAccount } = readAgyAccounts(env, folders);
    const accounts: AgyAccountUsage[] = [];
    for (const [index, folder] of folders.entries()) {
      const account = listed[index]!;
      if (!folder.signedIn) {
        accounts.push(unsignedReading(account));
        continue;
      }
      const cached = readerFor(folder).peek();
      accounts.push({ ...account, ...(cached ?? UNCHECKED_AGY_USAGE) });
    }
    return usageFromAccounts(accounts, requestedAccount);
  }

  async function refreshAll(): Promise<AgyUsage> {
    hydrateFromDisk();
    const folders = listAntigravityAccounts(env);
    if (folders.length === 0) {
      const value = await own.get(true);
      persistToDisk();
      return value;
    }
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
        const cached = reader.peek();
        if (cached) {
          accounts.push({ ...account, ...cached });
          continue;
        }
      }
      if (ran && gapMs > 0) await sleep(gapMs);
      accounts.push({ ...account, ...(await reader.get(true)) });
      ran = true;
    }
    const usage = usageFromAccounts(accounts, requestedAccount);
    persistToDisk();
    return usage;
  }

  async function getAccount(name: string): Promise<AgyUsage> {
    hydrateFromDisk();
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
      accounts.push({ ...account, ...(cached ?? UNCHECKED_AGY_USAGE) });
    }
    const usage = usageFromAccounts(accounts, requestedAccount);
    persistToDisk();
    return usage;
  }

  return {
    async get(refresh = false): Promise<AgyUsage> {
      if (!refresh) return readCached();
      // Callers share one walk, so a second click does not start another sequence while the
      // first is still going.
      inFlight ??= refreshAll().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
    /** Re-reads one account and returns every account, the others from cache, with no pause. */
    getAccount,
  };
}
