import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostCredentialSource, resolveDeploymentModel } from "../../../models/deployment-model.js";
import { sessionKey } from "../../../runtime/acp/acp-sessions.js";
import { setActiveAntigravityAccount } from "./accounts.js";
import { antigravityAgent } from "./antigravity-agent.js";
import { ANTIGRAVITY_CLI_PROVIDER_ID } from "./provider-id.js";

let root: string | undefined;

afterEach(() => {
  vi.unstubAllEnvs();
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

const turn = { files: "/tmp", instructions: "", toolServer: "rakazo" };

function accountsRoot(accounts: Record<string, boolean>) {
  const dir = mkdtempSync(join(tmpdir(), "rakazo-agy-accounts-"));
  for (const [name, signedIn] of Object.entries(accounts)) {
    const cli = join(dir, name, ".gemini", "antigravity-cli");
    mkdirSync(cli, { recursive: true });
    if (signedIn) writeFileSync(join(cli, "antigravity-oauth-token"), "x");
  }
  vi.stubEnv("ANTIGRAVITY_ACCOUNTS_DIR", dir);
  return dir;
}

describe("antigravityAgent", () => {
  it("turns off every built-in tool and adds Rakazo's instructions to each session", () => {
    expect(
      antigravityAgent.sessionMeta?.({ instructions: "You are Pip.", toolServer: "rakazo" }),
    ).toEqual({
      antigravity: {
        enabledTools: [],
        eagerMcpServers: ["rakazo"],
        systemPrompt: { append: "You are Pip." },
      },
    });
    // A turn without tools has no tool server for the CLI to load.
    expect(antigravityAgent.sessionMeta?.({ instructions: "You are Pip." })).toMatchObject({
      antigravity: { eagerMcpServers: [] },
    });
  });

  it("runs on the server user's own home while there are no account folders", async () => {
    vi.stubEnv("ANTIGRAVITY_ACCOUNTS_DIR", "/nonexistent/agy-accounts");
    const env = { PATH: "/usr/bin", HOME: "/home/me" };
    const launch = await antigravityAgent.launch({ ...turn, env });
    // The CLI ignores GEMINI_HOME, so none is set; it reads $HOME/.gemini.
    expect(launch).toEqual({ args: ["acp"], env });
    expect(antigravityAgent.sessionScope?.()).toBeUndefined();
  });

  it("runs each turn with the active account's folder as HOME", async () => {
    root = accountsRoot({ main: true, work: true });
    const env = { PATH: "/usr/bin", HOME: "/home/me", XDG_CONFIG_HOME: "/home/me/.config" };
    expect((await antigravityAgent.launch({ ...turn, env })).env).toEqual({
      PATH: "/usr/bin",
      HOME: join(root, "main"),
    });
    setActiveAntigravityAccount("work");
    expect(antigravityAgent.sessionScope?.()).toBe("work");
    expect((await antigravityAgent.launch({ ...turn, env })).env.HOME).toBe(join(root, "work"));
    // A turn keyed to an account runs there, even if the switch lands as it starts.
    expect((await antigravityAgent.launch({ ...turn, env, scope: "main" })).env.HOME).toBe(
      join(root, "main"),
    );
  });

  it("refuses to start when no account folder is signed in", async () => {
    root = accountsRoot({ main: false });
    await expect(antigravityAgent.launch({ ...turn, env: { PATH: "/usr/bin" } })).rejects.toThrow(
      "No Antigravity account is signed in",
    );
  });

  it("keeps a chat's session apart per account", () => {
    expect(sessionKey("antigravity-cli", "bot", "chat", "main")).not.toBe(
      sessionKey("antigravity-cli", "bot", "chat", "work"),
    );
    expect(sessionKey("antigravity-cli", "bot", "chat")).toBe(
      JSON.stringify(["antigravity-cli", "bot", "chat"]),
    );
  });

  it("is a deployment model the operator configures with the CLI's own sign-in", () => {
    const model = resolveDeploymentModel({
      PI_DEFAULT_PROVIDER: ANTIGRAVITY_CLI_PROVIDER_ID,
      PI_DEFAULT_CREDENTIALS: "host",
      PI_DEFAULT_MODEL: "gemini-model",
    });

    expect(model).toMatchObject({ configured: true, hostCredentials: true, key: undefined });
    expect(hostCredentialSource(ANTIGRAVITY_CLI_PROVIDER_ID)).toBe("CLI");
  });
});
