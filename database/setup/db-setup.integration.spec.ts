/**
 * Integration tests against a REAL, ISOLATED PostgreSQL server.
 *
 * Skipped unless DB_SETUP_IT_ADMIN_URL is set, e.g. for a throwaway container:
 *
 *   docker run --rm -d --name db-setup-it -e POSTGRES_PASSWORD=it -p 55432:5432 postgres:16-alpine
 *   DB_SETUP_IT_ADMIN_URL=postgres://postgres:it@localhost:55432/postgres npm run test:db-setup
 *   docker rm -f db-setup-it
 *
 * Each test creates its own database named db_setup_it_<random> and drops
 * only that database afterwards. Never point this at a shared server.
 * Requires psql and pg_restore/pg_dump on PATH.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';
import { DbConnectionConfig, DbSetupDeps, DbSetupOptions, DumpInfo, runDbSetup } from './db-setup';
import { isCommandAvailable, restoreEnv, runRestore } from './restore';

const ADMIN_URL = process.env.DB_SETUP_IT_ADMIN_URL;
const describeIt = ADMIN_URL ? describe : describe.skip;

jest.setTimeout(60000);

describeIt('db:setup against real PostgreSQL', () => {
  let admin: Client;
  let tmp: string;
  const created: string[] = [];

  beforeAll(async () => {
    admin = new Client({ connectionString: ADMIN_URL });
    await admin.connect();
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'db-setup-it-'));
  });

  afterAll(async () => {
    for (const db of created) {
      await admin.query(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`);
    }
    await admin.end();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  async function freshDatabase(): Promise<DbConnectionConfig> {
    const name = `db_setup_it_${Math.random().toString(36).slice(2, 10)}`;
    await admin.query(`CREATE DATABASE "${name}"`);
    created.push(name);
    const url = new URL(ADMIN_URL);
    return {
      host: url.hostname,
      port: Number(url.port || 5432),
      database: name,
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
    };
  }

  async function sql<T = any>(conn: DbConnectionConfig, text: string): Promise<T[]> {
    const c = new Client(conn);
    await c.connect();
    try {
      return (await c.query(text)).rows;
    } finally {
      await c.end();
    }
  }

  function writeDump(name: string, content: string): DumpInfo {
    const p = path.join(tmp, name);
    fs.writeFileSync(p, content);
    return { path: p, format: 'plain' };
  }

  function setup(conn: DbConnectionConfig, dump: DumpInfo, logs: string[] = []) {
    const options: DbSetupOptions = {
      connection: conn,
      serviceName: 'Notification Service',
      lockTimeoutMs: 30000,
      lockPollIntervalMs: 50,
      knownMigrations: ['Fixture1700000000000'],
    };
    const deps: DbSetupDeps = {
      createClient: (c) => new Client(c),
      locateDump: () => dump,
      isCommandAvailable,
      restore: runRestore,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      log: { info: (m) => logs.push(m), warn: (m) => logs.push(m), error: (m) => logs.push(m) },
    };
    return runDbSetup(options, deps);
  }

  // Test fixtures only: they are NOT the product dump.
  const FIXTURE = `
    CREATE TABLE fixture_items (id int PRIMARY KEY, label text NOT NULL);
    INSERT INTO fixture_items VALUES (1, 'one'), (2, 'two');
    CREATE TABLE migrations (id SERIAL PRIMARY KEY, "timestamp" bigint NOT NULL, name varchar NOT NULL);
    INSERT INTO migrations ("timestamp", name) VALUES (1700000000000, 'Fixture1700000000000');
  `;

  const relations = (conn: DbConnectionConfig) =>
    sql(conn, `SELECT table_schema, table_name FROM information_schema.tables
               WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY 1, 2`);

  it('initializes an empty database from a plain SQL dump', async () => {
    const conn = await freshDatabase();
    const result = await setup(conn, writeDump('ok.sql', FIXTURE));
    expect(result.status).toBe('initialized');
    expect(await sql(conn, 'SELECT count(*)::int AS n FROM fixture_items')).toEqual([{ n: 2 }]);
  });

  it('initializes an empty database from a custom-format dump via pg_restore', async () => {
    const source = await freshDatabase();
    await sql(source, FIXTURE);
    const dumpPath = path.join(tmp, 'fixture.dump');
    execFileSync('pg_dump', ['-Fc', '-f', dumpPath, '--dbname', `dbname='${source.database}'`], {
      env: restoreEnv(source, process.env),
    });
    const target = await freshDatabase();
    const result = await setup(target, { path: dumpPath, format: 'custom' });
    expect(result.status).toBe('initialized');
    expect(await sql(target, 'SELECT count(*)::int AS n FROM fixture_items')).toEqual([{ n: 2 }]);
  });

  it.each([
    ['one table', 'CREATE TABLE "NotificationActions" (id int); INSERT INTO "NotificationActions" VALUES (42);'],
    ['several tables', 'CREATE TABLE a (id int); CREATE TABLE b (id int); INSERT INTO a VALUES (1);'],
    ['a different, older schema', 'CREATE TABLE fixture_items (id int, legacy text); INSERT INTO fixture_items VALUES (7, \'keep\');'],
    ['a table outside public', 'CREATE SCHEMA legacy; CREATE TABLE legacy.t (id int); INSERT INTO legacy.t VALUES (1);'],
  ])('leaves a database with %s completely untouched', async (_label, existing) => {
    const conn = await freshDatabase();
    await sql(conn, existing);
    const before = JSON.stringify(await relations(conn));
    const logs: string[] = [];
    const result = await setup(conn, writeDump('should-not-run.sql', FIXTURE), logs);
    expect(result.status).toBe('skipped');
    expect(JSON.stringify(await relations(conn))).toBe(before);
    expect(logs.join('\n')).toContain('No database changes have been made.');
  });

  it('rolls back completely when the dump fails half-way', async () => {
    const conn = await freshDatabase();
    const dump = writeDump('broken.sql', 'CREATE TABLE created_first (id int);\nTHIS IS NOT SQL;\n');
    await expect(setup(conn, dump)).rejects.toMatchObject({ code: 'RESTORE_FAILED' });
    expect(await relations(conn)).toEqual([]); // nothing left behind
    // ...and a corrected dump can then be applied.
    await expect(setup(conn, writeDump('fixed.sql', FIXTURE))).resolves.toMatchObject({ status: 'initialized' });
  });

  it('is idempotent across repeated runs', async () => {
    const conn = await freshDatabase();
    const dump = writeDump('repeat.sql', FIXTURE);
    expect((await setup(conn, dump)).status).toBe('initialized');
    await sql(conn, "INSERT INTO fixture_items VALUES (3, 'added by the app')");
    expect((await setup(conn, dump)).status).toBe('skipped');
    expect((await setup(conn, dump)).status).toBe('skipped');
    expect(await sql(conn, 'SELECT count(*)::int AS n FROM fixture_items')).toEqual([{ n: 3 }]);
  });

  it('restores only once when runs race, using a real advisory lock', async () => {
    const conn = await freshDatabase();
    // pg_sleep keeps the first restore busy while the others wait on the lock.
    const dump = writeDump('slow.sql', `SELECT pg_sleep(1);\n${FIXTURE}`);
    const results = await Promise.all([setup(conn, dump), setup(conn, dump), setup(conn, dump)]);
    expect(results.filter((r) => r.status === 'initialized')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'skipped')).toHaveLength(2);
    expect(await sql(conn, 'SELECT count(*)::int AS n FROM fixture_items')).toEqual([{ n: 2 }]);
    // Lock released afterwards.
    expect(await sql(conn, "SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory'")).toEqual([{ n: 0 }]);
  });
});
