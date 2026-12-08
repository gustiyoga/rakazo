-- Local patch: read-only export of bot memory documents for scripts/hindsight/import-memory.mjs.
-- Run inside compose-postgres-1:  psql -At -f export-memory.sql > memory.json
select coalesce(json_agg(row_to_json(t)), '[]'::json) from (
  select d."spaceId" as "spaceId", d."botId" as "botId", b.name as "botName", b."memoryScope" as "memoryScope",
         d.path, d.revision, d."updatedAt" as "updatedAt", d.content
  from memory_documents d join bots b on b.id = d."botId"
  where d.scope = 'bot' and d.path <> 'ARCHIVE.md'
  order by b.name, d.path
) t;
