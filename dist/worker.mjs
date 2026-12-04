import { createRequire as __cr } from 'node:module'; import { fileURLToPath as __fu } from 'node:url'; import { dirname as __dn } from 'node:path'; const require = __cr(import.meta.url); const __filename = __fu(import.meta.url); const __dirname = __dn(__filename);
import {
  sanitizeMongoUri
} from "./chunks/chunk-45RXX2QE.mjs";
import "./chunks/chunk-HYEVY5WW.mjs";

// src/shared/protocol.ts
var HOST_CODES = /* @__PURE__ */ new Set(["invalid_params", "conflict", "timeout", "cancelled", "too_large", "unavailable"]);
function appError(code, message) {
  const hostCode = HOST_CODES.has(code) ? code : "action_failed";
  return Object.assign(new Error(`[${code}] ${message}`), { code: hostCode });
}
function parseAppError(error) {
  const raw = error instanceof Error ? error.message : String(error ?? "Unknown error");
  const tagged = /^\[([a-z_]+)\]\s*([\s\S]*)$/.exec(raw);
  if (tagged) return { code: tagged[1], message: tagged[2] };
  const code = error?.code;
  return { code: typeof code === "string" ? code : "action_failed", message: raw };
}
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

// src/worker/credentials.ts
var secretNames = ["password", "ssh-password", "ssh-passphrase"];
function secretKey(connId, name) {
  return `conn:${connId}:${name}`;
}
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function sanitizeLocalOverrides(value) {
  if (!isRecord(value)) return {};
  const local = {};
  if (typeof value.user === "string") local.user = value.user;
  if (isRecord(value.tls)) {
    const tls = {};
    if (typeof value.tls.caFile === "string" || value.tls.caFile === null) tls.caFile = value.tls.caFile;
    if (typeof value.tls.walletDir === "string" || value.tls.walletDir === null) tls.walletDir = value.tls.walletDir;
    if (Object.keys(tls).length) local.tls = tls;
  }
  if (isRecord(value.ssh)) {
    const ssh = {};
    if (typeof value.ssh.user === "string") ssh.user = value.ssh.user;
    if (value.ssh.auth === "agent" || value.ssh.auth === "key" || value.ssh.auth === "password") ssh.auth = value.ssh.auth;
    if (typeof value.ssh.keyFile === "string" || value.ssh.keyFile === null) ssh.keyFile = value.ssh.keyFile;
    if (Object.keys(ssh).length) local.ssh = ssh;
  }
  return local;
}
function createCredentials(orca) {
  const sessionSecrets = /* @__PURE__ */ new Map();
  async function secretsProtection() {
    try {
      if (!orca.host.has("secrets.protection")) return "unavailable";
      const result = await orca.host.call("secrets.protection", {});
      return result.status === "os-keyring" ? "os-keyring" : "unavailable";
    } catch {
      return "unavailable";
    }
  }
  async function getSecret(connId, name) {
    const key = secretKey(connId, name);
    if (sessionSecrets.has(key)) return sessionSecrets.get(key) ?? null;
    try {
      return await orca.secrets.get(key);
    } catch {
      return null;
    }
  }
  async function setSecret(connId, name, value, save) {
    const key = secretKey(connId, name);
    if (!save || await secretsProtection() === "unavailable") {
      sessionSecrets.set(key, value);
      return;
    }
    sessionSecrets.delete(key);
    await orca.secrets.set(key, value);
  }
  async function deleteSecret(connId, name) {
    const key = secretKey(connId, name);
    sessionSecrets.delete(key);
    await orca.secrets.delete(key);
  }
  async function getLocal(connId) {
    const value = await orca.storage.get(`conn:${connId}:local`);
    return isRecord(value) ? value : {};
  }
  async function saveLocal(connId, local, secrets = {}) {
    await orca.storage.set(`conn:${connId}:local`, sanitizeLocalOverrides(local));
    const values = {
      password: secrets.password,
      "ssh-password": secrets.sshPassword,
      "ssh-passphrase": secrets.sshPassphrase
    };
    for (const name of secretNames) {
      const value = values[name];
      if (value === void 0) continue;
      if (value === null) await deleteSecret(connId, name);
      else await setSecret(connId, name, value, true);
    }
  }
  async function forget(connId) {
    const keys = await orca.storage.keys();
    const storageKeys = /* @__PURE__ */ new Set([`conn:${connId}:local`, `consoles:${connId}`, `history:${connId}`]);
    for (const key of keys) if (storageKeys.has(key)) await orca.storage.delete(key);
    for (const name of secretNames) {
      sessionSecrets.delete(secretKey(connId, name));
      try {
        await orca.secrets.delete(secretKey(connId, name));
      } catch {
      }
    }
  }
  async function getSecrets(connId) {
    const [password, sshPassword, sshPassphrase] = await Promise.all([
      getSecret(connId, "password"),
      getSecret(connId, "ssh-password"),
      getSecret(connId, "ssh-passphrase")
    ]);
    return { password, "ssh-password": sshPassword, "ssh-passphrase": sshPassphrase };
  }
  function clearSessionSecrets(connId) {
    for (const name of secretNames) sessionSecrets.delete(secretKey(connId, name));
  }
  return { getLocal, saveLocal, getSecret, setSecret, deleteSecret, getSecrets, secretsProtection, forget, clearSessionSecrets };
}

// src/shared/format.ts
var hexBytes = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, "0"));
function toHex(bytes) {
  const blocks = [];
  for (let start = 0; start < bytes.length; start += 4096) {
    const end = Math.min(start + 4096, bytes.length);
    const block = new Array(end - start);
    for (let i = start; i < end; i++) block[i - start] = hexBytes[bytes[i]];
    blocks.push(block.join(""));
  }
  return blocks.join("");
}
function formatValueText(value) {
  if (value === null) return "";
  if (value instanceof Uint8Array) return toHex(value);
  return String(value);
}
function toCell(value) {
  if (typeof value === "string" && value.length > LIMITS.truncateTextChars) {
    return { t: "trunc", text: value.slice(0, LIMITS.truncateTextChars), length: value.length };
  }
  if (value instanceof Uint8Array) {
    return { t: "bin", size: value.length, hex: toHex(value.subarray(0, LIMITS.binaryPreviewBytes)) };
  }
  return value;
}
function fullValue(value, maxChars = 9e5) {
  const limit = Math.max(0, maxChars);
  if (value === null) return { value: null, kind: "text" };
  if (value instanceof Uint8Array) {
    return { value: toHex(value.subarray(0, Math.floor(limit / 2))), kind: "hex" };
  }
  return { value: String(value).slice(0, limit), kind: "text" };
}

// src/worker/exports.ts
function csvField(text) {
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}
function markdownField(text) {
  return text.replaceAll("\\", "\\\\").replaceAll("|", "\\|").replace(/\r\n|\r|\n/g, "<br>");
}
function jsonNames(columns) {
  const reserved = new Set(columns.map((column) => column.name));
  const used = /* @__PURE__ */ new Set();
  const suffixes = /* @__PURE__ */ new Map();
  return columns.map(({ name }) => {
    if (!used.has(name)) {
      used.add(name);
      return name;
    }
    let suffix = suffixes.get(name) ?? 2;
    while (reserved.has(`${name}_${suffix}`) || used.has(`${name}_${suffix}`)) suffix++;
    suffixes.set(name, suffix + 1);
    const unique = `${name}_${suffix}`;
    used.add(unique);
    return unique;
  });
}
var numericType = /^(?:int(?:eger|[248])?|tinyint|mediumint|bigint|smallint|numeric|decimal|number|float[48]?|double|real|binary_float|binary_double)\b/i;
var numericLiteral = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
function sqlValue(value, numeric) {
  if (value === null) return "NULL";
  if (value instanceof Uint8Array) return "X'" + formatValueText(value) + "'";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  const text = String(value);
  if (numeric && numericLiteral.test(text)) return text;
  return "'" + text.replaceAll("'", "''") + "'";
}
function formatter(columns, options) {
  const names = columns.map((column) => column.name);
  switch (options.format) {
    case "csv": {
      const line = (fields) => fields.map(csvField).join(",") + "\r\n";
      const header = line(names);
      return { header, footer: "", empty: header, row: (row) => line(row.map(formatValueText)) };
    }
    case "json": {
      const keys = jsonNames(columns);
      return {
        header: "[\n",
        footer: "\n]\n",
        empty: "[]\n",
        row: (row, index) => {
          const object = Object.fromEntries(keys.map((name, i) => {
            const value = row[i] ?? null;
            return [name, value instanceof Uint8Array ? formatValueText(value) : value];
          }));
          const text = JSON.stringify(object, null, 2).split("\n").map((line) => "  " + line).join("\n");
          return (index ? ",\n" : "") + text;
        }
      };
    }
    case "sql": {
      const table = options.quoteIdent(options.tableName ?? "result");
      const identifiers = names.map((name) => options.quoteIdent(name)).join(", ");
      const prefix = `INSERT INTO ${table} (${identifiers}) VALUES (`;
      const numeric = columns.map((column) => numericType.test(column.type.trim()));
      return {
        header: "",
        footer: "",
        empty: "",
        row: (row) => prefix + row.map((value, i) => sqlValue(value, numeric[i] ?? false)).join(", ") + ");\n"
      };
    }
    case "markdown": {
      const line = (fields) => "| " + fields.map(markdownField).join(" | ") + " |\n";
      const header = line(names) + line(names.map(() => "---"));
      return { header, footer: "", empty: header, row: (row) => line(row.map(formatValueText)) };
    }
  }
}
function exportBuilder(columns, options) {
  const maxRows = options.maxRows ?? LIMITS.exportMaxRows;
  const maxBytes = options.maxBytes ?? LIMITS.exportMaxBytes;
  const format = formatter(columns, options);
  const tooLargeEmpty = Buffer.byteLength(format.empty) > maxBytes;
  const parts = [format.header];
  let bytes = Buffer.byteLength(format.header) + Buffer.byteLength(format.footer);
  let count = 0;
  let truncated = tooLargeEmpty;
  let stopped = tooLargeEmpty;
  return {
    append(row) {
      if (stopped) return false;
      if (count >= maxRows) {
        truncated = true;
        stopped = true;
        return false;
      }
      let minimumBytes = 0;
      for (const value of row) {
        if (typeof value === "string") minimumBytes += value.length;
        else if (value instanceof Uint8Array) minimumBytes += value.length * 2;
      }
      if (bytes + minimumBytes > maxBytes) {
        truncated = true;
        stopped = true;
        return false;
      }
      const text = format.row(row, count);
      const size = Buffer.byteLength(text);
      if (bytes + size > maxBytes) {
        truncated = true;
        stopped = true;
        return false;
      }
      parts.push(text);
      bytes += size;
      count++;
      return true;
    },
    finish() {
      const text = tooLargeEmpty ? "" : count ? parts.join("") + format.footer : format.empty;
      return { text, rows: count, truncated };
    }
  };
}
function buildExport(columns, rows, options) {
  const builder = exportBuilder(columns, options);
  for (const row of rows) {
    if (!builder.append(row)) break;
  }
  return builder.finish();
}
async function buildExportAsync(columns, rows, options) {
  const builder = exportBuilder(columns, options);
  for await (const row of rows) {
    if (!builder.append(row)) break;
  }
  return builder.finish();
}
function characterBytes(point, jsonEncoded) {
  if (jsonEncoded) {
    switch (point) {
      case 34:
      case 92:
      case 8:
      case 9:
      case 10:
      case 12:
      case 13:
        return 2;
    }
    if (point < 32 || point >= 55296 && point <= 57343) return 6;
  }
  return point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
}
function splitText(text, maxChunkBytes, jsonEncoded) {
  if (!Number.isSafeInteger(maxChunkBytes) || maxChunkBytes <= 0) {
    throw appError("invalid", "Chunk size must be a positive integer");
  }
  const chunks = [];
  let start = 0;
  let end = 0;
  let bytes = 0;
  for (const char of text) {
    const point = char.codePointAt(0);
    const size = characterBytes(point, jsonEncoded);
    if (size > maxChunkBytes) throw appError("too_large", "Chunk size cannot fit a Unicode character");
    if (bytes + size > maxChunkBytes) {
      chunks.push(text.slice(start, end));
      start = end;
      bytes = 0;
    }
    end += char.length;
    bytes += size;
  }
  if (bytes) chunks.push(text.slice(start));
  return chunks;
}
var exportClock = {
  setTimeout(callback, delayMs) {
    const timer = globalThis.setTimeout(callback, delayMs);
    timer.unref?.();
    return timer;
  },
  clearTimeout(handle) {
    globalThis.clearTimeout(handle);
  }
};
var ExportStore = class {
  exports = /* @__PURE__ */ new Map();
  nextId = 1;
  clock;
  constructor(options = {}) {
    this.clock = options.clock ?? exportClock;
  }
  put(text, _info) {
    const exportId = `e-${this.nextId++}`;
    const responseOverhead = Buffer.byteLength(JSON.stringify({ data: "" }));
    const chunks = splitText(text, LIMITS.answerBudgetBytes - responseOverhead, true);
    if (chunks.length) {
      while (this.exports.size >= 3) {
        const oldest = this.exports.keys().next().value;
        if (oldest === void 0) break;
        this.drop(oldest);
      }
      const timer = this.clock.setTimeout(() => this.exports.delete(exportId), 10 * 6e4);
      this.exports.set(exportId, { chunks, fetched: /* @__PURE__ */ new Set(), timer });
    }
    return { exportId, bytes: Buffer.byteLength(text), chunks: chunks.length };
  }
  chunk(exportId, index) {
    const stored = this.exports.get(exportId);
    if (!stored) throw appError("stale", `Export ${exportId} is no longer available`);
    const chunk = Number.isInteger(index) && index >= 0 ? stored.chunks[index] : void 0;
    if (chunk === void 0) throw appError("invalid", "Export chunk index is out of range");
    stored.fetched.add(index);
    if (stored.fetched.size === stored.chunks.length) this.drop(exportId);
    return chunk;
  }
  drop(exportId) {
    const stored = this.exports.get(exportId);
    if (stored) this.clock.clearTimeout(stored.timer);
    this.exports.delete(exportId);
  }
};

// src/worker/handlers/context.ts
function requireConn(value) {
  if (!value || typeof value !== "object") throw Object.assign(new Error("[invalid] Connection is required"), { code: "action_failed" });
  const conn = value;
  if (!conn.id || !conn.name || !["postgres", "mysql", "oracle"].includes(conn.driver) || !conn.host || !Number.isInteger(conn.port)) {
    throw Object.assign(new Error("[invalid] Connection settings are incomplete"), { code: "action_failed" });
  }
  return conn;
}
function tableDetailKey(conn, schema, table) {
  return `${conn.id}\0${schema}\0${table}`;
}
async function tableDetail(context, conn, schema, table) {
  const key = tableDetailKey(conn, schema, table);
  const cached = context.tableDetails.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  const value = await context.sessions.withMeta(conn, async (session, driver) => driver.introspect.columns(session, { schema, table }));
  context.tableDetails.set(key, { expiresAt: Date.now() + 6e4, value });
  return value;
}
function columnsOnly(columns) {
  return columns.map(({ name, type, nullable, isPrimaryKey }) => ({
    name,
    type,
    ...nullable !== void 0 ? { nullable } : {},
    ...isPrimaryKey !== void 0 ? { isPrimaryKey } : {}
  }));
}

// src/worker/handlers/conn.ts
function requireConnId(value) {
  if (typeof value !== "string" || !value.trim()) throw appError("invalid", "Connection id is required");
  return value;
}
function registerConnHandlers(context) {
  const { orca, credentials, sessions: sessions2 } = context;
  orca.panels.handle("conn.test", async (input) => {
    const conn = requireConn(input?.conn);
    const started = Date.now();
    const opened = await sessions2.openTransient(conn);
    try {
      return { serverVersion: opened.session.serverVersion, latencyMs: Math.max(0, Date.now() - started) };
    } finally {
      await opened.session.close();
    }
  });
  orca.panels.handle("conn.getLocal", async (input) => {
    const connId = requireConnId(input?.connId);
    const [local, secrets, secretsProtection] = await Promise.all([
      credentials.getLocal(connId),
      credentials.getSecrets(connId),
      credentials.secretsProtection()
    ]);
    return {
      local,
      hasPassword: secrets.password !== null,
      hasSshPassword: secrets["ssh-password"] !== null,
      hasSshPassphrase: secrets["ssh-passphrase"] !== null,
      secretsProtection
    };
  });
  orca.panels.handle("conn.saveLocal", async (input) => {
    const connId = requireConnId(input?.connId);
    if (!input.local || typeof input.local !== "object" || Array.isArray(input.local)) throw appError("invalid", "Local settings are required");
    await credentials.saveLocal(connId, input.local, input.secrets);
    await sessions2.disconnect(connId);
    return null;
  });
  orca.panels.handle("conn.setSessionPassword", async (input) => {
    const connId = requireConnId(input?.connId);
    if (typeof input.password !== "string") throw appError("invalid", "Password is required");
    await credentials.setSecret(connId, "password", input.password, Boolean(input.save));
    return null;
  });
  orca.panels.handle("conn.forget", async (input) => {
    const connId = requireConnId(input?.connId);
    await sessions2.disconnect(connId);
    await credentials.forget(connId);
    return null;
  });
  orca.panels.handle("conn.disconnect", async (input) => {
    await sessions2.disconnect(requireConnId(input?.connId));
    return null;
  });
}

