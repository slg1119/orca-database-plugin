<p align="center">
  <img src="assets/icon.png" width="96" height="96" alt="DB Explorer icon">
</p>

<h1 align="center">DB Explorer</h1>

<p align="center">
  <strong>PostgreSQL · MySQL · Oracle · SQL Server · ClickHouse · SQLite · Redis · MongoDB, inside Orca.</strong><br>
  Database trees, consoles, result grids and inspectors in one Orca tab.
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#features">Features</a> ·
  <a href="#shortcuts">Shortcuts</a> ·
  <a href="#connections-and-credentials">Credentials</a> ·
  <a href="#development">Development</a>
</p>

<p align="center">
  <img src="assets/cover.png" alt="DB Explorer in Orca: a schema tree, SQL console, result grid and row inspector">
</p>

## Install

```sh
orca plugin install slg1119/orca-database-plugin
```

DB Explorer runs its own Node.js worker to reach your databases, so Orca shows what it can
access and asks you to approve it first. Then:

1. In Orca, choose **New file → New database workspace**, or click the **DB** button in the
   status bar.
2. Add a connection, enter your user and password for a server database, or choose a SQLite
   database file, then press **Test connection**.
3. Expand the tree, double-click a table, or right-click a connection → **New console**.

The workspace is a plain `.orcadb` file. It holds connection settings only, so it can be
committed and shared with your team.

## Features

<table>
  <tr>
    <td width="50%"><img src="assets/screenshots/table-dark.png" alt="Schema tree, users table grid and row inspector"></td>
    <td width="50%"><img src="assets/screenshots/console-dark.png" alt="SQL console with results, selected cells counted and recent queries"></td>
  </tr>
  <tr>
    <td><b>Browse</b>: schemas, tables, views, columns, indexes and foreign keys. Open a table to
    page through it with column filters, sorting and a <code>WHERE</code> filter.</td>
    <td><b>Query</b>: SQL consoles with completion, statement-at-cursor or whole-script runs,
    cancel, error positions, multiple result tabs, and query history.</td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/screenshots/palette-light.png" alt="Command palette searching tables and commands"></td>
    <td width="50%"><img src="assets/screenshots/connection-light.png" alt="Connection form with shared and personal settings"></td>
  </tr>
  <tr>
    <td><b>Navigate</b>: the <kbd>⌘K</kbd> palette jumps to tabs, tables, views, connections,
    recent queries and commands. Follows Orca's light and dark themes.</td>
    <td><b>Connect</b>: TLS from <code>disable</code> to <code>verify-full</code>, SSH tunnels
    (agent, key or password), read-only connections, and per-connection colors.</td>
  </tr>
</table>

**Also included**

- **Row inspector**: every column of the selected row with its type, plus column details and
  table DDL.
- **Grid tools**: select cells to see count, sum, average, min and max, copy as TSV, switch between value and
  record views, and export to CSV, JSON, SQL `INSERT` or Markdown.
- **Safety**: dangerous statements ask for confirmation, and read-only connections reject
  writes.
- **Sidebar panel**: **DB Explorer** in Orca's right sidebar gives you a connection list, a quick
  SQL editor and a results grid next to your terminals.
- **DB button**: <kbd>⌘⇧D</kbd> or the status-bar **DB** button opens the workspace's database
  file in a new tab.
- **SQLite**: open a file with `node:sqlite` in Orca's Node 24 worker. Relative paths are resolved
  from the active Orca workspace root; `:memory:` creates a scratch database.

**Redis and MongoDB**

- **Redis**: browse keyspace databases and `SCAN` keys, grouped by `:`; view strings, hashes,
  lists, sets, sorted sets and streams with TTL and size details. The command console supports
  one command at a time. Key editing is not supported yet.
- **MongoDB**: browse databases, collections, views and indexes; filter, sort, project and page
  documents, then inspect or export them as JSON or CSV. The console supports common `find`,
  `aggregate`, count, distinct and `db.runCommand` statements. It does not accept JavaScript.
- MongoDB connection strings can use `mongodb://` or `mongodb+srv://`; credentials are saved in
  personal settings. Connection strings cannot use an SSH tunnel; use host and port for tunnels.
- Redis key values are read only. Key deletion and TTL editing are not available yet.

## Shortcuts

