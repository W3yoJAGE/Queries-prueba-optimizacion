// Stub: queries.ts solo importa estos 3 tipos (import type, se borra en build).
// El archivo real vive en lib/google/contracts.ts del repo principal y trae
// googleapis (server-only) — no lo necesitamos para probar las queries.
export type EmploymentContractTokens = {
  nombre_colaborador: string
  sexo: string
  edad: string
  estado_familiar: string
  profesion: string
  domicilio: string
  residencia: string
  nacionalidad: string
  dui: string
  dui_expedido_en: string
  nit: string
  representante_legal_nombre: string
  representante_legal_edad: string
  cargo_nombre: string
  plazo_contrato: string
  fecha_ingreso: string
  cargo_anterior: string
  salario_mensual: string
  fecha_firma: string
}

export type RichTextSegment = { text: string; bold: boolean; italic: boolean }

export type EmploymentContractRichBlocks = {
  cargo_funciones: RichTextSegment[]
  equipo_detalle: RichTextSegment[]
  accesorios_detalle: RichTextSegment[]
}