// src/worker/handlers/console.ts
function requiredText(value, label) {
  if (typeof value !== "string" || !value) throw appError("invalid", `${label} is required`);
  return value;
}
async function currentSchema(session, driver) {
  const outcome = await session.execute(driver.currentSchemaSql, { maxRows: 1 });
  if (outcome.kind !== "rows") return null;
  const value = outcome.rows[0]?.[0];
  return value === null || value === void 0 ? null : String(value);
}
function driverFailure(driver, error) {
  if (error && typeof error === "object" && error.code === "action_failed") return error;
  const info = driver.describeError(error);
  return appError(info.code, info.message);
}
function registerConsoleHandlers(context) {
  const { orca, sessions: sessions2 } = context;
  orca.panels.handle("console.open", async (input) => {
    const conn = requireConn(input?.conn);
    const consoleId = requiredText(input?.consoleId, "Console id");
    const opened = await sessions2.console(conn, consoleId);
    try {
      return { currentSchema: await currentSchema(opened.session, opened.driver) };
    } catch (error) {
      throw driverFailure(opened.driver, error);
    } finally {
      sessions2.markConsoleIdle(consoleId);
    }
  });
  orca.panels.handle("console.setSchema", async (input) => {
    const conn = requireConn(input?.conn);
    const consoleId = requiredText(input?.consoleId, "Console id");
    const schema = requiredText(input?.schema, "Schema");
    const opened = await sessions2.console(conn, consoleId);
    try {
      await opened.session.execute(opened.driver.setSchemaSql(schema), { maxRows: 1 });
      return { currentSchema: await currentSchema(opened.session, opened.driver) };
    } catch (error) {
      throw driverFailure(opened.driver, error);
    } finally {
      sessions2.markConsoleIdle(consoleId);
    }
  });
  orca.panels.handle("console.close", async (input) => {
    await sessions2.closeConsole(requiredText(input?.consoleId, "Console id"));
    return null;
  });
}

// src/shared/filters.ts
var operators = { "=": "eq", "!=": "ne", ">": "gt", ">=": "ge", "<": "lt", "<=": "le" };
function parseColumnFilter(input) {
  const text = input.trim();
  if (!text) return null;
  const lower = text.toLowerCase();
  if (lower === "null") return { op: "null" };
  if (lower === "!null") return { op: "notnull" };
  const match = /^(>=|<=|!=|=|>|<)([\s\S]*)$/.exec(text);
  if (match) {
    const value = match[2].trim();
    if (value) return { op: operators[match[1]], value };
  }
  return { op: "contains", value: text };
}
function matchesFilter(value, filter) {
  switch (filter.op) {
    case "null":
      return value === null;
    case "notnull":
      return value !== null;
  }
  if (value === null) return false;
  const text = formatValueText(value);
  if (filter.op === "contains") return text.toLowerCase().includes(filter.value.toLowerCase());
  const left = text.trim() ? Number(text) : NaN;
  const right = filter.value.trim() ? Number(filter.value) : NaN;
  const numeric = Number.isFinite(left) && Number.isFinite(right);
  const a = numeric ? left : text;
  const b = numeric ? right : filter.value;
  switch (filter.op) {
    case "eq":
      return a === b;
    case "ne":
      return a !== b;
    case "gt":
      return a > b;
    case "ge":
      return a >= b;
    case "lt":
      return a < b;
    case "le":
      return a <= b;
  }
}

// src/worker/handlers/table.ts
function requiredText2(value, label) {
  if (typeof value !== "string" || !value) throw appError("invalid", `${label} is required`);
  return value;
}
function toTableQuery(schema, table, columns, sort, filter, indexes = []) {
  const names = new Set(columns.map((column) => column.name));
  const validSort = (sort ?? []).filter((item) => names.has(item.column)).map((item) => ({ column: item.column, dir: item.dir }));
  const primaryColumns = indexes.find((index) => index.primary)?.columns.filter((name) => names.has(name)) ?? [];
  const sortColumns = new Set(validSort.map((item) => item.column));
  const stableSort = validSort.length === 0 ? primaryColumns.map((column) => ({ column, dir: "asc" })) : [...validSort, ...primaryColumns.filter((column) => !sortColumns.has(column)).map((column) => ({ column, dir: "asc" }))];
  const filters = Object.entries(filter?.columns ?? []).flatMap(([column, text]) => {
    if (!names.has(column)) return [];
    const parsed = parseColumnFilter(text);
    return parsed ? [{ column, filter: parsed }] : [];
  });
  return {
    schema,
    table,
    columns: columnsOnly(columns),
    sort: stableSort,
    filters,
    ...filter?.search?.trim() ? { search: filter.search.trim() } : {},
    ...filter?.where?.trim() ? { where: filter.where.trim() } : {}
  };
}
function boundedValue(value) {
  let answer = fullValue(value);
  if (Buffer.byteLength(JSON.stringify(answer)) <= LIMITS.answerBudgetBytes) return answer;
  const text = answer.value ?? "";
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = { ...answer, value: text.slice(0, mid) };
    if (Buffer.byteLength(JSON.stringify(candidate)) <= LIMITS.answerBudgetBytes) low = mid;
    else high = mid - 1;
  }
  if (answer.kind === "text" && /[\uD800-\uDBFF]$/.test(text.slice(0, low))) low--;
  answer = { ...answer, value: text.slice(0, low) };
  return answer;
}
function asCellValue(value) {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean" || value instanceof Uint8Array) return value;
  return value === void 0 ? null : String(value);
}
function registerTableHandlers(context) {
  const { orca, sessions: sessions2 } = context;
  orca.panels.handle("table.page", async (input) => {
    const conn = requireConn(input?.conn);
    const schema = requiredText2(input.schema, "Schema");
    const table = requiredText2(input.table, "Table");
    if (!Number.isInteger(input.offset) || input.offset < 0 || !Number.isInteger(input.limit) || input.limit < 1) {
      throw appError("invalid", "Table offset and limit are invalid");
    }
    const limit = Math.min(input.limit, LIMITS.pageRows);
    const detail = await tableDetail(context, conn, schema, table);
    const sort = input.sort;
    const filter = input.filter;
    return sessions2.withMeta(conn, async (session, driver) => {
      const query = toTableQuery(schema, table, detail.columns, sort, filter, detail.indexes);
      const page = driver.pageSql({ ...query, offset: input.offset, limit: limit + 1 });
      const outcome = await session.execute(page.sql, { maxRows: limit + 1, params: page.params });
      if (outcome.kind !== "rows") throw appError("driver", "Table page query did not return rows");
      const columns = columnsOnly(detail.columns);
      const sourceRows = outcome.rows.slice(0, limit);
      const rows = [];
      const sourceHasMore = outcome.rows.length > limit || outcome.truncated;
      let hasMore = sourceHasMore;
      for (const [index, row] of sourceRows.entries()) {
        rows.push(row.map(toCell));
        const candidateHasMore = sourceHasMore || index < sourceRows.length - 1;
        const bytes = Buffer.byteLength(JSON.stringify({ columns, rows, hasMore: candidateHasMore }));
        if (bytes > LIMITS.answerBudgetBytes && rows.length > 1) {
          rows.pop();
          hasMore = true;
          break;
        }
        hasMore = candidateHasMore;
      }
      return {
        columns,
        rows,
        hasMore
      };
    });
  });
  orca.panels.handle("table.count", async (input) => {
    const conn = requireConn(input?.conn);
    const schema = requiredText2(input.schema, "Schema");
    const table = requiredText2(input.table, "Table");
    const detail = await tableDetail(context, conn, schema, table);
    const filter = input.filter;
    return sessions2.withMeta(conn, async (session, driver) => {
      const query = toTableQuery(schema, table, detail.columns, void 0, filter, detail.indexes);
      const count = driver.countSql(query);
      let timer;
      try {
        const timeout = new Promise((_resolve, reject) => {
          timer = setTimeout(() => {
            void session.cancel();
            reject(new Error("Exact count exceeded 5 seconds"));
          }, 5e3);
        });
        const outcome = await Promise.race([session.execute(count.sql, { maxRows: 1, params: count.params }), timeout]);
        if (outcome.kind === "rows" && outcome.rows[0]?.[0] !== null && outcome.rows[0]?.[0] !== void 0) {
          const value = Number(outcome.rows[0][0]);
          if (Number.isFinite(value) && value >= 0) return { count: value, exact: true };
        }
      } catch {
      } finally {
        if (timer !== void 0) clearTimeout(timer);
      }
      try {
        const estimate = await driver.introspect.estimatedCount(session, { schema, table });
        return { count: estimate ?? 0, exact: false };
      } catch {
        return { count: 0, exact: false };
      }
    });
  });
  orca.panels.handle("table.cell", async (input) => {
    const conn = requireConn(input?.conn);
    const schema = requiredText2(input.schema, "Schema");
    const table = requiredText2(input.table, "Table");
    const column = requiredText2(input.column, "Column");
    if (!input.key || typeof input.key !== "object") throw appError("invalid", "A primary key or row offset is required");
    const detail = await tableDetail(context, conn, schema, table);
    if (!detail.columns.some((item) => item.name === column)) throw appError("invalid", `Unknown column ${column}`);
    return sessions2.withMeta(conn, async (session, driver) => {
      let query;
      let offset = 0;
      const key = input.key;
      if ("pk" in key) {
        const primaryKeys = detail.columns.filter((item) => item.isPrimaryKey).map((item) => item.name);
        if (!primaryKeys.length || primaryKeys.some((name) => !(name in key.pk))) throw appError("invalid", "Primary key values are incomplete");
        const filters = primaryKeys.map((name) => {
          const value = key.pk[name];
          if (value === null || value === void 0) throw appError("invalid", "Primary key value cannot be null");
          const filter = { op: "eq", value: String(value) };
          return { column: name, filter };
        });
        query = { schema, table, columns: columnsOnly(detail.columns), sort: [], filters };
      } else {
        if (!Number.isInteger(key.offset) || key.offset < 0) throw appError("invalid", "Row offset is invalid");
        offset = key.offset;
        query = toTableQuery(schema, table, detail.columns, key.sort, key.filter, detail.indexes);
      }
      const page = driver.pageSql({ ...query, offset, limit: 1 });
      const outcome = await session.execute(page.sql, { maxRows: 1, params: page.params });
      if (outcome.kind !== "rows") throw appError("driver", "Table cell query did not return rows");
      const row = outcome.rows[0];
      if (!row) throw appError("invalid", "Table row is no longer available");
      const columnIndex = detail.columns.findIndex((item) => item.name === column);
      return boundedValue(asCellValue(row[columnIndex]));
    });
  });
}

// src/worker/handlers/export.ts
function isResultSource(source) {
  return typeof source.resultId === "string";
}
function tableSort(value) {
  if (!Array.isArray(value)) return void 0;
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const column = item.column;
    const dir = item.dir;
    if (typeof column !== "string" || dir !== "asc" && dir !== "desc") return [];
    return [{ column, dir }];
  });
}
function registerExportHandlers(context) {
  const { orca, sessions: sessions2, results, exports } = context;
  orca.panels.handle("export.start", async (input) => {
    if (!input.source || !["csv", "json", "sql", "markdown"].includes(input.format)) throw appError("invalid", "Export source or format is invalid");
    let built;
    let tableName = input.tableName;
    let sourceTruncated = false;
    if (isResultSource(input.source)) {
      const sort = input.sort;
      const filter = input.filter;
      const columns = results.columns(input.source.resultId);
      const rows = results.rows(input.source.resultId, sort, filter);
      const meta = results.meta(input.source.resultId);
      sourceTruncated = meta.truncated;
      if (!tableName) tableName = meta.sourceTable?.table ?? "result";
      const quoteIdent2 = context.jobs.quoteIdentForResult(input.source.resultId) ?? ((name) => name);
      built = buildExport(columns, rows, {
        format: input.format,
        tableName: tableName ?? "result",
        quoteIdent: quoteIdent2,
        maxRows: LIMITS.exportMaxRows,
        maxBytes: LIMITS.exportMaxBytes
      });
    } else {
      const source = input.source;
      const conn = requireConn(source.conn);
      const schema = source.schema;
      const table = source.table;
      if (!schema || !table) throw appError("invalid", "Schema and table are required");
      const detail = await tableDetail(context, conn, schema, table);
      const sort = tableSort(input.sort);
      const filter = input.filter;
      if (!tableName) tableName = table;
      built = await sessions2.withMeta(conn, async (session, driver) => {
        async function* tableRows() {
          let offset = 0;
          while (offset <= LIMITS.exportMaxRows) {
            const pageSize = Math.min(1e3, LIMITS.exportMaxRows + 1 - offset);
            const query = toTableQuery(schema, table, detail.columns, sort, filter, detail.indexes);
            const page = driver.pageSql({ ...query, offset, limit: pageSize });
            const outcome = await session.execute(page.sql, { maxRows: pageSize, params: page.params });
            if (outcome.kind !== "rows") throw appError("driver", "Table export query did not return rows");
            for (const row of outcome.rows) {
              offset++;
              yield row;
            }
            if (outcome.truncated) sourceTruncated = true;
            if (outcome.truncated || outcome.rows.length === 0 || outcome.rows.length < pageSize) return;
          }
        }
        return buildExportAsync(columnsOnly(detail.columns), tableRows(), {
          format: input.format,
          tableName: tableName ?? "result",
          quoteIdent: driver.quoteIdent.bind(driver),
          maxRows: LIMITS.exportMaxRows,
          maxBytes: LIMITS.exportMaxBytes
        });
      });
    }
    const truncated = built.truncated || sourceTruncated;
    const stored = exports.put(built.text, { rows: built.rows, truncated });
    return { ...stored, rows: built.rows, truncated };
  });
  orca.panels.handle("export.chunk", (input) => ({ data: exports.chunk(input.exportId, input.index) }));
}

// src/worker/handlers/meta.ts
function requiredText3(value, label) {
  if (typeof value !== "string" || !value) throw appError("invalid", `${label} is required`);
  return value;
}
function boundedCompletion(completion) {
  const schemas = /* @__PURE__ */ Object.create(null);
  const tableCounts = /* @__PURE__ */ new Map();
  let schemaCount = 0;
  let bytes = Buffer.byteLength('{"schemas":{}}');
  schemaLoop: for (const [schema, tables] of Object.entries(completion)) {
    for (const [table, columns] of Object.entries(tables)) {
      const tableCount = tableCounts.get(schema) ?? 0;
      const tableEntryBytes = Buffer.byteLength(JSON.stringify(table)) + 1 + Buffer.byteLength(JSON.stringify(columns));
      const additionalBytes = tableCount === 0 ? (schemaCount > 0 ? 1 : 0) + Buffer.byteLength(JSON.stringify(schema)) + 3 + tableEntryBytes : 1 + tableEntryBytes;
      if (bytes + additionalBytes > LIMITS.answerBudgetBytes) break schemaLoop;
      if (tableCount === 0) {
        schemas[schema] = /* @__PURE__ */ Object.create(null);
        schemaCount++;
      }
      schemas[schema][table] = columns;
      tableCounts.set(schema, tableCount + 1);
      bytes += additionalBytes;
    }
  }
  return { schemas };
}
function registerMetaHandlers(context) {
  const { orca, sessions: sessions2 } = context;
  orca.panels.handle("meta.schemas", async (input) => {
    const conn = requireConn(input?.conn);
    return sessions2.withMeta(conn, (session, driver) => driver.introspect.schemas(session));
  });
  orca.panels.handle("meta.objects", async (input) => {
    const conn = requireConn(input?.conn);
    const schema = requiredText3(input?.schema, "Schema");
    return sessions2.withMeta(conn, (session, driver) => driver.introspect.objects(session, schema));
  });
  orca.panels.handle("meta.columns", async (input) => {
    const conn = requireConn(input?.conn);
    const schema = requiredText3(input?.schema, "Schema");
    const table = requiredText3(input?.table, "Table");
    const detail = await sessions2.withMeta(conn, (session, driver) => driver.introspect.columns(session, { schema, table }));
    context.tableDetails.set(`${conn.id}\0${schema}\0${table}`, { expiresAt: Date.now() + 6e4, value: detail });
    return detail;
  });
  orca.panels.handle("meta.ddl", async (input) => {
    const conn = requireConn(input?.conn);
    const schema = requiredText3(input?.schema, "Schema");
    const name = requiredText3(input?.name, "Object name");
    if (!["table", "view", "matview"].includes(input.kind)) throw appError("invalid", "Object kind is invalid");
    return sessions2.withMeta(conn, async (session, driver) => ({
      ddl: await driver.introspect.ddl(session, schema, name, input.kind)
    }));
  });
  orca.panels.handle("meta.completion", async (input) => {
    const conn = requireConn(input?.conn);
    return sessions2.withMeta(conn, async (session, driver) => {
      const schemas = conn.schemas ?? (await driver.introspect.schemas(session)).schemas.filter((schema) => !schema.isSystem).map((schema) => schema.name);
      const completion = await driver.introspect.completion(session, schemas, LIMITS.completionMaxTables);
      return boundedCompletion(completion);
    });
  });
}

// src/shared/nosql/redis.ts
var readCommands = /* @__PURE__ */ new Set([
  "GET",
  "MGET",
  "STRLEN",
  "GETRANGE",
  "GETBIT",
  "BITCOUNT",
  "BITPOS",
  "HGET",
  "HMGET",
  "HGETALL",
  "HEXISTS",
  "HKEYS",
  "HVALS",
  "HLEN",
  "HSCAN",
  "LLEN",
  "LRANGE",
  "LINDEX",
  "SCARD",
  "SMEMBERS",
  "SISMEMBER",
  "SMISMEMBER",
  "SSCAN",
  "ZCARD",
  "ZRANGE",
  "ZREVRANGE",
  "ZRANK",
  "ZREVRANK",
  "ZSCORE",
  "ZMSCORE",
  "ZSCAN",
  "XLEN",
  "XRANGE",
  "XREVRANGE",
  "TYPE",
  "TTL",
  "PTTL",
  "EXISTS",
  "DBSIZE",
  "INFO",
  "PING",
  "TIME",
  "SCAN"
]);
function commandError(message) {
  return Object.assign(new Error(message), { code: "invalid" });
}
function parseRedisCommand(line) {
  if (typeof line !== "string" || !line.trim()) throw commandError("Enter one Redis command");
  if (/[\r\n]/.test(line)) throw commandError("Run one Redis command at a time");
  const tokens = [];
  let token = "";
  let quote = null;
  let escaped = false;
  let started = false;
  for (const char of line.trim()) {
    if (escaped) {
      token += char === "n" ? "\n" : char === "r" ? "\r" : char === "t" ? "	" : char;
      escaped = false;
      started = true;
    } else if (char === "\\") {
      escaped = true;
      started = true;
    } else if (quote) {
      if (char === quote) quote = null;
      else token += char;
      started = true;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) tokens.push(token), token = "", started = false;
    } else {
      token += char;
      started = true;
    }
  }
  if (escaped) throw commandError("Command ends with an incomplete escape");
  if (quote) throw commandError("Command contains an unclosed quote");
  if (started) tokens.push(token);
  const name = tokens.shift()?.toUpperCase();
  if (!name) throw commandError("Enter one Redis command");
  return { name, args: tokens };
}
function redisCommandRequiresConfirmation(command) {
  return !isRedisReadCommand(command);
}
function isRedisReadCommand(command) {
  if (command.name === "MEMORY") return command.args[0]?.toUpperCase() === "USAGE";
  if (command.name === "COMMAND") return command.args[0]?.toUpperCase() === "INFO";
  if (command.name === "SCRIPT") return command.args[0]?.toUpperCase() === "EXISTS";
  return readCommands.has(command.name);
}
function formatRedisString(value) {
  try {
    return { text: JSON.stringify(JSON.parse(value), null, 2), json: true };
  } catch {
    return { text: value, json: false };
  }
}

