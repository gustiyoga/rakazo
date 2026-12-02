import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AntigravityAccountError,
  activeAntigravityAccount,
  antigravityAccountEnv,
  antigravityAccountsDir,
  listAntigravityAccounts,
  readActiveAntigravityAccountName,
  readAntigravityAccountEmail,
  setActiveAntigravityAccount,
} from "./accounts.js";

let root: string | undefined;

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

function accountsRoot(accounts: Record<string, boolean>) {
  root = mkdtempSync(join(tmpdir(), "rakazo-agy-accounts-"));
  for (const [name, signedIn] of Object.entries(accounts)) {
    const cli = join(root, name, ".gemini", "antigravity-cli");
    mkdirSync(cli, { recursive: true });
    if (signedIn) writeFileSync(join(cli, "antigravity-oauth-token"), "x");
  }
  return { ANTIGRAVITY_ACCOUNTS_DIR: root } as NodeJS.ProcessEnv;
}

describe("listAntigravityAccounts", () => {
  it("lists account folders by name, with whether each is signed in", () => {
    const env = accountsRoot({ work: false, main: true, "Bad Name": true, ".hidden": true });
    writeFileSync(join(root!, "notes"), "a file, not an account");
    writeFileSync(join(root!, ".quota-cache.json"), '{ "version": 1, "accounts": [] }\n');
    writeFileSync(join(root!, ".active"), "main\n");
    expect(listAntigravityAccounts(env)).toEqual([
      { name: "main", home: join(root!, "main"), signedIn: true, email: undefined },
      { name: "work", home: join(root!, "work"), signedIn: false, email: undefined },
    ]);
  });

  it("has no accounts without a root, and defaults the root to ~/agy-accounts", () => {
    expect(listAntigravityAccounts({ ANTIGRAVITY_ACCOUNTS_DIR: "/nonexistent/agy" })).toEqual([]);
    expect(antigravityAccountsDir({})).toMatch(/agy-accounts$/);
  });
});

describe("activeAntigravityAccount", () => {
  it("runs on the server user's own home while there are no account folders", () => {
    expect(activeAntigravityAccount({ ANTIGRAVITY_ACCOUNTS_DIR: "/nonexistent/agy" })).toEqual({
      kind: "home",
    });
  });

  it("uses the saved account, else the first signed-in one and names the saved one", () => {
    const env = accountsRoot({ a: false, b: true, c: true });
    expect(activeAntigravityAccount(env)).toMatchObject({
      kind: "account",
      account: { name: "b" },
    });
    setActiveAntigravityAccount("c", env);
    expect(readActiveAntigravityAccountName(env)).toBe("c");
    expect(activeAntigravityAccount(env)).toEqual({
      kind: "account",
      account: { name: "c", home: join(root!, "c"), signedIn: true, email: undefined },
    });
    // The saved account signed out: bots keep running on another.
    rmSync(join(root!, "c", ".gemini", "antigravity-cli", "antigravity-oauth-token"));
    expect(activeAntigravityAccount(env)).toMatchObject({
      kind: "account",
      account: { name: "b" },
      requested: "c",
    });
  });

  it("has none when no account folder is signed in", () => {
    const env = accountsRoot({ a: false });
    expect(activeAntigravityAccount(env)).toEqual({ kind: "none" });
  });
});

describe("setActiveAntigravityAccount", () => {
  it("refuses an unknown, invalid or signed-out account and saves nothing", () => {
    const env = accountsRoot({ a: false, b: true });
    for (const name of ["missing", "../b", "a"]) {
      expect(() => setActiveAntigravityAccount(name, env)).toThrow(AntigravityAccountError);
    }
    expect(readActiveAntigravityAccountName(env)).toBeUndefined();
    setActiveAntigravityAccount("b", env);
    expect(readFileSync(join(root!, ".active"), "utf8")).toBe("b\n");
  });
});

describe("antigravityAccountEnv", () => {
  it("runs the CLI with the account folder as HOME and none of the user's XDG folders", () => {
    const env = antigravityAccountEnv(
      { PATH: "/usr/bin", HOME: "/home/me", XDG_CONFIG_HOME: "/home/me/.config" },
      { name: "a", home: "/srv/agy/a", signedIn: true, email: undefined },
    );
    expect(env).toEqual({ PATH: "/usr/bin", HOME: "/srv/agy/a" });
  });
});

describe("readAntigravityAccountEmail", () => {
  function tokenFile(body: string | Buffer) {
    root = mkdtempSync(join(tmpdir(), "rakazo-agy-token-"));
    const file = join(root, "antigravity-oauth-token");
    writeFileSync(file, body);
    return file;
  }

  it("returns only a valid id_token_email and ignores every other field", () => {
    const file = tokenFile(
      JSON.stringify({
        token: "secret-refresh-token",
        auth_method: "oauth-personal",
        id_token_email: "work@example.com",
        access_token: "secret-access-token",
      }),
    );
    expect(readAntigravityAccountEmail(file)).toBe("work@example.com");
  });

  it("returns undefined when the field is missing, the file is unreadable, or JSON is invalid", () => {
    expect(
      readAntigravityAccountEmail(tokenFile(JSON.stringify({ token: "secret" }))),
    ).toBeUndefined();
    expect(readAntigravityAccountEmail("/nonexistent/antigravity-oauth-token")).toBeUndefined();
    expect(readAntigravityAccountEmail(tokenFile("{not-json"))).toBeUndefined();
    expect(readAntigravityAccountEmail(tokenFile(""))).toBeUndefined();
    expect(readAntigravityAccountEmail(tokenFile("[]"))).toBeUndefined();
    expect(
      readAntigravityAccountEmail(tokenFile(JSON.stringify({ id_token_email: 1 }))),
    ).toBeUndefined();
    expect(
      readAntigravityAccountEmail(tokenFile(JSON.stringify({ id_token_email: "not-an-email" }))),
    ).toBeUndefined();
  });

  it("does not parse a sign-in file larger than the size cap", () => {
    const email = "big@example.com";
    const pad = "x".repeat(16 * 1024);
    const file = tokenFile(JSON.stringify({ id_token_email: email, token: pad }));
    expect(readAntigravityAccountEmail(file)).toBeUndefined();
  });

  it("lists the address with the account when the sign-in records one", () => {
    const env = accountsRoot({ main: true });
    writeFileSync(
      join(root!, "main", ".gemini", "antigravity-cli", "antigravity-oauth-token"),
      JSON.stringify({ token: "secret", id_token_email: "main@example.com" }),
    );
    expect(listAntigravityAccounts(env)[0]?.email).toBe("main@example.com");
  });
});
