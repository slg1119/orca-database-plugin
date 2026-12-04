import { createRequire as __cr } from 'node:module'; import { fileURLToPath as __fu } from 'node:url'; import { dirname as __dn } from 'node:path'; const require = __cr(import.meta.url); const __filename = __fu(import.meta.url); const __dirname = __dn(__filename);
import "./chunk-VYXSVFKB.mjs";

// src/worker/drivers/oracle/introspect.ts
async function rows(session, sql, params = [], maxRows = 1e5) {
  const result = await session.execute(sql, { maxRows, params });
  if (result.kind !== "rows") return [];
  return result.rows.map((values) => Object.fromEntries(result.columns.map((column, i) => [column.name.toUpperCase(), values[i] ?? null])));
}
function text(row, key) {
  const value = row[key];
  return value == null ? "" : String(value);
}
function nullableText(row, key) {
  const value = row[key];
  return value == null ? null : String(value);
}
function bool(row, key) {
  return row[key] === true || row[key] === 1 || row[key] === "1";
}
function placeholders(start, count) {
  return Array.from({ length: count }, (_, i) => ":" + (start + i)).join(", ");
}
var introspect = {
  async schemas(session) {
    const schemaRows = await rows(
      session,
      `SELECT USERNAME AS NAME, ORACLE_MAINTAINED AS IS_SYSTEM FROM ALL_USERS ORDER BY USERNAME`
    );
    const currentRows = await rows(
      session,
      `SELECT SYS_CONTEXT('USERENV','CURRENT_SCHEMA') AS CURRENT_SCHEMA FROM DUAL`,
      [],
      1
    );
    return {
      schemas: schemaRows.map((row) => ({ name: text(row, "NAME"), isSystem: text(row, "IS_SYSTEM") === "Y" })),
      current: nullableText(currentRows[0] ?? {}, "CURRENT_SCHEMA")
    };
  },
  async objects(session, schema) {
    const tableRows = await rows(
      session,
      `SELECT t.TABLE_NAME AS NAME, c.COMMENTS FROM ALL_TABLES t LEFT JOIN ALL_TAB_COMMENTS c ON c.OWNER=t.OWNER AND c.TABLE_NAME=t.TABLE_NAME WHERE t.OWNER=:1 ORDER BY t.TABLE_NAME`,
      [schema]
    );
    const viewRows = await rows(
      session,
      `SELECT v.VIEW_NAME AS NAME, c.COMMENTS FROM ALL_VIEWS v LEFT JOIN ALL_TAB_COMMENTS c ON c.OWNER=v.OWNER AND c.TABLE_NAME=v.VIEW_NAME WHERE v.OWNER=:1 ORDER BY v.VIEW_NAME`,
      [schema]
    );
    const matviewRows = await rows(
      session,
      `SELECT m.MVIEW_NAME AS NAME, c.COMMENTS FROM ALL_MVIEWS m LEFT JOIN ALL_TAB_COMMENTS c ON c.OWNER=m.OWNER AND c.TABLE_NAME=m.MVIEW_NAME WHERE m.OWNER=:1 ORDER BY m.MVIEW_NAME`,
      [schema]
    );
    const map = (items) => items.map((row) => ({
      name: text(row, "NAME"),
      ...row.COMMENTS !== null && row.COMMENTS !== void 0 ? { comment: String(row.COMMENTS) } : {}
    }));
    return { tables: map(tableRows), views: map(viewRows), matviews: map(matviewRows) };
  },
  async columns(session, ref) {
    const columnRows = await rows(session, `
      SELECT c.COLUMN_NAME AS NAME,
        CASE
          WHEN c.DATA_TYPE = 'NUMBER' AND c.DATA_PRECISION IS NOT NULL
            THEN c.DATA_TYPE || '(' || c.DATA_PRECISION || ',' || NVL(c.DATA_SCALE, 0) || ')'
          WHEN c.DATA_TYPE IN ('VARCHAR2','CHAR','NVARCHAR2','NCHAR','RAW')
            THEN c.DATA_TYPE || '(' || c.DATA_LENGTH || ')'
          WHEN c.DATA_TYPE LIKE 'TIMESTAMP%' AND c.DATA_SCALE IS NOT NULL
            THEN c.DATA_TYPE || '(' || c.DATA_SCALE || ')'
          ELSE c.DATA_TYPE
        END AS TYPE_NAME,
        c.COLUMN_ID AS ORDINAL, c.NULLABLE AS NULLABLE, c.DATA_DEFAULT AS DEFAULT_VALUE,
        cc.COMMENTS AS COMMENTS,
        CASE WHEN EXISTS (
          SELECT 1 FROM ALL_CONS_COLUMNS pc
          JOIN ALL_CONSTRAINTS p ON p.OWNER=pc.OWNER AND p.CONSTRAINT_NAME=pc.CONSTRAINT_NAME
          WHERE pc.OWNER=c.OWNER AND pc.TABLE_NAME=c.TABLE_NAME
            AND pc.COLUMN_NAME=c.COLUMN_NAME AND p.CONSTRAINT_TYPE='P'
        ) THEN 1 ELSE 0 END AS IS_PK
      FROM ALL_TAB_COLUMNS c
      LEFT JOIN ALL_COL_COMMENTS cc ON cc.OWNER=c.OWNER AND cc.TABLE_NAME=c.TABLE_NAME AND cc.COLUMN_NAME=c.COLUMN_NAME
      WHERE c.OWNER=:1 AND c.TABLE_NAME=:2
      ORDER BY c.COLUMN_ID`, [ref.schema, ref.table]);
    const indexRows = await rows(session, `
      SELECT i.INDEX_NAME AS NAME,
        LISTAGG(ic.COLUMN_NAME, CHR(10)) WITHIN GROUP (ORDER BY ic.COLUMN_POSITION) AS COLUMNS,
        i.UNIQUENESS AS UNIQUENESS,
        CASE WHEN MAX(CASE WHEN c.CONSTRAINT_TYPE='P' THEN 1 ELSE 0 END)=1 THEN 1 ELSE 0 END AS IS_PRIMARY
      FROM ALL_INDEXES i
      JOIN ALL_IND_COLUMNS ic ON ic.INDEX_OWNER=i.OWNER AND ic.INDEX_NAME=i.INDEX_NAME
      LEFT JOIN ALL_CONSTRAINTS c ON c.OWNER=i.OWNER AND c.INDEX_NAME=i.INDEX_NAME AND c.CONSTRAINT_TYPE='P'
      WHERE i.TABLE_OWNER=:1 AND i.TABLE_NAME=:2
      GROUP BY i.INDEX_NAME, i.UNIQUENESS
      ORDER BY i.INDEX_NAME`, [ref.schema, ref.table]);
    const foreignRows = await rows(session, `
      SELECT fk.CONSTRAINT_NAME AS NAME, fk.R_OWNER AS REF_SCHEMA, pk.TABLE_NAME AS REF_TABLE,
        LISTAGG(fkc.COLUMN_NAME, CHR(10)) WITHIN GROUP (ORDER BY fkc.POSITION) AS COLUMNS,
        LISTAGG(pkc.COLUMN_NAME, CHR(10)) WITHIN GROUP (ORDER BY fkc.POSITION) AS REF_COLUMNS
      FROM ALL_CONSTRAINTS fk
      JOIN ALL_CONS_COLUMNS fkc ON fkc.OWNER=fk.OWNER AND fkc.CONSTRAINT_NAME=fk.CONSTRAINT_NAME
      JOIN ALL_CONSTRAINTS pk ON pk.OWNER=fk.R_OWNER AND pk.CONSTRAINT_NAME=fk.R_CONSTRAINT_NAME
      JOIN ALL_CONS_COLUMNS pkc ON pkc.OWNER=pk.OWNER AND pkc.CONSTRAINT_NAME=pk.CONSTRAINT_NAME AND pkc.POSITION=fkc.POSITION
      WHERE fk.OWNER=:1 AND fk.TABLE_NAME=:2 AND fk.CONSTRAINT_TYPE='R'
      GROUP BY fk.CONSTRAINT_NAME, fk.R_OWNER, pk.TABLE_NAME
      ORDER BY fk.CONSTRAINT_NAME`, [ref.schema, ref.table]);
    const split = (row, key) => text(row, key).split("\n").filter(Boolean);
    const columns = columnRows.map((row) => ({
      name: text(row, "NAME"),
      type: text(row, "TYPE_NAME"),
      nullable: text(row, "NULLABLE") === "Y",
      isPrimaryKey: bool(row, "IS_PK"),
      ordinal: Number(row.ORDINAL),
      default: nullableText(row, "DEFAULT_VALUE"),
      comment: nullableText(row, "COMMENTS")
    }));
    const indexes = indexRows.map((row) => ({
      name: text(row, "NAME"),
      columns: split(row, "COLUMNS"),
      unique: text(row, "UNIQUENESS") === "UNIQUE",
      primary: bool(row, "IS_PRIMARY")
    }));
    const foreignKeys = foreignRows.map((row) => ({
      name: text(row, "NAME"),
      columns: split(row, "COLUMNS"),
      refSchema: text(row, "REF_SCHEMA"),
      refTable: text(row, "REF_TABLE"),
      refColumns: split(row, "REF_COLUMNS")
    }));
    return { columns, indexes, foreignKeys };
  },
  async ddl(session, schema, name, kind) {
    const objectType = kind === "table" ? "TABLE" : kind === "view" ? "VIEW" : "MATERIALIZED_VIEW";
    await session.execute(
      `BEGIN DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM, 'SEGMENT_ATTRIBUTES', false); END;`,
      { maxRows: 0 }
    );
    const result = await rows(
      session,
      "SELECT DBMS_METADATA.GET_DDL(:1, :2, :3) AS DDL FROM DUAL",
      [objectType, name, schema],
      1
    );
    return text(result[0] ?? {}, "DDL");
  },
  async completion(session, schemas, maxTables) {
    const limit = Math.max(0, Math.floor(maxTables));
    const completion = {};
    if (limit === 0 || schemas.length === 0) return completion;
    const tableRefs = [];
    for (let start = 0; start < schemas.length && tableRefs.length < limit; start += 500) {
      const batch = schemas.slice(start, start + 500);
      const bind = placeholders(1, batch.length);
      const result = await rows(
        session,
        `SELECT OWNER AS OWNER_NAME, TABLE_NAME AS TABLE_NAME FROM ALL_TABLES WHERE OWNER IN (${bind}) ORDER BY OWNER, TABLE_NAME FETCH FIRST :${batch.length + 1} ROWS ONLY`,
        [...batch, limit],
        limit + 1
      );
      for (const row of result) tableRefs.push({ owner: text(row, "OWNER_NAME"), table: text(row, "TABLE_NAME") });
    }
    tableRefs.sort((a, b) => a.owner.localeCompare(b.owner) || a.table.localeCompare(b.table));
    const selected = tableRefs.slice(0, limit);
    for (const ref of selected) {
      completion[ref.owner] ??= {};
      completion[ref.owner][ref.table] = [];
    }
    for (let start = 0; start < selected.length; start += 400) {
      const batch = selected.slice(start, start + 400);
      const predicates = batch.map((_, i) => `(OWNER = :${i * 2 + 1} AND TABLE_NAME = :${i * 2 + 2})`).join(" OR ");
      const params = batch.flatMap((ref) => [ref.owner, ref.table]);
      let offset = 0;
      while (true) {
        const page = await rows(
          session,
          `SELECT OWNER AS OWNER_NAME, TABLE_NAME, COLUMN_NAME FROM ALL_TAB_COLUMNS WHERE ${predicates} ORDER BY OWNER, TABLE_NAME, COLUMN_ID OFFSET :${params.length + 1} ROWS FETCH NEXT :${params.length + 2} ROWS ONLY`,
          [...params, offset, 1e3],
          1e3
        );
        for (const row of page) {
          const owner = text(row, "OWNER_NAME");
          const table = text(row, "TABLE_NAME");
          completion[owner]?.[table]?.push(text(row, "COLUMN_NAME"));
        }
        if (page.length < 1e3) break;
        offset += page.length;
      }
    }
    return completion;
  },
  async estimatedCount(session, ref) {
    const result = await rows(
      session,
      "SELECT NUM_ROWS AS ESTIMATE FROM ALL_TABLES WHERE OWNER=:1 AND TABLE_NAME=:2",
      [ref.schema, ref.table],
      1
    );
    const value = result[0]?.ESTIMATE;
    if (value === null || value === void 0) return null;
    const estimate = Number(value);
    return Number.isFinite(estimate) ? estimate : null;
  }
};

