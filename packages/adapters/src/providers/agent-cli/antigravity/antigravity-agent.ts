import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { isPrivateDirectory, privateProfile } from "../../../cli-models/cli-process.js";
import type { AcpAgentDescriptor } from "../../../runtime/acp/acp-agent.js";
import {
  activeAntigravityAccount,
  antigravityAccountEnv,
  listAntigravityAccounts,
} from "./accounts.js";
import { ANTIGRAVITY_CLI_PROVIDER_ID } from "./provider-id.js";

const PROFILE_DIRECTORY = ".rakazo-antigravity";

export const ANTIGRAVITY_SIGN_IN_COMMAND = `agy acp --gemini-dir "$HOME/${PROFILE_DIRECTORY}" --login`;

const NO_SIGNED_IN_ACCOUNT =
  "No Antigravity account is signed in. Sign one in with `agy acp --gemini-dir <account folder>/.gemini --login`.";

/** The account a turn runs on: the one its session was keyed to, or the active one. */
function turnAccount(scope: string | undefined) {
  const accounts = listAntigravityAccounts();
  if (scope) {
    const keyed = accounts.find((account) => account.name === scope && account.signedIn);
    if (keyed) return { kind: "account" as const, account: keyed };
  }
  return activeAntigravityAccount(process.env, accounts);
}

/** The CLI is only started on a profile its user alone can use, and that is not a redirect. */
async function requirePrivate(path: string, label: string): Promise<void> {
  if (!isPrivateDirectory(await lstat(path))) {
    throw new Error(`Make ${label} a private directory before using Antigravity.`);
  }
}

/**
 * The operator signs in through `agy acp --login` using the same profile as the bots (or, with
 * account folders, one folder per Google account). Every session turns off the CLI's built-in
 * tools, loads Rakazo's tool server up front so its calls carry the server's name, and appends
 * Rakazo's instructions to the CLI's system prompt.
 */
export const antigravityAgent: AcpAgentDescriptor = {
  id: ANTIGRAVITY_CLI_PROVIDER_ID,
  label: "Antigravity",
  command: "agy",
  acceptsImages: true,
  notInstalled:
    "The Antigravity CLI is not installed on this server. Install it for the user that runs the Rakazo worker.",
  signIn: `Run \`${ANTIGRAVITY_SIGN_IN_COMMAND}\` as the user that runs the Rakazo worker.`,
  // LOCAL PATCH: with account folders each turn runs on the active account: `--gemini-dir` is
  // that account's `.gemini` (where its sign-in lives) and HOME is the account folder. Without
  // any, it runs on the single `~/.rakazo-antigravity` profile.
  async launch({ env, scope }) {
    const cliBinDir = join(homedir(), ".antigravity", "antigravity", "bin");
    const pathKey =
      process.platform === "win32" && !("PATH" in env) && "Path" in env ? "Path" : "PATH";
    const currentPath = env[pathKey] ?? "";
    const parts = currentPath.split(delimiter).filter(Boolean);
    const nextEnv = parts.includes(cliBinDir)
      ? env
      : { ...env, [pathKey]: [...parts, cliBinDir].join(delimiter) };
    const active = turnAccount(scope);
    if (active.kind === "none") throw new Error(NO_SIGNED_IN_ACCOUNT);
    if (active.kind === "account") {
      const { account } = active;
      await requirePrivate(account.home, `the Antigravity account folder "${account.name}"`);
      const geminiDir = join(account.home, ".gemini");
      if (!(await lstat(geminiDir)).isDirectory()) {
        throw new Error(`The Antigravity account "${account.name}" has no .gemini directory.`);
      }
      // The CLI advertises HTTP MCP support only with a process per session.
      return {
        args: ["acp", "--gemini-dir", geminiDir, "--process-per-session"],
        env: antigravityAccountEnv(nextEnv, account),
      };
    }
    const profile = await privateProfile(PROFILE_DIRECTORY, "Antigravity");
    // The CLI advertises HTTP MCP support only with a process per session.
    return { args: ["acp", "--gemini-dir", profile, "--process-per-session"], env: nextEnv };
  },
  // A chat's session lives in one account's folder, so switching accounts starts a new one.
  sessionScope: () => {
    const active = activeAntigravityAccount();
    return active.kind === "account" ? active.account.name : undefined;
  },
  sessionMeta: ({ instructions, toolServer }) => ({
    antigravity: {
      enabledTools: [],
      eagerMcpServers: toolServer ? [toolServer] : [],
      systemPrompt: { append: instructions },
    },
  }),
  toolCallName: (toolServer, tool) => `${toolServer}_${tool}`,
  // The CLI names a call in its first update's title, prefixed with its MCP server's name.
  // Newer versions also put "mcp_" before a client's server name and older ones do not; the
  // CLI updates itself, so accept both.
  reportedToolName: (update) => {
    const name =
      typeof update.name === "string"
        ? update.name
        : update.sessionUpdate === "tool_call" && typeof update.title === "string"
          ? update.title
          : undefined;
    return name?.replace(/^mcp_/, "");
  },
};
