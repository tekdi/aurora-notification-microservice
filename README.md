# 📚 Aurora Notification Microservice

The Notification Service is designed to efficiently deliver notifications to end users. It supports multiple notification types including SMS, PUSH, and email, ensuring that users are informed promptly and through their preferred communication channel. This service is essential for keeping users engaged and informed about various events and activities within an application or system. To send notifications, we first create NotificationAction and NotificationActionTemplate to store notification actions and their template configuration respectively. These maintain details such as title, status, key, types of notification with its configuration [subject,body], created and updated timestamps, and more. Once these are set up, the system can handle notification requests, determine the appropriate adapter to use, log the results, and provide a unified response to the client.

## 🏗️ Architecture

### **Technology Stack**
- **Framework**: NestJS (Node.js)
- **Language**: TypeScript
- **Database**: PostgreSQL with TypeORM
- **Documentation**: Swagger/OpenAPI
- **Testing**: Jest

## 📦 Installation

### **Prerequisites**
- **Node.js** 22 (the version the Docker image uses) and npm. Newer versions such as Node 26 fail at startup.
- **PostgreSQL** v12 or higher, with these **manual prerequisites** (a DBA or developer does them; `db:setup` never creates databases or users):
  - an **existing, empty database** for this service;
  - a PostgreSQL user that can connect to it and create tables, sequences, indexes and other objects in it.
- **PostgreSQL client tools** on your `PATH`, used only by `npm run db:setup`:
  - `psql` for a plain SQL dump,
  - `pg_restore` for a custom, tar or directory dump.

  Use a client version **equal to or newer than the PostgreSQL version that produced the dump**. Install them with `sudo apt install postgresql-client` (Debian/Ubuntu), `brew install libpq` (macOS) or the PostgreSQL installer (Windows). Check with `psql --version` / `pg_restore --version`.
- **RabbitMQ** (required: the service does not start without it; see "Run RabbitMQ locally" below)

### **First-time setup**
```bash
# Clone the repository
git clone https://github.com/tekdi/aurora-notification-microservice.git
cd aurora-notification-microservice

# Install dependencies
npm install --force

# Create your environment file, then set the POSTGRES_* values (and the others you need)
cp .env.example .env

# Initialize the database (one time only)
# Until the product dump is committed in database/init/, run this instead: npm run migration:run
npm run db:setup

# Start the service
npm run start:dev

# In another terminal, once the service is up: add the Aurora notification templates
./scripts/seed-aurora-templates.sh http://localhost:4000
```

The template script adds the messages the user service and frontend send (OTP, password reset, and learner and facilitator account created). Without them, those messages fail with "template not found". Edit the texts in the script before running it if you need different wording.

### **Subsequent starts**
```bash
npm run start:dev
```
You do **not** need to run `npm run db:setup` again. Running it again is safe: it detects the existing tables and makes no changes.

## 🗄️ Database setup (`npm run db:setup`)

`db:setup` initializes an **empty** PostgreSQL database from the product database dump (schema + default records). It is meant for **first-time initialization only**. It is a separate, explicit command: the application never imports the dump, runs migrations or synchronizes the schema on startup (`synchronize` stays `false`).

> **Safety rule:** `db:setup` may create state in an empty database, but it never modifies or destroys existing state. It never drops, truncates, alters, repairs, re-creates, migrates or seeds an existing database. The only statements it sends, apart from the restore itself, are read-only catalog queries and advisory-lock calls.

It uses the same connection settings as the application and TypeORM (`POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_DATABASE`, `POSTGRES_USERNAME`, `POSTGRES_PASSWORD`, read through `data-source.ts`).

### What it does
1. Validates the `POSTGRES_*` environment variables. `POSTGRES_PORT` is optional and defaults to `5432`.
2. Connects to the database.
3. Looks for existing application tables. **If any exist, it stops here and changes nothing.**
4. Validates the dump and checks that `psql` / `pg_restore` is installed.
5. Takes a PostgreSQL advisory lock so that only one `db:setup` runs at a time against the database, then **checks again for existing tables**.
6. Restores the dump in a **single transaction**: either everything is imported or nothing is.
7. Verifies that tables were created and reports the state of the TypeORM migration history.

### ⚠️ Existing databases are never modified
If the database contains **even one** application table or view, in **any** non-system schema (not only `public`), `db:setup` skips initialization completely:

```text
Checking existing database tables...
Existing application tables detected:
  - public.NotificationActions

Database already contains tables.
Skipping initialization to protect existing data.

No database changes have been made.
```

