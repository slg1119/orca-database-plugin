import { createRequire as __cr } from 'node:module'; import { fileURLToPath as __fu } from 'node:url'; import { dirname as __dn } from 'node:path'; const require = __cr(import.meta.url); const __filename = __fu(import.meta.url); const __dirname = __dn(__filename);

// src/shared/protocol.ts
var LIMITS = {
  requestInputBytes: 64 * 1024,
  answerBudgetBytes: 900 * 1024,
  pageRows: 200,
  truncateTextChars: 1e3,
  binaryPreviewBytes: 64,
  defaultMaxRows: 500,
  maxRowsChoices: [100, 500, 1e3, 5e3],
  fetchAllRows: 1e5,
  exportMaxRows: 1e5,
  exportMaxBytes: 64 * 1024 * 1024,
  completionMaxTables: 5e3,
  historyEntries: 200,
  scriptMaxResults: 10
};

// src/worker/index.ts
var VERSION = "0.1.0";
function activate(orca) {
  orca.panels.handle("app.ping", () => ({ ok: true, version: VERSION }));
}
export {
  VERSION,
  activate as default
};
