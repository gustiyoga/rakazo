#!/usr/bin/env node
// Local patch (O VPS): load each bot's existing durable memory, plus the 6 Dec 2026 Grok import
// dry-run lines, into that bot's own Hindsight bank. Uses the same bank ids as Rakazo's Hindsight
// provider (rakazo-<sha256(spaceId)>-<sha256(botId)>), so recall finds them once the bot is enabled.
//
// Export first with apps/api/src/cli/hindsight-export-memory.ts (reads memory through Rakazo's
// database client, so content encrypted at rest is decrypted; a raw SQL export is ciphertext).
// Usage (dry run is the default; add --apply to write):
//   HINDSIGHT_URL=http://127.0.0.1:8888 HINDSIGHT_API_KEY=... node import-memory.mjs \
//     --memory memory.json [--grok new-lines.json] [--bots "Yop VPS Bot,Grok Bot" | --bots all] \
//     [--shared own|team|skip] [--apply]
// Re-running is safe: every item has a fixed document_id (replace) and a fixed operation_id.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const apply = args.includes("--apply");
const base = (process.env.HINDSIGHT_URL || "http://127.0.0.1:8888").replace(/\/+$/, "");
const apiKey = process.env.HINDSIGHT_API_KEY || "";
const memoryFile = opt("memory");
const grokFile = opt("grok");
const botFilter = opt("bots", "");
const sharedMode = opt("shared", "own");
if (!memoryFile || !botFilter) {
  console.error("--memory and --bots are required (use --bots all for every bot)");
  process.exit(2);
}

const sha = (s) => createHash("sha256").update(s).digest("hex");
const teamBank = (spaceId) => `rakazo-${sha(spaceId)}`;
const ownBank = (spaceId, botId) => `${teamBank(spaceId)}-${sha(botId)}`;
const operationUuid = (key) => {
  const h = sha(key);
  const variant = ((Number.parseInt(h.charAt(16), 16) & 3) | 8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

async function api(method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

async function waitFor(bank, operationId) {
  for (let i = 0; i < 360; i++) {
    const op = await api("GET", `/v1/default/banks/${bank}/operations/${operationId}`).catch(
      () => null,
    );
    const status = op?.status;
    if (status === "completed" || status === "failed" || status === "cancelled") return status;
    await new Promise((r) => setTimeout(r, 5_000));
  }
  return "timeout";
}

const docs = JSON.parse(readFileSync(memoryFile, "utf8"));
const encrypted = docs.filter(
  (d) => typeof d.content === "string" && d.content.startsWith("rkz1:"),
);
if (encrypted.length) {
  console.error(
    `${encrypted.length} memory documents are still encrypted (rkz1:); export them with hindsight-export-memory.ts`,
  );
  process.exit(2);
}
const grok = grokFile ? JSON.parse(readFileSync(grokFile, "utf8")) : null;
const bots = new Map();
for (const d of docs) {
  if (!bots.has(d.botId)) bots.set(d.botId, { ...d, docs: [] });
  bots.get(d.botId).docs.push(d);
}
const wanted =
  botFilter === "all"
    ? [...bots.values()]
    : botFilter
        .split(",")
        .map((n) => n.trim())
        .map((n) => [...bots.values()].find((b) => b.botName === n || b.botId === n))
        .filter(Boolean);

const today = "2026-12-06T00:57:49Z"; // when the Grok import data was built
let totalChars = 0;
for (const bot of wanted) {
  const bank = ownBank(bot.spaceId, bot.botId);
  const items = bot.docs.map((d) => ({
    content: d.content,
    context: `Durable memory file ${d.path} that ${bot.botName} kept in Rakazo (revision ${d.revision}).`,
    document_id: `rakazo-import-memory-${sha(d.path).slice(0, 16)}`,
    update_mode: "replace",
    timestamp: new Date(d.updatedAt).toISOString(),
    tags: ["source:rakazo-memory"],
  }));
  const grokLines = grok?.bots?.[bot.botName] ?? [];
  if (grokLines.length) {
    items.push({
      content: grokLines.map((l) => `- ${l}`).join("\n"),
      context: `Facts ${bot.botName} learned earlier on Grok, imported once into Rakazo.`,
      document_id: "rakazo-import-grok-20261206",
      update_mode: "replace",
      timestamp: today,
      tags: ["source:grok-import"],
    });
  }
  const shared = grok?.shared ?? [];
  if (shared.length && sharedMode === "own") {
    items.push({
      content: shared.map((l) => `- ${l}`).join("\n"),
      context: "Shared profile facts about the owner, imported once from Grok.",
      document_id: "rakazo-import-grok-shared-20261206",
      update_mode: "replace",
      timestamp: today,
      tags: ["source:grok-import", "shared-profile"],
    });
  }
  const chars = items.reduce((n, i) => n + i.content.length, 0);
  totalChars += chars;
  console.log(
    `${bot.botName}: bank ${bank.slice(0, 24)}… ${items.length} items, ${chars} chars (~${Math.ceil(chars / 3000)} extraction chunks)`,
  );
  if (!apply) continue;
  const operationId = operationUuid(
    `rakazo-import:${bank}:${items.map((i) => i.document_id + sha(i.content)).join(",")}`,
  );
  await api("POST", `/v1/default/banks/${bank}/memories`, {
    items,
    async: true,
    operation_id: operationId,
  });
  console.log(`  submitted ${operationId}; waiting…`);
  console.log(`  ${await waitFor(bank, operationId)}`);
}
if (grok?.shared?.length && sharedMode === "team" && wanted[0]) {
  const bank = teamBank(wanted[0].spaceId);
  console.log(`shared profile -> team bank ${bank.slice(0, 24)}… ${grok.shared.length} facts`);
  if (apply) {
    const items = [
      {
        content: grok.shared.map((l) => `- ${l}`).join("\n"),
        context: "Shared profile facts about the owner, imported once from Grok.",
        document_id: "rakazo-import-grok-shared-20261206",
        update_mode: "replace",
        timestamp: today,
        tags: ["source:grok-import", "shared-profile"],
      },
    ];
    const operationId = operationUuid(`rakazo-import:${bank}:shared`);
    await api("POST", `/v1/default/banks/${bank}/memories`, {
      items,
      async: true,
      operation_id: operationId,
    });
    console.log(`  ${await waitFor(bank, operationId)}`);
  }
}
console.log(
  `${apply ? "imported" : "dry run"}: ${wanted.length} bots, ${totalChars} chars (~${Math.ceil(totalChars / 3000)} extraction LLM calls + consolidation)`,
);
