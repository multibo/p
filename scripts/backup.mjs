// Whole-database backup of pOS (every workspace) to a dated JSON file, and restore into an empty database.
//
//   npm run backup                              writes backups/pos-<time>.json (git-ignored)
//   npm run backup -- --out <file>              writes somewhere else
//   npm run backup -- --restore <file> --yes    loads a backup into an EMPTY database (run `npm run db:migrate` first)
//
// Reads DATABASE_URL_UNPOOLED (the direct connection, port 5432) when set, otherwise DATABASE_URL, from the shell,
// .env.local or .env. The read is one REPEATABLE READ transaction, so every table comes from the same moment.
// Rows are written table by table, so a large database never has to fit in memory twice.
//
// The file holds everything, including sign-in data (password hashes, session hashes) and server secrets, so treat
// it like the database itself: keep it encrypted and off shared drives. Owners can also download their own
// workspace from the app (More → Backup), which leaves sign-in data out.
//
// Restore skips foreign keys and triggers while it loads (session_replication_role = replica), so the order of the
// tables doesn't matter, then moves every identity sequence past the largest id. It refuses to touch a database that
// already has data in it.
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
} from "node:fs";
import { join, relative } from "node:path";
import { once } from "node:events";
import { connect, loadEnv, root } from "./lib/env.mjs";

loadEnv();
const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

/** Tables of the app (everything in the current schema except the migration log). */
async function appTables(sql) {
  const rows = await sql.unsafe(
    `select tablename from pg_tables where schemaname = current_schema() and tablename <> 'pos_migrations' order by tablename`,
  );
  return rows.map((r) => r.tablename);
}

const quote = (name) => `"${String(name).replace(/"/g, '""')}"`;

async function backup() {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const out = flag("--out") ?? join(root, "backups", `pos-${stamp}.json`);
  mkdirSync(join(out, ".."), { recursive: true });
  const sql = await connect();
  const file = createWriteStream(out, { encoding: "utf8", mode: 0o600 });
  const write = async (s) => {
    if (!file.write(s)) await once(file, "drain");
  };
  const counts = {};
  try {
    await sql.begin("isolation level repeatable read read only", async (tx) => {
      const tables = await appTables(tx);
      const [{ logged }] = await tx.unsafe(
        "select to_regclass('pos_migrations') is not null as logged",
      );
      const migration = logged
        ? (await tx.unsafe("select max(name) as m from pos_migrations"))[0].m
        : null;
      await write(
        `{"app":"pOS","kind":"database","version":1,"exportedAt":${JSON.stringify(new Date().toISOString())},` +
          `"migration":${JSON.stringify(migration ?? null)},"tables":{`,
      );
      let firstTable = true;
      for (const t of tables) {
        await write(`${firstTable ? "" : ","}\n${JSON.stringify(t)}:[`);
        firstTable = false;
        let n = 0;
        // A cursor keeps memory flat however big the photo table is.
        await tx
          .unsafe(`select * from ${quote(t)}`)
          .cursor(200, async (rows) => {
            for (const r of rows)
              await write(`${n++ ? "," : ""}\n${JSON.stringify(r)}`);
          });
        await write("]");
        counts[t] = n;
      }
      await write("\n}}\n");
    });
    file.end();
    await once(file, "finish");
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    console.log(
      `Backed up ${total} rows from ${Object.keys(counts).length} tables to ${relative(root, out) || out}`,
    );
    for (const t of [
      "profiles",
      "properties",
      "tenancies",
      "charges",
      "payments",
    ])
      if (t in counts) console.log(`  ${t.padEnd(12)} ${counts[t]}`);
    console.log(
      "Keep it somewhere other than this machine. It contains sign-in data: store it encrypted.",
    );
  } catch (e) {
    file.destroy();
    console.error(`Backup failed: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

async function readJson(path) {
  const chunks = [];
  for await (const c of createReadStream(path)) chunks.push(c);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function restore(path) {
  if (!existsSync(path)) {
    console.error(`No such file: ${path}`);
    process.exit(1);
  }
  if (!args.includes("--yes")) {
    console.error(
      "Restore writes every table. Add --yes to confirm (the database must be empty).",
    );
    process.exit(1);
  }
  const data = await readJson(path);
  if (
    data?.app !== "pOS" ||
    data?.kind !== "database" ||
    typeof data.tables !== "object"
  ) {
    console.error(
      "That isn't a pOS database backup. (An owner's in-app backup is restored from the app: More → Backup.)",
    );
    process.exit(1);
  }
  const sql = await connect();
  try {
    const tables = new Set(await appTables(sql));
    if (!tables.has("charges"))
      throw new Error(
        "The schema isn't there yet. Run `npm run db:migrate` first.",
      );
    for (const t of tables) {
      const [{ any }] = await sql.unsafe(
        `select exists (select 1 from ${quote(t)}) as any`,
      );
      if (any && t !== "app_secrets")
        throw new Error(
          `Table ${t} already has rows. Restore only into an empty database.`,
        );
    }
    let total = 0;
    await sql.begin(async (tx) => {
      await tx.unsafe("set local session_replication_role = replica");
      // Secrets generated on this database's first start give way to the ones in the backup.
      if (data.tables.app_secrets?.length)
        await tx.unsafe("delete from app_secrets");
      for (const [t, rows] of Object.entries(data.tables)) {
        if (!tables.has(t)) {
          console.warn(`  skipped ${t}: not in this schema`);
          continue;
        }
        for (let i = 0; i < rows.length; i += 500) {
          const part = rows.slice(i, i + 500);
          await tx.unsafe(
            `insert into ${quote(t)} overriding system value select * from jsonb_populate_recordset(null::${quote(t)}, $1::jsonb)`,
            [JSON.stringify(part)],
          );
        }
        total += rows.length;
      }
      // Identity columns carry on after the largest restored id.
      const ids = await tx.unsafe(
        `select table_name from information_schema.columns
         where table_schema = current_schema() and column_name = 'id' and is_identity = 'YES'`,
      );
      for (const { table_name } of ids) {
        await tx.unsafe(
          `select setval(pg_get_serial_sequence($1, 'id'), coalesce((select max(id) from ${quote(table_name)}), 0) + 1, false)`,
          [table_name],
        );
      }
    });
    console.log(`Restored ${total} rows from ${relative(root, path) || path}.`);
  } catch (e) {
    console.error(`Restore failed, nothing was written: ${e.message}`);
    if (/session_replication_role/.test(e.message))
      console.error(
        "The database user can't skip triggers. Use the direct connection as the postgres user.",
      );
    process.exitCode = 1;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

const from = flag("--restore");
if (from) await restore(from);
else await backup();
