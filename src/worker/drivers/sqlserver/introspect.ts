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
  if (result.kind !== 'rows' || result.truncated) throw new Error('Incomplete SQL Server catalog result')
  return result.rows
}

const pairWhere = 's.name=@p1 AND o.name=@p2'
const textOrNull = (value: RawValue | undefined): string | null => value == null ? null : String(value)
const truthy = (value: RawValue | undefined): boolean => value === true || value === 1 || value === '1'
const quoteLiteral = (value: string): string => "N'" + value.replaceAll("'", "''") + "'"

const columnSql = [
  'SELECT c.name,',
  "  CASE",
  "    WHEN ty.name IN ('varchar','char','varbinary','binary') THEN ty.name + '(' + CASE WHEN c.max_length=-1 THEN 'max' ELSE CONVERT(varchar(10),c.max_length) END + ')'",
  "    WHEN ty.name IN ('nvarchar','nchar') THEN ty.name + '(' + CASE WHEN c.max_length=-1 THEN 'max' ELSE CONVERT(varchar(10),c.max_length/2) END + ')'",
  "    WHEN ty.name IN ('decimal','numeric') THEN ty.name + '(' + CONVERT(varchar(10),c.precision) + ',' + CONVERT(varchar(10),c.scale) + ')'",
  "    WHEN ty.name IN ('datetime2','datetimeoffset','time') THEN ty.name + '(' + CONVERT(varchar(10),c.scale) + ')'",
  '    ELSE ty.name END,',
  '  c.column_id, c.is_nullable,',
  '  CASE WHEN pk.column_id IS NULL THEN 0 ELSE 1 END, dc.definition,',
  "  CONVERT(nvarchar(max),ep.value), c.is_identity, c.precision, c.scale",
  'FROM sys.columns c',
  'JOIN sys.objects o ON o.object_id=c.object_id',
  'JOIN sys.schemas s ON s.schema_id=o.schema_id',
  'JOIN sys.types ty ON ty.user_type_id=c.user_type_id',
  'LEFT JOIN sys.default_constraints dc ON dc.object_id=c.default_object_id',
  "LEFT JOIN sys.extended_properties ep ON ep.class=1 AND ep.major_id=o.object_id AND ep.minor_id=c.column_id AND ep.name='MS_Description'",
  'LEFT JOIN (SELECT ic.object_id,ic.column_id FROM sys.indexes i JOIN sys.index_columns ic ON ic.object_id=i.object_id AND ic.index_id=i.index_id WHERE i.is_primary_key=1) pk ON pk.object_id=c.object_id AND pk.column_id=c.column_id',
  'WHERE ' + pairWhere + ' AND o.type IN (\'U\',\'V\')',
  'ORDER BY c.column_id'
].join('\n')

async function columns(session: Session, ref: TableRef): Promise<ColumnInfo[]> {
  return (await catalog(session, columnSql, [ref.schema, ref.table])).map(row => ({
    name: String(row[0]),
    type: String(row[1]),
    ordinal: Number(row[2]),
    nullable: truthy(row[3]),
    isPrimaryKey: truthy(row[4]),
    default: textOrNull(row[5]),
    comment: textOrNull(row[6])
  }))
}

async function indexes(session: Session, ref: TableRef): Promise<IndexInfo[]> {
  const rows = await catalog(session, [
    'SELECT i.name,i.is_unique,i.is_primary_key,c.name,ic.key_ordinal',
    'FROM sys.indexes i',
    'JOIN sys.objects o ON o.object_id=i.object_id',
    'JOIN sys.schemas s ON s.schema_id=o.schema_id',
    'JOIN sys.index_columns ic ON ic.object_id=i.object_id AND ic.index_id=i.index_id AND ic.key_ordinal>0',
    'JOIN sys.columns c ON c.object_id=ic.object_id AND c.column_id=ic.column_id',
    'WHERE ' + pairWhere + ' AND i.name IS NOT NULL',
    'ORDER BY i.name,ic.key_ordinal'
  ].join('\n'), [ref.schema, ref.table])
  const result = new Map<string, IndexInfo>()
  for (const [name, unique, primary, column] of rows) {
    const key = String(name)
    let item = result.get(key)
    if (!item) {
      item = { name: key, unique: truthy(unique), primary: truthy(primary), columns: [] }
      result.set(key, item)
    }
    item.columns.push(String(column))
  }
  return [...result.values()]
}

