// Local patch (O VPS): export bots' durable memory for scripts/hindsight/import-memory.mjs.
// Reads through Rakazo's own database client, so content encrypted at rest comes out as the
// plaintext a run loads. Writes an owner-only JSON file and prints sizes only, never content.
//
// Usage, as the Rakazo user with its environment loaded:
//   tsx src/cli/hindsight-export-memory.ts --out /path/memory.json [--bots "YopBot,Other Bot" | --bots all]
import { existsSync, writeFileSync } from "node:fs";
import { contentKeyProviderFromEnv, unwrapEnvFromKeyManager } from "@rakazo/adapters";
import { MEMORY_ARCHIVE_PATH } from "@rakazo/contracts";
import { createDb, runAsSystem } from "@rakazo/db";
import { loadEnv } from "../env.js";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const out = opt("out");
const bots = opt("bots");
if (!out || !bots) {
  process.stderr.write("--out and --bots are required (use --bots all for every bot)\n");
  process.exit(2);
}
if (existsSync(out)) {
  process.stderr.write(`${out} already exists; refusing to overwrite\n`);
  process.exit(2);
}
const wanted = bots === "all" ? null : bots.split(",").map((name) => name.trim());

await unwrapEnvFromKeyManager();
const env = loadEnv();
const db = createDb(env.databaseUrl, {
  keyProvider: contentKeyProviderFromEnv(),
  encryptContent: env.contentEncryption,
});
try {
  const docs = await runAsSystem("export bot memory for the Hindsight import", () =>
    db.prisma.memoryDocument.findMany({
      where: {
        scope: "bot",
        path: { not: MEMORY_ARCHIVE_PATH },
        ...(wanted ? { bot: { OR: [{ name: { in: wanted } }, { id: { in: wanted } }] } } : {}),
      },
      select: {
        spaceId: true,
        botId: true,
        path: true,
        revision: true,
        updatedAt: true,
        content: true,
        bot: { select: { name: true, memoryScope: true } },
      },
      orderBy: [{ botId: "asc" }, { path: "asc" }],
    }),
  );
  const rows = docs.map((doc) => ({
    spaceId: doc.spaceId,
    botId: doc.botId,
    botName: doc.bot?.name ?? null,
    memoryScope: doc.bot?.memoryScope ?? null,
    path: doc.path,
    revision: doc.revision,
    updatedAt: doc.updatedAt.toISOString(),
    content: doc.content,
  }));
  if (rows.some((row) => row.content.startsWith("rkz1:"))) {
    throw new Error("Memory came back encrypted; check the content key environment.");
  }
  writeFileSync(out, JSON.stringify(rows), { mode: 0o600, flag: "wx" });
  for (const row of rows) {
    process.stdout.write(
      `${row.botName}: ${row.path} rev ${row.revision}, ${row.content.length} chars\n`,
    );
  }
  process.stdout.write(`exported ${rows.length} documents to ${out}\n`);
} finally {
  await db.prisma.$disconnect();
  await db.pool.end();
}
