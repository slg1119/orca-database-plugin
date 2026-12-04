import { escapeLiteral } from 'pg'
import type {
  ColumnInfo,
  CompletionSchema,
  ForeignKeyInfo,
  IndexInfo,
  ObjectList,
  RawValue
} from '../../../shared/model.ts'
import type { Introspector, Session, TableRef } from '../driver.ts'
import { quoteIdent } from './sql.ts'

async function catalog(session: Session, sql: string, params: unknown[] = []): Promise<RawValue[][]> {
  const result = await session.execute(sql, { params, maxRows: 1_000_000 })
  if (result.kind !== 'rows' || result.truncated) throw new Error('Incomplete PostgreSQL catalog result')
  return result.rows
}

const relation = 'JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace'
const byName = 'n.nspname = $1 AND c.relname = $2'
const refParams = (ref: TableRef) => [ref.schema, ref.table]
const optionalText = (value: RawValue | undefined): string | null => value == null ? null : String(value)

const columnSql = `
  SELECT a.attname, pg_catalog.format_type(a.atttypid, a.atttypmod), a.attnum,
    NOT a.attnotnull, EXISTS (
      SELECT 1 FROM pg_catalog.pg_index i
      WHERE i.indrelid = c.oid AND i.indisprimary AND a.attnum = ANY(i.indkey[0:i.indnkeyatts - 1])
    ),
    pg_catalog.pg_get_expr(d.adbin, d.adrelid), pg_catalog.col_description(c.oid, a.attnum),
    a.attidentity, a.attgenerated
  FROM pg_catalog.pg_class c ${relation}
  JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
  LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
  WHERE ${byName} AND a.attnum > 0 AND NOT a.attisdropped
  ORDER BY a.attnum`

async function columns(session: Session, ref: TableRef): Promise<ColumnInfo[]> {
  return (await catalog(session, columnSql, refParams(ref))).map(row => ({
    name: String(row[0]),
    type: String(row[1]),
    ordinal: Number(row[2]),
    nullable: Boolean(row[3]),
    isPrimaryKey: Boolean(row[4]),
    default: optionalText(row[5]),
    comment: optionalText(row[6])
  }))
}

async function indexes(session: Session, ref: TableRef): Promise<IndexInfo[]> {
  const rows = await catalog(session, `
    SELECT ic.relname, i.indisunique, i.indisprimary,
      COALESCE(a.attname, pg_catalog.pg_get_indexdef(i.indexrelid, k.ordinality::int, true))
    FROM pg_catalog.pg_class c ${relation}
    JOIN pg_catalog.pg_index i ON i.indrelid = c.oid
    JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
    CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(attnum, ordinality)
    LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
    WHERE ${byName} AND k.ordinality <= i.indnkeyatts
    ORDER BY ic.relname, k.ordinality`, refParams(ref))
  const result = new Map<string, IndexInfo>()
  for (const [name, unique, primary, column] of rows) {
    const key = String(name)
    let index = result.get(key)
    if (!index) {
      index = { name: key, unique: Boolean(unique), primary: Boolean(primary), columns: [] }
      result.set(key, index)
    }
    index.columns.push(String(column))
  }
  return [...result.values()]
}

async function foreignKeys(session: Session, ref: TableRef): Promise<ForeignKeyInfo[]> {
  const rows = await catalog(session, `
    SELECT f.conname, a.attname, rn.nspname, rc.relname, ra.attname
    FROM pg_catalog.pg_class c ${relation}
    JOIN pg_catalog.pg_constraint f ON f.conrelid = c.oid AND f.contype = 'f'
    JOIN pg_catalog.pg_class rc ON rc.oid = f.confrelid
    JOIN pg_catalog.pg_namespace rn ON rn.oid = rc.relnamespace
    CROSS JOIN LATERAL unnest(f.conkey, f.confkey) WITH ORDINALITY k(localnum, refnum, ordinality)
    JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.localnum
    JOIN pg_catalog.pg_attribute ra ON ra.attrelid = rc.oid AND ra.attnum = k.refnum
    WHERE ${byName}
    ORDER BY f.conname, k.ordinality`, refParams(ref))
  const result = new Map<string, ForeignKeyInfo>()
  for (const [name, column, refSchema, refTable, refColumn] of rows) {
    const key = String(name)
    let foreignKey = result.get(key)
    if (!foreignKey) {
      foreignKey = {
        name: key,
        columns: [],
        refSchema: String(refSchema),
        refTable: String(refTable),
        refColumns: []
      }
      result.set(key, foreignKey)
    }
    foreignKey.columns.push(String(column))
    foreignKey.refColumns.push(String(refColumn))
  }
  return [...result.values()]
}

