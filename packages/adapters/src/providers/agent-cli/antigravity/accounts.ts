import { randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Google accounts the Antigravity CLI can run on, one folder each under a root of the operator's.
 * Each folder is the `HOME` the CLI runs with, so its sign-in lives at
 * `<folder>/.gemini/antigravity-cli/antigravity-oauth-token`. The CLI reads its sign-in from
 * `$HOME/.gemini` (or `acp --gemini-dir`); it does not read `GEMINI_HOME`.
 *
 * With no account folders the CLI runs on the server user's own home, as before accounts existed.
 */
export interface AntigravityAccount {
  name: string;
  /** The folder used as the CLI's `HOME`. */
  home: string;
  signedIn: boolean;
  /** The Google account from the sign-in's `id_token_email`, when that field is present and valid. */
  email: string | undefined;
}

export type ActiveAntigravityAccount =
  /** No account folders: the CLI runs on the server user's own home. */
  | { kind: "home" }
  | {
      kind: "account";
      account: AntigravityAccount;
      /** The account saved as active, when it is not the one used (missing or signed out). */
      requested?: string;
    }
  /** Account folders exist but none is signed in. */
  | { kind: "none"; requested?: string };

const TOKEN_PATH = [".gemini", "antigravity-cli", "antigravity-oauth-token"] as const;
const ACTIVE_FILE = ".active";
const NAME = /^[a-z0-9](?:[a-z0-9-]{0,62})$/;
/** Larger than a typical sign-in file; anything bigger is not parsed. */
const TOKEN_MAX_BYTES = 16 * 1024;
/** A conservative address: no spaces, one @, a dotted domain, at most 254 characters. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The Google address in a sign-in file, reading only `id_token_email`. Missing, unreadable,
 * oversized or invalid files, and any other fields, yield undefined. The rest of the file is
 * never returned, logged or kept.
 */
export function readAntigravityAccountEmail(tokenFile: string): string | undefined {
  let text: string;
  try {
    const fd = openSync(tokenFile, "r");
    try {
      const buf = Buffer.alloc(TOKEN_MAX_BYTES + 1);
      const n = readSync(fd, buf, 0, buf.length, 0);
      if (n === 0 || n > TOKEN_MAX_BYTES) return undefined;
      text = buf.subarray(0, n).toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
  return emailFromTokenText(text);
}

function emailFromTokenText(text: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const value = (parsed as Record<string, unknown>).id_token_email;
    if (typeof value !== "string") return undefined;
    const email = value.trim();
    if (email.length === 0 || email.length > 254 || !EMAIL.test(email)) return undefined;
    return email;
  } catch {
    return undefined;
  }
}

export function isAntigravityAccountName(name: string): boolean {
  return NAME.test(name);
}

/** ANTIGRAVITY_ACCOUNTS_DIR, or `~/agy-accounts` of the user the API and worker run as. */
export function antigravityAccountsDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.ANTIGRAVITY_ACCOUNTS_DIR?.trim() || join(homedir(), "agy-accounts");
}

/**
 * Every account folder, in name order. No root, or an unreadable one, means no accounts.
 * Names must start with a lowercase letter or digit, so dotfiles such as `.active` and
 * `.quota-cache.json` are never treated as accounts.
 */
export function listAntigravityAccounts(
  env: NodeJS.ProcessEnv = process.env,
): AntigravityAccount[] {
  const root = antigravityAccountsDir(env);
  let entries: Dirent[];
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && isAntigravityAccountName(entry.name))
    .map((entry) => entry.name)
    .sort()
    .map((name) => {
      const home = join(root, name);
      const token = join(home, ...TOKEN_PATH);
      const signedIn = existsSync(token);
      return {
        name,
        home,
        signedIn,
        email: signedIn ? readAntigravityAccountEmail(token) : undefined,
      };
    });
}

/** The account saved as active, kept in the root so the API and worker share it. */
export function readActiveAntigravityAccountName(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  try {
    const name = readFileSync(join(antigravityAccountsDir(env), ACTIVE_FILE), "utf8").trim();
    return isAntigravityAccountName(name) ? name : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The account every bot's next turn runs on: the saved one while it is signed in, else the first
 * signed-in account, so a sign-out never stops the bots while another account can serve them.
 */
export function activeAntigravityAccount(
  env: NodeJS.ProcessEnv = process.env,
  accounts: AntigravityAccount[] = listAntigravityAccounts(env),
): ActiveAntigravityAccount {
  if (accounts.length === 0) return { kind: "home" };
  const requested = readActiveAntigravityAccountName(env);
  const saved = accounts.find((account) => account.name === requested && account.signedIn);
  if (saved) return { kind: "account", account: saved };
  const first = accounts.find((account) => account.signedIn);
  return first
    ? { kind: "account", account: first, ...(requested ? { requested } : {}) }
    : { kind: "none", ...(requested ? { requested } : {}) };
}

export class AntigravityAccountError extends Error {}

/** Saves the account every bot's next turn runs on; it must exist and be signed in. */
export function setActiveAntigravityAccount(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
): AntigravityAccount {
  const account = isAntigravityAccountName(name)
    ? listAntigravityAccounts(env).find((candidate) => candidate.name === name)
    : undefined;
  if (!account) throw new AntigravityAccountError(`There is no Antigravity account "${name}".`);
  if (!account.signedIn) {
    throw new AntigravityAccountError(`The Antigravity account "${name}" is not signed in.`);
  }
  const root = antigravityAccountsDir(env);
  // Written beside it and renamed over it, so a turn starting meanwhile reads one or the other.
  const next = join(root, `${ACTIVE_FILE}.${randomUUID()}`);
  writeFileSync(next, `${name}\n`, { mode: 0o600 });
  renameSync(next, join(root, ACTIVE_FILE));
  return account;
}

/**
 * The environment the CLI runs with on an account: that folder as `HOME`, and none of the server
 * user's XDG folders, so no other account's settings or sign-in scope reach it.
 */
export function antigravityAccountEnv(
  env: Record<string, string>,
  account: AntigravityAccount,
): Record<string, string> {
  const own: Record<string, string> = { ...env, HOME: account.home };
  for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"]) {
    delete own[name];
  }
  return own;
}
