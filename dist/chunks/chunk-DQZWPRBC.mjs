import { createRequire as __cr } from 'node:module'; import { fileURLToPath as __fu } from 'node:url'; import { dirname as __dn } from 'node:path'; const require = __cr(import.meta.url); const __filename = __fu(import.meta.url); const __dirname = __dn(__filename);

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
function bracketedEnd(sql, start) {
  const end = sql.indexOf("]", start + 1);
  return end < 0 ? sql.length : end + 1;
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
  const clickhouse = dialect === "clickhouse";
  const pg = dialect === "postgres";
  const sqlite = dialect === "sqlite";
  if (isSpace(char)) {
    let end = start + 1;
    while (isSpace(sql[end])) end++;
    return { kind: "space", end };
  }
  if (char === "-" && sql[start + 1] === "-" && (!mysql || sqlite || start + 2 === sql.length || isSpace(sql[start + 2])) || mysql && char === "#") {
    return { kind: "comment", end: lineEnd(sql, start) };
  }
  if (char === "/" && sql[start + 1] === "*") {
    return { kind: "comment", end: blockCommentEnd(sql, start, pg) };
  }
  if (sqlite && char === "[") return { kind: "quoted", end: bracketedEnd(sql, start) };
  if (char === "'" || char === '"' || (mysql || sqlite) && char === "`") {
    return { kind: "quoted", end: quotedEnd(sql, start, (mysql || clickhouse) && char !== "`") };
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
      const open = String.fromCodePoint(sql.codePointAt(qPrefix.lastIndex));
      const close = { "[": "]", "{": "}", "(": ")", "<": ">" }[open] ?? open;
      const closing = close + "'";
      const end = sql.indexOf(closing, qPrefix.lastIndex + open.length);
      return { kind: "quoted", end: end < 0 ? sql.length : end + closing.length };
    }
  }
  if (dialect === "sqlserver" && char === "[") {
    let end = start + 1;
    while (end < sql.length) {
      if (sql[end] === "]") {
        if (sql[end + 1] === "]") end += 2;
        else return { kind: "quoted", end: end + 1 };
      } else end++;
    }
    return { kind: "quoted", end: sql.length };
  }
  if (dialect === "clickhouse" && char.charCodeAt(0) === 96) {
    return { kind: "quoted", end: quotedEnd(sql, start, false) };
  }
  if (isWordChar(char)) {
    let end = start + 1;
    while (end < sql.length && isWordChar(sql[end]) && (delimiter === void 0 || !sql.startsWith(delimiter, end))) end++;
    return { kind: "word", end };
  }
  return { kind: "symbol", end: start + 1 };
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
  if (first === "PRAGMA" && dialect === "sqlite") {
    if (tokens.includes("=")) return "write";
    const pragma = tokens[1];
    const readWithoutArgument = /* @__PURE__ */ new Set([
      "DATABASE_LIST",
      "COMPILE_OPTIONS",
      "PAGE_COUNT",
      "PAGE_SIZE",
      "FREELIST_COUNT",
      "ENCODING",
      "FOREIGN_KEYS",
      "QUERY_ONLY",
      "USER_VERSION",
      "SCHEMA_VERSION",
      "APPLICATION_ID",
      "JOURNAL_MODE"
    ]);
    const readWithArgument = /* @__PURE__ */ new Set([
      "TABLE_INFO",
      "TABLE_XINFO",
      "INDEX_LIST",
      "INDEX_INFO",
      "INDEX_XINFO",
      "FOREIGN_KEY_LIST",
      "INTEGRITY_CHECK",
      "QUICK_CHECK"
    ]);
    if (tokens[2] === "(") return readWithArgument.has(pragma ?? "") ? "read" : "unknown";
    return readWithoutArgument.has(pragma ?? "") ? "read" : "unknown";
  }
  if (first === "RESET") return dialect === "mysql" ? "write" : "session";
  if (first === "EXPLAIN") {
    if (dialect === "oracle" && tokens[1] === "PLAN") return "write";
    return classifyExplain(tokens, dialect);
  }
  if (first === "SELECT") {
    if (containsPair(tokens, "FOR", "UPDATE")) return "write";
    if ((dialect === "postgres" || dialect === "sqlserver" || dialect === "clickhouse") && topLevel(tokens).includes("INTO")) return "write";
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

export {
  isSpace,
  scanToken,
  classify,
  isDangerous,
  unlocksWrites
};
