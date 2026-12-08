export const MESES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
]

// Formato legal textual usado en contratos/finiquitos: "25 de noviembre del año 2026".
export function formatFechaLegal(d: Date): string {
  return `${d.getDate()} de ${MESES[d.getMonth()]} del año ${d.getFullYear()}`
}

// Parsea 'YYYY-MM-DD' como fecha local (no UTC) — new Date('YYYY-MM-DD') la
// interpreta en UTC medianoche, lo que la corre un día atrás en zonas horarias
// negativas (ver app/requerimientos/_utils.ts, mismo fix aplicado ahí).
export function parseLocalDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d)
}

// 'YYYY-MM-DD' (lo que entrega <input type="date">) -> "25 de noviembre del año 2026".
export function formatFechaLegalFromIso(iso: string): string {
  if (!iso) return ''
  return formatFechaLegal(parseLocalDate(iso))
}