async function tableDdl(session: Session, ref: TableRef, qualified: string, tableComment: RawValue | undefined): Promise<string> {
  const metadata = await catalog(session, columnSql, refParams(ref))
  const definitions = metadata.map(([name, type, , nullable, , defaultValue, , identity, generated]) => {
    let definition = quoteIdent(String(name)) + ' ' + type
    if (identity === 'a' || identity === 'd') {
      definition += ' GENERATED ' + (identity === 'a' ? 'ALWAYS' : 'BY DEFAULT') + ' AS IDENTITY'
    } else if (generated) {
      definition += ' GENERATED ALWAYS AS (' + defaultValue + ') ' + (generated === 'v' ? 'VIRTUAL' : 'STORED')
    } else if (defaultValue != null) {
      definition += ' DEFAULT ' + defaultValue
    }
    if (!nullable) definition += ' NOT NULL'
    return definition
  })

  const constraints = await catalog(session, `
    SELECT f.conname, pg_catalog.pg_get_constraintdef(f.oid, true)
    FROM pg_catalog.pg_class c ${relation}
    JOIN pg_catalog.pg_constraint f ON f.conrelid = c.oid
    WHERE ${byName} AND f.contype IN ('p', 'u', 'f', 'c', 'x')
    ORDER BY f.conname`, refParams(ref))
  for (const [name, definition] of constraints) {
    definitions.push('CONSTRAINT ' + quoteIdent(String(name)) + ' ' + definition)
  }

  const statements = ['CREATE TABLE ' + qualified + ' (\n  ' + definitions.join(',\n  ') + '\n);']
  const indexDdl = await catalog(session, `
    SELECT pg_catalog.pg_get_indexdef(i.indexrelid)
    FROM pg_catalog.pg_class c ${relation}
    JOIN pg_catalog.pg_index i ON i.indrelid = c.oid
    WHERE ${byName} AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_constraint f
      WHERE f.conindid = i.indexrelid AND f.contype IN ('p', 'u', 'x')
    )
    ORDER BY i.indexrelid`, refParams(ref))
  for (const [definition] of indexDdl) statements.push(String(definition) + ';')

  if (tableComment != null) {
    statements.push('COMMENT ON TABLE ' + qualified + ' IS ' + escapeLiteral(String(tableComment)) + ';')
  }
  for (const row of metadata) {
    if (row[6] != null) {
      statements.push('COMMENT ON COLUMN ' + qualified + '.' + quoteIdent(String(row[0])) +
        ' IS ' + escapeLiteral(String(row[6])) + ';')
    }
  }
  return statements.join('\n')
}

export const introspect: Introspector = {
  async schemas(session) {
    const result = await catalog(session, `
      SELECT nspname, current_schema() FROM pg_catalog.pg_namespace ORDER BY nspname`)
    return {
      schemas: result.map(([name]) => ({
        name: String(name),
        isSystem: String(name).startsWith('pg_') || name === 'information_schema'
      })),
      current: optionalText(result[0]?.[1])
    }
  },

  async objects(session, schema) {
    const result: ObjectList = { tables: [], views: [], matviews: [] }
    const rows = await catalog(session, `
      SELECT c.relname, c.relkind, pg_catalog.obj_description(c.oid, 'pg_class')
      FROM pg_catalog.pg_class c ${relation}
      WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm')
      ORDER BY c.relname`, [schema])
    for (const [name, kind, comment] of rows) {
      const group = kind === 'v' ? result.views : kind === 'm' ? result.matviews : result.tables
      group.push({ name: String(name), comment: optionalText(comment) })
    }
    return result
  },

  async columns(session, ref) {
    return {
      columns: await columns(session, ref),
      indexes: await indexes(session, ref),
      foreignKeys: await foreignKeys(session, ref)
    }
  },

  async ddl(session, schema, name, kind) {
    const qualified = quoteIdent(schema) + '.' + quoteIdent(name)
    const params = [schema, name]
    const rows = await catalog(session, `
      SELECT c.relkind, pg_catalog.obj_description(c.oid, 'pg_class')
      FROM pg_catalog.pg_class c ${relation} WHERE ${byName}`, params)
    const relationKind = rows[0]?.[0]
    if (kind === 'table' && (relationKind === 'r' || relationKind === 'p')) {
      return tableDdl(session, { schema, table: name }, qualified, rows[0]?.[1])
    }
    if ((kind === 'view' && relationKind === 'v') || (kind === 'matview' && relationKind === 'm')) {
      const [[viewDef] = []] = await catalog(session, `
        SELECT pg_catalog.pg_get_viewdef(c.oid, true)
        FROM pg_catalog.pg_class c ${relation} WHERE ${byName}`, params)
      const prefix = kind === 'matview' ? 'CREATE MATERIALIZED VIEW ' : 'CREATE VIEW '
      return prefix + qualified + ' AS ' + String(viewDef).trimEnd().replace(/;$/, '') + ';'
    }
    throw new Error('PostgreSQL object not found: ' + qualified)
  },

  async completion(session, schemas, maxTables) {
    if (!schemas.length || maxTables <= 0) return {}
    const rows = await catalog(session, `
      WITH selected AS (
        SELECT c.oid, n.nspname, c.relname
        FROM pg_catalog.pg_class c ${relation}
        WHERE n.nspname = ANY($1::text[]) AND c.relkind IN ('r', 'p', 'v', 'm')
        ORDER BY n.nspname, c.relname LIMIT $2
      )
      SELECT s.nspname, s.relname, a.attname FROM selected s
      LEFT JOIN pg_catalog.pg_attribute a
        ON a.attrelid = s.oid AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY s.nspname, s.relname, a.attnum`, [schemas, maxTables])
    const bySchema = new Map<string, Map<string, string[]>>()
    for (const [schema, table, column] of rows) {
      const schemaName = String(schema)
      const tableName = String(table)
      let tables = bySchema.get(schemaName)
      if (!tables) bySchema.set(schemaName, tables = new Map())
      let names = tables.get(tableName)
      if (!names) tables.set(tableName, names = [])
      if (column != null) names.push(String(column))
    }
    const completion: CompletionSchema = Object.fromEntries(
      [...bySchema].map(([schema, tables]) => [schema, Object.fromEntries(tables)])
    )
    return completion
  },

  async estimatedCount(session, ref) {
    const rows = await catalog(session, `
      SELECT c.reltuples FROM pg_catalog.pg_class c ${relation}
      WHERE ${byName}`, refParams(ref))
    const estimate = rows[0]?.[0]
    return typeof estimate === 'number' && Number.isFinite(estimate) && estimate >= 0
      ? Math.round(estimate)
      : null
  }
}
