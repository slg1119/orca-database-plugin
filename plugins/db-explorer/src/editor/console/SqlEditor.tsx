import type * as preact from 'preact'
import { useEffect, useRef } from 'preact/hooks'
import { sql, MSSQL, MySQL, PLSQL, PostgreSQL, SQLDialect, SQLite, type SQLNamespace } from '@codemirror/lang-sql'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { HighlightStyle, bracketMatching, syntaxHighlighting } from '@codemirror/language'
import { search, searchKeymap } from '@codemirror/search'
import { Compartment, EditorState } from '@codemirror/state'
import { Decoration, drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import type { CompletionSchema } from '../../shared/model.ts'
import { type Dialect } from '../../shared/sql/index.ts'

export type SqlEditorProps = {
  host: preact.RefObject<HTMLDivElement | null>
  controller: preact.RefObject<EditorView | null>
  value: string
  dialect: Dialect
  schema: string | null
  completion: CompletionSchema
  colorScheme: 'light' | 'dark'
  errorPosition: number | null
  onChange(value: string): void
  onRunStatement(): void
  onRunScript(): void
  onCancel(): boolean
  onCursorChange?(line: number, column: number): void
}

export function SqlEditor(props: SqlEditorProps): null {
  const language = useRef(new Compartment())
  const theme = useRef(new Compartment())
  const errorMark = useRef(new Compartment())
  const handlers = useRef(props)
  handlers.current = props

  useEffect(() => {
    const host = props.host.current
    if (!host) return
    const view = new EditorView({
      state: EditorState.create({
        doc: props.value,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          bracketMatching(),
          history(),
          search(),
          drawSelection(),
          syntaxHighlighting(sqlHighlightStyle),
          language.current.of(languageExtension(props.dialect, props.schema, props.completion)),
          theme.current.of(editorTheme(props.colorScheme)),
          errorMark.current.of(errorDecoration(null, 0)),
          keymap.of([
            // Return false so CodeMirror leaves Orca's frame-level save shortcut unhandled.
            { key: 'Mod-s', run: () => false },
            { key: 'Shift-Mod-Enter', run: () => { handlers.current.onRunScript(); return true } },
            { key: 'Mod-Enter', run: () => { handlers.current.onRunStatement(); return true } },
            { key: 'Escape', run: () => handlers.current.onCancel() },
            indentWithTab,
            ...defaultKeymap,
            ...historyKeymap,
            ...searchKeymap,
          ]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) handlers.current.onChange(update.state.doc.toString())
            if (update.selectionSet || update.docChanged) {
              const head = update.state.selection.main.head
              const line = update.state.doc.lineAt(head)
              handlers.current.onCursorChange?.(line.number, head - line.from + 1)
            }
          }),
        ],
      }),
      parent: host,
    })
    props.controller.current = view
    const initialLine = view.state.doc.lineAt(view.state.selection.main.head)
    handlers.current.onCursorChange?.(initialLine.number, view.state.selection.main.head - initialLine.from + 1)
    return () => {
      props.controller.current = null
      view.destroy()
    }
  }, [])

  useEffect(() => {
    const view = props.controller.current
    if (!view) return
    view.dispatch({ effects: language.current.reconfigure(languageExtension(props.dialect, props.schema, props.completion)) })
  }, [props.dialect, props.schema, props.completion])

  useEffect(() => {
    const view = props.controller.current
    if (!view) return
    view.dispatch({ effects: theme.current.reconfigure(editorTheme(props.colorScheme)) })
  }, [props.colorScheme])

  useEffect(() => {
    const view = props.controller.current
    if (!view) return
    const current = view.state.doc.toString()
    if (current !== props.value) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: props.value } })
    }
  }, [props.value])

  useEffect(() => {
    const view = props.controller.current
    if (!view) return
    if (props.errorPosition === null) {
      view.dispatch({ effects: errorMark.current.reconfigure([]) })
      return
    }
    const position = Math.max(0, Math.min(props.errorPosition, view.state.doc.length))
    view.dispatch({
      effects: [
        errorMark.current.reconfigure(errorDecoration(position, view.state.doc.length)),
        EditorView.scrollIntoView(position, { y: 'center' }),
      ],
    })
  }, [props.errorPosition])

  return null
}