async function foreignKeys(session: Session, ref: TableRef): Promise<ForeignKeyInfo[]> {
  const rows = await catalog(session, [
    'SELECT fk.name,lc.name,rs.name,rt.name,rc.name,fkc.constraint_column_id',
    'FROM sys.foreign_keys fk',
    'JOIN sys.objects o ON o.object_id=fk.parent_object_id',
    'JOIN sys.schemas s ON s.schema_id=o.schema_id',
    'JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id=fk.object_id',
    'JOIN sys.columns lc ON lc.object_id=fkc.parent_object_id AND lc.column_id=fkc.parent_column_id',
    'JOIN sys.objects rt ON rt.object_id=fkc.referenced_object_id',
    'JOIN sys.schemas rs ON rs.schema_id=rt.schema_id',
    'JOIN sys.columns rc ON rc.object_id=fkc.referenced_object_id AND rc.column_id=fkc.referenced_column_id',
    'WHERE ' + pairWhere,
    'ORDER BY fk.name,fkc.constraint_column_id'
  ].join('\n'), [ref.schema, ref.table])
  const result = new Map<string, ForeignKeyInfo>()
  for (const [name, column, refSchema, refTable, refColumn] of rows) {
    const key = String(name)
    let item = result.get(key)
    if (!item) {
      item = { name: key, columns: [], refSchema: String(refSchema), refTable: String(refTable), refColumns: [] }
      result.set(key, item)
    }
    item.columns.push(String(column))
    item.refColumns.push(String(refColumn))
  }
  return [...result.values()]
}

type KeyParts = { name: string; columns: string[]; unique: boolean; primary: boolean }