This also applies when the database is only partially initialized, is missing some tables, has a different or older schema, contains unexpected tables, or contains only the `migrations` table. In all of these cases `db:setup` does not import the dump, create or alter tables, run migrations or seeds, insert, update or delete records, or drop or truncate anything.

**Partially initialized or outdated databases need manual DBA intervention.** A DBA decides how to bring them up to date (for example with reviewed TypeORM migrations) or whether to start again with a new empty database. `db:setup` will not attempt it.

These are not counted as application tables: PostgreSQL system schemas (`pg_catalog`, `information_schema`, `pg_toast*`, `pg_temp_*`) and tables owned by extensions (for example PostGIS `spatial_ref_sys`).

To initialize from scratch, point `POSTGRES_DATABASE` at a **new empty database** that you created yourself. `db:setup` never drops or resets a database.

### Database dump
| | |
|---|---|
| Location | `database/init/` |
| Expected name | exactly **one** of `init-db.sql`, `init-db.dump`, `init-db.tar` or the directory `init-db/` |
| Supported formats | plain SQL (restored with `psql`), custom `-Fc`, tar `-Ft` or directory `-Fd` (restored with `pg_restore`) |
| Format detection | automatic, from the file contents (`PGDMP` header = custom, tar header = tar, directory with `toc.dat` = directory, anything else = plain SQL) |

> The product dump is maintained separately and is **not yet committed**. Until it is added, `npm run db:setup` on an empty database fails with a "Database dump not found" error and changes nothing.

**Testing a dump.** Follow [docs/db-setup-testing.md](docs/db-setup-testing.md) to try a dump end to end against a throwaway PostgreSQL, and report the results.

**Producing or replacing the dump.** No code change is needed. Put the new file in `database/init/` under one of the expected names and remove the old one: if more than one candidate exists, `db:setup` refuses to guess. Recommended commands:

```bash
# Custom format (recommended: compressed, restored with pg_restore)
pg_dump --format=custom --no-owner --no-privileges -d <source_db> -f database/init/init-db.dump

# or plain SQL (restored with psql)
pg_dump --format=plain --no-owner --no-privileges -d <source_db> -f database/init/init-db.sql
```

Dump requirements:
- It must contain the **schema and the default records** of a single database. Do not use `--create` or `--clean`, and use `pg_dump`, not `pg_dumpall`.
- It must be restorable in **one transaction**. Avoid `CREATE INDEX CONCURRENTLY`, `\connect` and other statements that cannot run inside a transaction block.
- Plain SQL dumps must not be gzip-compressed.
- It should include the TypeORM `migrations` table and its rows (see below).

`pg_restore` is run with `--no-owner --no-privileges`, so restored objects belong to `POSTGRES_USERNAME`. A plain SQL dump is executed exactly as written, so produce it with `--no-owner --no-privileges`.

**Optional overrides** (in `.env`):

| Variable | Purpose |
|---|---|
| `DB_SETUP_DUMP_PATH` | Use a dump at another path instead of `database/init/init-db.*` |
| `DB_SETUP_DUMP_FORMAT` | Force `plain`, `custom`, `tar` or `directory` instead of auto-detection |
| `DB_SETUP_LOCK_TIMEOUT_SECONDS` | How long to wait for another running `db:setup` (default `300`) |

### TypeORM migrations
- `db:setup` **never runs migrations**, and `synchronize` stays `false`.
- The dump should include the TypeORM migrations table (`migrations`) with one row for **every migration whose changes are already in the dump**. Without it, `npm run migration:run` would try to replay every migration in `src/migrations` on top of the restored schema.
- After a restore, `db:setup` compares the recorded migrations with the migration files in `src/migrations`. It prints a warning when the table is missing or when migrations are not recorded, and it never runs them.

### Future upgrades
Database upgrades for existing installations are **not** handled by `db:setup`. They are done intentionally with the existing TypeORM commands:

```bash
npm run migration:generate   # or migration:create, for a new migration
npm run migration:run        # apply pending migrations (take a backup first)
npm run migration:revert     # roll back the last migration
```

When a release adds migrations, regenerate the dump (with the new `migrations` rows) so new installations start at the latest schema.