function languageExtension(dialect: Dialect, schema: string | null, completion: CompletionSchema) {
  const cmDialect = dialect === 'mysql' ? MySQL
    : dialect === 'oracle' ? PLSQL
      : dialect === 'sqlite' ? SQLite
        : dialect === 'sqlserver' ? MSSQL
          : dialect === 'clickhouse' ? clickHouseDialect
            : PostgreSQL
  return sql({
    dialect: cmDialect,
    schema: completion as SQLNamespace,
    defaultSchema: schema ?? undefined,
    upperCaseKeywords: true,
  })
}

const clickHouseDialect = SQLDialect.define({
  keywords: 'SELECT FROM WHERE GROUP BY HAVING ORDER LIMIT OFFSET WITH AS DISTINCT ALL ANY AND OR NOT IN IS NULL TRUE FALSE JOIN INNER LEFT RIGHT FULL OUTER CROSS ON USING UNION EXCEPT INTERSECT INSERT INTO VALUES UPDATE DELETE CREATE ALTER DROP TABLE VIEW DATABASE SCHEMA MATERIALIZED ENGINE SETTINGS FORMAT ARRAY JOIN ASOF FINAL PREWHERE SAMPLE TTL CODEC ALIAS EPHEMERAL PROJECTION PARTITION PRIMARY KEY POPULATE DICTIONARY LIVE WINDOW REPLACE REFRESH FUNCTION LIFETIME SOURCE LAYOUT RANGE MIN MAX CASE WHEN THEN ELSE END CAST EXISTS BETWEEN LIKE ILIKE GLOBAL LOCAL ANY EVERY TOP SETTINGS UNION ALL',
  types: 'Int8 Int16 Int32 Int64 Int128 Int256 UInt8 UInt16 UInt32 UInt64 UInt128 UInt256 Float32 Float64 Decimal Date Date32 DateTime DateTime64 String FixedString UUID IPv4 IPv6 Enum8 Enum16 Array Map Tuple Nullable LowCardinality JSON Variant Dynamic Object',
  identifierQuotes: '`"',
})

const sqlHighlightStyle = HighlightStyle.define([
  { tag: tags.keyword, color: 'var(--dbx-syntax-keyword)' },
  { tag: [tags.number, tags.bool, tags.null], color: 'var(--dbx-syntax-number)' },
  { tag: tags.string, color: 'var(--dbx-syntax-string)' },
  { tag: tags.comment, color: 'var(--dbx-syntax-comment)' },
  { tag: tags.typeName, color: 'var(--dbx-syntax-keyword)' },
])

function editorTheme(colorScheme: 'light' | 'dark') {
  return EditorView.theme({
    '&': {
      height: '100%',
      color: 'var(--dbx-fg)',
      backgroundColor: 'var(--dbx-bg)',
      fontSize: '13px',
    },
    '.cm-content': { caretColor: 'var(--dbx-accent)', padding: '12px 0' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--dbx-accent)' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: 'var(--dbx-selection)' },
    '.cm-gutters': {
      color: 'var(--dbx-muted)',
      backgroundColor: 'var(--dbx-surface)',
      borderRight: '1px solid var(--dbx-line)',
    },
    '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--dbx-surface-soft)' },
    '.cm-tooltip': {
      color: 'var(--dbx-popover-fg)',
      backgroundColor: 'var(--dbx-popover)',
      border: '1px solid var(--dbx-line)',
    },
    '.cm-dbx-error': { textDecoration: 'underline wavy var(--dbx-danger)', textUnderlineOffset: '3px' },
  }, { dark: colorScheme === 'dark' })
}

function errorDecoration(position: number | null, docLength: number) {
  if (position === null || docLength === 0) return []
  const from = Math.max(0, Math.min(position, docLength - 1))
  return EditorView.decorations.of(Decoration.set([
    Decoration.mark({ class: 'cm-dbx-error' }).range(from, from + 1),
  ]))
}