// src/worker/drivers/oracle/errors.ts
function details(error) {
  return typeof error === "object" && error !== null ? error : {};
}
function describeError(error) {
  const e = details(error);
  const libraryCode = e.code ?? (e.errorNum ? "ORA-" + String(e.errorNum).padStart(5, "0") : "");
  const raw = e.message ?? String(error ?? "Unknown Oracle error");
  const message = libraryCode && !raw.includes(libraryCode) ? libraryCode + ": " + raw : raw;
  const cause = details(e.cause);
  const diagnostic = [libraryCode, raw, cause.code, cause.message].join(" ");
  let code = "driver";
  if (/\bORA-01013\b/.test(diagnostic)) code = "cancelled";
  else if (/\bORA-(01017|28000|28001|28040)\b/.test(diagnostic)) code = "auth_failed";
  else if (/\b(?:ORA-(29024|28759|28860|28865|28864)|NJS-(505|506|507|508|529)|ERR_TLS_\w+|ERR_SSL_\w+|CERT_HAS_EXPIRED|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT_LOCALLY)\b/i.test(diagnostic) || /TLS handshake|certificate (?:validation|verification|unauthorized|has expired)|self[- ]signed certificate/i.test(diagnostic)) code = "tls";
  else if (/\b(?:ORA-(12154|12170|12505|12514|12535|12541|12543|12545|12547)|NJS-(500|501|503|504|510|511|521)|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|ECONNRESET|EAI_AGAIN)\b/i.test(diagnostic) || /connect(?:ion)?(?: request)? (?:timed out|timeout)/i.test(diagnostic)) code = "network";
  return { code, message, ...typeof e.offset === "number" && e.offset > 0 ? { position: e.offset } : {} };
}
function safeError(error, target) {
  const e = details(error);
  const description = describeError(error);
  let message = description.message;
  if (description.code === "network") {
    message = target.host + ":" + target.port + ": " + message;
  }
  if (target.password) message = message.replaceAll(target.password, "[redacted]");
  return Object.assign(new Error(message), {
    code: e.code,
    errorNum: e.errorNum,
    offset: e.offset
  });
}

