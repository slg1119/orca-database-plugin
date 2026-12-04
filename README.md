# DB Explorer

DB Explorer is a database browser for PostgreSQL, MySQL, and Oracle. It opens
a `.orcadb` workspace in Orca with a schema explorer, SQL consoles, paged
result grids, table tabs, DDL views, and CSV, JSON, SQL INSERT, and Markdown
export.

## Install and create a workspace

Install the latest release from GitHub:

```sh
orca plugin install slg1119/orca-database-plugin
```

DB Explorer runs its own Node.js worker to reach your databases, so Orca asks
for approval first and prints the exact `--approve <fingerprint>` command to
run. To work on the plugin itself, load a checkout as a development folder:

```sh
npm ci
orca plugin types .
npm run build
orca plugin dev load .
```

In Orca, choose **New file → New database workspace**. The workspace is a
plain `.orcadb` file that can be saved with your project.

## Reopen the last workspace

Use the **DB** status-bar button, run **Open last database workspace** from the
command palette, or press **⌘/Ctrl+Shift+D**. It opens the last database file
recorded for the workspace you are looking at in a new tab, without switching
workspaces. If that workspace has no saved file, DB Explorer copies the last
database file into the root of the current workspace (an identical copy is
reused, an existing different file is never overwritten) and opens it there,
because Orca opens only files inside a tab's own workspace. The copy holds
connections only; passwords are never stored in it. Remote and WSL workspaces
fall back to switching to the workspace that contains the file. With no recorded
file at all, it opens a `.orcadb` file from the current workspace root, or creates
an empty `database.orcadb` there.

## Layout and shortcuts

The editor is laid out like an IDE: a toolbar with the connection, schema and
transaction mode; an activity bar for the explorer and query history; editor
tabs with breadcrumbs; a result panel under each console; an inspector for the
selected row, column and table DDL; and a status bar.

- **⌘/Ctrl+K** opens the command palette (tabs, tables, connections, commands).
- **⌘/Ctrl+Shift+W** closes the active inner tab. Orca keeps **⌘/Ctrl+W** for
  closing the whole Orca tab; the inner tabs come back when you reopen the file.

## Sidebar panel

Open the **DB Explorer** panel from Orca's right sidebar for a compact connection
list, quick SQL editor, and results grid. The panel uses connections from the
last opened `.orcadb` workspace; use **Open workspace** to switch to the full
editor tab.

## Saving

Workspace changes are sent to the Orca tab immediately. Save with **⌘/Ctrl+S**
or turn on Orca's autosave. Credentials never go into the workspace file.

## Connections and credentials

Connection details stored in the workspace are safe to commit: they include
the database host, port, name or service, TLS mode, SSH host and port, and
optional schema filter. User names, passwords, CA or wallet paths, and SSH
user, key path, and authentication details stay in that user's Orca storage.
Passwords and SSH secrets use the operating system keychain when available.

Connections can be marked read-only. TLS supports disabled, required,
certificate verification, and full host verification modes. SSH connections
use a local port-forward and support the SSH agent, a private key, or a
password. TLS and SSH credentials remain local to each machine.

## SQL and results

- Run the statement at the cursor with **⌘/Ctrl+Enter**; run the whole script
  with **Shift+⌘/Ctrl+Enter**. Press **Escape** to cancel a running query.
- Result and table tabs page 200 rows at a time. The console row limit defaults
  to 500 and can be set to 100, 500, 1,000, or 5,000; **Fetch all** is capped
  at 100,000 rows.
- Select cells in a grid and press **⌘/Ctrl+C** to copy them as TSV. Grid
  exports are capped at 100,000 rows and 64 MiB.
- SQL scripts are limited to 64 KiB. Dangerous statements require confirmation,
  and read-only connections reject writes.

## Known limitations

- Oracle Thin console temporal values have millisecond precision. Timestamp
  values with a time zone are normalized to UTC; timezone-naive values retain
  their date and time fields. Table tabs read temporal values as text from
  Oracle, preserving the database's available precision.
- Oracle Thin cancellation can wait for `DBMS_SESSION.SLEEP` to finish before
  the query returns.
- MySQL does not report a syntax-error position, so the editor cannot mark the
  failing character for those errors.

## Development

Requires Node.js 22.18 or newer and the Orca CLI. From this directory:

```sh
npm run typecheck
npm test
npm run build
npm run build:dev
npm run it:up
DB_IT=1 npm run test:it
```

The `--dev` build creates `editor/dev.html` with a browser mock worker. The
integration tests use PostgreSQL on port 55432, MySQL on 53306, Oracle on 51521,
and SSH on 52222; stop the test services with `npm run it:down`.

## License

MIT. Bundled dependency licenses are generated in `THIRD_PARTY_NOTICES.txt`.