// src/shared/nosql/mongodb.ts
function invalid(message) {
  return Object.assign(new Error(message), { code: "invalid" });
}
function splitArguments(source) {
  const values = [];
  let start = 0;
  let depth = 0;
  let quote = "";
  let escaped = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote) {
      if (char === "\\") escaped = true;
      else if (char === quote) quote = "";
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "{" || char === "[" || char === "(") depth += 1;
    else if (char === "}" || char === "]" || char === ")") depth -= 1;
    else if (char === "," && depth === 0) {
      values.push(source.slice(start, index).trim());
      start = index + 1;
    }
    if (depth < 0) throw invalid("Mongo statement has unbalanced delimiters");
  }
  if (quote || depth !== 0) throw invalid("Mongo statement has unbalanced quotes or delimiters");
  const last = source.slice(start).trim();
  if (last) values.push(last);
  return values;
}
function readCall(source, offset) {
  if (source[offset] !== "(") throw invalid("Expected a method call");
  let depth = 0;
  let quote = "";
  let escaped = false;
  for (let index = offset; index < source.length; index += 1) {
    const char = source[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote) {
      if (char === "\\") escaped = true;
      else if (char === quote) quote = "";
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "(") depth += 1;
    else if (char === ")") {
      depth -= 1;
      if (depth === 0) return { args: splitArguments(source.slice(offset + 1, index)), end: index + 1 };
    }
  }
  throw invalid("Mongo statement contains an unclosed method call");
}
async function parseMongoEjson(source, label = "Mongo argument") {
  try {
    const { EJSON, Double, Int32 } = await import("./chunks/bson.node-7GSTOUP5.mjs");
    const value = normalizeEjsonNumbers(EJSON.parse(source, { relaxed: false }), Int32, Double);
    assertNoServerJavaScript(value);
    return value;
  } catch {
    throw invalid(`${label} must be valid relaxed EJSON`);
  }
}
function normalizeEjsonNumbers(value, Int32, Double) {
  if (value instanceof Int32 || value instanceof Double) return value.valueOf();
  if (Array.isArray(value)) return value.map((item) => normalizeEjsonNumbers(item, Int32, Double));
  if (typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalizeEjsonNumbers(item, Int32, Double)]));
  }
  return value;
}
function assertNoServerJavaScript(value) {
  if (Array.isArray(value)) {
    for (const item of value) assertNoServerJavaScript(item);
  } else if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      if (key === "$where" || key === "$function" || key === "$accumulator") {
        throw invalid("Server-side JavaScript expressions are not supported");
      }
      assertNoServerJavaScript(item);
    }
  }
}
function record(value, label) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid(`${label} must be an object`);
  return value;
}
async function objectArgument(args, index, label, fallback = {}) {
  const source = args[index];
  if (!source) return fallback;
  return record(await parseMongoEjson(source, label), label);
}
async function arrayArgument(args, index, label) {
  const source = args[index];
  if (!source) throw invalid(`${label} is required`);
  const value = await parseMongoEjson(source, label);
  if (!Array.isArray(value)) throw invalid(`${label} must be an array`);
  return value;
}
var readCommands2 = /* @__PURE__ */ new Set([
  "ping",
  "buildinfo",
  "serverstatus",
  "dbstats",
  "collstats",
  "listdatabases",
  "listcollections",
  "connectionstatus",
  "find",
  "count",
  "distinct",
  "hello",
  "ismaster"
]);
function mongoCommandIsReadOnly(statement) {
  if (statement.kind === "insertOne" || statement.kind === "updateMany" || statement.kind === "deleteMany" || statement.kind === "drop") return false;
  if (statement.kind === "aggregate") return !statement.pipeline.some(
    (stage) => typeof stage === "object" && stage !== null && ("$out" in stage || "$merge" in stage)
  );
  if (statement.kind === "runCommand") {
    const name = Object.keys(statement.command)[0]?.toLowerCase() ?? "";
    if (name === "aggregate") {
      const pipeline = statement.command.pipeline;
      return !Array.isArray(pipeline) || !pipeline.some(
        (stage) => typeof stage === "object" && stage !== null && ("$out" in stage || "$merge" in stage)
      );
    }
    return readCommands2.has(name);
  }
  return true;
}
function mongoStatementRequiresConfirmation(statement) {
  return !mongoCommandIsReadOnly(statement);
}
async function parseMongoStatement(input) {
  const source = input.trim().replace(/;\s*$/, "");
  if (/^show\s+collections$/i.test(source)) return { kind: "show-collections" };
  if (!source) throw invalid("Enter one Mongo statement");
  const commandMatch = /^db\.runCommand\s*/.exec(source);
  if (commandMatch) {
    const call = readCall(source, commandMatch[0].length);
    if (source.slice(call.end).trim()) throw invalid("Only one Mongo statement can run at a time");
    return { kind: "runCommand", command: record(await parseMongoEjson(call.args[0] ?? "", "Command"), "Command") };
  }
  const methodMatch = /^db\.([A-Za-z_][\w$]*)\.(findOne|find|aggregate|countDocuments|distinct|insertOne|updateMany|deleteMany|drop)\s*/.exec(source);
  if (!methodMatch) throw invalid("Supported statements: find, findOne, aggregate, countDocuments, distinct, db.runCommand, and show collections");
  const collection = methodMatch[1];
  let kind = methodMatch[2];
  const initial = readCall(source, methodMatch[0].length);
  let rest = source.slice(initial.end).trim();
  const args = initial.args;
  let sort;
  let projection;
  let limit;
  if (rest && kind !== "find" && kind !== "findOne") throw invalid("Cursor methods can only follow find or findOne");
  while (rest) {
    const next = /^\.(sort|project|limit)\s*/.exec(rest);
    if (!next) throw invalid("Unsupported Mongo cursor method");
    const call = readCall(rest, next[0].length);
    if (next[1] === "sort") sort = await objectArgument(call.args, 0, "Sort");
    else if (next[1] === "project") projection = await objectArgument(call.args, 0, "Projection");
    else {
      const parsed = Number(call.args[0]);
      if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 1e5) throw invalid("Limit must be an integer from 0 to 100000");
      limit = parsed;
    }
    rest = rest.slice(call.end).trim();
  }
  if (kind === "find" || kind === "findOne") {
    if (args.length > (kind === "find" ? 2 : 1)) throw invalid(`${kind} accepts ${kind === "find" ? "a filter and optional projection" : "one filter"}`);
    const selectedProjection = projection ?? (kind === "find" && args[1] ? await objectArgument(args, 1, "Projection") : void 0);
    return { kind, collection, filter: await objectArgument(args, 0, "Filter"), ...sort ? { sort } : {}, ...selectedProjection ? { projection: selectedProjection } : {}, ...limit !== void 0 ? { limit } : {} };
  }
  if (kind === "aggregate") {
    if (args.length !== 1) throw invalid("aggregate accepts one pipeline");
    return { kind, collection, pipeline: await arrayArgument(args, 0, "Pipeline") };
  }
  if (kind === "countDocuments") {
    if (args.length > 1) throw invalid("countDocuments accepts one filter");
    return { kind, collection, filter: await objectArgument(args, 0, "Filter") };
  }
  if (kind === "distinct") {
    if (args.length < 1 || args.length > 2) throw invalid("distinct accepts a field and optional filter");
    const field = await parseMongoEjson(args[0] ?? "", "Field");
    if (typeof field !== "string" || !field) throw invalid("Field must be a string");
    return { kind, collection, field, filter: await objectArgument(args, 1, "Filter") };
  }
  if (kind === "insertOne") {
    if (args.length !== 1) throw invalid("insertOne accepts one document");
    return { kind, collection, document: await objectArgument(args, 0, "Document") };
  }
  if (kind === "updateMany") {
    if (args.length !== 2) throw invalid("updateMany accepts a filter and update");
    return { kind, collection, filter: await objectArgument(args, 0, "Filter"), update: await objectArgument(args, 1, "Update") };
  }
  if (kind === "deleteMany") {
    if (args.length > 1) throw invalid("deleteMany accepts one filter");
    return { kind, collection, filter: await objectArgument(args, 0, "Filter") };
  }
  if (kind === "drop") {
    if (args.length) throw invalid("drop does not accept arguments");
    return { kind, collection };
  }
  throw invalid(`Unsupported Mongo method: ${kind}`);
}

// src/worker/drivers/index.ts
var cache = /* @__PURE__ */ new Map();
var testDrivers = /* @__PURE__ */ new Map();
async function loadDriver(id) {
  const testDriver = testDrivers.get(id);
  if (testDriver) return testDriver;
  const cached = cache.get(id);
  if (cached) return cached;
  const load = async () => {
    let module;
    switch (id) {
      case "postgres":
        module = await import("./chunks/pg-JWCXSTCL.mjs");
        break;
      case "mysql":
        module = await import("./chunks/mysql-YEUQU5OK.mjs");
        break;
      case "oracle":
        module = await import("./chunks/oracle-35IIKWLU.mjs");
        break;
    }
    if (module.default.id !== id) throw new Error(`Driver module ${id} exported ${module.default.id}`);
    return module.default;
  };
  const pending = load();
  cache.set(id, pending);
  try {
    return await pending;
  } catch (error) {
    cache.delete(id);
    throw error;
  }
}
async function loadNoSqlDriver(id) {
  switch (id) {
    case "redis": {
      const module = await import("./chunks/redis-driver-PZL5GZPQ.mjs");
      return { id, open: module.openRedis, describeError: module.describeRedisError };
    }
    case "mongodb": {
      const module = await import("./chunks/mongodb-driver-2VKKP6CH.mjs");
      return { id, open: module.openMongo, describeError: module.describeMongoError };
    }
  }
}

