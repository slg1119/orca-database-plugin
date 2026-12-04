export function formatRowCount(count: number, descriptor?: string): string {
  const label = `${count.toLocaleString()} ${count === 1 ? 'row' : 'rows'}`
  return descriptor ? `${label} ${descriptor}` : label
}
