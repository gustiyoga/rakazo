import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import type { AgyUsage, AgyUsageEntry } from "@rakazo/contracts";
import { getLogger } from "@rakazo/logging";

const RUN_TIMEOUT_MS = 30_000;
const OK_CACHE_MS = 60_000;
const ERROR_CACHE_MS = 10_000;
const MAX_OUTPUT_BYTES = 64 * 1024;

/** Runs the CLI and returns what it printed; replaced in tests. */
export type AgyRunner = (binary: string) => Promise<string>;

export interface AgyUsageSettings {
  /** AGY_BIN: an explicit path to the CLI. */
  binaryPath?: string;
  /** PI_DEFAULT_PROVIDER: the CLI is expected whenever it is antigravity-cli. */
  defaultProvider: string;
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

const runAgy: AgyRunner = (binary) =>
  new Promise((resolve, reject) => {
    execFile(
      binary,
      ["-p", "/usage"],
      {
        timeout: RUN_TIMEOUT_MS,
        killSignal: "SIGKILL",
        maxBuffer: MAX_OUTPUT_BYTES,
        windowsHide: true,
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });

/** Reads the CLI's quota at most once a minute; callers share one run at a time. */
export function createAgyUsageReader(
  settings: AgyUsageSettings,
  options: { run?: AgyRunner; now?: () => number } = {},
) {
  const run = options.run ?? runAgy;
  const now = options.now ?? Date.now;
  let cached: { value: AgyUsage; expiresAt: number } | null = null;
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
      const entries = parseAgyUsage(await run(binary));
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
    async get(refresh = false): Promise<AgyUsage> {
      if (!refresh && cached && cached.expiresAt > now()) return cached.value;
      inFlight ??= read()
        .then((value) => {
          const ttl = value.status === "error" ? ERROR_CACHE_MS : OK_CACHE_MS;
          cached = { value, expiresAt: now() + ttl };
          return value;
        })
        .finally(() => {
          inFlight = null;
        });
      return inFlight;
    },
  };
}