### Exit codes
| Code | Meaning |
|---|---|
| 0 | Initialized, or skipped because tables already exist |
| 2 | Invalid configuration (missing or invalid environment variables) |
| 3 | Cannot connect to PostgreSQL |
| 4 | Dump missing or invalid |
| 5 | `psql` / `pg_restore` not installed |
| 6 | Timed out waiting for another `db:setup` run |
| 7 | Restore failed (rolled back) |
| 8 | Restore reported success but created no tables |
| 1 | Unexpected error |

### Troubleshooting
| Symptom | Cause / fix |
|---|---|
| `POSTGRES_… is not set` | Create `.env` from `.env.example` and fill in the `POSTGRES_*` values. |
| `ECONNREFUSED` / `timeout` | PostgreSQL is not running, or the host or port is wrong. Check with `pg_isready -h <host> -p <port>`. |
| `password authentication failed` | Wrong `POSTGRES_USERNAME` / `POSTGRES_PASSWORD`. |
| `database "…" does not exist` | Create it first (e.g. `createdb notification`). `db:setup` does not create databases. |
| `permission denied for schema public` / `must be owner of …` | Grant the user rights on the database or schema (PostgreSQL 15+: `GRANT CREATE ON SCHEMA public TO <user>;`), or regenerate a plain dump with `--no-owner --no-privileges`. |
| `role "…" does not exist` | The plain SQL dump contains ownership or grants. Regenerate it with `--no-owner --no-privileges`. |
| `Database dump not found` | Add `database/init/init-db.{sql,dump,tar}` (or `init-db/`), or set `DB_SETUP_DUMP_PATH`. |
| `More than one database dump found` | Keep only one `init-db.*` in `database/init/`. |
| `"psql"` / `"pg_restore" was not found` | Install the PostgreSQL client tools (see Prerequisites). |
| `unsupported version (…) in file header` / `invalid command \restrict` | Your `pg_restore` / `psql` is older than the `pg_dump` that created the dump. Upgrade the client tools. |
| `Database restore failed` | Read the PostgreSQL error printed above it. The restore was rolled back, so fix the cause and run `npm run db:setup` again. |
| `Existing application tables detected` but you expected a fresh install | `POSTGRES_DATABASE` points to a database that is not empty. Use a new empty database. |
| `Another db:setup run is in progress` | Another run against the same database holds the lock. Wait for it to finish; your run will then detect its tables and skip. |

### Running the tests
```bash
npm run test:db-setup          # unit tests (no database needed)

# Optional integration tests against a THROWAWAY PostgreSQL. Never point them at a shared server.
docker run --rm -d --name db-setup-it -e POSTGRES_PASSWORD=it -p 127.0.0.1:55432:5432 postgres:16-alpine
DB_SETUP_IT_ADMIN_URL=postgres://postgres:it@127.0.0.1:55432/postgres npm run test:db-setup
```

**The integration tests retain their temporary databases.** Each test creates its own database named `db_setup_it_<8 hex characters>`, and the tests **never delete any database automatically**, whether they pass or fail. At the end of the run they print a warning listing every database created by that run, with a ready-made statement for each:

```text
WARNING: db:setup integration tests RETAINED 11 temporary database(s)
on 127.0.0.1:55432. They were NOT deleted automatically.

Retained databases:
  - db_setup_it_68f9048c
  ...
  DROP DATABASE "db_setup_it_68f9048c" WITH (FORCE);
  ...
```

Deleting them is a deliberate manual decision. Review the list, check that you are connected to the same **test** server, and only then run the statements yourself, for example with `psql`. `WITH (FORCE)` needs PostgreSQL 13 or later; on older servers, close any connections and omit it. **Never run the displayed cleanup commands against a production database.** For a throwaway container, removing the container (`docker rm -f db-setup-it`) also discards its databases.

## ⚙️ Configuration

### **Environment Variables**
See `.env.example` for the full list. Minimal example:
```bash
# Database
POSTGRES_HOST=localhost
POSTGRES_PORT=5432
POSTGRES_DATABASE=notification
POSTGRES_USERNAME=postgres
POSTGRES_PASSWORD=change-me

RABBITMQ_URL=amqp://localhost:5672


# Application
# The service always listens on port 4000 (set in src/main.ts; PORT is not read)
NODE_ENV=development
```


### **Run RabbitMQ locally (recommended for development)**

```bash
docker run -d --hostname rabbit-host --name rabbitmq-dev \
  -p 5672:5672 -p 15672:15672 \
  rabbitmq:3-management
```
UI will be at: http://localhost:15672

Default user/pass: guest / guest

AMQP will work at amqp://localhost:5672