async function tableDdl(session: Session, ref: TableRef, tableComment: RawValue | undefined): Promise<string> {
  const qualified = quoteIdent(ref.schema) + '.' + quoteIdent(ref.table)
  const metadata = await catalog(session, columnSql, [ref.schema, ref.table])
  if (!metadata.length) throw new Error('SQL Server table not found: ' + qualified)
  const definitions = metadata.map(row => {
    let definition = quoteIdent(String(row[0])) + ' ' + String(row[1])
    if (truthy(row[8])) definition += ' IDENTITY(1,1)'
    if (row[5] != null) definition += ' DEFAULT ' + String(row[5])
    if (!truthy(row[3])) definition += ' NOT NULL'
    return definition
  })

  const keyRows = await catalog(session, [
    'SELECT i.name,i.is_unique,i.is_primary_key,c.name,ic.key_ordinal',
    'FROM sys.indexes i',
    'JOIN sys.objects o ON o.object_id=i.object_id',
    'JOIN sys.schemas s ON s.schema_id=o.schema_id',
    'JOIN sys.index_columns ic ON ic.object_id=i.object_id AND ic.index_id=i.index_id AND ic.key_ordinal>0',
    'JOIN sys.columns c ON c.object_id=ic.object_id AND c.column_id=ic.column_id',
    'WHERE ' + pairWhere + ' AND (i.is_primary_key=1 OR i.is_unique_constraint=1)',
    'ORDER BY i.name,ic.key_ordinal'
  ].join('\n'), [ref.schema, ref.table])
  const keys = new Map<string, KeyParts>()
  for (const [name, unique, primary, column] of keyRows) {
    const key = String(name)
    let item = keys.get(key)
    if (!item) {
      item = { name: key, columns: [], unique: truthy(unique), primary: truthy(primary) }
      keys.set(key, item)
    }
    item.columns.push(String(column))
  }
  for (const item of keys.values()) {
    definitions.push('CONSTRAINT ' + quoteIdent(item.name) + ' ' + (item.primary ? 'PRIMARY KEY' : 'UNIQUE')
      + ' (' + item.columns.map(quoteIdent).join(', ') + ')')
  }
  const checks = await catalog(session, [
    'SELECT cc.name,cc.definition FROM sys.check_constraints cc',
    'JOIN sys.objects o ON o.object_id=cc.parent_object_id',
    'JOIN sys.schemas s ON s.schema_id=o.schema_id WHERE ' + pairWhere
  ].join('\n'), [ref.schema, ref.table])
  for (const [name, definition] of checks) {
    definitions.push('CONSTRAINT ' + quoteIdent(String(name)) + ' CHECK ' + String(definition))
  }

  const statements = ['CREATE TABLE ' + qualified + ' (\n  ' + definitions.join(',\n  ') + '\n);']
  const fks = await foreignKeys(session, ref)
  for (const fk of fks) {
    statements.push('ALTER TABLE ' + qualified + ' ADD CONSTRAINT ' + quoteIdent(fk.name)
      + ' FOREIGN KEY (' + fk.columns.map(quoteIdent).join(', ') + ') REFERENCES '
      + quoteIdent(fk.refSchema) + '.' + quoteIdent(fk.refTable)
      + ' (' + fk.refColumns.map(quoteIdent).join(', ') + ');')
  }
  const indexes = await catalog(session, [
    'SELECT i.name,i.is_unique,c.name,ic.key_ordinal',
    'FROM sys.indexes i',
    'JOIN sys.objects o ON o.object_id=i.object_id',
    'JOIN sys.schemas s ON s.schema_id=o.schema_id',
    'JOIN sys.index_columns ic ON ic.object_id=i.object_id AND ic.index_id=i.index_id AND ic.key_ordinal>0',
    'JOIN sys.columns c ON c.object_id=ic.object_id AND c.column_id=ic.column_id',
    'WHERE ' + pairWhere + ' AND i.name IS NOT NULL AND i.is_primary_key=0 AND i.is_unique_constraint=0',
    'ORDER BY i.name,ic.key_ordinal'
  ].join('\n'), [ref.schema, ref.table])
  const indexMap = new Map<string, { name: string; unique: boolean; columns: string[] }>()
  for (const [name, unique, column] of indexes) {
    const key = String(name)
    let item = indexMap.get(key)
    if (!item) {
      item = { name: key, unique: truthy(unique), columns: [] }
      indexMap.set(key, item)
    }
    item.columns.push(String(column))
  }
  for (const item of indexMap.values()) {
    statements.push('CREATE ' + (item.unique ? 'UNIQUE ' : '') + 'INDEX ' + quoteIdent(item.name)
      + ' ON ' + qualified + ' (' + item.columns.map(quoteIdent).join(', ') + ');')
  }
  if (tableComment != null) {
    statements.push("EXEC sys.sp_addextendedproperty @name=N'MS_Description', @value="
      + quoteLiteral(String(tableComment)) + ', @level0type=N\'SCHEMA\', @level0name=' + quoteLiteral(ref.schema)
      + ', @level1type=N\'TABLE\', @level1name=' + quoteLiteral(ref.table) + ';')
  }
  for (const row of metadata) {
    if (row[6] != null) {
      statements.push("EXEC sys.sp_addextendedproperty @name=N'MS_Description', @value=" + quoteLiteral(String(row[6]))
        + ', @level0type=N\'SCHEMA\', @level0name=' + quoteLiteral(ref.schema)
        + ', @level1type=N\'TABLE\', @level1name=' + quoteLiteral(ref.table)
        + ', @level2type=N\'COLUMN\', @level2name=' + quoteLiteral(String(row[0])) + ';')
    }
  }
  return statements.join('\n')
}