// src/worker/handlers/nosql.ts
var MAX_PAGE = LIMITS.pageRows;
var TEXT_LIMIT = LIMITS.truncateTextChars;
function requiredText4(value, label) {
  if (typeof value !== "string" || !value.trim()) throw appError("invalid", `${label} is required`);
  return value;
}
function requireNoSqlConn(value, driver) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw appError("invalid", "Connection is required");
  const conn = value;
  if (!conn.id || !conn.name || conn.driver !== "redis" && conn.driver !== "mongodb" || driver && conn.driver !== driver) {
    throw appError("invalid", "NoSQL connection settings are incomplete");
  }
  if (!conn.host && !(conn.driver === "mongodb" && conn.mongodb?.connectionString)) throw appError("invalid", "Host is required");
  if (conn.driver === "mongodb" && conn.mongodb?.connectionString && conn.ssh) throw appError("invalid", "Use host and port to connect through an SSH tunnel");
  if (!Number.isInteger(conn.port) || conn.port < 1 || conn.port > 65535) throw appError("invalid", "Port is invalid");
  return conn;
}
function driverFailure2(driver, error, hasPassword) {
  if (error && typeof error === "object" && error.code === "action_failed") return error;
  const info = driver.describeError(error);
  if (info.code === "auth_failed" && !hasPassword) return appError("needs_password", "Enter the database password and try again");
  return appError(info.code, info.message);
}
async function withNoSql(context, conn, work) {
  return context.sessions.withTarget(conn, "console", async (target, credentials) => {
    const driver = await loadNoSqlDriver(conn.driver);
    let connection;
    try {
      connection = await driver.open(target, conn);
      return await work(connection, driver);
    } catch (error) {
      throw driverFailure2(driver, error, credentials.hasPassword);
    } finally {
      if (connection) await connection.close().catch(() => {
      });
    }
  });
}
function cell(value) {
  if (value === null || value === void 0) return null;
  if (typeof value === "boolean" || typeof value === "number") return value;
  let text;
  if (typeof value === "string") text = value;
  else {
    try {
      text = JSON.stringify(value) ?? String(value);
    } catch {
      text = String(value);
    }
  }
  return text.length > TEXT_LIMIT ? { t: "trunc", text: text.slice(0, TEXT_LIMIT), length: text.length } : text;
}
function databaseIndex(value) {
  const index = Number(value);
  if (!Number.isInteger(index) || index < 0 || index > 15) throw appError("invalid", "Redis database index must be from 0 to 15");
  return index;
}
function pageCount(value, fallback = MAX_PAGE) {
  const count = Number(value ?? fallback);
  if (!Number.isInteger(count) || count < 1 || count > MAX_PAGE) throw appError("invalid", `Page size must be from 1 to ${MAX_PAGE}`);
  return count;
}
function pageOffset(value) {
  const offset = Number(value ?? 0);
  if (!Number.isSafeInteger(offset) || offset < 0) throw appError("invalid", "Page offset must be a non-negative integer");
  return offset;
}
function parseKeyspace(info) {
  const databases = [];
  for (const line of info.split(/\r?\n/)) {
    const match = /^db(\d+):(.+)$/.exec(line);
    if (!match) continue;
    const fields = Object.fromEntries(match[2].split(",").map((part) => {
      const [key, value] = part.split("=");
      return [key, Number(value)];
    }));
    databases.push({ index: Number(match[1]), keys: Number(fields.keys ?? 0), expires: Number(fields.expires ?? 0) });
  }
  return databases.sort((a, b) => a.index - b.index);
}
function infoForKey(info) {
  return { key: info.key, type: info.type, ttl: info.ttl };
}
async function inspectRedisKey(connection, database, key, cursor, offset, count) {
  await connection.select(database);
  const client = connection.client;
  const type = await client.type(key);
  const ttl = Number(await client.ttl(key));
  let length = null;
  let memoryBytes = null;
  try {
    const memory = await client.call("MEMORY", "USAGE", key);
    memoryBytes = memory == null ? null : Number(memory);
  } catch {
  }
  let columns = [];
  let rows = [];
  let textValue = null;
  let jsonValue = null;
  let nextCursor = null;
  let hasMore = false;
  if (type === "string") {
    const value = await client.get(key);
    textValue = value;
    if (value !== null) {
      const formatted = formatRedisString(value);
      if (formatted.json) jsonValue = formatted.text;
      length = Number(await client.strlen(key));
    }
  } else if (type === "hash") {
    length = Number(await client.hlen(key));
    const [next, values] = await client.hscan(key, cursor ?? "0", "COUNT", String(count));
    nextCursor = next === "0" ? null : next;
    hasMore = nextCursor !== null;
    columns = [{ name: "Field", type: "text" }, { name: "Value", type: "text" }];
    for (let index = 0; index < values.length; index += 2) rows.push([cell(values[index]), cell(values[index + 1])]);
  } else if (type === "list") {
    length = Number(await client.llen(key));
    const start = offset;
    const values = await client.lrange(key, start, start + count - 1);
    columns = [{ name: "Index", type: "integer" }, { name: "Value", type: "text" }];
    rows = values.map((value, index) => [start + index, cell(value)]);
    hasMore = start + values.length < length;
  } else if (type === "set") {
    length = Number(await client.scard(key));
    const [next, values] = await client.sscan(key, cursor ?? "0", "COUNT", String(count));
    nextCursor = next === "0" ? null : next;
    hasMore = nextCursor !== null;
    columns = [{ name: "Member", type: "text" }];
    rows = values.map((value) => [cell(value)]);
  } else if (type === "zset") {
    length = Number(await client.zcard(key));
    const start = offset;
    const values = await client.zrange(key, start, start + count - 1, "WITHSCORES");
    columns = [{ name: "Member", type: "text" }, { name: "Score", type: "number" }];
    for (let index = 0; index < values.length; index += 2) rows.push([cell(values[index]), cell(Number(values[index + 1]))]);
    hasMore = start + rows.length < length;
  } else if (type === "stream") {
    length = Number(await client.xlen(key));
    const start = cursor ? `(${cursor}` : "-";
    const values = await client.xrange(key, start, "+", "COUNT", count);
    columns = [{ name: "ID", type: "stream-id" }, { name: "Fields", type: "json" }];
    rows = values.map(([id, fields]) => [cell(id), cell(Object.fromEntries(Array.from({ length: Math.floor(fields.length / 2) }, (_, index) => [fields[index * 2], fields[index * 2 + 1]])))]);
    if (values.length === count) {
      nextCursor = values.at(-1)?.[0] ?? null;
      hasMore = true;
    }
  }
  return { type, ttl, length, memoryBytes, textValue, jsonValue, columns, rows, nextCursor, hasMore };
}
async function objectInput(source, label) {
  if (!source?.trim()) return {};
  const value = await parseMongoEjson(source, label);
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw appError("invalid", `${label} must be an object`);
  return value;
}
function bsonText(value) {
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}
function mongoColumns(documents) {
  const names = [...new Set(documents.flatMap((document) => Object.keys(document)))];
  return names.map((name) => {
    const value = documents.find((document) => name in document)?.[name];
    const type = value === null ? "null" : Array.isArray(value) ? "array" : value instanceof Date ? "date" : typeof value === "object" ? "document" : typeof value;
    return { name, type };
  });
}
function requestedMongoColumns(value) {
  if (value === void 0) return void 0;
  if (!Array.isArray(value) || value.length > 1e3) throw appError("invalid", "MongoDB column list is invalid");
  const seen = /* @__PURE__ */ new Set();
  return value.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw appError("invalid", "MongoDB column list is invalid");
    const candidate = item;
    if (typeof candidate.name !== "string" || !candidate.name || candidate.name.length > 1024 || seen.has(candidate.name) || typeof candidate.type !== "string" || candidate.type.length > 128) {
      throw appError("invalid", "MongoDB column list is invalid");
    }
    seen.add(candidate.name);
    return { name: candidate.name, type: candidate.type };
  });
}
function mongoRows(columns, documents) {
  return documents.map((document) => columns.map((column) => {
    const value = document[column.name];
    if (value !== null && typeof value === "object") return cell(bsonText(value));
    return cell(value);
  }));
}
function mongoDocuments(answer) {
  if (Array.isArray(answer)) return answer.filter((item) => typeof item === "object" && item !== null && !Array.isArray(item));
  if (typeof answer === "object" && answer !== null) return [answer];
  return [];
}
function gridForValue(value, summary) {
  const documents = mongoDocuments(value);
  if (documents.length) {
    const columns = mongoColumns(documents);
    return { columns, rows: mongoRows(columns, documents), summary };
  }
  if (Array.isArray(value)) {
    const columns = [{ name: "Value", type: "json" }];
    return { columns, rows: value.map((item) => [cell(item)]), summary };
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value);
    const columns = [{ name: "Field", type: "text" }, { name: "Value", type: "json" }];
    return { columns, rows: entries.map(([key, item]) => [cell(key), cell(item)]), summary };
  }
  return { columns: [{ name: "Result", type: typeof value }], rows: [[cell(value)]], summary };
}
function mongoCollection(connection, database, collection) {
  return connection.db(database || "test").collection(collection);
}
async function executeMongoStatement(connection, database, source, readOnly, confirmed) {
  const statement = await parseMongoStatement(source);
  const requiresConfirmation = mongoStatementRequiresConfirmation(statement);
  if (readOnly && !mongoCommandIsReadOnly(statement)) throw appError("read_only", "This MongoDB command is blocked on a read-only connection");
  if (requiresConfirmation && !confirmed) throw appError("confirm_required", "This MongoDB statement can change or remove data");
  const db = connection.db(database || "test");
  if (statement.kind === "show-collections") {
    const rows = await db.listCollections({}, { nameOnly: true }).toArray();
    return { columns: [{ name: "Collection", type: "text" }], rows: rows.map((item) => [cell(item.name)]), summary: `${rows.length} collections` };
  }
  if (statement.kind === "runCommand") return gridForValue(await db.command(statement.command), "Command completed");
  const collection = db.collection(statement.collection);
  if (statement.kind === "find" || statement.kind === "findOne") {
    const limit = statement.kind === "findOne" ? 1 : Math.min(statement.limit ?? 500, 5e3);
    const documents = await collection.find(statement.filter, statement.projection ? { projection: statement.projection } : {}).sort(statement.sort ?? {}).limit(limit).toArray();
    const columns = mongoColumns(documents);
    return { columns, rows: mongoRows(columns, documents), summary: `${documents.length} documents` };
  }
  if (statement.kind === "aggregate") {
    const documents = await collection.aggregate(statement.pipeline, { maxTimeMS: 3e4 }).limit(5e3).toArray();
    const plain = documents.map((value) => value);
    const columns = mongoColumns(plain);
    return { columns, rows: mongoRows(columns, plain), summary: `${plain.length} documents` };
  }
  if (statement.kind === "countDocuments") return gridForValue(await collection.countDocuments(statement.filter), "Count");
  if (statement.kind === "distinct") return gridForValue(await collection.distinct(statement.field, statement.filter), "Distinct values");
  if (statement.kind === "insertOne") {
    const result = await collection.insertOne(statement.document);
    return gridForValue({ acknowledged: result.acknowledged, insertedId: result.insertedId }, "Document inserted");
  }
  if (statement.kind === "updateMany") {
    const result = await collection.updateMany(statement.filter, statement.update);
    return gridForValue({ matchedCount: result.matchedCount, modifiedCount: result.modifiedCount }, "Documents updated");
  }
  if (statement.kind === "deleteMany") {
    const result = await collection.deleteMany(statement.filter);
    return gridForValue({ deletedCount: result.deletedCount }, "Documents deleted");
  }
  await collection.drop();
  return { columns: [{ name: "Result", type: "text" }], rows: [[cell("Collection dropped")]], summary: "Collection dropped" };
}
async function* mongoExportRows(connection, database, collectionName, filter, sort, projection, format) {
  const cursor = mongoCollection(connection, database, collectionName).find(filter, { ...Object.keys(projection).length ? { projection } : {} }).sort(sort).limit(LIMITS.exportMaxRows + 1);
  try {
    for await (const document of cursor) {
      const plain = document;
      if (format === "json") yield [bsonText(plain)];
      else yield Object.values(plain).map((value) => value === null || ["string", "number", "boolean"].includes(typeof value) ? value : bsonText(value));
    }
  } finally {
    await cursor.close().catch(() => {
    });
  }
}
async function mongoCsvColumns(connection, database, collectionName, filter, sort, projection) {
  const cursor = mongoCollection(connection, database, collectionName).find(filter, { ...Object.keys(projection).length ? { projection } : {} }).sort(sort).limit(LIMITS.exportMaxRows);
  const names = /* @__PURE__ */ new Set();
  try {
    for await (const document of cursor) {
      for (const name of Object.keys(document)) names.add(name);
    }
  } finally {
    await cursor.close().catch(() => {
    });
  }
  return [...names].map((name) => ({ name, type: "value" }));
}
async function* mongoCsvExportRows(connection, database, collectionName, filter, sort, projection, columns) {
  const cursor = mongoCollection(connection, database, collectionName).find(filter, { ...Object.keys(projection).length ? { projection } : {} }).sort(sort).limit(LIMITS.exportMaxRows + 1);
  try {
    for await (const document of cursor) {
      const plain = document;
      yield columns.map((column) => {
        const value = plain[column.name];
        return value !== null && typeof value === "object" ? bsonText(value) : value ?? null;
      });
    }
  } finally {
    await cursor.close().catch(() => {
    });
  }
}
function registerNoSqlHandlers(context) {
  const { orca } = context;
  orca.panels.handle("redis.test", async (input) => {
    const conn = requireNoSqlConn(input?.conn, "redis");
    const started = Date.now();
    return withNoSql(context, conn, async (connection) => ({ serverVersion: connection.serverVersion, latencyMs: Math.max(0, Date.now() - started) }));
  });
  orca.panels.handle("redis.databases", async (input) => {
    const conn = requireNoSqlConn(input?.conn, "redis");
    return withNoSql(context, conn, async (connection) => {
      const redis = connection;
      const info = await redis.client.info("keyspace");
      return { databases: parseKeyspace(info) };
    });
  });
  orca.panels.handle("redis.keys", async (input) => {
    const conn = requireNoSqlConn(input?.conn, "redis");
    const index = databaseIndex(input.databaseIndex);
    const pattern = typeof input.pattern === "string" && input.pattern.trim() ? input.pattern.trim() : "*";
    if (pattern.length > 256) throw appError("invalid", "Redis key pattern is too long");
    const count = pageCount(input.count);
    const cursor = typeof input.cursor === "string" ? input.cursor : "0";
    return withNoSql(context, conn, async (connection) => {
      const redis = connection;
      await redis.select(index);
      const [next, keys] = await redis.client.scan(cursor, "MATCH", pattern, "COUNT", String(count));
      const pipeline = redis.client.pipeline();
      for (const key of keys) pipeline.type(key).ttl(key);
      const metadata = await pipeline.exec() ?? [];
      const values = keys.map((key, position) => ({
        key,
        type: String(metadata[position * 2]?.[1] ?? "unknown"),
        ttl: Number(metadata[position * 2 + 1]?.[1] ?? -2)
      }));
      return { keys: values.map(infoForKey), nextCursor: next === "0" ? null : next };
    });
  });
  orca.panels.handle("redis.key", async (input) => {
    const conn = requireNoSqlConn(input?.conn, "redis");
    const index = databaseIndex(input.databaseIndex);
    const key = requiredText4(input.key, "Key");
    const cursor = typeof input.cursor === "string" ? input.cursor : void 0;
    return withNoSql(context, conn, (connection) => inspectRedisKey(connection, index, key, cursor, pageOffset(input.offset), pageCount(input.count)));
  });
  orca.panels.handle("redis.command", async (input) => {
    const conn = requireNoSqlConn(input?.conn, "redis");
    const command = parseRedisCommand(requiredText4(input.command, "Command"));
    const readCommand = isRedisReadCommand(command);
    if (conn.readOnly && !readCommand) throw appError("read_only", "This Redis command is blocked on a read-only connection");
    if (!readCommand && !command.name) throw appError("invalid", "Redis command is not supported");
    if (redisCommandRequiresConfirmation(command) && !input.confirmed) throw appError("confirm_required", `Confirm Redis ${command.name} before continuing`);
    return withNoSql(context, conn, async (connection) => {
      const redis = connection;
      const value = await redis.client.call(command.name, ...command.args);
      const values = Array.isArray(value) ? value : [value];
      const columns = [{ name: "Result", type: "text" }];
      const rows = values.map((item) => [cell(item)]);
      return { columns, rows, summary: `${command.name} completed` };
    });
  });
  orca.panels.handle("mongo.test", async (input) => {
    const conn = requireNoSqlConn(input?.conn, "mongodb");
    const started = Date.now();
    return withNoSql(context, conn, async (connection) => ({ serverVersion: connection.serverVersion, latencyMs: Math.max(0, Date.now() - started) }));
  });
  orca.panels.handle("mongo.databases", async (input) => {
    const conn = requireNoSqlConn(input?.conn, "mongodb");
    return withNoSql(context, conn, async (connection) => {
      const result = await connection.client.db("admin").admin().listDatabases({ nameOnly: true });
      return { databases: result.databases.map((database) => database.name).sort() };
    });
  });
  orca.panels.handle("mongo.collections", async (input) => {
    const conn = requireNoSqlConn(input?.conn, "mongodb");
    const database = requiredText4(input.database, "Database");
    return withNoSql(context, conn, async (connection) => {
      const db = connection.db(database);
      const entries = await db.listCollections({}, { nameOnly: false }).toArray();
      const collections = await Promise.all(entries.map(async (entry) => {
        const kind = entry.type === "view" ? "view" : "collection";
        const count = kind === "view" ? null : await db.collection(entry.name).estimatedDocumentCount().catch(() => null);
        return { name: entry.name, kind, count };
      }));
      return { collections: collections.sort((a, b) => a.name.localeCompare(b.name)) };
    });
  });
  orca.panels.handle("mongo.indexes", async (input) => {
    const conn = requireNoSqlConn(input?.conn, "mongodb");
    const database = requiredText4(input.database, "Database");
    const collection = requiredText4(input.collection, "Collection");
    return withNoSql(context, conn, async (connection) => {
      const values = await mongoCollection(connection, database, collection).listIndexes().toArray();
      return { indexes: values.map((index) => JSON.parse(JSON.stringify(index))) };
    });
  });
  orca.panels.handle("mongo.collection.page", async (input) => {
    const conn = requireNoSqlConn(input?.conn, "mongodb");
    const database = requiredText4(input.database, "Database");
    const collection = requiredText4(input.collection, "Collection");
    const [filter, sort, projection] = await Promise.all([
      objectInput(input.filter, "Filter"),
      objectInput(input.sort, "Sort"),
      objectInput(input.projection, "Projection")
    ]);
    const requestedColumns = requestedMongoColumns(input.columns);
    const offset = pageOffset(input.offset);
    const count = pageCount(input.limit);
    return withNoSql(context, conn, async (connection) => {
      const source = mongoCollection(connection, database, collection);
      const [total, documents] = await Promise.all([
        source.countDocuments(filter, { maxTimeMS: 3e4 }),
        source.find(filter, Object.keys(projection).length ? { projection } : {}).sort(sort).skip(offset).limit(count).toArray()
      ]);
      const values = documents;
      const columns = requestedColumns ?? mongoColumns(values);
      return {
        columns,
        rows: mongoRows(columns, values),
        count: total
      };
    });
  });
  orca.panels.handle("mongo.collection.document", async (input) => {
    const conn = requireNoSqlConn(input?.conn, "mongodb");
    const database = requiredText4(input.database, "Database");
    const collection = requiredText4(input.collection, "Collection");
    const [filter, sort, projection] = await Promise.all([
      objectInput(input.filter, "Filter"),
      objectInput(input.sort, "Sort"),
      objectInput(input.projection, "Projection")
    ]);
    const offset = pageOffset(input.offset);
    return withNoSql(context, conn, async (connection) => {
      const value = await mongoCollection(connection, database, collection).find(filter, Object.keys(projection).length ? { projection } : {}).sort(sort).skip(offset).limit(1).next();
      if (!value) return { document: null };
      const text = bsonText(value);
      return { document: text.length > 1e5 ? `${text.slice(0, 1e5)}\u2026` : text };
    });
  });
  orca.panels.handle("mongo.console", async (input) => {
    const conn = requireNoSqlConn(input?.conn, "mongodb");
    const statement = requiredText4(input.statement, "Statement");
    const database = typeof input.database === "string" && input.database ? input.database : conn.database;
    const parsed = await parseMongoStatement(statement);
    if (conn.readOnly && !mongoCommandIsReadOnly(parsed)) throw appError("read_only", "This MongoDB command is blocked on a read-only connection");
    if (mongoStatementRequiresConfirmation(parsed) && !input.confirmed) throw appError("confirm_required", "This MongoDB statement can change or remove data");
    return withNoSql(context, conn, (connection) => executeMongoStatement(connection, database ?? connection.db().databaseName, statement, Boolean(conn.readOnly), Boolean(input.confirmed)));
  });
  orca.panels.handle("mongo.export.start", async (input) => {
    const conn = requireNoSqlConn(input?.conn, "mongodb");
    const database = requiredText4(input.database, "Database");
    const collection = requiredText4(input.collection, "Collection");
    if (input.format !== "json" && input.format !== "csv") throw appError("invalid", "MongoDB export supports JSON and CSV");
    const [filter, sort, projection] = await Promise.all([
      objectInput(input.filter, "Filter"),
      objectInput(input.sort, "Sort"),
      objectInput(input.projection, "Projection")
    ]);
    const built = await withNoSql(context, conn, async (connection) => {
      if (input.format === "csv") {
        const mongo = connection;
        const columns = await mongoCsvColumns(mongo, database, collection, filter, sort, projection);
        return buildExportAsync(columns, mongoCsvExportRows(mongo, database, collection, filter, sort, projection, columns), { format: "csv", quoteIdent: (name) => name, maxRows: LIMITS.exportMaxRows, maxBytes: LIMITS.exportMaxBytes });
      }
      const chunks = [];
      let count = 0;
      let bytes = 2;
      let truncated = false;
      for await (const [document] of mongoExportRows(connection, database, collection, filter, sort, projection, "json")) {
        if (count >= LIMITS.exportMaxRows) {
          truncated = true;
          break;
        }
        const value = String(document);
        const addition = Buffer.byteLength(value) + (count ? 2 : 0);
        if (bytes + addition > LIMITS.exportMaxBytes) {
          truncated = true;
          break;
        }
        chunks.push(value);
        bytes += addition;
        count += 1;
      }
      return { text: `[
${chunks.map((value) => "  " + value).join(",\n")}
]
`, rows: count, truncated };
    });
    const stored = context.exports.put(built.text, { rows: built.rows, truncated: built.truncated });
    return { ...stored, rows: built.rows, truncated: built.truncated };
  });
}

// src/worker/handlers/query.ts
function registerQueryHandlers(context) {
  const { orca, jobs } = context;
  orca.panels.handle("query.start", (input, request) => jobs.start({
    conn: requireConn(input?.conn),
    consoleId: input.consoleId,
    sql: input.sql,
    maxRows: input.maxRows,
    confirmed: input.confirmed,
    panelId: request.panel.id
  }));
  orca.panels.handle("query.status", (input) => jobs.status(input.jobId));
  orca.panels.handle("query.cancel", async (input) => {
    await jobs.cancel(input.jobId);
    return null;
  });
}

// src/worker/handlers/result.ts
function registerResultHandlers(context) {
  const { orca, results, jobs } = context;
  orca.panels.handle("result.page", (input) => results.page(input.resultId, input));
  orca.panels.handle("result.cell", (input) => results.cell(input.resultId, input.row, input.col, input.sort, input.filter));
  orca.panels.handle("result.release", (input) => {
    results.release(input.resultId);
    jobs.forgetResult(input.resultId);
    return null;
  });
}

// src/worker/handlers/workspace.ts
import { open, readdir, readFile as readFile2, stat as stat2, writeFile } from "node:fs/promises";
import { basename as basename2, extname, isAbsolute, join as join2, relative, sep } from "node:path";

