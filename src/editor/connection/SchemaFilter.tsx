import type { SchemaInfo } from '../../shared/model.ts'

export function SchemaFilter(props: {
  schemas: SchemaInfo[]
  selected: string[] | undefined
  disabled?: boolean
  onChange(schemas: string[]): void
}) {
  const included = new Set(props.selected ?? props.schemas.filter(schema => !schema.isSystem).map(schema => schema.name))
  const selectable = props.schemas.filter(schema => !schema.isSystem)
  return <fieldset class="schema-filter" disabled={props.disabled}>
    <legend>Visible schemas</legend>
    {selectable.length === 0 && <p class="muted">No user schemas found. Test the connection to load them.</p>}
    {selectable.map(schema => <label class="check-label" key={schema.name}>
      <input type="checkbox" checked={included.has(schema.name)} onChange={event => {
        const next = new Set(included)
        if ((event.currentTarget as HTMLInputElement).checked) next.add(schema.name)
        else next.delete(schema.name)
        props.onChange([...next])
      }} />
      {schema.name}
    </label>)}
  </fieldset>
}
