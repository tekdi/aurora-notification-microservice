# Testing `npm run db:setup` with a database dump

These steps let you check that a database dump initializes the Notification Service correctly, using a throwaway PostgreSQL database in Docker. Your existing databases are never touched.

Time needed: about 15–20 minutes.

---

## 0. Before you start

You need:

- **Git**, **Node.js 18+** and **npm**
- **Docker** (to run a throwaway PostgreSQL)
- **PostgreSQL client tools** (`psql` and `pg_restore`) on your `PATH`
  - Ubuntu/Debian: `sudo apt install postgresql-client`
  - macOS: `brew install libpq && brew link --force libpq`
  - Check: `psql --version` and `pg_restore --version`
- **The cleaned database dump** (for example `notification.dump` or `notification.sql`)

> ⚠️ **Safety rules**
> - Only ever run these steps against the **throwaway Docker database** created below. Never point them at QA or production.
> - The dump must be **cleaned**: no real user data, email addresses, phone numbers, tokens, API keys or passwords (see step 2).
> - Do not commit the dump until this test has passed and the dump has been reviewed.

---

## 1. Get the code

```bash
git clone https://github.com/tekdi/aurora-notification-microservice.git
cd aurora-notification-microservice
git checkout feat/db-setup
```

Install dependencies:

```bash
npm install --legacy-peer-deps
```

> **Why `--legacy-peer-deps`?** The repository currently mixes NestJS 8 and 9 packages, so a plain `npm install` fails with a peer-dependency error. This is a known issue, unrelated to `db:setup`, and will be fixed in a separate dependency-alignment change. Do **not** commit any change to `package-lock.json` made by this command.

---

## 2. Inspect the dump

Find out which **format** the dump is, and which **PostgreSQL version** produced it.

**Custom-format dump** (usually `.dump` or `.backup`, a binary file):

```bash
pg_restore --list /path/to/notification.dump | head -15
```

Look for the lines `Dumped from database version` and `Dumped by pg_dump version`.

**Plain SQL dump** (`.sql`, a text file):

```bash
head -30 /path/to/notification.sql
```

Check the version lines at the top, and make sure the file does **not** contain any of these:

```bash
grep -nE "CREATE DATABASE|\\\\connect|DROP |OWNER TO|GRANT |CONCURRENTLY" /path/to/notification.sql | head
```

If that prints anything, regenerate the dump with
`pg_dump --format=plain --no-owner --no-privileges` (and without `--create` or `--clean`).

**Version rule:** your `psql` / `pg_restore` must be the **same or newer** major version than the `pg_dump version` shown. If the dump was made with PostgreSQL 17, install the version 17 client tools and use `postgres:17-alpine` in step 3.

Write down:

| Item | Value |
|---|---|
| Dump format (custom / plain / tar / directory) | |
| `Dumped from database version` | |
| `Dumped by pg_dump version` | |
| Your `pg_restore --version` / `psql --version` | |

---

## 3. Start a throwaway PostgreSQL

Use the same major version as the dump's source database (16 shown here):

```bash
docker run -d --name aurora-db-test \
  -e POSTGRES_PASSWORD=test \
  -p 127.0.0.1:55432:5432 \
  postgres:16-alpine

# wait until it is ready
until docker exec aurora-db-test pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done; echo ready

# create an EMPTY database for the test
docker exec aurora-db-test createdb -U postgres notification_test
```

---

## 4. Put the dump in place

`db:setup` looks for **exactly one** of these files in `database/init/`:

| Dump format | Copy it as |
|---|---|
| Custom (`pg_dump -Fc`) | `database/init/init-db.dump` |
| Plain SQL | `database/init/init-db.sql` |
| Tar (`pg_dump -Ft`) | `database/init/init-db.tar` |
| Directory (`pg_dump -Fd`) | `database/init/init-db/` |

For example:

```bash
cp /path/to/notification.dump database/init/init-db.dump
```

The format is detected from the file's contents, so nothing else needs configuring.

> If you prefer not to copy it, set `DB_SETUP_DUMP_PATH=/path/to/notification.dump` in `.env` instead.

---

## 5. Configure `.env`

> If you already have a `.env`, back it up first: `cp .env .env.backup`

```bash
cp .env.example .env
```

Edit `.env` and set the database values to the throwaway container:

```dotenv
POSTGRES_HOST=127.0.0.1
POSTGRES_PORT=55432
POSTGRES_DATABASE=notification_test
POSTGRES_USERNAME=postgres
POSTGRES_PASSWORD=test
```

Leave the other values as they are for now.

---

## 6. Test 1: first-time initialization (empty database)

