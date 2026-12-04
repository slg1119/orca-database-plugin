# DB Explorer

An Orca desktop plugin for browsing PostgreSQL, MySQL and Oracle schemas,
running SQL consoles and viewing results in a single `.orcadb` workspace.

## Load a development folder

From this plugin directory, using Node.js 22.18 or newer and the Orca CLI:

```sh
npm ci
orca plugin types .
npm run build
orca plugin dev load .
```

Review the requested capabilities and approve the development plugin in Orca.
Create a **New database workspace** from Orca's new-file menu or open an
existing `.orcadb` file.

## Build

```sh
npm run typecheck
npm run build
npm run build:dev
```

The production build generates `dist/`, `editor/` and
`THIRD_PARTY_NOTICES.txt`. Commit these artifacts with the source because
Orca does not build plugins on installation. If the editor mock is available,
the dev build also emits the ignored `editor/dev.html` and `editor/dev-assets/`.
Rebuild for production before committing.

## Test

```sh
npm test
npm run test:unit
orca plugin validate .
orca plugin check .
```

Database integration tests are opt-in (`npm run test:it`).

## Documentation to be completed by the team

- Connection settings, credentials, TLS and SSH
- Schema browsing, SQL consoles, results and export
- Integration test setup and troubleshooting

## License

MIT. Bundled dependencies are listed in `THIRD_PARTY_NOTICES.txt`.