// src/shared/orcadb.ts
function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function emptyDoc() {
  return { format: 1, connections: [] };
}
function parseOrcadb(text) {
  if (!text.trim()) return { ok: true, doc: emptyDoc() };
  const fail = (error) => ({ ok: false, error });
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return fail(`Invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isObject(value)) return fail("Document must be an object");
  if (value.format !== 1) return fail("format must be 1");
  if (!Array.isArray(value.connections)) return fail("connections must be an array");
  for (const [index, connection] of value.connections.entries()) {
    const path2 = `connections[${index}]`;
    if (!isObject(connection)) return fail(`${path2} must be an object`);
    for (const key of ["id", "name", "host"]) {
      if (typeof connection[key] !== "string") return fail(`${path2}.${key} must be a string`);
    }
    if (connection.driver !== "postgres" && connection.driver !== "mysql" && connection.driver !== "oracle") {
      if (connection.driver !== "redis" && connection.driver !== "mongodb") return fail(`${path2}.driver must be postgres, mysql, oracle, redis or mongodb`);
    }
    if (!Number.isInteger(connection.port)) return fail(`${path2}.port must be an integer`);
    if (connection.driver === "mongodb" && isObject(connection.mongodb) && typeof connection.mongodb.connectionString === "string") {
      try {
        connection.mongodb.connectionString = sanitizeMongoUri(connection.mongodb.connectionString).connectionString;
      } catch (error) {
        return fail(`${path2}.mongodb.connectionString is invalid: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  return { ok: true, doc: value };
}

// src/worker/workspace-scan.ts
import { createHash } from "node:crypto";
import { lstat, opendir, readFile, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
var MAX_DEPTH = 4;
var MAX_ENTRIES_PER_WORKSPACE = 5e3;
var SCAN_BUDGET_MS = 2e3;
var SKIPPED_DIRECTORIES = /* @__PURE__ */ new Set(["node_modules", ".git", ".orca", "dist", "build", "target", ".venv"]);
function isWslPath(path2) {
  const lower = path2.toLowerCase();
  return lower.startsWith("\\\\wsl.localhost\\") || lower.startsWith("\\\\wsl$\\") || lower.startsWith("//wsl.localhost/");
}
function isLocalWorkspace(workspace) {
  return (workspace.hostId === "local" || workspace.hostId === null) && !isWslPath(workspace.path);
}
async function scanWorkspace(workspace, fingerprint2, deadline) {
  const root = resolve(workspace.path);
  try {
    const rootInfo = await lstat(root);
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) return null;
  } catch {
    return null;
  }
  let entriesScanned = 0;
  let newest = null;
  async function visit(directoryPath, depth) {
    if (depth > MAX_DEPTH || Date.now() >= deadline || entriesScanned >= MAX_ENTRIES_PER_WORKSPACE) return;
    let directory;
    try {
      directory = await opendir(directoryPath);
    } catch {
      return;
    }
    try {
      for await (const entry of directory) {
        if (Date.now() >= deadline || entriesScanned >= MAX_ENTRIES_PER_WORKSPACE) return;
        entriesScanned++;
        if (entry.isSymbolicLink()) continue;
        const entryPath = join(directoryPath, entry.name);
        if (entry.isDirectory()) {
          if (depth < MAX_DEPTH && !SKIPPED_DIRECTORIES.has(entry.name)) {
            await visit(entryPath, depth + 1);
          }
          continue;
        }
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".orcadb")) continue;
        try {
          const fileInfo = await stat(entryPath);
          if (!fileInfo.isFile() || fileInfo.size !== fingerprint2.size) continue;
          const bytes = await readFile(entryPath);
          const hash = createHash("sha256").update(bytes).digest("hex");
          if (hash !== fingerprint2.sha256.toLowerCase()) continue;
          if (!newest || fileInfo.mtimeMs > newest.mtimeMs) {
            newest = { path: resolve(entryPath), mtimeMs: fileInfo.mtimeMs };
          }
        } catch {
        }
      }
    } catch {
    }
  }
  await visit(root, 0);
  return newest;
}
async function findMatchingWorkspaceFile(workspaces, focusedWorkspaceId, fingerprint2) {
  const startedAt = Date.now();
  const deadline = startedAt + SCAN_BUDGET_MS;
  const localWorkspaces = workspaces.filter(isLocalWorkspace);
  const ordered = focusedWorkspaceId ? [
    ...localWorkspaces.filter((workspace) => workspace.id === focusedWorkspaceId),
    ...localWorkspaces.filter((workspace) => workspace.id !== focusedWorkspaceId)
  ] : localWorkspaces;
  for (const workspace of ordered) {
    if (Date.now() >= deadline) break;
    const match = await scanWorkspace(workspace, fingerprint2, deadline);
    if (match) {
      return {
        workspaceId: workspace.id,
        path: match.path,
        name: basename(match.path),
        at: Date.now()
      };
    }
  }
  return null;
}