```bash
npm run db:setup
echo "exit code: $?"
```

**Expected output** (paths and counts will differ):

```text
Checking database connection...
Database connection successful.

Checking existing database tables...
No application tables found.

Validating database dump...
Database dump found: .../database/init/init-db.dump (custom format).

Starting database initialization...
TypeORM migration history is up to date with the code base.
Database initialization completed successfully (8 tables/views created).

You can now start the Notification Service.
exit code: 0
```

✅ **Pass if:** exit code is `0`, and the output says `completed successfully`.

⚠️ **Note any `WARNING:` lines.** In particular:

- `The dump did not create the TypeORM migrations table "migrations"` means the dump is missing the `migrations` table. It must be added before the dump is accepted.
- `N migration(s) in the code base are not recorded in the dump` means the dump is missing some migration records. Report which ones.

❌ **If it fails**, see [Troubleshooting](#troubleshooting). A failed restore is rolled back completely, so you can fix the problem and run it again on the same empty database.

---

## 7. Check what was restored

**List the tables:**

```bash
docker exec aurora-db-test psql -U postgres -d notification_test -c "\dt *.*" | grep -v pg_catalog | grep -v information_schema
```

Expect the Notification Service tables, such as `NotificationActions`, `NotificationActionTemplates`, `NotificationQueue`, `notificationLogs`, `notificationInApp`, `RolePermission`, `rolepermissionmapping` and `migrations`.

**Check the migration history:**

```bash
docker exec aurora-db-test psql -U postgres -d notification_test \
  -c 'SELECT id, "timestamp", name FROM migrations ORDER BY id;'
```

Expect one row per migration in `src/migrations/`:

- `CreateInAppNotification1764892800000`
- `BackfillCoreTables1765200000000`

You can also ask TypeORM. This is read-only and runs nothing:

```bash
npx typeorm-ts-node-commonjs migration:show -d ./data-source.ts
```

Every migration should be marked `[X]` (applied). `[ ]` means the dump is missing that migration's record.

**Check the default records exist:**

```bash
docker exec aurora-db-test psql -U postgres -d notification_test -c '
SELECT (SELECT count(*) FROM "NotificationActions")          AS actions,
       (SELECT count(*) FROM "NotificationActionTemplates")  AS templates,
       (SELECT count(*) FROM "RolePermission")               AS role_permissions,
       (SELECT count(*) FROM rolepermissionmapping)          AS role_permission_mappings;'
```

**Check the dump was cleaned (no user data):**

```bash
docker exec aurora-db-test psql -U postgres -d notification_test -c '
SELECT (SELECT count(*) FROM "notificationLogs")   AS logs,
       (SELECT count(*) FROM "NotificationQueue")  AS queue,
       (SELECT count(*) FROM "notificationInApp")  AS in_app;'
```

✅ **Expected:** these three are `0`. Anything else means the dump still contains user data and **must not be committed**.

---

## 8. Test 2: running it again changes nothing

Take a fingerprint of the whole database, run `db:setup` again, then compare:

```bash
fingerprint() {
  # pg_dump writes a random \restrict key on every run, so drop those lines
  docker exec aurora-db-test pg_dump -U postgres -d notification_test | grep -vE '^\\(un)?restrict ' | md5sum
}

fingerprint > /tmp/before.md5

npm run db:setup
echo "exit code: $?"

fingerprint > /tmp/after.md5
diff /tmp/before.md5 /tmp/after.md5 && echo "UNCHANGED"
```

**Expected output from `db:setup`:**

```text
Checking existing database tables...
Existing application tables detected:
  - public.NotificationActionTemplates
  ...

Database already contains tables.
Skipping initialization to protect existing data.

No database changes have been made.
exit code: 0
```

✅ **Pass if:** the output says `Skipping initialization`, the exit code is `0`, and the last line prints `UNCHANGED`.

---

## 9. Test 3: a database with even one table is never touched

```bash
docker exec aurora-db-test createdb -U postgres notification_partial
docker exec aurora-db-test psql -U postgres -d notification_partial \
  -c 'CREATE TABLE "NotificationActions" (id int); INSERT INTO "NotificationActions" VALUES (42);'
```

Temporarily set `POSTGRES_DATABASE=notification_partial` in `.env`, then run:

```bash
npm run db:setup
echo "exit code: $?"

docker exec aurora-db-test psql -U postgres -d notification_partial -c '\dt' -c 'SELECT * FROM "NotificationActions";'
```

✅ **Pass if:** the output says `Skipping initialization`, and the database still has **only** that one table with the single row `42`.

Set `POSTGRES_DATABASE=notification_test` back afterwards.

---

## 10. Test 4 (optional): two runs at the same time

```bash
docker exec aurora-db-test createdb -U postgres notification_race
```

Set `POSTGRES_DATABASE=notification_race` in `.env`, then start two runs together:

```bash
npm run db:setup > /tmp/run1.log 2>&1 &
npm run db:setup > /tmp/run2.log 2>&1 &
wait
grep -H -E "completed successfully|Skipping initialization|in progress" /tmp/run1.log /tmp/run2.log
```

✅ **Pass if:** exactly **one** run says `completed successfully` and the other says `Skipping initialization`. If the second run started while the first was still restoring, it also prints `Another db:setup run is in progress...` before skipping; with a small dump the first run may already be done, so that line may not appear.

Set `POSTGRES_DATABASE=notification_test` back afterwards.

---

## 11. Test 5: start the service

With `POSTGRES_DATABASE=notification_test`, start a local RabbitMQ (the service needs it):

```bash
docker run -d --name aurora-rabbit-test -p 127.0.0.1:5672:5672 rabbitmq:3-management
```

Make sure `RABBITMQ_URL=amqp://localhost:5672` is set in `.env`, then:

```bash
npm run start:dev
```

✅ **Pass if:** the service starts without database errors (no `relation "..." does not exist` or `column ... does not exist`).

Optionally call an endpoint that reads notification actions or templates and check the default records come back.

> If the service fails for reasons unrelated to the database (for example a missing email, SMS or Firebase setting), note it in your report. It does not mean the dump failed.

Stop it with `Ctrl+C`.

---

## 12. Clean up

Clean up only when you have finished. These commands remove **only** the throwaway test containers and everything inside them:

```bash
docker rm -f aurora-db-test aurora-rabbit-test
```

Then restore your files:

```bash
rm -f database/init/init-db.dump database/init/init-db.sql database/init/init-db.tar
rm -rf database/init/init-db
# restore your previous .env if you backed it up
[ -f .env.backup ] && mv .env.backup .env
git status   # should show no changes (unless you are deliberately adding the dump)
```

---

## 13. Report your results

Copy this into the ticket or PR:

```markdown
### db:setup dump test

- Tester:
- Date:
- Branch / commit: feat/db-setup @ <git rev-parse --short HEAD>
- Dump file name / size:
- Dump format:
- Dumped from PostgreSQL version:
- pg_dump version:
- Client tools used (psql / pg_restore version):
- Test PostgreSQL image:

| # | Test | Result (✅/❌) | Notes |
|---|------|---------------|-------|
| 1 | First-time initialization on empty database | | |
| – | WARNING lines printed? (paste them) | | |
| 2 | Re-run skipped, database UNCHANGED | | |
| 3 | Database with one table skipped and untouched | | |
| 4 | Concurrent runs: one restored, one skipped (optional) | | |
| 5 | Service starts against restored database | | |
| – | `migrations` table has both migration rows | | |
| – | logs / queue / in-app tables are empty (no user data) | | |

Problems found:
-
```

---

## Troubleshooting

| What you see | What it means / what to do |
|---|---|
| `POSTGRES_… is not set` | `.env` is missing values. Redo step 5. |
| `ECONNREFUSED` | The container is not running or the port is wrong. Check `docker ps` and `POSTGRES_PORT=55432`. |
| `database "notification_test" does not exist` | Redo the `createdb` command in step 3. |
| `Database dump not found` | The dump is not at `database/init/init-db.*`. Redo step 4. |
| `More than one database dump found` | Keep only one `init-db.*` in `database/init/`. |
| `"pg_restore" was not found` / `"psql" was not found` | Install the PostgreSQL client tools (step 0). |
| `unsupported version (…) in file header` or `invalid command \restrict` | Your client tools are older than the `pg_dump` that made the dump. Install newer client tools. |
| `role "…" does not exist` | The plain SQL dump has ownership statements. Regenerate it with `--no-owner --no-privileges`. |
| `Database restore failed: …` | Read the PostgreSQL error above it. The restore was rolled back, so the database is still empty. Fix the cause and run `npm run db:setup` again. |
| `Existing application tables detected` on the first run | `POSTGRES_DATABASE` points to a database that is not empty. Use a new empty database. |
| `Restore reported success but created no tables` (exit code 8) | The dump contains no schema. Check how it was produced. |

Exit codes: `0` success or skipped · `2` configuration · `3` connection · `4` dump missing or invalid · `5` client tool missing · `6` lock timeout · `7` restore failed (rolled back) · `8` nothing restored · `1` unexpected error.
