import { createRequire as __cr } from 'node:module'; import { fileURLToPath as __fu } from 'node:url'; import { dirname as __dn } from 'node:path'; const require = __cr(import.meta.url); const __filename = __fu(import.meta.url); const __dirname = __dn(__filename);
import "./chunk-HYEVY5WW.mjs";

// src/worker/drivers/sqlite/errors.ts
function describeError(error) {
  const value = typeof error === "object" && error !== null ? error : {};
  const message = typeof value.message === "string" ? value.message : String(error ?? "Unknown SQLite error");
  if (value.code === "SQLITE_INTERRUPT" || /query cancelled/i.test(message)) {
    return { code: "cancelled", message: "Query cancelled" };
  }
  return { code: "driver", message };
}

// src/worker/drivers/sqlite/sql.ts
function quoteIdent(name) {
  return `"${name.replaceAll('"', '""')}"`;
}
function tableRef(query) {
  return `${quoteIdent(query.schema)}.${quoteIdent(query.table)}`;
}
function escapeLike(value) {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}
function filterSql(filter, column, params) {
  if (filter.op === "null") return `${column} IS NULL`;
  if (filter.op === "notnull") return `${column} IS NOT NULL`;
  const operators = { eq: "=", ne: "<>", gt: ">", ge: ">=", lt: "<", le: "<=" };
  if (filter.op === "contains") {
    params.push(`%${escapeLike(filter.value)}%`);
    return `LOWER(CAST(${column} AS TEXT)) LIKE LOWER(?) ESCAPE '\\'`;
  }
  if (filter.op === "eq" || filter.op === "ne" || filter.op === "gt" || filter.op === "ge" || filter.op === "lt" || filter.op === "le") {
    params.push(filter.value);
    return `${column} ${operators[filter.op]} ?`;
  }
  return `${column} IS NULL`;
}
function predicate(query) {
  const params = [];
  const conditions = query.filters.map(({ column, filter }) => filterSql(filter, quoteIdent(column), params));
  if (query.search) {
    if (query.columns.length === 0) conditions.push("FALSE");
    else {
      const search = query.columns.map((column) => {
        params.push(`%${escapeLike(query.search)}%`);
        return `LOWER(CAST(${quoteIdent(column.name)} AS TEXT)) LIKE LOWER(?) ESCAPE '\\'`;
      });
      conditions.push(`(${search.join(" OR ")})`);
    }
  }
  if (query.where) conditions.push(`(${query.where})`);
  return { sql: conditions.length ? ` WHERE ${conditions.join(" AND ")}` : "", params };
}
function pageSql(query) {
  const where = predicate(query);
  const order = query.sort.length ? ` ORDER BY ${query.sort.map((item) => `${quoteIdent(item.column)} ${item.dir.toUpperCase()}`).join(", ")}` : "";
  return {
    sql: `SELECT * FROM ${tableRef(query)}${where.sql}${order} LIMIT ? OFFSET ?`,
    params: [...where.params, query.limit, query.offset]
  };
}
function countSql(query) {
  const where = predicate(query);
  return { sql: `SELECT COUNT(*) FROM ${tableRef(query)}${where.sql}`, params: where.params };
}
var CURRENT_SCHEMA_SQL = "/* dbx:current-schema */";
var SET_SCHEMA_PREFIX = "-- dbx:set-schema ";
function setSchemaSql(schema) {
  return SET_SCHEMA_PREFIX + encodeURIComponent(schema);
}
function requestedSchema(sql) {
  if (!sql.startsWith(SET_SCHEMA_PREFIX)) return void 0;
  try {
    return decodeURIComponent(sql.slice(SET_SCHEMA_PREFIX.length));
  } catch {
    return void 0;
  }
}

