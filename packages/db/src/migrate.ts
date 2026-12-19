import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getSql, type Sql } from "./client";

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");

/** Lists .sql migration files that have not yet been recorded in `_migrations` without mutating the database. */
export async function listPendingMigrations(sql: Sql): Promise<string[]> {
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();
  const [exists] = await sql<{ reg: string | null }[]>`SELECT to_regclass('public._migrations')::text AS reg`;
  if (!exists?.reg) return files;
  const done = new Set((await sql<{ name: string }[]>`SELECT name FROM _migrations`).map((r) => r.name));
  return files.filter((file) => !done.has(file));
}

/** Applies every .sql file in migrations/ once, in name order, each in its own transaction. */
export async function migrate(sql: Sql): Promise<string[]> {
  await sql`CREATE TABLE IF NOT EXISTS _migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
  const done = new Set((await sql<{ name: string }[]>`SELECT name FROM _migrations`).map((r) => r.name));
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();
  const applied: string[] = [];
  for (const file of files) {
    if (done.has(file)) continue;
    const body = await readFile(join(MIGRATIONS_DIR, file), "utf8");
    await sql.begin(async (tx) => {
      await tx.unsafe(body);
      await tx`INSERT INTO _migrations (name) VALUES (${file})`;
    });
    applied.push(file);
  }
  return applied;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const sql = getSql();
  if (process.argv.includes("--check")) {
    listPendingMigrations(sql)
      .then((pending) => {
        console.log(`PENDING=${pending.length}`);
        console.log(pending.length ? `Pending migrations: ${pending.join(", ")}` : "No pending migrations");
        return sql.end();
      })
      .catch(async (err) => {
        console.error(err);
        await sql.end().catch(() => {});
        process.exit(1);
      });
  } else {
    migrate(sql)
      .then((applied) => {
        console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Database is up to date");
        return sql.end();
      })
      .catch(async (err) => {
        console.error(err);
        await sql.end().catch(() => {});
        process.exit(1);
      });
  }
}