// src/worker/handlers/workspace.ts
var LAST_WORKSPACE_KEY = "lastWorkspace";
var LAST_WORKSPACE_BY_WORKSPACE_KEY = "lastWorkspaceByWorkspace";
var MAX_WORKSPACE_RECORDS = 50;
var MAX_DOCUMENT_BYTES = 64 * 1024 * 1024;
var MAX_PANEL_DOCUMENT_BYTES = 1024 * 1024;
var DEFAULT_TOOLTIP = "Open last database workspace";
var NEW_DOCUMENT_NAME = "database.orcadb";
var NEW_DOCUMENT = '{"format":1,"connections":[]}\n';
var OPEN_LAST_NOTICE = "No database workspace yet. Create one from the + menu: New database workspace.";
var PANEL_FILE_UNAVAILABLE = "The last database workspace file is unavailable or could not be read.";
function invalidNoteInput() {
  throw appError("invalid", "Workspace document fingerprint is invalid");
}
function validateNoteOpenedInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return invalidNoteInput();
  const value = input;
  const allowed = /* @__PURE__ */ new Set(["workspaceId", "sha256", "size"]);
  if (Object.keys(value).some((key) => !allowed.has(key))) return invalidNoteInput();
  if ("workspaceId" in value && (typeof value.workspaceId !== "string" || !value.workspaceId.trim())) return invalidNoteInput();
  if (typeof value.sha256 !== "string" || !/^[\da-f]{64}$/i.test(value.sha256)) return invalidNoteInput();
  if (!Number.isInteger(value.size) || value.size < 0 || value.size > MAX_DOCUMENT_BYTES) {
    return invalidNoteInput();
  }
  return {
    ...typeof value.workspaceId === "string" ? { workspaceId: value.workspaceId } : {},
    sha256: value.sha256,
    size: value.size
  };
}
function isWorkspaceFileRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record2 = value;
  return typeof record2.path === "string" && isAbsolute(record2.path) && typeof record2.name === "string" && record2.name.length > 0 && typeof record2.at === "number" && Number.isFinite(record2.at);
}
function isLastWorkspace(value) {
  return isWorkspaceFileRecord(value) && typeof value.workspaceId === "string" && value.workspaceId.length > 0;
}
function hostErrorCode(error) {
  const code = error?.code;
  return typeof code === "string" ? code : void 0;
}
function validatePanelInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length > 0) {
    throw appError("invalid", "Panel request does not accept input");
  }
}
function panelConnection(connection) {
  const safe = {
    id: connection.id,
    name: connection.name,
    driver: connection.driver,
    host: connection.host,
    port: connection.port
  };
  if (typeof connection.database === "string") safe.database = connection.database;
  if (typeof connection.connectString === "string") safe.connectString = connection.connectString;
  if (typeof connection.readOnly === "boolean") safe.readOnly = connection.readOnly;
  if (connection.color === "red" || connection.color === "orange" || connection.color === "yellow" || connection.color === "green" || connection.color === "blue" || connection.color === "purple") {
    safe.color = connection.color;
  }
  if (connection.oracle && typeof connection.oracle.sid === "boolean") {
    safe.oracle = { sid: connection.oracle.sid };
  }
  if (connection.tls && ["disable", "require", "verify-ca", "verify-full"].includes(connection.tls.mode)) {
    safe.tls = { mode: connection.tls.mode };
  }
  if (connection.ssh && typeof connection.ssh.host === "string" && Number.isInteger(connection.ssh.port)) {
    safe.ssh = { host: connection.ssh.host, port: connection.ssh.port };
  }
  if (Array.isArray(connection.schemas) && connection.schemas.every((schema) => typeof schema === "string")) {
    safe.schemas = [...connection.schemas];
  }
  return safe;
}
async function readPanelDocument(path2) {
  let file;
  try {
    file = await open(path2, "r");
    const metadata = await file.stat();
    if (!metadata.isFile()) return { error: PANEL_FILE_UNAVAILABLE };
    if (metadata.size > MAX_PANEL_DOCUMENT_BYTES) {
      return { error: "The last database workspace is too large for the sidebar (1 MiB maximum)." };
    }
    const bytes = Buffer.alloc(MAX_PANEL_DOCUMENT_BYTES + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset > MAX_PANEL_DOCUMENT_BYTES) {
      return { error: "The last database workspace is too large for the sidebar (1 MiB maximum)." };
    }
    return { text: bytes.subarray(0, offset).toString("utf8") };
  } catch {
    return { error: PANEL_FILE_UNAVAILABLE };
  } finally {
    try {
      await file?.close();
    } catch {
    }
  }
}
function toWorkspaceFileRecord(record2) {
  return { path: record2.path, name: record2.name, at: record2.at };
}
function limitWorkspaceRecords(records) {
  const newest = Object.entries(records).sort(([, left], [, right]) => right.at - left.at).slice(0, MAX_WORKSPACE_RECORDS);
  return Object.fromEntries(newest);
}
function isInsideWorkspace(workspacePath, filePath) {
  const pathFromRoot = relative(workspacePath, filePath);
  return pathFromRoot.length > 0 && pathFromRoot !== ".." && !pathFromRoot.startsWith(`..${sep}`) && !isAbsolute(pathFromRoot);
}
async function fileExists(path2) {
  try {
    return (await stat2(path2)).isFile();
  } catch {
    return false;
  }
}
async function writeWorkspaceHistory(context, history) {
  const { storage } = context.orca;
  await Promise.all([
    storage.set(LAST_WORKSPACE_BY_WORKSPACE_KEY, history.byWorkspace),
    history.last ? storage.set(LAST_WORKSPACE_KEY, history.last) : storage.delete(LAST_WORKSPACE_KEY)
  ]);
}
async function readWorkspaceHistory(context) {
  const { storage } = context.orca;
  const [storedLast, storedByWorkspace] = await Promise.all([
    storage.get(LAST_WORKSPACE_KEY),
    storage.get(LAST_WORKSPACE_BY_WORKSPACE_KEY)
  ]);
  let last = isLastWorkspace(storedLast) ? storedLast : void 0;
  const storedEntries = storedByWorkspace && typeof storedByWorkspace === "object" && !Array.isArray(storedByWorkspace) ? Object.entries(storedByWorkspace) : [];
  const validEntries = storedEntries.filter(([workspaceId, record2]) => workspaceId.length > 0 && isWorkspaceFileRecord(record2));
  const existingEntries = await Promise.all(validEntries.map(async ([workspaceId, record2]) => {
    const entry = record2;
    return await fileExists(entry.path) ? [workspaceId, toWorkspaceFileRecord(entry)] : null;
  }));
  let byWorkspace = Object.fromEntries(existingEntries.filter((entry) => entry !== null));
  if (last && !await fileExists(last.path)) last = void 0;
  if (Object.keys(byWorkspace).length === 0 && last) {
    byWorkspace = { [last.workspaceId]: toWorkspaceFileRecord(last) };
  }
  byWorkspace = limitWorkspaceRecords(byWorkspace);
  const history = { last, byWorkspace };
  const mapIsUnchanged = storedByWorkspace == null && Object.keys(byWorkspace).length === 0 || storedByWorkspace !== null && typeof storedByWorkspace === "object" && !Array.isArray(storedByWorkspace) && JSON.stringify(storedByWorkspace) === JSON.stringify(byWorkspace);
  const lastIsUnchanged = last ? isLastWorkspace(storedLast) && storedLast.workspaceId === last.workspaceId && storedLast.path === last.path && storedLast.name === last.name && storedLast.at === last.at : storedLast == null;
  if (!mapIsUnchanged || !lastIsUnchanged) await writeWorkspaceHistory(context, history);
  return history;
}
async function copyIntoWorkspace(source, workspaceRoot) {
  const info = await stat2(source);
  if (!info.isFile() || info.size > MAX_DOCUMENT_BYTES) throw new Error("The database workspace file cannot be copied");
  const content = await readFile2(source);
  const ext = extname(source) || ".orcadb";
  const stem = basename2(source, ext);
  for (let index = 1; index <= 50; index++) {
    const target = join2(workspaceRoot, index === 1 ? `${stem}${ext}` : `${stem}-${index}${ext}`);
    try {
      const existing = await readFile2(target);
      if (existing.equals(content)) return target;
      continue;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    try {
      await writeFile(target, content, { flag: "wx" });
      return target;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  throw new Error("No free file name for the database workspace copy");
}
async function showNoWorkspace(context, signal) {
  await context.orca.host.call("notifications.show", {
    title: "DB Explorer",
    body: OPEN_LAST_NOTICE
  }, { signal });
}
async function openInFocusedWorkspace(context, focusedWorkspaceId, history, signal) {
  if (!focusedWorkspaceId) return false;
  const { orca } = context;
  try {
    const { workspaces } = await orca.host.call("workspace.list", {}, { signal });
    const focused = workspaces.find((item) => item.id === focusedWorkspaceId);
    if (!focused || !isLocalWorkspace(focused)) return false;
    const names = (await readdir(focused.path, { withFileTypes: true })).filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".orcadb")).map((entry) => entry.name).sort((a, b) => a === NEW_DOCUMENT_NAME ? -1 : b === NEW_DOCUMENT_NAME ? 1 : a.localeCompare(b));
    let name = names[0];
    if (!name) {
      name = NEW_DOCUMENT_NAME;
      try {
        await writeFile(join2(focused.path, name), NEW_DOCUMENT, { flag: "wx" });
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
    }
    const path2 = join2(focused.path, name);
    history.byWorkspace = limitWorkspaceRecords({
      ...history.byWorkspace,
      [focused.id]: { path: path2, name, at: Date.now() }
    });
    await writeWorkspaceHistory(context, history);
    await orca.host.call("editor.open", { workspaceId: focused.id, path: name }, { signal });
    return true;
  } catch (error) {
    orca.log(`Could not open a database workspace in the focused workspace: ${String(error)}`);
    return false;
  }
}
async function openLastWorkspace(context, signal) {
  const { orca } = context;
  let focusedWorkspaceId;
  try {
    focusedWorkspaceId = (await orca.host.call("workspace.readContext", {}, { signal }))?.workspaceId;
  } catch (error) {
    orca.log(`Could not read the focused workspace: ${String(error)}`);
  }
  const history = await readWorkspaceHistory(context);
  const focusedRecord = focusedWorkspaceId ? history.byWorkspace[focusedWorkspaceId] : void 0;
  if (focusedWorkspaceId && focusedRecord) {
    let path2 = focusedRecord.path;
    try {
      const { workspaces: workspaces2 } = await orca.host.call("workspace.list", {}, { signal });
      const workspace2 = workspaces2.find((item) => item.id === focusedWorkspaceId);
      if (workspace2 && isInsideWorkspace(workspace2.path, path2)) path2 = relative(workspace2.path, path2);
    } catch (error) {
      orca.log(`Could not resolve the focused workspace path: ${String(error)}`);
    }
    await orca.host.call("editor.open", {
      workspaceId: focusedWorkspaceId,
      path: path2
    }, { signal });
    return;
  }
  const stored = history.last;
  if (!stored) {
    if (!await openInFocusedWorkspace(context, focusedWorkspaceId, history, signal)) await showNoWorkspace(context, signal);
    return;
  }
  const { workspaces } = await orca.host.call("workspace.list", {}, { signal });
  const focused = focusedWorkspaceId ? workspaces.find((item) => item.id === focusedWorkspaceId) : void 0;
  if (focused && focused.id !== stored.workspaceId && isLocalWorkspace(focused)) {
    try {
      const copied = await copyIntoWorkspace(stored.path, focused.path);
      history.byWorkspace = limitWorkspaceRecords({
        ...history.byWorkspace,
        [focused.id]: { path: copied, name: basename2(copied), at: Date.now() }
      });
      await writeWorkspaceHistory(context, history);
      await orca.host.call("editor.open", {
        workspaceId: focused.id,
        path: relative(focused.path, copied)
      }, { signal });
      return;
    } catch (error) {
      orca.log(`Could not open the database workspace in the focused workspace: ${String(error)}`);
    }
  }
  const workspace = workspaces.find((item) => item.id === stored.workspaceId);
  if (!workspace) {
    if (!await openInFocusedWorkspace(context, focusedWorkspaceId, history, signal)) await showNoWorkspace(context, signal);
    return;
  }
  await orca.host.call("workspace.open", { workspaceId: workspace.id }, { signal });
  try {
    await orca.host.call("editor.open", { workspaceId: workspace.id, path: stored.path }, { signal });
  } catch (error) {
    if (hostErrorCode(error) !== "invalid_params") throw error;
    await orca.host.call("editor.open", {
      workspaceId: workspace.id,
      path: relative(workspace.path, stored.path)
    }, { signal });
  }
}
async function updateOpenLastTooltip(context, focusedWorkspaceId, history, state, signal, knownWorkspaces, knownSourceName) {
  const { orca } = context;
  const ownRecord = focusedWorkspaceId ? history.byWorkspace[focusedWorkspaceId] : void 0;
  const record2 = ownRecord ?? history.last;
  let tooltip = DEFAULT_TOOLTIP;
  if (ownRecord) {
    tooltip = `Open ${ownRecord.name}`;
  } else if (record2) {
    const isOtherWorkspace = !focusedWorkspaceId || history.last?.workspaceId !== focusedWorkspaceId;
    if (isOtherWorkspace) {
      let sourceName = knownSourceName ?? history.last?.workspaceId ?? "";
      if (!knownSourceName) {
        try {
          const workspaces = knownWorkspaces ?? (await orca.host.call(
            "workspace.list",
            {},
            signal ? { signal } : {}
          )).workspaces;
          sourceName = workspaces.find((workspace) => workspace.id === history.last?.workspaceId)?.name ?? sourceName;
        } catch (error) {
          orca.log(`Could not resolve the last workspace display name: ${String(error)}`);
        }
      }
      tooltip = `Open ${record2.name} (from ${sourceName})`;
    } else {
      tooltip = `Open ${record2.name}`;
    }
  }
  if (tooltip === state.current) return;
  try {
    await orca.host.call("statusBar.update", { id: "open-last", tooltip }, signal ? { signal } : {});
    state.current = tooltip;
  } catch (error) {
    orca.log(`Could not update the workspace status bar item: ${String(error)}`);
  }
}
function registerWorkspaceHandlers(context) {
  const { orca } = context;
  let cachedMatch;
  let cachedWorkspaceName;
  let cachedWorkspaceId;
  const tooltipState = { current: DEFAULT_TOOLTIP };
  let contextRevision = 0;
  orca.panels.handle("panel.workspace", async (input) => {
    validatePanelInput(input);
    const last = await orca.storage.get(LAST_WORKSPACE_KEY);
    if (!isLastWorkspace(last)) return { workspace: null, connections: [] };
    const file = await readPanelDocument(last.path);
    if ("error" in file) return { workspace: null, connections: [], error: file.error };
    const parsed = parseOrcadb(file.text);
    if (!parsed.ok) {
      return { workspace: null, connections: [], error: `The last database workspace is invalid: ${parsed.error}` };
    }
    return {
      workspace: { name: last.name },
      connections: parsed.doc.connections.map(panelConnection)
    };
  });
  orca.panels.handle("panel.openWorkspace", async (input, { signal }) => {
    validatePanelInput(input);
    await openLastWorkspace(context, signal);
    return null;
  });
  orca.panels.handle("workspace.noteOpened", async (input, { signal }) => {
    const note = validateNoteOpenedInput(input);
    const revision = ++contextRevision;
    const fingerprint2 = `${note.sha256.toLowerCase()}:${note.size}`;
    const history = await readWorkspaceHistory(context);
    let match = null;
    let workspaces;
    if (cachedMatch?.fingerprint === fingerprint2 && history.last?.workspaceId === cachedMatch.record.workspaceId && history.last.path === cachedMatch.record.path && history.last.name === cachedMatch.record.name && await fileExists(cachedMatch.record.path)) {
      match = { ...cachedMatch.record, at: Date.now() };
      cachedMatch = { fingerprint: fingerprint2, record: match };
    }
    if (!match) {
      cachedMatch = void 0;
      const result = await orca.host.call("workspace.list", {}, { signal });
      workspaces = result.workspaces;
      match = await findMatchingWorkspaceFile(workspaces, note.workspaceId, {
        sha256: note.sha256,
        size: note.size
      });
      if (match) {
        cachedWorkspaceId = match.workspaceId;
        cachedWorkspaceName = workspaces.find((workspace) => workspace.id === match?.workspaceId)?.name;
      }
    }
    if (match) {
      const changed = history.last?.workspaceId !== match.workspaceId || history.last?.path !== match.path || history.last?.name !== match.name;
      cachedMatch = { fingerprint: fingerprint2, record: match };
      history.last = match;
      if (changed) orca.panels.post("panel.workspaceChanged", { name: match.name });
      if (note.workspaceId) {
        history.byWorkspace = limitWorkspaceRecords({
          ...history.byWorkspace,
          [note.workspaceId]: toWorkspaceFileRecord(match)
        });
      }
      await writeWorkspaceHistory(context, history);
    }
    const sourceName = cachedWorkspaceId === history.last?.workspaceId ? cachedWorkspaceName : void 0;
    if (revision === contextRevision) {
      await updateOpenLastTooltip(context, note.workspaceId, history, tooltipState, signal, workspaces, sourceName);
    }
    return null;
  });
  orca.events?.on("workspace.changed", async ({ context: focused }) => {
    const revision = ++contextRevision;
    try {
      const history = await readWorkspaceHistory(context);
      if (revision !== contextRevision) return;
      const sourceName = focused?.workspaceId && focused.workspaceId === history.last?.workspaceId ? focused.displayName : cachedWorkspaceId === history.last?.workspaceId ? cachedWorkspaceName : void 0;
      await updateOpenLastTooltip(context, focused?.workspaceId, history, tooltipState, void 0, void 0, sourceName);
    } catch (error) {
      orca.log(`Could not refresh the workspace status bar item: ${String(error)}`);
    }
  });
  orca.commands?.register("open-last", (_args, { signal }) => openLastWorkspace(context, signal));
}

// src/worker/handlers/index.ts
function registerHandlers(context) {
  registerConnHandlers(context);
  registerMetaHandlers(context);
  registerNoSqlHandlers(context);
  registerConsoleHandlers(context);
  registerQueryHandlers(context);
  registerResultHandlers(context);
  registerTableHandlers(context);
  registerExportHandlers(context);
  registerWorkspaceHandlers(context);
}

// src/shared/sql/scanner.ts
function isSpace(char) {
  if (char === void 0) return false;
  const code = char.charCodeAt(0);
  return code === 32 || code >= 9 && code <= 13 || code >= 128 && /\s/u.test(char);
}
function isWordChar(char) {
  const code = char.charCodeAt(0);
  return code >= 65 && code <= 90 || code >= 97 && code <= 122 || code >= 48 && code <= 57 || char === "_" || char === "$" || code >= 128 && !isSpace(char);
}
function quotedEnd(sql, start, backslash) {
  const quote = sql[start];
  let i = start + 1;
  if (!backslash) {
    while (i < sql.length) {
      const end = sql.indexOf(quote, i);
      if (end < 0) break;
      if (sql[end + 1] !== quote) return end + 1;
      i = end + 2;
    }
    return sql.length;
  }
  while (i < sql.length) {
    if (sql[i] === "\\") {
      i += 2;
    } else if (sql[i] === quote) {
      if (sql[i + 1] !== quote) return i + 1;
      i += 2;
    } else {
      i++;
    }
  }
  return sql.length;
}
function lineEnd(sql, start) {
  let i = start;
  while (i < sql.length && sql[i] !== "\r" && sql[i] !== "\n") i++;
  return i;
}
function blockCommentEnd(sql, start, nested) {
  if (!nested) {
    const end = sql.indexOf("*/", start + 2);
    return end < 0 ? sql.length : end + 2;
  }
  let depth = 1;
  let i = start + 2;
  while (i < sql.length) {
    if (sql.startsWith("*/", i)) {
      i += 2;
      if (--depth === 0) return i;
    } else if (sql.startsWith("/*", i)) {
      depth++;
      i += 2;
    } else {
      i++;
    }
  }
  return sql.length;
}
var dollarTag = /\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/uy;
var qPrefix = /n?q'/iy;
function scanToken(sql, start, dialect, delimiter) {
  const char = sql[start];
  const mysql = dialect === "mysql";
  const pg = dialect === "postgres";
  if (isSpace(char)) {
    let end = start + 1;
    while (isSpace(sql[end])) end++;
    return { kind: "space", end };
  }
  if (char === "-" && sql[start + 1] === "-" && (!mysql || start + 2 === sql.length || isSpace(sql[start + 2])) || mysql && char === "#") {
    return { kind: "comment", end: lineEnd(sql, start) };
  }
  if (char === "/" && sql[start + 1] === "*") {
    return { kind: "comment", end: blockCommentEnd(sql, start, pg) };
  }
  if (char === "'" || char === '"' || mysql && char === "`") {
    return { kind: "quoted", end: quotedEnd(sql, start, mysql && char !== "`") };
  }
  if (pg && (char === "e" || char === "E") && sql[start + 1] === "'") {
    return { kind: "quoted", end: quotedEnd(sql, start + 1, true) };
  }
  if (pg && char === "$") {
    dollarTag.lastIndex = start;
    const tag = dollarTag.exec(sql)?.[0];
    if (tag !== void 0) {
      const close = sql.indexOf(tag, start + tag.length);
      return { kind: "quoted", end: close < 0 ? sql.length : close + tag.length };
    }
  }
  if (dialect === "oracle" && (char === "q" || char === "Q" || char === "n" || char === "N")) {
    qPrefix.lastIndex = start;
    const prefix = qPrefix.exec(sql);
    if (prefix !== null && qPrefix.lastIndex < sql.length) {
      const open2 = String.fromCodePoint(sql.codePointAt(qPrefix.lastIndex));
      const close = { "[": "]", "{": "}", "(": ")", "<": ">" }[open2] ?? open2;
      const closing = close + "'";
      const end = sql.indexOf(closing, qPrefix.lastIndex + open2.length);
      return { kind: "quoted", end: end < 0 ? sql.length : end + closing.length };
    }
  }
  if (isWordChar(char)) {
    let end = start + 1;
    while (end < sql.length && isWordChar(sql[end]) && (delimiter === void 0 || !sql.startsWith(delimiter, end))) end++;
    return { kind: "word", end };
  }
  return { kind: "symbol", end: start + 1 };
}

// src/shared/sql/split.ts
var delimiterLine = /DELIMITER[^\S\r\n]+(\S+)[^\S\r\n]*(?=\r|\n|$)/iy;
var slashLine = /\/[^\S\r\n]*(?=\r|\n|$)/y;
function atLineStart(sql, offset) {
  for (let i = offset - 1; i >= 0; i--) {
    if (sql[i] === "\r" || sql[i] === "\n") break;
    if (!isSpace(sql[i])) return false;
  }
  return true;
}
var plsqlUnits = /* @__PURE__ */ new Set(["PROCEDURE", "FUNCTION", "PACKAGE", "TRIGGER", "TYPE"]);
function isPlsqlPrefix(words) {
  if (words[0] === "BEGIN" || words[0] === "DECLARE") return true;
  if (words[0] !== "CREATE") return false;
  let i = 1;
  if (words[i] === "OR" && words[i + 1] === "REPLACE") i += 2;
  if (words[i] === "EDITIONABLE" || words[i] === "NONEDITIONABLE") i++;
  return plsqlUnits.has(words[i] ?? "");
}
function splitStatements(sql, dialect) {
  const statements = [];
  const oracle = dialect === "oracle";
  const mysql = dialect === "mysql";
  let delimiter = ";";
  let start = -1;
  let hasContent = false;
  let plsql = false;
  let checkPlsql = oracle;
  const prefix = [];
  function emit(boundary) {
    if (hasContent) {
      let end = boundary;
      while (end > start && isSpace(sql[end - 1])) end--;
      statements.push({ text: sql.slice(start, end), start, end });
    }
    start = -1;
    hasContent = false;
    plsql = false;
    checkPlsql = oracle;
    prefix.length = 0;
  }
  for (let i = 0; i < sql.length; ) {
    const char = sql[i];
    if (mysql && (char === "D" || char === "d") && atLineStart(sql, i)) {
      delimiterLine.lastIndex = i;
      const directive = delimiterLine.exec(sql);
      if (directive !== null) {
        emit(i);
        delimiter = directive[1];
        i = delimiterLine.lastIndex;
        continue;
      }
    }
    if (oracle && char === "/" && atLineStart(sql, i)) {
      slashLine.lastIndex = i;
      if (slashLine.test(sql)) {
        emit(i);
        i = slashLine.lastIndex;
        continue;
      }
    }
    if (!plsql && sql.startsWith(delimiter, i)) {
      emit(i);
      i += delimiter.length;
      continue;
    }
    const token = scanToken(sql, i, dialect, delimiter === ";" ? void 0 : delimiter);
    if (token.kind !== "space") {
      if (start < 0) start = i;
      if (token.kind !== "comment") {
        hasContent = true;
        if (checkPlsql) {
          prefix.push(token.kind === "word" ? sql.slice(i, token.end).toUpperCase() : "");
          plsql = isPlsqlPrefix(prefix);
          checkPlsql = !plsql && prefix[0] === "CREATE" && prefix.length < 5;
        }
      }
    }
    i = token.end;
  }
  emit(sql.length);
  return statements;
}

// src/shared/sql/classify.ts
var reads = /* @__PURE__ */ new Set(["SELECT", "SHOW", "DESCRIBE", "DESC", "VALUES", "TABLE"]);
var sessions = /* @__PURE__ */ new Set(["SET", "USE"]);
var transactions = /* @__PURE__ */ new Set(["BEGIN", "COMMIT", "ROLLBACK", "SAVEPOINT", "RELEASE"]);
var dml = /* @__PURE__ */ new Set(["INSERT", "UPDATE", "DELETE", "MERGE"]);
var writes = /* @__PURE__ */ new Set([...dml, "REPLACE", "CALL", "EXEC", "EXECUTE", "DO", "COPY", "LOAD"]);
var ddl = /* @__PURE__ */ new Set(["CREATE", "ALTER", "DROP", "TRUNCATE", "RENAME", "GRANT", "REVOKE", "COMMENT"]);
var pgReadOnlySettings = /* @__PURE__ */ new Set([
  "TRANSACTION_READ_ONLY",
  "DEFAULT_TRANSACTION_READ_ONLY",
  '"TRANSACTION_READ_ONLY"',
  '"DEFAULT_TRANSACTION_READ_ONLY"'
]);
var mysqlReadOnlySettings = /* @__PURE__ */ new Set([
  "TRANSACTION_READ_ONLY",
  "TX_READ_ONLY",
  '"TRANSACTION_READ_ONLY"',
  '"TX_READ_ONLY"',
  "`TRANSACTION_READ_ONLY`",
  "`TX_READ_ONLY`"
]);
function tokensOf(text, dialect) {
  const tokens = [];
  for (let i = 0; i < text.length; ) {
    const token = scanToken(text, i, dialect);
    if (token.kind !== "space" && token.kind !== "comment") {
      tokens.push(text.slice(i, token.end).toUpperCase());
    }
    i = token.end;
  }
  return withoutLeadingParens(tokens);
}
function postgresSetConfigUnlocks(text) {
  const tokens = [];
  for (let i = 0; i < text.length; ) {
    const token = scanToken(text, i, "postgres");
    if (token.kind !== "space" && token.kind !== "comment") {
      tokens.push({ text: text.slice(i, token.end), kind: token.kind });
    }
    i = token.end;
  }
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const quotedIdentifier = token.kind === "quoted" && token.text.startsWith('"') ? token.text.slice(1, -1).replaceAll('""', '"') : null;
    if (token.kind !== "word" && quotedIdentifier === null) continue;
    if ((quotedIdentifier ?? token.text).toLowerCase() !== "set_config" || tokens[i + 1]?.text !== "(") continue;
    const firstArg = tokens[i + 2];
    if (!firstArg) return true;
    const raw = firstArg.text;
    const stringLiteral = firstArg.kind === "quoted" && (raw.startsWith("'") || /^[eE]'/.test(raw) || raw.startsWith("$") && raw.indexOf("$", 1) > 0);
    if (!stringLiteral) return true;
    if (raw.toLowerCase().includes("transaction_read_only")) return true;
    if (tokens[i + 3]?.text !== ",") return true;
  }
  return false;
}
function withoutLeadingParens(tokens) {
  let i = 0;
  while (tokens[i] === "(") i++;
  return tokens.slice(i);
}
function startsWith(tokens, ...prefix) {
  return prefix.every((word, i) => tokens[i] === word);
}
function containsPair(tokens, first, second) {
  return tokens.some((word, i) => word === first && tokens[i + 1] === second);
}
function topLevel(tokens) {
  const result = [];
  let depth = 0;
  for (const token of tokens) {
    if (token === "(") {
      depth++;
    } else if (token === ")") {
      if (depth === 0) break;
      depth--;
    } else if (depth === 0) {
      result.push(token);
    }
  }
  return result;
}
function classifyExplain(tokens, dialect) {
  let analyze = false;
  let i = 1;
  if (tokens[i] === "(") {
    i++;
    while (i < tokens.length && tokens[i] !== ")") {
      if (tokens[i] === "ANALYZE") {
        analyze = !["FALSE", "OFF", "0"].includes(tokens[i + 1] ?? "");
      }
      i++;
    }
    i++;
  } else {
    while (tokens[i] === "ANALYZE" || tokens[i] === "VERBOSE") {
      if (tokens[i] === "ANALYZE") analyze = true;
      i++;
    }
  }
  if (analyze) {
    const kind = classifyTokens(withoutLeadingParens(tokens.slice(i)), dialect);
    if (kind === "write" || kind === "ddl") return "write";
  }
  return "read";
}
function classifyTokens(tokens, dialect) {
  const first = tokens[0];
  if (first === void 0) return "unknown";
  if (first === "WITH") {
    return tokens.some((token) => dml.has(token)) ? "write" : "read";
  }
  if (first === "RESET") return dialect === "mysql" ? "write" : "session";
  if (first === "EXPLAIN") {
    if (dialect === "oracle" && tokens[1] === "PLAN") return "write";
    return classifyExplain(tokens, dialect);
  }
  if (first === "SELECT") {
    if (containsPair(tokens, "FOR", "UPDATE")) return "write";
    if (dialect === "postgres" && topLevel(tokens).includes("INTO")) return "write";
  }
  if (reads.has(first)) return "read";
  if (sessions.has(first) || startsWith(tokens, "ALTER", "SESSION")) return "session";
  if (dialect === "oracle" && (first === "BEGIN" || first === "DECLARE")) return "unknown";
  if (transactions.has(first) || startsWith(tokens, "START", "TRANSACTION")) return "transaction";
  if (writes.has(first)) return "write";
  if (ddl.has(first)) return "ddl";
  return "unknown";
}
function classify(text, dialect) {
  return classifyTokens(tokensOf(text, dialect), dialect);
}
function isDangerous(text, dialect) {
  const tokens = topLevel(tokensOf(text, dialect));
  let command = 0;
  if (tokens[0] === "WITH") {
    command = tokens.findIndex((token, i) => i > 0 && (dml.has(token) || reads.has(token)));
  }
  const first = tokens[command];
  if (first === "DROP") return tokens[command + 1] ? `DROP ${tokens[command + 1]}` : "DROP";
  if (first === "TRUNCATE") return "TRUNCATE";
  if (first === "UPDATE" || first === "DELETE") {
    return tokens.slice(command + 1).includes("WHERE") ? null : `${first} without WHERE`;
  }
  if (startsWith(tokens, "ALTER", "TABLE") && tokens.slice(2).includes("DROP")) {
    return "ALTER TABLE \u2026 DROP";
  }
  return null;
}
function postgresUnlocks(tokens) {
  if (tokens[0] === "RESET") {
    if (tokens[1] === "ALL" || tokens[1] === "ROLE" || pgReadOnlySettings.has(tokens[1] ?? "")) return true;
    if (startsWith(tokens, "RESET", "SESSION", "AUTHORIZATION")) return true;
  }
  if (tokens[0] === "SET") {
    const index = ["SESSION", "LOCAL"].includes(tokens[1] ?? "") ? 2 : 1;
    if (pgReadOnlySettings.has(tokens[index] ?? "")) return true;
  }
  return containsPair(tokens, "READ", "WRITE") && (startsWith(tokens, "SET", "SESSION", "CHARACTERISTICS", "AS", "TRANSACTION") || startsWith(tokens, "SET", "TRANSACTION") || startsWith(tokens, "START", "TRANSACTION") || tokens[0] === "BEGIN");
}
function mysqlUnlocks(tokens) {
  if (tokens[0] === "SET") {
    let index = 1;
    if (tokens[index] === "@" && tokens[index + 1] === "@") index += 2;
    if (tokens[index] === "SESSION" || tokens[index] === "GLOBAL") {
      index++;
      if (tokens[index] === ".") index++;
    }
    if (mysqlReadOnlySettings.has(tokens[index] ?? "")) return true;
    if (tokens[index] === "TRANSACTION") return containsPair(tokens.slice(index + 1), "READ", "WRITE");
  }
  return startsWith(tokens, "START", "TRANSACTION") && containsPair(tokens, "READ", "WRITE");
}
function unlocksWrites(text, dialect) {
  const tokens = tokensOf(text, dialect);
  if (dialect === "postgres") return postgresSetConfigUnlocks(text) || postgresUnlocks(tokens);
  if (dialect === "mysql") return mysqlUnlocks(tokens);
  return startsWith(tokens, "SET", "TRANSACTION", "READ", "WRITE");
}

// src/worker/util/errors.ts
function describeDriverError(driver, error) {
  try {
    return driver.describeError(error);
  } catch {
    return { code: "driver", message: error instanceof Error ? error.message : String(error) };
  }
}
var MISSING_USER_MESSAGE = "The database user is not set on this machine. Open the connection settings and enter it under Personal";
function mapDriverError(driver, error, options = { hasPassword: false }) {
  const info = describeDriverError(driver, error);
  if (info.code === "auth_failed" && !options.hasPassword) {
    return appError("needs_password", "Enter the database password and try again");
  }
  if (info.code === "auth_failed" && options.hasUser === false) {
    return appError("invalid", `${MISSING_USER_MESSAGE} (${info.message})`);
  }
  const code = info.code === "auth_failed" ? "auth_failed" : info.code;
  const message = options.stage ? `${options.stage}: ${info.message}` : info.message;
  return appError(code, message);
}

// src/worker/jobs.ts
var MAX_STATEMENTS_PER_JOB = 500;
var defaultClock = {
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle)
};
var JobRunner = class {
  sessions;
  results;
  orca;
  clock;
  jobs = /* @__PURE__ */ new Map();
  activeConsoles = /* @__PURE__ */ new Map();
  resultDrivers = /* @__PURE__ */ new Map();
  nextId = 1;
  constructor(orca, sessions2, results, options) {
    this.orca = orca;
    this.sessions = sessions2;
    this.results = results;
    this.clock = options?.clock ?? defaultClock;
  }
  start(input) {
    if (!input.conn || !input.consoleId || typeof input.sql !== "string" || !input.panelId) {
      throw appError("invalid", "Connection, console, SQL and panel are required");
    }
    if (!Number.isInteger(input.maxRows) || input.maxRows < 1 || input.maxRows > LIMITS.fetchAllRows) {
      throw appError("invalid", "maxRows must be a positive integer no greater than 100000");
    }
    if (input.conn.driver !== "postgres" && input.conn.driver !== "mysql" && input.conn.driver !== "oracle") {
      throw appError("invalid", "SQL consoles require a PostgreSQL, MySQL, or Oracle connection");
    }
    const dialect = input.conn.driver;
    const statements = splitStatements(input.sql, dialect);
    if (statements.length > MAX_STATEMENTS_PER_JOB) {
      throw appError("invalid", "Scripts are limited to 500 statements per query");
    }
    const active = this.activeConsoles.get(input.consoleId);
    if (active) throw appError("conflict", `Console ${input.consoleId} already has a running query`);
    if (input.conn.readOnly) {
      for (const statement of statements) {
        const kind = classify(statement.text, dialect);
        if (!["read", "session", "transaction"].includes(kind) || unlocksWrites(statement.text, dialect)) {
          throw appError("read_only", `${kind} statement blocked: ${statement.text.slice(0, 200)}`);
        }
      }
    }
    if (!input.confirmed) {
      const reasons = statements.flatMap((statement, index) => {
        const reason = isDangerous(statement.text, dialect);
        return reason ? [`${index + 1}: ${reason}`] : [];
      });
      if (reasons.length) throw appError("confirm_required", reasons.join("; "));
    }
    const jobId = `j-${this.nextId++}`;
    const state = {
      jobId,
      consoleId: input.consoleId,
      state: "running",
      currentIndex: 0,
      statements: statements.map((statement, index) => ({
        index,
        sql: statement.text.slice(0, 200),
        range: [statement.start, statement.end],
        elapsedMs: 0,
        outcome: null
      }))
    };
    const job = { state, conn: input.conn, panelId: input.panelId, cancelRequested: false, resultIds: [] };
    this.jobs.set(jobId, job);
    this.activeConsoles.set(input.consoleId, jobId);
    void this.run(job, statements, input.maxRows);
    return { jobId };
  }
  post(job) {
    this.orca.panels.post("query.update", job.state, { panel: job.panelId });
  }
  keepResult(job, resultId) {
    job.resultIds.push(resultId);
    for (const [id] of this.resultDrivers) if (!this.results.has(id)) this.resultDrivers.delete(id);
    while (job.resultIds.length > LIMITS.scriptMaxResults) {
      const expired = job.resultIds.shift();
      this.results.release(expired);
      this.resultDrivers.delete(expired);
    }
  }
  async run(job, statements, maxRows) {
    try {
      if (job.cancelRequested) {
        job.state.state = "cancelled";
        if (job.state.statements[0]) job.state.statements[0].outcome = { kind: "error", code: "cancelled", message: "Query cancelled" };
        for (let index = 1; index < job.state.statements.length; index++) job.state.statements[index].outcome = { kind: "skipped" };
        this.post(job);
        return;
      }
      const consoleSession = await this.sessions.console(job.conn, job.state.consoleId);
      job.session = consoleSession.session;
      if (consoleSession.reopened) job.state.sessionReset = true;
      this.sessions.markConsoleBusy(job.state.consoleId);
      if (job.cancelRequested) {
        job.state.state = "cancelled";
        if (job.state.statements[0]) job.state.statements[0].outcome = { kind: "error", code: "cancelled", message: "Query cancelled" };
        for (let index = 1; index < job.state.statements.length; index++) job.state.statements[index].outcome = { kind: "skipped" };
        this.post(job);
        return;
      }
      let stopped = job.cancelRequested;
      for (let index = 0; index < statements.length; index++) {
        if (stopped) {
          job.state.statements[index].outcome = { kind: "skipped" };
          this.post(job);
          continue;
        }
        job.state.currentIndex = index;
        const statement = statements[index];
        const started = this.clock.now();
        try {
          if (job.cancelRequested) throw Object.assign(new Error("Query cancelled"), { code: "cancelled" });
          const raw = await consoleSession.session.execute(statement.text, { maxRows });
          const elapsedMs = Math.max(0, this.clock.now() - started);
          let outcome;
          if (raw.kind === "rows") {
            const resultId = this.results.add(raw.columns, raw.rows, { truncated: raw.truncated, sourceSql: statement.text });
            this.resultDrivers.set(resultId, consoleSession.driver);
            this.keepResult(job, resultId);
            outcome = { kind: "rows", resultId, columns: raw.columns, rowCount: raw.rows.length, truncated: raw.truncated };
          } else if (raw.kind === "update") outcome = { kind: "update", affected: raw.affected };
          else outcome = { kind: "ok" };
          job.state.statements[index].elapsedMs = elapsedMs;
          job.state.statements[index].outcome = outcome;
        } catch (error) {
          const info = describeDriverError(consoleSession.driver, error);
          const cancelled = job.cancelRequested || info.code === "cancelled" || error?.code === "cancelled";
          const message = error instanceof Error ? error.message.replace(/^\[cancelled\]\s*/i, "") : info.message;
          const position = info.position === void 0 ? void 0 : info.position + statement.start;
          job.state.statements[index].elapsedMs = Math.max(0, this.clock.now() - started);
          job.state.statements[index].outcome = {
            kind: "error",
            code: cancelled ? "cancelled" : info.code,
            message: cancelled && !message ? "Query cancelled" : message,
            ...position !== void 0 ? { position } : {}
          };
          stopped = true;
          job.state.state = cancelled ? "cancelled" : "error";
        }
        this.post(job);
        if (stopped) {
          for (let skipped = index + 1; skipped < statements.length; skipped++) {
            job.state.statements[skipped].outcome = { kind: "skipped" };
          }
          break;
        }
      }
      if (job.state.state === "running") job.state.state = "done";
      this.post(job);
    } catch (error) {
      const parsed = parseAppError(error);
      const statement = job.state.statements[0];
      if (statement && statement.outcome === null) statement.outcome = { kind: "error", code: parsed.code, message: parsed.message };
      for (const later of job.state.statements) if (later.outcome === null) later.outcome = { kind: "skipped" };
      job.state.state = "error";
      this.post(job);
    } finally {
      this.activeConsoles.delete(job.state.consoleId);
      this.sessions.markConsoleIdle(job.state.consoleId);
      job.session = void 0;
      job.timer = this.clock.setTimeout(() => this.jobs.delete(job.state.jobId), 10 * 60 * 1e3);
    }
  }
  status(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) throw appError("stale", `Job ${jobId} is no longer available`);
    return job.state;
  }
  quoteIdentForResult(resultId) {
    for (const [id] of this.resultDrivers) if (!this.results.has(id)) this.resultDrivers.delete(id);
    const driver = this.resultDrivers.get(resultId);
    return driver?.quoteIdent.bind(driver);
  }
  forgetResult(resultId) {
    this.resultDrivers.delete(resultId);
  }
  async cancel(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) throw appError("stale", `Job ${jobId} is no longer available`);
    if (job.state.state !== "running") return;
    job.cancelRequested = true;
    if (job.session) {
      try {
        await job.session.cancel();
      } catch {
      }
    }
  }
  async closeAll() {
    await Promise.all([...this.jobs.values()].filter((job) => job.state.state === "running").map((job) => this.cancel(job.state.jobId)));
    for (const job of this.jobs.values()) if (job.timer !== void 0) this.clock.clearTimeout(job.timer);
    this.jobs.clear();
    this.activeConsoles.clear();
    this.resultDrivers.clear();
  }
};

