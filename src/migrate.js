import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const SCHEMA_DIR = fileURLToPath(new URL('../schema/', import.meta.url));

// Split on lines holding only ";;" so semicolons inside statements are safe.
export function splitStatements(sql) {
  return sql
    .split(/^\s*;;\s*$/m)
    .map((s) => s.replace(/^\s*--.*$/gm, '').trim())
    .filter(Boolean);
}

export async function loadMigrations() {
  const files = (await readdir(SCHEMA_DIR)).filter((f) => f.endsWith('.sql')).sort();
  const out = [];
  for (const file of files) {
    out.push(...splitStatements(await readFile(join(SCHEMA_DIR, file), 'utf8')));
  }
  return out;
}