// src/worker/drivers/oracle/native.ts
import { createRequire } from "node:module";
var oracledb = createRequire(import.meta.url)("oracledb");

// src/worker/drivers/oracle/values.ts
function fetchTypeHandler(metadata) {
  const type = (metadata.dbTypeName ?? metadata.dbType.columnTypeName).toUpperCase();
  if (type === "NUMBER") return { type: oracledb.DB_TYPE_VARCHAR };
  if (type === "DATE" || type.startsWith("TIMESTAMP")) return { type: oracledb.DB_TYPE_VARCHAR };
  if (type === "CLOB") return { type: oracledb.DB_TYPE_LONG };
  if (type === "NCLOB") return { type: oracledb.DB_TYPE_LONG_NVARCHAR };
  if (type === "BLOB") return { type: oracledb.DB_TYPE_LONG_RAW };
  if (type === "JSON") return { type: oracledb.DB_TYPE_VARCHAR };
  return void 0;
}
function columnFromMetadata(metadata) {
  const rawType = metadata.dbTypeName ?? metadata.dbType.columnTypeName;
  let type = rawType;
  if (rawType.toUpperCase() === "NUMBER" && metadata.precision) {
    type = `NUMBER(${metadata.precision},${metadata.scale ?? 0})`;
  }
  return {
    name: metadata.name,
    type,
    ...typeof metadata.nullable === "boolean" ? { nullable: metadata.nullable } : {}
  };
}
function intervalText(value) {
  if (["years", "months"].some((key) => key in value)) {
    return `${value.years ?? 0}-${String(value.months ?? 0).padStart(2, "0")}`;
  }
  if (["days", "hours", "minutes", "seconds", "fseconds"].some((key) => key in value)) {
    const fraction = String(value.fseconds ?? 0).padStart(9, "0").replace(/0+$/, "");
    return `${value.days ?? 0} ${String(value.hours ?? 0).padStart(2, "0")}:${String(value.minutes ?? 0).padStart(2, "0")}:${String(value.seconds ?? 0).padStart(2, "0")}${fraction ? "." + fraction : ""}`;
  }
  return void 0;
}
function toRawValue(value) {
  if (value === null || value === void 0) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (Array.isArray(value)) return JSON.stringify(value);
  if (ArrayBuffer.isView(value) && "length" in value) return JSON.stringify(Array.from(value));
  if (typeof value === "object") {
    const candidate = value;
    const interval = intervalText(candidate);
    if (interval) return interval;
    if (typeof candidate.toJSON === "function") return JSON.stringify(candidate.toJSON());
    return JSON.stringify(value);
  }
  return String(value);
}
function pad(value, length = 2) {
  return String(value).padStart(length, "0");
}
function temporalText(value, type) {
  if (!(value instanceof Date)) return String(value);
  const normalized = type.toUpperCase();
  if (normalized.includes("WITH TIME ZONE") || normalized.includes("WITH LOCAL TIME ZONE")) {
    const utc = `${pad(value.getUTCFullYear(), 4)}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())} ${pad(value.getUTCHours())}:${pad(value.getUTCMinutes())}:${pad(value.getUTCSeconds())}`;
    return utc + "." + pad(value.getUTCMilliseconds(), 3) + " +00:00";
  }
  const local = `${pad(value.getFullYear(), 4)}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`;
  if (normalized === "DATE") return local;
  const milliseconds = value.getMilliseconds();
  return milliseconds ? local + "." + pad(milliseconds, 3) : local;
}

