import { randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  openSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { AgyUsage, AgyUsageEntry } from "@rakazo/contracts";
import { AgyAccountNameSchema, AgyUsageEntrySchema } from "@rakazo/contracts";
import { getLogger } from "@rakazo/logging";

export const AGY_QUOTA_CACHE_FILE = ".quota-cache.json";
/** Larger than a realistic set of quota readings; anything bigger is ignored. */
export const AGY_QUOTA_CACHE_MAX_BYTES = 64 * 1024;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type AgyQuotaCacheEntry = {
  name: string;
  email: string | null;
  status: AgyUsage["status"];
  entries: AgyUsageEntry[];
  checkedAt: string | null;
  message: string | null;
};

export type AgyQuotaCacheHome = {
  status: AgyUsage["status"];
  entries: AgyUsageEntry[];
  checkedAt: string | null;
  message: string | null;
};

export type AgyQuotaCacheFile = {
  version: 1;
  accounts: AgyQuotaCacheEntry[];
  home?: AgyQuotaCacheHome;
};

export const UNCHECKED_AGY_USAGE: AgyUsage = {
  status: "ok",
  entries: [],
  fetchedAt: null,
  message: "Not checked yet.",
};

export function agyQuotaCachePath(root: string): string {
  return join(root, AGY_QUOTA_CACHE_FILE);
}

export function usageFromCacheEntry(entry: AgyQuotaCacheHome): AgyUsage {
  return {
    status: entry.status,
    entries: entry.entries,
    fetchedAt: entry.checkedAt,
    message: entry.message,
  };
}

export function isUncheckedAgyUsage(value: AgyUsage): boolean {
  return (
    value.entries.length === 0 &&
    value.fetchedAt === null &&
    (value.message === null || value.message === UNCHECKED_AGY_USAGE.message)
  );
}

/** Loads the quota cache; missing, unreadable, oversized or corrupt files yield null. */
export function loadAgyQuotaCache(root: string): AgyQuotaCacheFile | null {
  const path = agyQuotaCachePath(root);
  let text: string;
  try {
    const fd = openSync(path, "r");
    try {
      const buf = Buffer.alloc(AGY_QUOTA_CACHE_MAX_BYTES + 1);
      const n = readSync(fd, buf, 0, buf.length, 0);
      if (n === 0 || n > AGY_QUOTA_CACHE_MAX_BYTES) return null;
      text = buf.subarray(0, n).toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
  try {
    const parsed = parseAgyQuotaCache(JSON.parse(text));
    if (!parsed) getLogger().warn("agy quota cache could not be read", { "cache.path": path });
    return parsed;
  } catch {
    getLogger().warn("agy quota cache could not be read", { "cache.path": path });
    return null;
  }
}

/**
 * Writes the quota cache with mode 0600, via a temp file and a rename, so a reader never sees a
 * partial file. Unknown fields are not written. A missing root is skipped.
 */
export function saveAgyQuotaCache(root: string, cache: AgyQuotaCacheFile): void {
  const path = agyQuotaCachePath(root);
  const body = `${JSON.stringify(serializeCache(cache), null, 2)}\n`;
  const next = join(root, `${AGY_QUOTA_CACHE_FILE}.${randomUUID()}`);
  try {
    writeFileSync(next, body, { mode: 0o600 });
    chmodSync(next, 0o600);
    renameSync(next, path);
  } catch (error) {
    try {
      unlinkSync(next);
    } catch {
      // The temp file may already be gone, or never created.
    }
    getLogger().warn("agy quota cache could not be saved", {
      "cache.path": path,
      "error.message": error instanceof Error ? error.message : String(error),
    });
  }
}

export function parseAgyQuotaCache(value: unknown): AgyQuotaCacheFile | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.version !== 1) return null;
  const accounts: AgyQuotaCacheEntry[] = [];
  if (record.accounts !== undefined) {
    if (!Array.isArray(record.accounts)) return null;
    for (const item of record.accounts) {
      const entry = parseAccountEntry(item);
      if (entry) accounts.push(entry);
    }
  }
  const home = record.home === undefined ? undefined : parseHomeEntry(record.home);
  if (record.home !== undefined && !home) return null;
  return home ? { version: 1, accounts, home } : { version: 1, accounts };
}

function parseAccountEntry(value: unknown): AgyQuotaCacheEntry | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const name = AgyAccountNameSchema.safeParse(record.name);
  if (!name.success) return null;
  const home = parseHomeEntry(record);
  if (!home) return null;
  return { name: name.data, email: parseEmail(record.email), ...home };
}

function parseHomeEntry(value: unknown): AgyQuotaCacheHome | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.status !== "ok" && record.status !== "disabled" && record.status !== "error") {
    return null;
  }
  if (!Array.isArray(record.entries)) return null;
  const entries: AgyUsageEntry[] = [];
  for (const item of record.entries) {
    const parsed = AgyUsageEntrySchema.safeParse(item);
    if (parsed.success) entries.push(parsed.data);
  }
  const checkedAt = parseCheckedAt(record.checkedAt);
  if (checkedAt === false) return null;
  const message = parseMessage(record.message);
  if (message === false) return null;
  return { status: record.status, entries, checkedAt, message };
}

function parseEmail(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return null;
  const email = value.trim();
  if (email.length === 0 || email.length > 254 || !EMAIL.test(email)) return null;
  return email;
}

/** `false` means the field is present but unusable, so the entry is dropped. */
function parseCheckedAt(value: unknown): string | null | false {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return false;
  const at = Date.parse(value);
  if (!Number.isFinite(at)) return false;
  return new Date(at).toISOString();
}

function parseMessage(value: unknown): string | null | false {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return false;
  return value;
}

function serializeCache(cache: AgyQuotaCacheFile): AgyQuotaCacheFile {
  const accounts = cache.accounts.map((entry) => ({
    name: entry.name,
    email: entry.email,
    status: entry.status,
    entries: entry.entries.map((item) => ({
      group: item.group,
      limit: item.limit,
      percentRemaining: item.percentRemaining,
      resetsAt: item.resetsAt,
    })),
    checkedAt: entry.checkedAt,
    message: entry.message,
  }));
  if (!cache.home) return { version: 1, accounts };
  return {
    version: 1,
    accounts,
    home: {
      status: cache.home.status,
      entries: cache.home.entries.map((item) => ({
        group: item.group,
        limit: item.limit,
        percentRemaining: item.percentRemaining,
        resetsAt: item.resetsAt,
      })),
      checkedAt: cache.home.checkedAt,
      message: cache.home.message,
    },
  };
}