// src/worker/results.ts
var maxCachedOrders = 8;
function compareValues(a, b) {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  const left = formatValueText(a);
  const right = formatValueText(b);
  const x = left.trim() ? Number(left) : NaN;
  const y = right.trim() ? Number(right) : NaN;
  if (Number.isFinite(x) && Number.isFinite(y)) return x < y ? -1 : x > y ? 1 : 0;
  return left < right ? -1 : left > right ? 1 : 0;
}
function estimateBytes(rows) {
  let total = 0;
  for (const row of rows) {
    for (const value of row) {
      total += 16;
      if (typeof value === "string") total += value.length * 2;
      else if (value instanceof Uint8Array) total += value.length;
    }
  }
  return total;
}
function orderedIndexes(result, sort = [], filter = {}) {
  const key = JSON.stringify([sort, filter]);
  const cached = result.orders.get(key);
  if (cached) {
    result.orders.delete(key);
    result.orders.set(key, cached);
    return cached;
  }
  const filters = Object.entries(filter.columns ?? {}).flatMap(([column, text]) => {
    const parsed = parseColumnFilter(text);
    return parsed ? [{ column: Number(column), filter: parsed }] : [];
  });
  const search = filter.search?.toLowerCase();
  const order = [];
  for (const [index, row] of result.rows.entries()) {
    if (!filters.every((entry) => matchesFilter(row[entry.column] ?? null, entry.filter))) continue;
    if (search && !row.some((value) => formatValueText(value).toLowerCase().includes(search))) continue;
    order.push(index);
  }
  if (sort.length) {
    order.sort((a, b) => {
      const left = result.rows[a];
      const right = result.rows[b];
      for (const { column, dir } of sort) {
        const comparison = compareValues(left[column] ?? null, right[column] ?? null);
        if (comparison) return dir === "asc" ? comparison : -comparison;
      }
      return a - b;
    });
  }
  result.orders.set(key, order);
  if (result.orders.size > maxCachedOrders) result.orders.delete(result.orders.keys().next().value);
  return order;
}
function boundedCellValue(value) {
  const answer = fullValue(value);
  if (answer.value === null || Buffer.byteLength(JSON.stringify(answer)) <= LIMITS.answerBudgetBytes) return answer;
  const text = answer.value;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = { ...answer, value: text.slice(0, mid) };
    if (Buffer.byteLength(JSON.stringify(candidate)) <= LIMITS.answerBudgetBytes) low = mid;
    else high = mid - 1;
  }
  if (/[\uD800-\uDBFF]$/.test(text.slice(0, low))) low--;
  return { ...answer, value: text.slice(0, low) };
}
var ResultStore = class {
  results = /* @__PURE__ */ new Map();
  maxResults;
  maxBytes;
  nextId = 1;
  bytes = 0;
  constructor(options) {
    this.maxResults = options?.maxResults ?? 20;
    this.maxBytes = options?.maxBytes ?? 512 * 1024 * 1024;
  }
  add(columns, rows, meta) {
    const id = `r-${this.nextId++}`;
    const bytes = estimateBytes(rows);
    this.results.set(id, { columns, rows, meta, bytes, orders: /* @__PURE__ */ new Map() });
    this.bytes += bytes;
    while (this.results.size && (this.results.size > this.maxResults || this.bytes > this.maxBytes)) {
      this.release(this.results.keys().next().value);
    }
    return id;
  }
  has(resultId) {
    return this.results.has(resultId);
  }
  get(resultId) {
    const result = this.results.get(resultId);
    if (!result) throw appError("stale", `Result ${resultId} is no longer available`);
    this.results.delete(resultId);
    this.results.set(resultId, result);
    return result;
  }
  columns(resultId) {
    return this.get(resultId).columns;
  }
  meta(resultId) {
    return this.get(resultId).meta;
  }
  page(resultId, query) {
    const result = this.get(resultId);
    const { offset, limit, sort, filter } = query;
    if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 0) {
      throw appError("invalid", "Page offset and limit must be non-negative integers");
    }
    const order = orderedIndexes(result, sort, filter);
    const rows = [];
    const answer = { rows, totalRows: result.rows.length, filteredRows: order.length };
    let bytes = Buffer.byteLength(JSON.stringify(answer));
    for (let i = offset; i < Math.min(offset + limit, order.length); i++) {
      const row = result.rows[order[i]].map(toCell);
      const rowBytes = Buffer.byteLength(JSON.stringify(row)) + (rows.length ? 1 : 0);
      if (rows.length && bytes + rowBytes > LIMITS.answerBudgetBytes) break;
      rows.push(row);
      bytes += rowBytes;
    }
    return answer;
  }
  cell(resultId, row, col, sort, filter) {
    const result = this.get(resultId);
    const order = orderedIndexes(result, sort, filter);
    const sourceRow = Number.isInteger(row) && row >= 0 ? result.rows[order[row]] : void 0;
    if (!sourceRow || !Number.isInteger(col) || col < 0 || col >= sourceRow.length) {
      throw appError("invalid", "Cell index is out of range");
    }
    return boundedCellValue(sourceRow[col]);
  }
  rows(resultId, sort, filter) {
    const result = this.get(resultId);
    const order = orderedIndexes(result, sort, filter);
    return {
      *[Symbol.iterator]() {
        for (const index of order) yield result.rows[index];
      }
    };
  }
  release(resultId) {
    const result = this.results.get(resultId);
    if (!result) return;
    this.bytes -= result.bytes;
    this.results.delete(resultId);
  }
};

// src/worker/sessions.ts
import { readFile as readFile4 } from "node:fs/promises";

