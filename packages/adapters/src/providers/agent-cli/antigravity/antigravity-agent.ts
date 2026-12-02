import type { AcpAgentDescriptor } from "../../../runtime/acp/acp-agent.js";
import {
  activeAntigravityAccount,
  antigravityAccountEnv,
  listAntigravityAccounts,
} from "./accounts.js";
import { ANTIGRAVITY_CLI_PROVIDER_ID } from "./provider-id.js";

const NO_SIGNED_IN_ACCOUNT =
  "No Antigravity account is signed in. Sign one in with `agy acp --login`, run with that account's folder as HOME.";

/** The account a turn runs on: the one its session was keyed to, or the active one. */
function turnAccount(scope: string | undefined) {
  const accounts = listAntigravityAccounts();
  if (scope) {
    const keyed = accounts.find((account) => account.name === scope && account.signedIn);
    if (keyed) return { kind: "account" as const, account: keyed };
  }
  return activeAntigravityAccount(process.env, accounts);
}

/**
 * The CLI runs `agy acp`, as installed. Rakazo never signs it in or reads its sign-in: the operator
 * signs in once with `agy acp --login`, as the server user or with an account folder as HOME.
 * Every session turns off all of the CLI's built-in tools, loads Rakazo's tool server up front so
 * its calls carry the server's name, and adds Rakazo's instructions to the CLI's system prompt,
 * which is as far as the CLI lets a client change it.
 */
export const antigravityAgent: AcpAgentDescriptor = {
  id: ANTIGRAVITY_CLI_PROVIDER_ID,
  label: "Antigravity",
  command: "agy",
  acceptsImages: true,
  notInstalled:
    "The Antigravity CLI is not installed on this server. Install it for the user that runs the Rakazo worker.",
  signIn: "Run `agy acp --login` in a terminal as the user that runs the Rakazo worker.",
  // The CLI reads its sign-in, settings and sessions from `$HOME/.gemini`. With account folders
  // each turn runs with the active account's folder as HOME; without any it runs on the server
  // user's own home, the sign-in made there with `agy acp --login`.
  async launch({ env, scope }) {
    const active = turnAccount(scope);
    if (active.kind === "home") return { args: ["acp"], env };
    if (active.kind === "none") throw new Error(NO_SIGNED_IN_ACCOUNT);
    return { args: ["acp"], env: antigravityAccountEnv(env, active.account) };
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
  reportedToolName: (update) =>
    typeof update.name === "string"
      ? update.name
      : update.sessionUpdate === "tool_call" && typeof update.title === "string"
        ? update.title
        : undefined,
};