// src/worker/drivers/oracle/session.ts
function sessionSetupSql(_readOnly) {
  return [
    "ALTER SESSION SET NLS_DATE_FORMAT='YYYY-MM-DD HH24:MI:SS' NLS_TIMESTAMP_FORMAT='YYYY-MM-DD HH24:MI:SS.FF' NLS_TIMESTAMP_TZ_FORMAT='YYYY-MM-DD HH24:MI:SS.FF TZH:TZM'"
  ];
}
function leadingSql(sql) {
  return sql.replace(/^\s*(?:(?:--[^\n]*(?:\n|$))|(?:\/\*[\s\S]*?\*\/))\s*/g, "");
}
function normalizeSql(sql) {
  const trimmed = sql.trim();
  const leading = leadingSql(trimmed).toUpperCase();
  const plsql = /^(?:DECLARE\b|BEGIN\b|CREATE\s+(?:OR\s+REPLACE\s+)?(?:PROCEDURE|FUNCTION|PACKAGE|TRIGGER|TYPE)\b)/.test(leading);
  return plsql ? trimmed : trimmed.replace(/;+\s*$/, "");
}
function makeSession(connection, target) {
  let closed = false;
  let running = false;
  return {
    get serverVersion() {
      return connection.oracleServerVersionString;
    },
    get closed() {
      return closed;
    },
    async execute(sql, options) {
      if (closed) throw new Error("Oracle session is closed");
      if (running) throw new Error("An Oracle statement is already running on this session");
      running = true;
      try {
        const normalized = normalizeSql(sql);
        const maxRows = Math.max(0, Math.floor(options.maxRows));
        const result = await connection.execute(normalized, options.params ?? [], {
          resultSet: true,
          outFormat: oracledb.OUT_FORMAT_ARRAY,
          fetchTypeHandler,
          autoCommit: target.purpose === "console"
        });
        if (!result.resultSet) {
          if (/^(INSERT|UPDATE|DELETE|MERGE)\b/i.test(leadingSql(normalized))) {
            return { kind: "update", affected: result.rowsAffected ?? 0 };
          }
          return { kind: "ok" };
        }
        const cursor = result.resultSet;
        for (const metadata of cursor.metaData) {
          const type = (metadata.dbTypeName ?? metadata.dbType.columnTypeName).toUpperCase();
          if (type === "DATE" || type.startsWith("TIMESTAMP")) {
            metadata.converter = (value) => temporalText(value, type);
          }
        }
        try {
          const fetched = await cursor.getRows(maxRows + 1);
          const truncated = fetched.length > maxRows;
          const rows2 = (truncated ? fetched.slice(0, maxRows) : fetched).map((row) => row.map(toRawValue));
          return {
            kind: "rows",
            columns: cursor.metaData.map(columnFromMetadata),
            rows: rows2,
            truncated
          };
        } finally {
          await cursor.close();
        }
      } catch (error) {
        throw safeError(error, target);
      } finally {
        running = false;
      }
    },
    async cancel() {
      if (!closed && running) await connection.breakExecution();
    },
    async close() {
      if (closed) return;
      closed = true;
      await connection.close();
    }
  };
}
async function openConnection(target) {
  let connection;
  try {
    connection = await oracledb.getConnection(buildConnectionOptions(target));
    connection.callTimeout = target.purpose === "meta" ? target.statementTimeoutMs ?? 3e4 : 0;
    const session = makeSession(connection, target);
    for (const sql of sessionSetupSql(target.readOnly)) await session.execute(sql, { maxRows: 0 });
    return session;
  } catch (error) {
    await connection?.close().catch(() => void 0);
    throw safeError(error, target);
  }
}
function tlsConnectString(target) {
  const original = target.connectString;
  let connectString = original ?? (target.oracleSid ? `(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=${target.host})(PORT=${target.port}))(CONNECT_DATA=(SID=${target.database ?? ""})))` : `${target.host}:${target.port}/${target.database ?? ""}`);
  if (target.tls.mode === "disable") return connectString;
  if (connectString.startsWith("(")) {
    connectString = connectString.replace(/PROTOCOL\s*=\s*TCP/i, "PROTOCOL=TCPS");
    const dnMatch = target.tls.mode === "verify-full" ? "ON" : "OFF";
    const serverDn = target.tls.mode === "verify-full" && target.originalHost ? `(SSL_SERVER_CERT_DN=CN=${target.originalHost})` : "";
    const close = connectString.lastIndexOf(")");
    return close >= 0 ? connectString.slice(0, close) + `(SSL_SERVER_DN_MATCH=${dnMatch})${serverDn}` + connectString.slice(close) : connectString;
  }
  if (connectString.startsWith("tcps://")) return connectString;
  if (connectString.startsWith("tcp://")) return connectString.replace(/^tcp:/, "tcps:");
  return "tcps://" + connectString.replace(/^\/+/, "");
}
function buildConnectionOptions(target) {
  const options = {
    user: target.user ?? "",
    password: target.password ?? "",
    connectString: tlsConnectString(target),
    connectTimeout: Math.max(1, Math.ceil(target.connectTimeoutMs / 1e3)),
    transportConnectTimeout: Math.max(1, Math.ceil(target.connectTimeoutMs / 1e3))
  };
  if (target.tls.walletDir) options.walletLocation = target.tls.walletDir;
  if (target.tls.mode !== "disable") {
    options.sslServerDNMatch = target.tls.mode === "verify-full";
    if (target.tls.mode === "verify-full" && target.originalHost) {
      options.sslServerCertDN = "CN=" + target.originalHost;
    }
  }
  return options;
}