// src/worker/tunnel.ts
import { createHash as createHash2 } from "node:crypto";
import { readFile as readFile3 } from "node:fs/promises";
import net from "node:net";
import { homedir } from "node:os";
import path from "node:path";
function expandHome(file) {
  if (file === "~") return homedir();
  if (file.startsWith("~/")) return path.join(homedir(), file.slice(2));
  return file;
}
function fingerprint(key) {
  return `SHA256:${createHash2("sha256").update(key).digest("base64").replace(/=+$/, "")}`;
}
function errorText(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^\[ssh\]\s*/, "");
}
function sshError(stage, error) {
  return appError("ssh", `${stage}: ${errorText(error)}`);
}
function authOptions(spec) {
  switch (spec.auth) {
    case "agent": {
      const agent = process.env.SSH_AUTH_SOCK;
      if (!agent) throw sshError("auth", new Error("SSH_AUTH_SOCK is not set"));
      return { agent };
    }
    case "password":
      if (spec.password === void 0) throw sshError("auth", new Error("SSH password is missing"));
      return { password: spec.password };
    case "key": {
      if (!spec.keyFile) throw sshError("auth", new Error("SSH key file is not set"));
      return {};
    }
  }
}
async function connectionConfig(spec, expectedFingerprint, onFingerprint) {
  const auth = authOptions(spec);
  if (spec.auth === "key") {
    try {
      auth.privateKey = await readFile3(expandHome(spec.keyFile));
    } catch (error) {
      throw sshError("auth", error);
    }
    if (spec.passphrase !== void 0) auth.passphrase = spec.passphrase;
  }
  return {
    host: spec.sshHost,
    port: spec.sshPort,
    username: spec.user,
    readyTimeout: 1e4,
    ...auth,
    hostVerifier(key) {
      const actual = fingerprint(key);
      onFingerprint(actual);
      if (expectedFingerprint === void 0) return false;
      return actual === expectedFingerprint;
    }
  };
}
async function probe(spec, expectedFingerprint) {
  let seenFingerprint;
  const config = await connectionConfig(spec, expectedFingerprint, (value) => {
    seenFingerprint = value;
  });
  const mod = await import("./chunks/lib-4Z2FEIZL.mjs");
  const Client = mod.Client ?? mod.default?.Client;
  if (!Client) throw sshError("connect", new Error("ssh2 Client export is unavailable"));
  const client = new Client();
  return new Promise((resolve2, reject) => {
    let stage = "connect";
    let settled = false;
    const timeout = setTimeout(() => finishError(sshError(stage, new Error("handshake timed out after 10 seconds"))), 1e4);
    const finishError = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      client.end();
      if (expectedFingerprint === void 0 && seenFingerprint) {
        resolve2({ kind: "unverified", fingerprint: seenFingerprint });
      } else if (expectedFingerprint !== void 0 && seenFingerprint && seenFingerprint !== expectedFingerprint) {
        reject(sshError("host-key", new Error("host key changed")));
      } else {
        reject(error);
      }
    };
    client.once("handshake", () => {
      stage = "auth";
    });
    client.once("ready", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve2({ kind: "ready", client });
    });
    client.once("error", finishError);
    try {
      client.connect(config);
    } catch (error) {
      finishError(sshError(stage, error));
    }
  });
}
async function openTunnel(spec) {
  if (!spec.sshHost || !Number.isInteger(spec.sshPort) || spec.sshPort < 1 || spec.sshPort > 65535) {
    throw sshError("connect", new Error("Invalid SSH host or port"));
  }
  if (!spec.user) throw sshError("auth", new Error("SSH user is not set"));
  let activeClient;
  const server = net.createServer((socket) => {
    const client = activeClient;
    if (!client) {
      socket.destroy();
      return;
    }
    try {
      client.forwardOut(
        socket.remoteAddress ?? "127.0.0.1",
        socket.remotePort ?? 0,
        spec.dstHost,
        spec.dstPort,
        (error, stream) => {
          if (error || !stream) {
            socket.destroy(sshError("forward", error ?? new Error("SSH forwarding failed")));
            return;
          }
          stream.once("error", (error2) => socket.destroy(sshError("forward", error2)));
          socket.once("error", () => stream.destroy());
          socket.pipe(stream).pipe(socket);
        }
      );
    } catch (error) {
      socket.destroy(sshError("forward", error));
    }
  });
  let serverListening = false;
  try {
    await new Promise((resolve2, reject) => {
      const timeout = setTimeout(() => reject(sshError("forward", new Error("local listener timed out"))), 1e4);
      server.once("error", (error) => {
        clearTimeout(timeout);
        reject(sshError("forward", error));
      });
      server.listen({ host: "127.0.0.1", port: 0 }, () => {
        clearTimeout(timeout);
        serverListening = true;
        resolve2();
      });
    });
    const first = await probe(spec);
    if (first.kind === "unverified") {
      try {
        await spec.onHostKey(first.fingerprint);
      } catch (error) {
        throw sshError("host-key", error);
      }
      const trusted = await probe(spec, first.fingerprint);
      if (trusted.kind !== "ready") throw sshError("host-key", new Error("host key changed during connection"));
      activeClient = trusted.client;
    } else {
      activeClient = first.client;
    }
    let closed = false;
    const localAddress = server.address();
    if (!localAddress || typeof localAddress === "string") throw sshError("forward", new Error("Local listener did not bind"));
    return {
      localPort: localAddress.port,
      close: async () => {
        if (closed) return;
        closed = true;
        const client = activeClient;
        activeClient = void 0;
        if (client) client.end();
        if (serverListening) {
          await new Promise((resolve2) => server.close(() => resolve2()));
          serverListening = false;
        }
      }
    };
  } catch (error) {
    if (activeClient) activeClient.end();
    if (serverListening) await new Promise((resolve2) => server.close(() => resolve2()));
    if (error?.code === "action_failed") throw error;
    throw sshError("connect", error);
  }
}

// src/worker/sessions.ts
var realClock = {
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle)
};
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
function isTagged(error) {
  return Boolean(error && typeof error === "object" && error.code === "action_failed");
}
var SessionManager = class {
  orca;
  credentials;
  clock;
  tunnelOpener;
  hashes = /* @__PURE__ */ new Map();
  tunnels = /* @__PURE__ */ new Map();
  metaPools = /* @__PURE__ */ new Map();
  consoles = /* @__PURE__ */ new Map();
  reopenedConsoles = /* @__PURE__ */ new Set();
  constructor(orca, options) {
    this.orca = orca;
    this.credentials = options?.credentials ?? createCredentials(orca);
    this.clock = options?.clock ?? realClock;
    this.tunnelOpener = options?.openTunnel ?? openTunnel;
  }
  state(connId, state, message) {
    this.orca.panels.post("conn.state", { connId, state, ...message ? { message } : {} });
  }
  async changedConfig(connId, hash) {
    const previous = this.hashes.get(connId);
    if (previous === void 0) {
      this.hashes.set(connId, hash);
      return;
    }
    if (previous === hash) return;
    await this.closeConnection(connId, false);
    this.hashes.set(connId, hash);
  }
  async checkConfig(conn) {
    const local = await this.credentials.getLocal(conn.id);
    await this.changedConfig(conn.id, stable({ shared: conn, local }));
  }
  async makeTarget(conn, purpose, holdTunnel) {
    const uriOnlyMongo = conn?.driver === "mongodb" && Boolean(conn.mongodb?.connectionString?.trim());
    if (!conn || typeof conn.id !== "string" || !conn.id || typeof conn.host !== "string" || !Number.isInteger(conn.port) || !conn.host && !uriOnlyMongo) {
      throw appError("invalid", "Connection settings are incomplete");
    }
    const local = await this.credentials.getLocal(conn.id);
    await this.changedConfig(conn.id, stable({ shared: conn, local }));
    const [password, sshPassword, sshPassphrase] = await Promise.all([
      this.credentials.getSecret(conn.id, "password"),
      this.credentials.getSecret(conn.id, "ssh-password"),
      this.credentials.getSecret(conn.id, "ssh-passphrase")
    ]);
    let ca;
    const caFile = local.tls?.caFile;
    if (caFile) {
      try {
        ca = await readFile4(caFile, "utf8");
      } catch (error) {
        throw appError("tls", `Could not read CA file ${caFile}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    let host = conn.host;
    let port = conn.port;
    let releaseTunnel = async () => {
    };
    if (conn.ssh) {
      const auth = local.ssh?.auth ?? "agent";
      const entry = await this.ensureTunnel(conn, local, auth, sshPassword ?? void 0, sshPassphrase ?? void 0);
      host = "127.0.0.1";
      port = (await entry.promise).localPort;
      if (holdTunnel) {
        entry.refs++;
        let released = false;
        releaseTunnel = async () => {
          if (released) return;
          released = true;
          await this.releaseTunnel(conn.id, entry);
        };
      }
    }
    return {
      target: {
        host,
        port,
        originalHost: conn.host,
        ...conn.database !== void 0 ? { database: conn.database } : {},
        ...conn.connectString !== void 0 ? { connectString: conn.connectString } : {},
        ...conn.oracle?.sid !== void 0 ? { oracleSid: conn.oracle.sid } : {},
        ...local.user !== void 0 ? { user: local.user } : {},
        ...password !== null ? { password } : {},
        tls: { mode: conn.tls?.mode ?? "disable", ...ca !== void 0 ? { ca } : {}, ...caFile ? { caFile } : {}, ...local.tls?.walletDir ? { walletDir: local.tls.walletDir } : {} },
        readOnly: Boolean(conn.readOnly),
        connectTimeoutMs: 1e4,
        ...purpose === "meta" ? { statementTimeoutMs: 3e4 } : {},
        purpose
      },
      releaseTunnel,
      hasPassword: password !== null,
      hasUser: Boolean(local.user?.trim())
    };
  }
  async ensureTunnel(conn, local, auth, password, passphrase) {
    const current = this.tunnels.get(conn.id);
    if (current) return current;
    const entry = { refs: 0, promise: Promise.resolve({ localPort: 0, close: async () => {
    } }) };
    const spec = {
      sshHost: conn.ssh.host,
      sshPort: conn.ssh.port,
      user: local.ssh?.user ?? "",
      auth: auth ?? "agent",
      ...local.ssh?.keyFile ? { keyFile: local.ssh.keyFile } : {},
      ...password !== void 0 ? { password } : {},
      ...passphrase !== void 0 ? { passphrase } : {},
      dstHost: conn.host,
      dstPort: conn.port,
      onHostKey: async (fingerprint2) => {
        const key = `ssh-known:${conn.ssh.host}:${conn.ssh.port}`;
        const known = await this.orca.storage.get(key);
        if (typeof known === "string" && known !== fingerprint2) {
          throw appError("ssh", `host key changed for ${conn.ssh.host}:${conn.ssh.port}`);
        }
        if (known === null) await this.orca.storage.set(key, fingerprint2);
      }
    };
    entry.promise = this.tunnelOpener(spec).then((tunnel) => {
      return tunnel;
    }).catch((error) => {
      this.tunnels.delete(conn.id);
      throw error;
    });
    this.tunnels.set(conn.id, entry);
    try {
      await entry.promise;
      return entry;
    } catch (error) {
      throw error;
    }
  }
  async releaseTunnel(connId, entry) {
    entry.refs = Math.max(0, entry.refs - 1);
    if (entry.refs || this.tunnels.get(connId) !== entry) return;
    this.tunnels.delete(connId);
    if (entry.closing) return entry.closing;
    entry.closing = entry.promise.then((tunnel) => tunnel.close()).catch(() => {
    });
    await entry.closing;
  }
  async openSession(conn, purpose) {
    if (conn.driver === "redis" || conn.driver === "mongodb") throw appError("invalid", "Use the NoSQL request path for this connection");
    this.state(conn.id, "connecting");
    let releaseTunnel = async () => {
    };
    let hasPassword = false;
    let hasUser = true;
    let driver;
    try {
      const resolved = await this.makeTarget(conn, purpose, true);
      releaseTunnel = resolved.releaseTunnel;
      hasPassword = resolved.hasPassword;
      hasUser = resolved.hasUser;
      driver = await loadDriver(conn.driver);
      const raw = await driver.open(resolved.target);
      let released = false;
      const session = {
        get serverVersion() {
          return raw.serverVersion;
        },
        get closed() {
          return raw.closed;
        },
        execute: (sql, options) => raw.execute(sql, options),
        cancel: () => raw.cancel(),
        close: async () => {
          if (released) return;
          released = true;
          try {
            if (!raw.closed) await raw.close();
          } finally {
            await releaseTunnel();
          }
        }
      };
      this.state(conn.id, "connected");
      return { session, driver };
    } catch (error) {
      await releaseTunnel();
      this.state(conn.id, "error", error instanceof Error ? error.message : String(error));
      if (isTagged(error)) throw error;
      if (driver) throw mapDriverError(driver, error, { hasPassword, hasUser });
      throw error;
    }
  }
  async resolveTarget(conn, purpose) {
    const resolved = await this.makeTarget(conn, purpose, false);
    return resolved.target;
  }
  /** Resolves local credentials and holds the existing tunnel while a NoSQL request is active. */
  async withTarget(conn, purpose, run) {
    this.state(conn.id, "connecting");
    let resolved;
    try {
      resolved = await this.makeTarget(conn, purpose, true);
      const result = await run(resolved.target, { hasPassword: resolved.hasPassword, hasUser: resolved.hasUser });
      this.state(conn.id, "idle");
      return result;
    } catch (error) {
      this.state(conn.id, "error", error instanceof Error ? error.message : String(error));
      throw error;
    } finally {
      if (resolved) await resolved.releaseTunnel();
    }
  }
  async closeSlot(connId, pool, slot) {
    if (slot.timer !== void 0) this.clock.clearTimeout(slot.timer);
    const index = pool.slots.indexOf(slot);
    if (index >= 0) pool.slots.splice(index, 1);
    try {
      if (slot.session) await slot.session.close();
    } finally {
      this.wakeMeta(connId, pool);
    }
  }
  wakeMeta(_connId, pool) {
    pool.waiters.shift()?.();
  }
  async acquireMeta(conn) {
    await this.checkConfig(conn);
    let pool = this.metaPools.get(conn.id);
    if (!pool) {
      pool = { slots: [], waiters: [] };
      this.metaPools.set(conn.id, pool);
    }
    const currentPool = pool;
    while (true) {
      for (const slot of [...currentPool.slots]) {
        if (slot.session?.closed) await this.closeSlot(conn.id, currentPool, slot);
      }
      const free = currentPool.slots.find((slot) => !slot.busy && slot.session);
      if (free) {
        if (free.timer !== void 0) this.clock.clearTimeout(free.timer);
        free.timer = void 0;
        free.busy = true;
        return { pool: currentPool, slot: free };
      }
      if (currentPool.slots.length < 2) {
        const slot = { busy: true };
        currentPool.slots.push(slot);
        try {
          const opened = await this.openSession(conn, "meta");
          slot.session = opened.session;
          slot.driver = opened.driver;
          return { pool: currentPool, slot };
        } catch (error) {
          const index = currentPool.slots.indexOf(slot);
          if (index >= 0) currentPool.slots.splice(index, 1);
          this.wakeMeta(conn.id, currentPool);
          throw error;
        }
      }
      await new Promise((resolve2) => currentPool.waiters.push(resolve2));
    }
  }
  async withMeta(conn, fn) {
    const { pool, slot } = await this.acquireMeta(conn);
    try {
      return await fn(slot.session, slot.driver);
    } catch (error) {
      if (isTagged(error)) throw error;
      throw mapDriverError(slot.driver, error, { hasPassword: true });
    } finally {
      if (!slot.session?.closed && this.metaPools.get(conn.id) === pool && pool.slots.includes(slot)) {
        slot.busy = false;
        const waiter = pool.waiters.shift();
        if (waiter) waiter();
        else {
          slot.timer = this.clock.setTimeout(() => {
            void this.closeSlot(conn.id, pool, slot).then(() => {
              if (!pool.slots.length) this.state(conn.id, "idle");
            }).catch((error) => {
              this.state(conn.id, "error", error instanceof Error ? error.message : String(error));
            });
          }, 10 * 60 * 1e3);
          this.state(conn.id, "idle");
        }
      } else {
        await this.closeSlot(conn.id, pool, slot);
      }
    }
  }
  async console(conn, consoleId) {
    if (!consoleId) throw appError("invalid", "Console id is required");
    await this.changedConfig(conn.id, stable({ shared: conn, local: await this.credentials.getLocal(conn.id) }));
    const previous = this.consoles.get(consoleId);
    const wasOpen = previous !== void 0;
    if (previous?.connId === conn.id && !previous.session.closed) {
      if (previous.timer !== void 0) this.clock.clearTimeout(previous.timer);
      previous.timer = void 0;
      previous.busy = true;
      return { session: previous.session, driver: previous.driver, reopened: false };
    }
    if (previous) await this.closeConsole(consoleId);
    const reopened = this.reopenedConsoles.delete(consoleId) || wasOpen;
    const opened = await this.openSession(conn, "console");
    const record2 = { connId: conn.id, ...opened, busy: true };
    this.consoles.set(consoleId, record2);
    return { ...opened, reopened };
  }
  markConsoleIdle(consoleId) {
    const record2 = this.consoles.get(consoleId);
    if (!record2 || record2.session.closed) return;
    record2.busy = false;
    if (record2.timer !== void 0) this.clock.clearTimeout(record2.timer);
    record2.timer = this.clock.setTimeout(() => {
      if (record2.busy || this.consoles.get(consoleId) !== record2) return;
      this.consoles.delete(consoleId);
      this.reopenedConsoles.add(consoleId);
      void record2.session.close().catch(() => {
      }).then(() => this.state(record2.connId, "idle"));
    }, 30 * 60 * 1e3);
  }
  markConsoleBusy(consoleId) {
    const record2 = this.consoles.get(consoleId);
    if (!record2) return;
    if (record2.timer !== void 0) this.clock.clearTimeout(record2.timer);
    record2.timer = void 0;
    record2.busy = true;
  }
  async closeConsole(consoleId) {
    const record2 = this.consoles.get(consoleId);
    this.consoles.delete(consoleId);
    this.reopenedConsoles.delete(consoleId);
    if (!record2) return;
    if (record2.timer !== void 0) this.clock.clearTimeout(record2.timer);
    try {
      await record2.session.close();
    } finally {
      this.state(record2.connId, "idle");
    }
  }
  async openTransient(conn, purpose = "test") {
    return this.openSession(conn, purpose);
  }
  async closeConnection(connId, removeHash = true) {
    const pool = this.metaPools.get(connId);
    if (pool) {
      this.metaPools.delete(connId);
      for (const waiter of pool.waiters.splice(0)) waiter();
      await Promise.allSettled(pool.slots.map(async (slot) => {
        if (slot.timer !== void 0) this.clock.clearTimeout(slot.timer);
        if (slot.session) await slot.session.close();
      }));
    }
    const consoles = [...this.consoles.entries()].filter(([, record2]) => record2.connId === connId);
    for (const [id] of consoles) {
      try {
        await this.closeConsole(id);
      } catch {
      }
    }
    const tunnel = this.tunnels.get(connId);
    if (tunnel) {
      this.tunnels.delete(connId);
      if (tunnel.closing) await tunnel.closing;
      else {
        tunnel.closing = tunnel.promise.then((value) => value.close()).catch(() => {
        });
        await tunnel.closing;
      }
    }
    if (removeHash) this.hashes.delete(connId);
    this.state(connId, "idle");
  }
  async disconnect(connId) {
    await this.closeConnection(connId);
  }
  async closeAll() {
    const ids = /* @__PURE__ */ new Set([...this.hashes.keys(), ...this.metaPools.keys(), ...[...this.consoles.values()].map((record2) => record2.connId), ...this.tunnels.keys()]);
    await Promise.all([...ids].map((id) => this.closeConnection(id)));
  }
};

// src/worker/index.ts
var VERSION = "1.2.4";
var currentContext;
function activate(orca) {
  const credentials = createCredentials(orca);
  const sessions2 = new SessionManager(orca, { credentials });
  const results = new ResultStore();
  const jobs = new JobRunner(orca, sessions2, results);
  const context = {
    orca,
    credentials,
    sessions: sessions2,
    jobs,
    results,
    exports: new ExportStore(),
    tableDetails: /* @__PURE__ */ new Map()
  };
  currentContext = context;
  orca.panels.handle("app.ping", () => ({ ok: true, version: VERSION }));
  registerHandlers(context);
}
async function deactivate() {
  const context = currentContext;
  currentContext = void 0;
  if (!context) return;
  await context.jobs.closeAll();
  await context.sessions.closeAll();
}
export {
  VERSION,
  deactivate,
  activate as default
};