// src/worker/drivers/sqlite/introspect.ts
async function rows(session, sql, params = []) {
  const outcome = await session.execute(sql, { maxRows: 1e5, params });
  return outcome.kind === "rows" ? outcome.rows : [];
}
function str(value) {
  return value === null || value === void 0 ? "" : String(value);
}
function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}
async function allObjects(session, schema) {
  const result = await rows(
    session,
    `SELECT type, name FROM ${quoteIdent(schema)}.sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY type, name`
  );
  const objects = result.map((row) => ({ type: str(row[0]), name: str(row[1]) }));
  return {
    tables: objects.filter((object) => object.type === "table").map(({ name }) => ({ name })),
    views: objects.filter((object) => object.type === "view").map(({ name }) => ({ name })),
    matviews: []
  };
}
async function columnInfo(session, ref) {
  const result = await rows(session, `PRAGMA ${quoteIdent(ref.schema)}.table_info(${quoteIdent(ref.table)})`);
  return result.map((row) => ({
    name: str(row[1]),
    type: str(row[2]) || "unknown",
    nullable: number(row[3]) === 0 && number(row[5]) === 0,
    isPrimaryKey: number(row[5]) > 0,
    ordinal: number(row[0]) + 1,
    default: row[4] === null ? null : str(row[4])
  }));
}
async function indexDetails(session, ref) {
  const indexRows = await rows(session, `PRAGMA ${quoteIdent(ref.schema)}.index_list(${quoteIdent(ref.table)})`);
  const indexes = [];
  for (const row of indexRows) {
    const name = str(row[1]);
    const info = await rows(session, `PRAGMA ${quoteIdent(ref.schema)}.index_info(${quoteIdent(name)})`);
    indexes.push({
      name,
      columns: info.map((item) => str(item[2])).filter(Boolean),
      unique: number(row[2]) !== 0,
      primary: str(row[3]) === "pk"
    });
  }
  return indexes;
}
async function foreignKeys(session, ref) {
  const result = await rows(session, `PRAGMA ${quoteIdent(ref.schema)}.foreign_key_list(${quoteIdent(ref.table)})`);
  const groups = /* @__PURE__ */ new Map();
  for (const row of result) {
    const id = number(row[0]);
    const group = groups.get(id) ?? { table: str(row[2]), columns: [], refColumns: [] };
    group.columns.push([number(row[1]), str(row[3])]);
    group.refColumns.push([number(row[1]), str(row[4])]);
    groups.set(id, group);
  }
  return [...groups.entries()].map(([id, group]) => ({
    name: `fk_${id}`,
    columns: group.columns.sort((a, b) => a[0] - b[0]).map(([, name]) => name),
    refSchema: ref.schema,
    refTable: group.table,
    refColumns: group.refColumns.sort((a, b) => a[0] - b[0]).map(([, name]) => name)
  }));
}
var introspect = {
  async schemas(session) {
    const result = await rows(session, "PRAGMA database_list");
    const schemas = result.map((row) => ({ name: str(row[1]), isSystem: str(row[1]) === "temp" }));
    return { schemas, current: "main" };
  },
  objects: allObjects,
  async columns(session, ref) {
    const [columns, indexes, keys] = await Promise.all([
      columnInfo(session, ref),
      indexDetails(session, ref),
      foreignKeys(session, ref)
    ]);
    return { columns, indexes, foreignKeys: keys };
  },
  async ddl(session, schema, name, kind) {
    if (kind === "matview") return "";
    const type = kind === "view" ? "view" : "table";
    const result = await rows(
      session,
      `SELECT sql FROM ${quoteIdent(schema)}.sqlite_master WHERE type = ? AND name = ?`,
      [type, name]
    );
    return result[0]?.[0] == null ? "" : str(result[0][0]);
  },
  async completion(session, schemas, maxTables) {
    const completion = /* @__PURE__ */ Object.create(null);
    let count = 0;
    for (const schema of schemas) {
      const objects = await allObjects(session, schema);
      for (const { name } of [...objects.tables, ...objects.views]) {
        if (count >= maxTables) return completion;
        const columns = await columnInfo(session, { schema, table: name });
        completion[schema] ??= /* @__PURE__ */ Object.create(null);
        completion[schema][name] = columns.map((column) => column.name);
        count++;
      }
    }
    return completion;
  },
  async estimatedCount() {
    return null;
  }
};

