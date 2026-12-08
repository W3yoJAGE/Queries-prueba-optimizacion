// Quita tildes/diacriticos y pasa a minusculas, para que buscar "jose" encuentre
// "Jose" (con tilde) sin que el usuario tenga que escribir el acento.
export function normalizeForSearch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
}

// Exige al menos 4 palabras (Nombre Nombre Apellido Apellido) — evita que se
// registre a alguien con un solo nombre y un solo apellido por error.
export function isFullNameComplete(name: string): boolean {
  return name.trim().split(/\s+/).filter(Boolean).length >= 4
}

export type DeviceSpecFields = {
  brand?: string | null
  color?: string | null
  processor?: string | null
  ram?: string | null
  storage?: string | null
}

// Reemplaza al viejo device_type de texto libre: arma un resumen legible a
// partir de las columnas estructuradas (brand/color/processor/ram/storage),
// omitiendo las que falten en vez de mostrar huecos o "null".
export function formatDeviceSummary(eq: DeviceSpecFields): string {
  return [eq.brand, eq.color, eq.processor, eq.ram, eq.storage].filter(Boolean).join(' · ')
}
