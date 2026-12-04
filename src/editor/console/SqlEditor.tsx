import type * as preact from 'preact'
import { useEffect, useRef } from 'preact/hooks'
import { sql, MySQL, PLSQL, PostgreSQL, type SQLNamespace } from '@codemirror/lang-sql'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { search, searchKeymap } from '@codemirror/search'
import { Compartment, EditorState } from '@codemirror/state'
import { Decoration, drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view'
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
          syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
          language.current.of(languageExtension(props.dialect, props.schema, props.completion)),
          theme.current.of(editorTheme(props.colorScheme)),
          errorMark.current.of(errorDecoration(null, 0)),
          keymap.of([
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
          }),
        ],
      }),
      parent: host,
    })
    props.controller.current = view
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
  const cmDialect = dialect === 'mysql' ? MySQL : dialect === 'oracle' ? PLSQL : PostgreSQL
  return sql({
    dialect: cmDialect,
    schema: completion as SQLNamespace,
    defaultSchema: schema ?? undefined,
    upperCaseKeywords: true,
  })
}

function editorTheme(colorScheme: 'light' | 'dark') {
  return EditorView.theme({
    '&': {
      height: '100%',
      color: 'var(--orca-editor-foreground, var(--orca-text, #252a31))',
      backgroundColor: 'var(--orca-editor-background, var(--orca-background, #ffffff))',
      fontSize: '13px',
    },
    '.cm-content': { caretColor: 'var(--orca-accent, #2563eb)', padding: '12px 0' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--orca-accent, #2563eb)' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: 'var(--orca-selection, #dbeafe)' },
    '.cm-gutters': {
      color: 'var(--orca-muted, #77808c)',
      backgroundColor: 'var(--orca-panel, #f6f7f9)',
      borderRight: '1px solid var(--orca-border, #e2e5e9)',
    },
    '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--orca-hover, #f1f3f5)' },
    '.cm-tooltip': {
      color: 'var(--orca-text, #252a31)',
      backgroundColor: 'var(--orca-panel, #ffffff)',
      border: '1px solid var(--orca-border, #d6dbe1)',
    },
    '.cm-dbx-error': { textDecoration: 'underline wavy var(--orca-danger, #dc2626)', textUnderlineOffset: '3px' },
  }, { dark: colorScheme === 'dark' })
}

function errorDecoration(position: number | null, docLength: number) {
  if (position === null || docLength === 0) return []
  const from = Math.max(0, Math.min(position, docLength - 1))
  return EditorView.decorations.of(Decoration.set([
    Decoration.mark({ class: 'cm-dbx-error' }).range(from, from + 1),
  ]))
}