| Action | macOS | Windows / Linux |
| --- | --- | --- |
| Run the statement at the cursor | <kbd>⌘</kbd> <kbd>Enter</kbd> | <kbd>Ctrl</kbd> <kbd>Enter</kbd> |
| Run the whole script | <kbd>⇧</kbd> <kbd>⌘</kbd> <kbd>Enter</kbd> | <kbd>Shift</kbd> <kbd>Ctrl</kbd> <kbd>Enter</kbd> |
| Cancel the running query | <kbd>Esc</kbd> | <kbd>Esc</kbd> |
| Command palette | <kbd>⌘</kbd> <kbd>K</kbd> | <kbd>Ctrl</kbd> <kbd>K</kbd> |
| Close the active inner tab | <kbd>⇧</kbd> <kbd>⌘</kbd> <kbd>W</kbd> | <kbd>Shift</kbd> <kbd>Ctrl</kbd> <kbd>W</kbd> |
| Copy the selected cells | <kbd>⌘</kbd> <kbd>C</kbd> | <kbd>Ctrl</kbd> <kbd>C</kbd> |
| Open the database workspace | <kbd>⇧</kbd> <kbd>⌘</kbd> <kbd>D</kbd> | <kbd>Shift</kbd> <kbd>Ctrl</kbd> <kbd>D</kbd> |
| Save the workspace file | <kbd>⌘</kbd> <kbd>S</kbd> | <kbd>Ctrl</kbd> <kbd>S</kbd> |

Orca keeps <kbd>⌘W</kbd> for closing the whole Orca tab. Your inner tabs come back when you
reopen the file.

## Connections and credentials

| Saved in the `.orcadb` file (safe to commit) | Kept only on your machine |
| --- | --- |
| Name, driver, host, port, database or service, SQLite file path, Redis database index, MongoDB URI without credentials and auth source | Database user |
| Color, read-only flag, schema filter | Password (OS keychain when available) |
| TLS mode | CA certificate or Oracle wallet path |
| SSH host and port | SSH user, auth method, key path, password or passphrase |

Each teammate enters their own user and password once. If authentication fails because no
user is set, DB Explorer says so instead of trying to log in as your OS account.
SQLite connections use no database user or password.

## Opening the workspace from the DB button

Orca opens only files inside the workspace a tab belongs to. The **DB** button picks a file in
this order:

1. The database file recorded for the current workspace.
2. Otherwise, the last database file you opened, copied into the current workspace root.
   An identical copy is reused, and a different file with the same name is never overwritten.
3. Otherwise, a `.orcadb` file already in the workspace root, or a new empty
   `database.orcadb`.

Remote and WSL workspaces switch to the workspace that holds the file instead.

## Limits

- Result and table tabs page 200 rows at a time. The console row limit is 100, 500, 1,000 or
  5,000; **Fetch all** stops at 100,000 rows.
- Exports stop at 100,000 rows or 64 MiB. A SQL script can be up to 64 KiB.
- Oracle Thin returns console temporal values with millisecond precision. Values with a time
  zone are normalized to UTC; table tabs read temporal values as text at full precision.
- Oracle Thin cancellation can wait for `DBMS_SESSION.SLEEP` to finish.
- MySQL and SQL Server do not report a syntax-error character position, so the editor cannot
  mark the failing character. SQL Server schema selection tracks the selected schema in the
  editor; unqualified SQL still follows the user's database default schema.
- SQL Server uses the stricter hostname check for both `verify-ca` and `verify-full`; Tedious
  does not expose a chain-only TLS mode. SQL Server views return their server definition; table
  DDL omits computed-column expressions, identity seed/increment, filtered/include index details,
  and foreign-key cascade actions.
- ClickHouse reports its sorting key as an index detail and includes engine and sorting key in
  `SHOW CREATE TABLE`. It does not expose foreign keys. Row counts from `system.tables` are
  estimates and may be missing or stale.
- SQLite cancellation takes effect between row batches; one long-running SQLite step cannot be
  interrupted. SQLite uses Node's built-in `node:sqlite` and does not need a native plugin
  dependency.

## Development

Requires Node.js 22.18 or newer and the Orca CLI.

```sh
npm ci
orca plugin types .
npm run build
orca plugin dev load .
```

| Command | What it does |
| --- | --- |
| `npm run typecheck` | Type-checks the worker, editor and panel |
| `npm test` | Unit and driver tests |
| `npm run build:dev` | Builds `editor/dev.html` with a mock worker for the browser |
| `npm run it:up` then `DB_IT=1 npm run test:it` | Integration tests against real databases |
| `npm run it:down` | Stops the test databases |

The integration tests use PostgreSQL on port 55432, MySQL on 53306, Oracle on 51521, SQL Server
on 51433, ClickHouse on 58123, SSH on 52222, Redis on 56379 and MongoDB on 57017.

## License

MIT. Licenses of bundled dependencies are listed in `THIRD_PARTY_NOTICES.txt`.