// src/worker/drivers/sqlite/session.ts
var ROW_CHUNK_SIZE = 256;
var memoryKeepers = /* @__PURE__ */ new Map();
var savedAttachments = /* @__PURE__ */ new Map();
function valueOf(value) {
  if (typeof value === "bigint") {
    return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value.toString();
  }
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Uint8Array) return value;
  return String(value);
}
function sqliteUnavailable() {
  return new Error(`node:sqlite is unavailable in Node.js ${process.versions.node}. Use Orca's Electron 45 worker with Node.js 24 or newer.`);
}
function cancelled() {
  return Object.assign(new Error("Query cancelled"), { code: "cancelled" });
}
function attachmentCommand(sql, params) {
  const identifier = '(?:"((?:""|[^"])*)"|`((?:``|[^`])*)`|\\[([^\\]]*)\\]|([\\w$]+))';
  const attach = new RegExp(`^\\s*ATTACH(?:\\s+DATABASE)?\\s+(?:'((?:''|[^'])*)'|"((?:""|[^"])*)"|(\\?)|([^\\s]+))\\s+AS\\s+${identifier}\\s*;?\\s*$`, "i").exec(sql);
  if (attach) {
    const file = attach[1] !== void 0 ? attach[1].replaceAll("''", "'") : attach[2] !== void 0 ? attach[2].replaceAll('""', '"') : attach[3] === "?" ? params[0] : attach[4];
    const schema2 = attach[5] ?? attach[6] ?? attach[7] ?? attach[8];
    return typeof file === "string" && schema2 ? { kind: "attach", file, schema: schema2 } : null;
  }
  const detach = new RegExp(`^\\s*DETACH(?:\\s+DATABASE)?\\s+${identifier}\\s*;?\\s*$`, "i").exec(sql);
  if (!detach) return null;
  const schema = detach[1]?.replaceAll('""', '"') ?? detach[2]?.replaceAll("``", "`") ?? detach[3] ?? detach[4];
  return schema ? { kind: "detach", schema } : null;
}
async function open(target) {
  if (!target.filePath) throw new Error("SQLite database file path is missing");
  let DatabaseSync;
  try {
    ;
    ({ DatabaseSync } = await import("node:sqlite"));
  } catch {
    throw sqliteUnavailable();
  }
  const database = new DatabaseSync(target.filePath, {
    readOnly: target.readOnly,
    timeout: target.connectTimeoutMs,
    enableForeignKeyConstraints: true
  });
  if (target.filePath.startsWith("file:orca-db-explorer-") && !memoryKeepers.has(target.filePath)) {
    memoryKeepers.set(target.filePath, new DatabaseSync(target.filePath, {
      timeout: target.connectTimeoutMs,
      enableForeignKeyConstraints: true
    }));
  }
  try {
    for (const [schema, file] of savedAttachments.get(target.filePath) ?? []) {
      database.prepare(`ATTACH DATABASE ? AS ${quoteIdent(schema)}`).run(file);
    }
  } catch (error) {
    database.close();
    throw error;
  }
  if (target.readOnly) database.exec("PRAGMA query_only = ON");
  const versionRow = database.prepare("SELECT sqlite_version() AS version").get();
  const serverVersion = `SQLite ${String(versionRow?.version ?? "unknown")}`;
  let closed = false;
  let currentSchema = "main";
  let cancelRequested = false;
  return {
    get serverVersion() {
      return serverVersion;
    },
    get closed() {
      return closed;
    },
    async execute(sql, options) {
      if (closed) throw new Error("SQLite session is closed");
      cancelRequested = false;
      if (sql === CURRENT_SCHEMA_SQL) {
        return { kind: "rows", columns: [{ name: "schema", type: "TEXT" }], rows: [[currentSchema]], truncated: false };
      }
      const nextSchema = requestedSchema(sql);
      if (nextSchema !== void 0) {
        currentSchema = nextSchema;
        return { kind: "ok" };
      }
      const statement = database.prepare(sql);
      const columns = statement.columns().map((column) => ({ name: column.name, type: column.type ?? "unknown" }));
      if (columns.length === 0) {
        const result = statement.run(...options.params ?? []);
        const affected = Number(result.changes);
        const command = attachmentCommand(sql, options.params ?? []);
        if (command && target.filePath) {
          const attachments = savedAttachments.get(target.filePath) ?? /* @__PURE__ */ new Map();
          if (command.kind === "attach") attachments.set(command.schema, command.file);
          else attachments.delete(command.schema);
          if (attachments.size) savedAttachments.set(target.filePath, attachments);
          else savedAttachments.delete(target.filePath);
        }
        return affected > 0 ? { kind: "update", affected } : { kind: "ok" };
      }
      statement.setReturnArrays(true);
      statement.setReadBigInts(true);
      const iterator = statement.iterate(...options.params ?? []);
      const rows2 = [];
      const maxRows = Math.max(0, Math.floor(options.maxRows));
      let finished = false;
      let truncated = false;
      try {
        while (rows2.length < maxRows) {
          if (cancelRequested) throw cancelled();
          const next = iterator.next();
          if (next.done) {
            finished = true;
            break;
          }
          rows2.push(next.value.map(valueOf));
          if (rows2.length % ROW_CHUNK_SIZE === 0) await new Promise((resolve) => setImmediate(resolve));
        }
        if (!finished) {
          if (cancelRequested) throw cancelled();
          truncated = !iterator.next().done;
        }
        return { kind: "rows", columns, rows: rows2, truncated };
      } finally {
        iterator.return?.();
      }
    },
    async cancel() {
      cancelRequested = true;
    },
    async close() {
      if (closed) return;
      closed = true;
      database.close();
    }
  };
}

// src/worker/drivers/sqlite.ts
var driver = {
  id: "sqlite",
  dialect: "sqlite",
  defaultPort: 0,
  open,
  describeError,
  quoteIdent,
  introspect,
  pageSql,
  countSql,
  setSchemaSql,
  currentSchemaSql: CURRENT_SCHEMA_SQL
};
var sqlite_default = driver;
export {
  sqlite_default as default
};
