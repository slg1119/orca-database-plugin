import type {
  ColumnInfo, CompletionSchema, ForeignKeyInfo, IndexInfo, ObjectKind, ObjectList, RawValue, SchemaInfo,
} from '../../../shared/model.ts'
import type { Introspector, Session, TableRef } from '../driver.ts'

type Row = Record<string, RawValue>

async function rows(session: Session, sql: string, params: unknown[] = [], maxRows = 100_000): Promise<Row[]> {
  const result = await session.execute(sql, { maxRows, params })
  if (result.kind !== 'rows') return []
  return result.rows.map(values => Object.fromEntries(result.columns.map((column, i) => [column.name.toUpperCase(), values[i] ?? null])))
}

function text(row: Row, key: string): string {
  const value = row[key]
  return value == null ? '' : String(value)
}

function nullableText(row: Row, key: string): string | null {
  const value = row[key]
  return value == null ? null : String(value)
}

function bool(row: Row, key: string): boolean {
  return row[key] === true || row[key] === 1 || row[key] === '1'
}

function placeholders(start: number, count: number): string {
  return Array.from({ length: count }, (_, i) => ':' + (start + i)).join(', ')
}

export const introspect: Introspector = {
  async schemas(session): Promise<{ schemas: SchemaInfo[]; current: string | null }> {
    const schemaRows = await rows(
      session, `SELECT USERNAME AS NAME, ORACLE_MAINTAINED AS IS_SYSTEM FROM ALL_USERS ORDER BY USERNAME`)
    const currentRows = await rows(
      session, `SELECT SYS_CONTEXT('USERENV','CURRENT_SCHEMA') AS CURRENT_SCHEMA FROM DUAL`, [], 1)
    return {
      schemas: schemaRows.map(row => ({ name: text(row, 'NAME'), isSystem: text(row, 'IS_SYSTEM') === 'Y' })),
      current: nullableText(currentRows[0] ?? {}, 'CURRENT_SCHEMA'),
    }
  },

  async objects(session, schema): Promise<ObjectList> {
    const tableRows = await rows(
      session, `SELECT t.TABLE_NAME AS NAME, c.COMMENTS FROM ALL_TABLES t LEFT JOIN ALL_TAB_COMMENTS c ON c.OWNER=t.OWNER AND c.TABLE_NAME=t.TABLE_NAME WHERE t.OWNER=:1 ORDER BY t.TABLE_NAME`, [schema])
    const viewRows = await rows(
      session, `SELECT v.VIEW_NAME AS NAME, c.COMMENTS FROM ALL_VIEWS v LEFT JOIN ALL_TAB_COMMENTS c ON c.OWNER=v.OWNER AND c.TABLE_NAME=v.VIEW_NAME WHERE v.OWNER=:1 ORDER BY v.VIEW_NAME`, [schema])
    const matviewRows = await rows(
      session, `SELECT m.MVIEW_NAME AS NAME, c.COMMENTS FROM ALL_MVIEWS m LEFT JOIN ALL_TAB_COMMENTS c ON c.OWNER=m.OWNER AND c.TABLE_NAME=m.MVIEW_NAME WHERE m.OWNER=:1 ORDER BY m.MVIEW_NAME`, [schema])
    const map = (items: Row[]) => items.map(row => ({
      name: text(row, 'NAME'),
      ...(row.COMMENTS !== null && row.COMMENTS !== undefined ? { comment: String(row.COMMENTS) } : {}),
    }))
    return { tables: map(tableRows), views: map(viewRows), matviews: map(matviewRows) }
  },

  async columns(session, ref: TableRef) {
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
      ORDER BY c.COLUMN_ID`, [ref.schema, ref.table])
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
      ORDER BY i.INDEX_NAME`, [ref.schema, ref.table])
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
      ORDER BY fk.CONSTRAINT_NAME`, [ref.schema, ref.table])
    const split = (row: Row, key: string) => text(row, key).split('\n').filter(Boolean)
    const columns: ColumnInfo[] = columnRows.map(row => ({
      name: text(row, 'NAME'),
      type: text(row, 'TYPE_NAME'),
      nullable: text(row, 'NULLABLE') === 'Y',
      isPrimaryKey: bool(row, 'IS_PK'),
      ordinal: Number(row.ORDINAL),
      default: nullableText(row, 'DEFAULT_VALUE'),
      comment: nullableText(row, 'COMMENTS'),
    }))
    const indexes: IndexInfo[] = indexRows.map(row => ({
      name: text(row, 'NAME'),
      columns: split(row, 'COLUMNS'),
      unique: text(row, 'UNIQUENESS') === 'UNIQUE',
      primary: bool(row, 'IS_PRIMARY'),
    }))
    const foreignKeys: ForeignKeyInfo[] = foreignRows.map(row => ({
      name: text(row, 'NAME'),
      columns: split(row, 'COLUMNS'),
      refSchema: text(row, 'REF_SCHEMA'),
      refTable: text(row, 'REF_TABLE'),
      refColumns: split(row, 'REF_COLUMNS'),
    }))
    return { columns, indexes, foreignKeys }
  },

  async ddl(session, schema, name, kind: ObjectKind): Promise<string> {
    const objectType = kind === 'table' ? 'TABLE' : kind === 'view' ? 'VIEW' : 'MATERIALIZED_VIEW'
    await session.execute(
      `BEGIN DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM, 'SEGMENT_ATTRIBUTES', false); END;`,
      { maxRows: 0 },
    )
    const result = await rows(session,
      'SELECT DBMS_METADATA.GET_DDL(:1, :2, :3) AS DDL FROM DUAL',
      [objectType, name, schema], 1)
    return text(result[0] ?? {}, 'DDL')
  },

  async completion(session, schemas, maxTables): Promise<CompletionSchema> {
    const limit = Math.max(0, Math.floor(maxTables))
    const completion: CompletionSchema = {}
    if (limit === 0 || schemas.length === 0) return completion
    const tableRefs: { owner: string; table: string }[] = []
    for (let start = 0; start < schemas.length && tableRefs.length < limit; start += 500) {
      const batch = schemas.slice(start, start + 500)
      const bind = placeholders(1, batch.length)
      const result = await rows(session,
        `SELECT OWNER AS OWNER_NAME, TABLE_NAME AS TABLE_NAME FROM ALL_TABLES WHERE OWNER IN (${bind}) ORDER BY OWNER, TABLE_NAME FETCH FIRST :${batch.length + 1} ROWS ONLY`,
        [...batch, limit], limit + 1)
      for (const row of result) tableRefs.push({ owner: text(row, 'OWNER_NAME'), table: text(row, 'TABLE_NAME') })
    }
    tableRefs.sort((a, b) => a.owner.localeCompare(b.owner) || a.table.localeCompare(b.table))
    const selected = tableRefs.slice(0, limit)
    for (const ref of selected) {
      completion[ref.owner] ??= {}
      completion[ref.owner]![ref.table] = []
    }
    for (let start = 0; start < selected.length; start += 400) {
      const batch = selected.slice(start, start + 400)
      const predicates = batch.map((_, i) => `(OWNER = :${i * 2 + 1} AND TABLE_NAME = :${i * 2 + 2})`).join(' OR ')
      const params = batch.flatMap(ref => [ref.owner, ref.table])
      let offset = 0
      while (true) {
        const page = await rows(session,
          `SELECT OWNER AS OWNER_NAME, TABLE_NAME, COLUMN_NAME FROM ALL_TAB_COLUMNS WHERE ${predicates} ORDER BY OWNER, TABLE_NAME, COLUMN_ID OFFSET :${params.length + 1} ROWS FETCH NEXT :${params.length + 2} ROWS ONLY`,
          [...params, offset, 1000], 1000)
        for (const row of page) {
          const owner = text(row, 'OWNER_NAME')
          const table = text(row, 'TABLE_NAME')
          completion[owner]?.[table]?.push(text(row, 'COLUMN_NAME'))
        }
        if (page.length < 1000) break
        offset += page.length
      }
    }
    return completion
  },

  async estimatedCount(session, ref): Promise<number | null> {
    const result = await rows(session,
      'SELECT NUM_ROWS AS ESTIMATE FROM ALL_TABLES WHERE OWNER=:1 AND TABLE_NAME=:2',
      [ref.schema, ref.table], 1)
    const value = result[0]?.ESTIMATE
    if (value === null || value === undefined) return null
    const estimate = Number(value)
    return Number.isFinite(estimate) ? estimate : null
  },
}