// src/worker/drivers/oracle/sql.ts
var dateFormat = "YYYY-MM-DD HH24:MI:SS";
var timestampFormat = dateFormat + ".FF9";
var timestampTzFormat = timestampFormat + " TZH:TZM";
var tableAlias = "t";
var comparisons = { eq: "=", ne: "<>", gt: ">", ge: ">=", lt: "<", le: "<=" };
function columnRef(name) {
  return tableAlias + "." + quoteIdent(name);
}
function temporalFormat(type) {
  const normalized = type.toUpperCase();
  if (normalized.startsWith("DATE")) return dateFormat;
  if (!normalized.startsWith("TIMESTAMP")) return void 0;
  if (normalized.includes("WITH TIME ZONE") && !normalized.includes("WITH LOCAL TIME ZONE")) return timestampTzFormat;
  return timestampFormat;
}
function temporalBind(value, type) {
  const normalized = type.toUpperCase();
  if (normalized.startsWith("DATE")) return "TO_DATE(" + value + ", '" + dateFormat + "')";
  if (normalized.startsWith("TIMESTAMP") && normalized.includes("WITH TIME ZONE") && !normalized.includes("WITH LOCAL TIME ZONE")) {
    return "TO_TIMESTAMP_TZ(" + value + ", '" + timestampTzFormat + "')";
  }
  if (normalized.startsWith("TIMESTAMP")) return "TO_TIMESTAMP(" + value + ", '" + timestampFormat + "')";
  return value;
}
function quoteIdent(name) {
  return '"' + name.replaceAll('"', '""') + '"';
}
function setSchemaSql(schema) {
  return "ALTER SESSION SET CURRENT_SCHEMA = " + quoteIdent(schema);
}
function fromWhere(query) {
  const params = [];
  const conditions = [];
  const bind = (value) => ":" + params.push(value);
  const contains = (column, value) => {
    const name = columnRef(column.name);
    const type = column.type.toUpperCase();
    if (/^(BLOB|BFILE|RAW\b|LONG RAW)/.test(type)) return void 0;
    if (/^BOOLEAN\b/.test(type)) {
      const yes = bind("TRUE");
      const no = bind("FALSE");
      const pattern2 = bind("%" + escapeLike(value) + "%");
      return "CASE WHEN " + name + " THEN UPPER(" + yes + ") WHEN NOT " + name + " THEN UPPER(" + no + ") END LIKE UPPER(" + pattern2 + ") ESCAPE '!'";
    }
    if (/^(N?CLOB|JSON)\b/.test(type)) {
      const text2 = type.startsWith("JSON") ? "JSON_SERIALIZE(" + name + " RETURNING CLOB)" : name;
      return "DBMS_LOB.INSTR(UPPER(" + text2 + "), UPPER(" + bind(value) + ")) > 0";
    }
    const pattern = "%" + escapeLike(value) + "%";
    return "UPPER(TO_CHAR(" + name + ")) LIKE UPPER(" + bind(pattern) + ") ESCAPE '!'";
  };
  for (const { column, filter } of query.filters) {
    const name = columnRef(column);
    const metadata = query.columns.find((c) => c.name === column) ?? { name: column, type: "" };
    if (filter.op === "null" || filter.op === "notnull") {
      conditions.push(name + (filter.op === "null" ? " IS NULL" : " IS NOT NULL"));
    } else if (filter.op === "contains") {
      const condition = contains(metadata, filter.value);
      if (condition) conditions.push(condition);
    } else {
      if (!("value" in filter)) continue;
      const type = metadata.type.toUpperCase();
      const op = comparisons[filter.op];
      if (/^N?CLOB\b/.test(type)) {
        const convert = type.startsWith("NCLOB") ? "TO_NCLOB" : "TO_CLOB";
        conditions.push("DBMS_LOB.COMPARE(" + name + ", " + convert + "(" + bind(filter.value) + ")) " + op + " 0");
      } else {
        const value = bind(filter.value);
        conditions.push(name + " " + op + " " + temporalBind(value, type));
      }
    }
  }
  if (query.search) {
    const parts = query.columns.map((column) => contains(column, query.search)).filter((part) => Boolean(part));
    conditions.push("(" + (parts.length ? parts.join(" OR ") : "1 = 0") + ")");
  }
  if (query.where?.trim()) conditions.push("(" + query.where + ")");
  return {
    sql: "FROM " + quoteIdent(query.schema) + "." + quoteIdent(query.table) + " " + tableAlias + (conditions.length ? " WHERE " + conditions.join(" AND ") : ""),
    params
  };
}
function escapeLike(value) {
  return value.replace(/[!%_]/g, "!$&");
}
function pageSql(query) {
  const { sql, params } = fromWhere(query);
  const projection = query.columns.length ? query.columns.map((column) => {
    const name = columnRef(column.name);
    const format = temporalFormat(column.type);
    return format ? "TO_CHAR(" + name + ", '" + format + "') AS " + quoteIdent(column.name) : name;
  }).join(", ") : tableAlias + ".*";
  const order = query.sort.length ? " ORDER BY " + query.sort.map((sort) => columnRef(sort.column) + (sort.dir === "desc" ? " DESC" : " ASC")).join(", ") : "";
  const offset = params.push(query.offset);
  const limit = params.push(query.limit);
  return {
    sql: "SELECT " + projection + " " + sql + order + " OFFSET :" + offset + " ROWS FETCH NEXT :" + limit + " ROWS ONLY",
    params
  };
}
function countSql(query) {
  const { sql, params } = fromWhere(query);
  return { sql: "SELECT COUNT(*) " + sql, params };
}

// src/worker/drivers/oracle.ts
var oracle = {
  id: "oracle",
  dialect: "oracle",
  defaultPort: 1521,
  open: openConnection,
  describeError,
  quoteIdent,
  introspect,
  pageSql,
  countSql,
  setSchemaSql,
  currentSchemaSql: "SELECT SYS_CONTEXT('USERENV','CURRENT_SCHEMA') FROM DUAL"
};
var oracle_default = oracle;
export {
  buildConnectionOptions,
  columnFromMetadata,
  countSql,
  oracle_default as default,
  describeError,
  fetchTypeHandler,
  makeSession,
  normalizeSql,
  pageSql,
  quoteIdent,
  sessionSetupSql,
  setSchemaSql,
  temporalText,
  toRawValue
};
