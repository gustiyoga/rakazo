/**
 * Local patch (O VPS, Hindsight rollout): operator switches read from the environment.
 *
 * RAKAZO_SEMANTIC_MEMORY_BOT_IDS  Comma-separated bot ids allowed to use the Space's semantic memory
 *                                 provider (recall, conversation learning, compaction saves). Unset
 *                                 or empty keeps upstream behaviour: every bot uses it.
 * RAKAZO_MEMORY_RETAIN_BATCH      "true" batches conversation learning: instead of one provider
 *                                 write per turn, a debounced job retains the thread's transcript
 *                                 once the conversation is idle, or every N turns.
 * RAKAZO_MEMORY_RETAIN_IDLE_MS    Idle time before a batch runs (default 15 minutes).
 * RAKAZO_MEMORY_RETAIN_MAX_TURNS  Run the batch right away on every Nth turn (default 10).
 * RAKAZO_MEMORY_ALLOW_PRIVATE_ENDPOINT
 *                                 "true" lets memory providers (only) reach a private/loopback
 *                                 endpoint such as http://127.0.0.1:8888, without also opening
 *                                 MCP servers and model endpoints the way MCP_ALLOW_PRIVATE_ENDPOINT does.
 */

const DEFAULT_IDLE_MS = 15 * 60_000;
const DEFAULT_MAX_TURNS = 10;

function allowedBotIds(): Set<string> | null {
  const raw = process.env.RAKAZO_SEMANTIC_MEMORY_BOT_IDS?.trim();
  if (!raw) return null;
  return new Set(
    raw
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  );
}

/** Whether this bot may use the Space's semantic memory provider at all. */
export function semanticMemoryAllowedForBot(botId: string | null | undefined): boolean {
  const allowed = allowedBotIds();
  if (!allowed) return true;
  return Boolean(botId && allowed.has(botId));
}

export function memoryRetainBatching(): { idleMs: number; maxTurns: number } | null {
  if (process.env.RAKAZO_MEMORY_RETAIN_BATCH !== "true") return null;
  const idle = Number(process.env.RAKAZO_MEMORY_RETAIN_IDLE_MS);
  const turns = Number(process.env.RAKAZO_MEMORY_RETAIN_MAX_TURNS);
  return {
    idleMs: Number.isFinite(idle) && idle >= 10_000 ? idle : DEFAULT_IDLE_MS,
    maxTurns: Number.isInteger(turns) && turns >= 1 ? turns : DEFAULT_MAX_TURNS,
  };
}

/** Memory providers may use private endpoints when either operator flag allows it. */
export function memoryMayUsePrivateEndpoint(mcpAllowPrivateEndpoint?: boolean): boolean {
  return (
    mcpAllowPrivateEndpoint === true ||
    process.env.MCP_ALLOW_PRIVATE_ENDPOINT === "true" ||
    process.env.RAKAZO_MEMORY_ALLOW_PRIVATE_ENDPOINT === "true"
  );
}