export const introspect: Introspector = {
  async schemas(session) {
    const rows = await catalog(session, [
      "SELECT name,COALESCE(CONVERT(nvarchar(128),SESSION_CONTEXT(N'dbx_schema')),SCHEMA_NAME())",
      'FROM sys.schemas ORDER BY name'
    ].join('\n'))
    return {
      schemas: rows.map(([name]) => ({
        name: String(name),
        isSystem: name === 'sys' || name === 'INFORMATION_SCHEMA'
      })),
      current: textOrNull(rows[0]?.[1])
    }
  },

  async objects(session, schema) {
    const result: ObjectList = { tables: [], views: [], matviews: [] }
    const rows = await catalog(session, [
      'SELECT o.name,o.type,CONVERT(nvarchar(max),ep.value)',
      'FROM sys.objects o JOIN sys.schemas s ON s.schema_id=o.schema_id',
      "LEFT JOIN sys.extended_properties ep ON ep.class=1 AND ep.major_id=o.object_id AND ep.minor_id=0 AND ep.name='MS_Description'",
      "WHERE s.name=@p1 AND o.type IN ('U','V') ORDER BY o.name"
    ].join('\n'), [schema])
    for (const [name, kind, comment] of rows) {
      const group = String(kind).trim().toUpperCase() === 'V' ? result.views : result.tables
      group.push({ name: String(name), comment: textOrNull(comment) })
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
    const ref = { schema, table: name }
    const qualified = quoteIdent(schema) + '.' + quoteIdent(name)
    if (kind === 'table') {
      const comments = await catalog(session, [
        'SELECT CONVERT(nvarchar(max),ep.value) FROM sys.objects o',
        'JOIN sys.schemas s ON s.schema_id=o.schema_id',
        "LEFT JOIN sys.extended_properties ep ON ep.class=1 AND ep.major_id=o.object_id AND ep.minor_id=0 AND ep.name='MS_Description'",
        'WHERE ' + pairWhere + " AND o.type='U'"
      ].join('\n'), [schema, name])
      return tableDdl(session, ref, comments[0]?.[0])
    }
    if (kind === 'view') {
      const rows = await catalog(session, [
        'SELECT OBJECT_DEFINITION(OBJECT_ID(QUOTENAME(@p1)+N\'.\'+QUOTENAME(@p2)))',
        'FROM sys.objects o JOIN sys.schemas s ON s.schema_id=o.schema_id',
        'WHERE ' + pairWhere + " AND o.type='V'"
      ].join('\n'), [schema, name])
      if (rows[0]?.[0] != null) return String(rows[0][0])
    }
    throw new Error('SQL Server object not found: ' + qualified)
  },

  async completion(session, schemas, maxTables) {
    if (!schemas.length || maxTables <= 0) return {}
    const params: unknown[] = [...schemas, maxTables]
    const list = schemas.map((_schema, index) => '@p' + (index + 1)).join(',')
    const limit = '@p' + params.length
    const rows = await catalog(session, [
      'SELECT TOP (' + limit + ') s.name,o.name,c.name',
      'FROM sys.objects o JOIN sys.schemas s ON s.schema_id=o.schema_id',
      'LEFT JOIN sys.columns c ON c.object_id=o.object_id',
      'WHERE s.name IN (' + list + ") AND o.type IN ('U','V')",
      'ORDER BY s.name,o.name,c.column_id'
    ].join('\n'), params)
    const result: CompletionSchema = {}
    for (const [schema, table, column] of rows) {
      const schemaName = String(schema)
      const tableName = String(table)
      const tables = result[schemaName] ??= {}
      const names = tables[tableName] ??= []
      if (column != null) names.push(String(column))
    }
    return result
  },

  async estimatedCount(session, ref) {
    const rows = await catalog(session, [
      'SELECT CONVERT(varchar(30),SUM(ps.row_count))',
      'FROM sys.dm_db_partition_stats ps',
      'JOIN sys.objects o ON o.object_id=ps.object_id',
      'JOIN sys.schemas s ON s.schema_id=o.schema_id',
      'WHERE ' + pairWhere + ' AND ps.index_id IN (0,1)'
    ].join('\n'), [ref.schema, ref.table])
    const estimate = Number(rows[0]?.[0])
    return Number.isFinite(estimate) && estimate >= 0 ? estimate : null
  }
}
