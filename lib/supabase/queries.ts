import { supabase } from './client'
import { formatFechaLegalFromIso } from '@/lib/dates'
import { isFullNameComplete } from '@/lib/text'
// Import solo de tipos (se borra en compilación) — lib/google/contracts.ts
// importa googleapis/JWT y es server-only; queries.ts sí se importa desde
// componentes 'use client', así que nunca puede traer un import de VALOR de ahí.
import type { EmploymentContractTokens, EmploymentContractRichBlocks, RichTextSegment } from '@/lib/google/contracts'

export type CurrentEmployee = { // type usado para el manejo de data flexible a nivel de codigo (almacenar datos extraidos desde la BD), al igual que todos los export type que vienen en adelante
  id: string
  full_name: string
  email: string
  role: string | null
  status: string | null
  isSuperAdmin: boolean
}

type CurrentEmployeeRaw = {  // Este type es la información que se muestra en las tarjetas de pre-visualizacion dentro del modulo de colaboradores
  id: string
  full_name: string
  email: string
  roles: { code: string } | null
  employee_statuses: { code: string } | null
}

export async function getCurrentEmployee(): Promise<CurrentEmployee | null> { //Funcion que extrae la info para llenar currentEmployeeRaw 
  const { data: userData } = await supabase.auth.getUser()
  if (!userData.user) return null

  const { data, error } = await supabase
    .from('employees')
    .select(`
      id, full_name, email,
      roles ( code ),
      employee_statuses ( code )
    `)
    .eq('auth_user_id', userData.user.id)
    .single<CurrentEmployeeRaw>()

  if (error || !data) return null

  const { data: isSuperAdminData } = await supabase.rpc('auth_is_super_admin') // rpc es un metodo de supabase para mandar a 
  // llamar una funcion almacenada en este caso invoca la autenticación mediante RLS para la solicitud antes de devolver una respuesta 

  return {
    id: data.id,
    full_name: data.full_name,
    email: data.email,
    role: data.roles?.code ?? null,
    status: data.employee_statuses?.code ?? null,
    isSuperAdmin: !!isSuperAdminData,
  }
}

// --- Apps / Home Menu / Gestión de Usuarios ---

export type AppRow = { // Type (almacenamiento de data flexible) de la información de las Apps que residen en el home menu 
  id: number
  code: string
  label: string
  description: string | null
  icon: string | null
  href: string
}

export async function listApps(): Promise<AppRow[]> { // Extraccion de info desde BD para rellenar AppRow, esto es meramente visual 
  const { data, error } = await supabase
    .from('apps')
    .select('id, code, label, description, icon, href')
    .eq('is_active', true)
    .order('label')

  if (error) throw error
  return data ?? []
}

export type EmployeeAccess = { isSuperAdmin: boolean; appCodes: string[]; subroles: Record<string, string | null> } 
// Type que almacena los permisos de acceso, la identificacion de la App y los subroles asociados al permiso de acceso maestro (por eso puede ser null)

export async function getEmployeeAccess(employeeId: string): Promise<EmployeeAccess> { 
  // Extracción de la información del actual usuario para detectar todos sus parametros de inicio de sesión y determinar su acceso 
  const { data: isSuperAdminData } = await supabase.rpc('auth_is_super_admin')
  if (isSuperAdminData) {
    const apps = await listApps()
    return { isSuperAdmin: true, appCodes: apps.map((a) => a.code), subroles: {} }
  }

  type AccessRow = { apps: { code: string } | null; subrole_code: string | null } 
  //Type que almacena POR USUARIO, la visibilidad de las Apps exsistentes

  const { data, error } = await supabase
    .from('employee_app_access')
    .select('apps ( code ), subrole_code') 
    .eq('employee_id', employeeId)
    .returns<AccessRow[]>()

  if (error || !data) return { isSuperAdmin: false, appCodes: [], subroles: {} }

  const appCodes = data.map((row) => row.apps?.code).filter((code): code is string => !!code)
  const subroles: Record<string, string | null> = {}
  for (const row of data) {
    if (row.apps?.code) subroles[row.apps.code] = row.subrole_code
  }

  return { isSuperAdmin: false, appCodes, subroles }

  // appCodes: Extrae cada row.apps?.code y con .filter((code): code is string => !!code) 
  // elimina undefined/null y le dice a TypeScript que el arreglo resultante es estrictamente 
  // string[] (type predicate).
}

// Best-effort: un fallo al registrar auditoría nunca debe romper la acción real del usuario.
export async function logEvent(
  employeeId: string,
  eventCode: string,
  payload: Record<string, unknown> = {}
): Promise<void> {
  const { error } = await supabase.from('audit_log').insert({ employee_id: employeeId, event_code: eventCode, payload })
  if (error) console.error('Error al registrar evento de auditoría:', error)
}

export type EmployeeRow = {
  id: string
  full_name: string
  email: string
  position: string | null
  department: string
  manager: string
  status: string
  status_label: string
}

type EmployeeListRaw = {
  id: string
  full_name: string
  email: string
  position: string | null
  manager_id: string | null
  departments: { name: string } | { name: string }[] | null
  employee_statuses: { code: string; label: string } | { code: string; label: string }[] | null
}
export async function listEmployees(): Promise<EmployeeRow[]> { // LISTA EMPLEADOS QUE QUEREMOS MEJORAR 
  // 1. Consulta principal pidiendo manager_id en lugar de intentar el self-join
  const { data, error } = await supabase
    .from('employees')
    .select(`
      id, full_name, email, position, manager_id,
      departments ( name ),
      employee_statuses ( code, label )
    `)
    .order('full_name')
    .returns<EmployeeListRaw[]>()

  if (error) throw error

  const employees = data ?? []

  // 2. Extraer los IDs únicos de los jefes para no repetir consultas
  const managerIds = [...new Set(employees.map(e => e.manager_id).filter(Boolean))] as string[]

  // 3. Buscar los nombres de los jefes en una sola consulta secundaria
  let managersMap = new Map<string, string>()
  if (managerIds.length > 0) {
    const { data: managersData, error: managersError } = await supabase
      .from('employees')
      .select('id, full_name')
      .in('id', managerIds)
      .returns<{ id: string, full_name: string }[]>()

    if (!managersError && managersData) {
      managersMap = new Map(managersData.map(m => [m.id, m.full_name]))
    }
  }

  // 4. Mapear y construir la tabla final
  return employees.map((row) => {
    let deptName = '—'
    if (Array.isArray(row.departments)) {
      deptName = row.departments[0]?.name ?? '—'
    } else if (row.departments) {
      deptName = row.departments.name
    }

    let statusCode = 'pendiente'
    let statusLabel = 'Pendiente'
    if (Array.isArray(row.employee_statuses)) {
      statusCode = row.employee_statuses[0]?.code ?? 'pendiente'
      statusLabel = row.employee_statuses[0]?.label ?? 'Pendiente'
    } else if (row.employee_statuses) {
      statusCode = row.employee_statuses.code
      statusLabel = row.employee_statuses.label
    }

    // Buscamos el nombre correcto del jefe usando el mapa que construimos
    const managerName = row.manager_id ? (managersMap.get(row.manager_id) ?? '—') : '—'

    return {
      id: row.id,
      full_name: row.full_name,
      email: row.email,
      position: row.position,
      department: deptName,
      manager: managerName,
      status: statusCode,
      status_label: statusLabel,
    }
  })
}

export type EmployeeExportRow = EmployeeRow & { equipment_name: string }

export async function listEmployeesForExport(): Promise<EmployeeExportRow[]> {
  const employees = await listEmployees()

  const { data: equipmentRows, error } = await supabase
    .from('equipment')
    .select('employee_id, device_name')
    .not('employee_id', 'is', null)
    .returns<{ employee_id: string; device_name: string }[]>()
  if (error) throw error

  const equipmentMap = new Map<string, string[]>()
  for (const eq of equipmentRows ?? []) {
    const names = equipmentMap.get(eq.employee_id) ?? []
    names.push(eq.device_name)
    equipmentMap.set(eq.employee_id, names)
  }

  return employees.map((emp) => ({
    ...emp,
    equipment_name: (equipmentMap.get(emp.id) ?? []).join(', '),
  }))
}

export type EmployeeDetail = {
  id: string
  full_name: string
  email: string
  position: string | null
  department: string
  manager: string
  drive_folder_url: string | null
}

type EmployeeDetailRaw = {
  id: string
  full_name: string
  email: string
  position: string | null
  manager_id: string | null
  drive_folder_url: string | null
  departments: { name: string } | null
}

export async function getEmployeeDetail(id: string): Promise<EmployeeDetail | null> {
  const { data, error } = await supabase
    .from('employees')
    .select(`
      id, full_name, email, position, manager_id, drive_folder_url,
      departments ( name )
    `)
    .eq('id', id)
    .single<EmployeeDetailRaw>()

  if (error || !data) return null

  let managerName = '—'
  if (data.manager_id) {
    const { data: manager } = await supabase
      .from('employees')
      .select('full_name')
      .eq('id', data.manager_id)
      .maybeSingle<{ full_name: string }>()
    if (manager) managerName = manager.full_name
  }

  return {
    id: data.id,
    full_name: data.full_name,
    email: data.email,
    position: data.position,
    department: data.departments?.name ?? '—',
    manager: managerName,
    drive_folder_url: data.drive_folder_url,
  }
}

export async function updateEmployeeDriveFolder(id: string, driveFolderUrl: string | null): Promise<void> {
  const { error } = await supabase.from('employees').update({ drive_folder_url: driveFolderUrl }).eq('id', id)
  if (error) throw error
}

export type EquipmentAccessory = {
  id: string
  name: string
  asset_code: string | null
  quantity: number
  status_label: string
  status_color: string
}

export type EquipmentDetail = {
  id: string
  device_name: string
  brand: string | null
  color: string | null
  processor: string | null
  ram: string | null
  storage: string | null
  serial_number: string | null
  asset_code: string | null
  quantity: number
  purchase_date: string | null
  invoice_number: string | null
  original_value: number | null
  current_value: number | null
  warranty_expiry_date: string | null
  password: string | null
  status_code: string
  status_label: string
  status_color: string
  accessories: EquipmentAccessory[]
}

type EquipmentWithValueRaw = {
  id: string
  device_name: string
  brand: string | null
  color: string | null
  processor: string | null
  ram: string | null
  storage: string | null
  serial_number: string | null
  asset_code: string | null
  quantity: number
  purchase_date: string | null
  invoice_number: string | null
  original_value: number | null
  current_value: number | null
  warranty_expiry_date: string | null
  assignment_status_id: number
  password: string | null
}

type EquipmentStatusRaw = { id: number; code: string; label: string; color: string }
type AccessoryRaw = { id: string; equipment_id: string; name: string; asset_code: string | null; quantity: number; status_id: number | null }

export async function getEmployeeEquipment(employeeId: string): Promise<EquipmentDetail[]> {
  const { data: equipmentRows, error } = await supabase
    .from('equipment_with_value')
    .select('*')
    .eq('employee_id', employeeId)
    .returns<EquipmentWithValueRaw[]>()

  if (error) throw error
  if (!equipmentRows || equipmentRows.length === 0) return []

  const equipmentIds = equipmentRows.map((e) => e.id)

  const [{ data: statuses }, { data: accessories }, { data: accessoryStatuses }] = await Promise.all([
    supabase.from('equipment_statuses').select('*').returns<EquipmentStatusRaw[]>(),
    supabase.from('equipment_accessories').select('*').in('equipment_id', equipmentIds).returns<AccessoryRaw[]>(),
    supabase.from('accessory_statuses').select('id, code, label, color').returns<AccessoryStatusRaw[]>(),
  ])

  const statusMap = new Map((statuses ?? []).map((s) => [s.id, s]))
  const accessoryStatusMap = new Map((accessoryStatuses ?? []).map((s) => [s.id, s]))

  return equipmentRows.map((eq) => {
    const status = statusMap.get(eq.assignment_status_id)
    return {
      id: eq.id,
      device_name: eq.device_name,
      brand: eq.brand,
      color: eq.color,
      processor: eq.processor,
      ram: eq.ram,
      storage: eq.storage,
      serial_number: eq.serial_number,
      asset_code: eq.asset_code,
      quantity: eq.quantity,
      purchase_date: eq.purchase_date,
      invoice_number: eq.invoice_number,
      original_value: eq.original_value,
      current_value: eq.current_value,
      warranty_expiry_date: eq.warranty_expiry_date,
      password: eq.password, // equipment_with_value se recreó para exponer e.* completo, ya incluye password
      status_code: status?.code ?? 'funcional',
      status_label: status?.label ?? 'Funcional',
      status_color: status?.color ?? 'green',
      accessories: (accessories ?? [])
        .filter((a) => a.equipment_id === eq.id)
        .map((a) => {
          const accStatus = a.status_id ? accessoryStatusMap.get(a.status_id) : undefined
          return {
            id: a.id,
            name: a.name,
            asset_code: a.asset_code,
            quantity: a.quantity,
            status_label: accStatus?.label ?? 'Funcional',
            status_color: accStatus?.color ?? 'green',
          }
        }),
    }
  })
}

// --- Mantenimiento ---
export type MaintenanceLog = {
  id: string
  equipment_id: string
  event_date: string
  maintenance_type: string | null
  notes: string | null
  next_scheduled_date: string | null
  employee_id_at_time: string | null
}

export async function listMaintenanceLogs(equipmentIds: string[]): Promise<MaintenanceLog[]> {
  if (equipmentIds.length === 0) return []
  const { data, error } = await supabase
    .from('maintenance_logs')
    .select('id, equipment_id, event_date, maintenance_type, notes, next_scheduled_date, employee_id_at_time')
    .in('equipment_id', equipmentIds)
    .order('event_date', { ascending: true })
    .returns<MaintenanceLog[]>()
  if (error) throw error
  return data ?? []
}

export type MaintenanceLogInput = {
  equipment_id: string
  event_date: string
  maintenance_type: string | null
  notes: string | null
  next_scheduled_date: string | null
  employee_id_at_time: string | null
}

export async function createMaintenanceLog(input: MaintenanceLogInput): Promise<MaintenanceLog> {
  const { data, error } = await supabase
    .from('maintenance_logs')
    .insert(input)
    .select('id, equipment_id, event_date, maintenance_type, notes, next_scheduled_date, employee_id_at_time')
    .single<MaintenanceLog>()
  if (error) throw error
  return data
}

// employee_id_at_time es un snapshot fijado al crear el registro — nunca se
// incluye aquí a propósito, para que no exista forma de editarlo después.
export async function updateMaintenanceLog(
  id: string,
  input: Partial<Omit<MaintenanceLogInput, 'equipment_id' | 'employee_id_at_time'>>
): Promise<MaintenanceLog> {
  const { data, error } = await supabase
    .from('maintenance_logs')
    .update(input)
    .eq('id', id)
    .select('id, equipment_id, event_date, maintenance_type, notes, next_scheduled_date, employee_id_at_time')
    .single<MaintenanceLog>()
  if (error) throw error
  return data
}

// --- Departamentos ---
export type DepartmentOption = { id: string; name: string }

export async function listDepartments(): Promise<DepartmentOption[]> {
  const { data, error } = await supabase.from('departments').select('id, name').order('name')
  if (error) throw error
  return data ?? []
}

export async function createDepartment(name: string): Promise<DepartmentOption> {
  const { data, error } = await supabase
    .from('departments')
    .insert({ name })
    .select('id, name')
    .single<DepartmentOption>()
  if (error) throw error
  return data
}

// --- Opciones de jefe (dropdown) ---
export type ManagerOption = { id: string; full_name: string }

export async function listManagerOptions(): Promise<ManagerOption[]> {
  const { data, error } = await supabase.from('employees').select('id, full_name').order('full_name')
  if (error) throw error
  return data ?? []
}

// --- Crear / editar empleado ---
export type EmployeeInput = {
  full_name: string
  email: string
  position: string | null
  department_id: string | null
  manager_id: string | null
}

export async function createEmployee(input: EmployeeInput): Promise<{ id: string }> {
  const { data, error } = await supabase
    .from('employees')
    .insert(input)
    .select('id')
    .single<{ id: string }>()
  if (error) throw error
  return data
}

export type EmployeeEditInput = EmployeeInput & { status_id: number }
export type EmployeeEditData = EmployeeEditInput & { id: string }

export async function getEmployeeForEdit(id: string): Promise<EmployeeEditData | null> {
  const { data, error } = await supabase
    .from('employees')
    .select('id, full_name, email, position, department_id, manager_id, status_id')
    .eq('id', id)
    .single<EmployeeEditData>()
  if (error || !data) return null
  return data
}

export async function updateEmployee(id: string, input: EmployeeEditInput): Promise<void> {
  const { error } = await supabase.from('employees').update(input).eq('id', id)
  if (error) throw error
}

export type EmployeeStatusOption = { id: number; code: string; label: string }

export async function listEmployeeStatuses(): Promise<EmployeeStatusOption[]> {
  const { data, error } = await supabase.from('employee_statuses').select('id, code, label').order('id')
  if (error) throw error
  return data ?? []
}

// Eliminación permanente. Antes de borrar el colaborador hay que soltar las
// referencias que no tienen cascada en la DB: el equipo que tuviera asignado
// queda sin dueño, y quien lo tenía como jefe directo queda sin jefe.
export async function deleteEmployee(id: string): Promise<void> {
  const { error: equipmentError } = await supabase.from('equipment').update({ employee_id: null }).eq('employee_id', id)
  if (equipmentError) throw equipmentError

  const { error: reportsError } = await supabase.from('employees').update({ manager_id: null }).eq('manager_id', id)
  if (reportsError) throw reportsError

  const { error } = await supabase.from('employees').delete().eq('id', id)
  if (error) throw error
}

// --- Códigos internos autogenerados (QDXEQ.../QDXAC...) ---
// Próximo código = máximo número existente en BD + 1, sin importar huecos
// intermedios (nunca se "rellenan" huecos internos, solo el tope — si el
// máximo actual se borra, el siguiente cálculo lo vuelve a generar solo).
async function nextSequentialCode(table: 'equipment' | 'equipment_accessories', prefix: string): Promise<string> {
  const { data, error } = await supabase.from(table).select('asset_code').not('asset_code', 'is', null)
  if (error) throw error

  const pattern = new RegExp(`^${prefix}(\\d+)$`, 'i')
  const max = (data ?? []).reduce((acc, row) => {
    const code = (row as { asset_code: string | null }).asset_code
    const match = code ? code.match(pattern) : null
    if (!match) return acc
    const n = parseInt(match[1], 10)
    return n > acc ? n : acc
  }, 0)

  return `${prefix}${String(max + 1).padStart(5, '0')}`
}

export async function getNextEquipmentCode(): Promise<string> {
  return nextSequentialCode('equipment', 'QDXEQ')
}

export async function getNextAccessoryCode(): Promise<string> {
  return nextSequentialCode('equipment_accessories', 'QDXAC')
}

export async function getNextAccessoryCodes(count: number): Promise<string[]> {
  if (count <= 0) return []
  const base = await nextSequentialCode('equipment_accessories', 'QDXAC')
  const baseNumber = parseInt(base.slice('QDXAC'.length), 10)
  return Array.from({ length: count }, (_, i) => `QDXAC${String(baseNumber + i).padStart(5, '0')}`)
}

// --- Crear equipo + accesorios ---
export type NewEquipmentInput = {
  employee_id: string | null
  device_name: string
  brand: string | null
  color: string | null
  processor: string | null
  ram: string | null
  storage: string | null
  asset_code: string | null
  serial_number: string | null
  quantity: number
  purchase_date: string | null
  invoice_number: string | null
  original_value: number | null
  warranty_expiry_date: string | null
  password: string | null
}

export async function createEquipment(input: NewEquipmentInput, accessoryNames: string[]): Promise<{ id: string }> {
  const { data, error } = await supabase
    .from('equipment')
    .insert(input)
    .select('id')
    .single<{ id: string }>()
  if (error) throw error

  // Con colaborador, los accesorios se vinculan directo a él (pieza
  // independiente del equipo); sin colaborador quedan junto al equipo en
  // inventario, como kit.
  const names = accessoryNames.map((n) => n.trim()).filter(Boolean)
  if (names.length > 0) {
    const codes = await getNextAccessoryCodes(names.length)
    const owner = input.employee_id ? { employee_id: input.employee_id, equipment_id: null } : { equipment_id: data.id }
    const rows = names.map((name, i) => ({ ...owner, name, asset_code: codes[i] }))
    const { error: accError } = await supabase.from('equipment_accessories').insert(rows)
    if (accError) throw accError
  }

  return data
}

export type EquipmentStatusOption = { id: number; code: string; label: string }

export async function listEquipmentStatuses(): Promise<EquipmentStatusOption[]> {
  const { data, error } = await supabase.from('equipment_statuses').select('id, code, label').order('id')
  if (error) throw error
  return data ?? []
}

// --- Equipos (módulo propio, todo el inventario) ---
export type EquipmentListRow = {
  id: string
  device_name: string
  brand: string | null
  color: string | null
  processor: string | null
  ram: string | null
  storage: string | null
  serial_number: string | null
  asset_code: string | null
  employee_id: string | null
  employee_name: string | null
  status_code: string
  status_label: string
  status_color: string
  current_value: number | null
  password: string | null
}

type EquipmentWithValueListRaw = {
  id: string
  device_name: string
  brand: string | null
  color: string | null
  processor: string | null
  ram: string | null
  storage: string | null
  serial_number: string | null
  asset_code: string | null
  employee_id: string | null
  assignment_status_id: number
  current_value: number | null
}

export async function listAllEquipment(): Promise<EquipmentListRow[]> { // LISTA EMPLEADOS QUE QUEREMOS MEJORAR 
  const { data: rows, error } = await supabase
    .from('equipment_with_value')
    .select('id, device_name, brand, color, processor, ram, storage, serial_number, asset_code, employee_id, assignment_status_id, current_value')
    .order('device_name')
    .returns<EquipmentWithValueListRaw[]>()
  if (error) throw error

  const equipmentRows = rows ?? []
  const employeeIds = [...new Set(equipmentRows.map((e) => e.employee_id).filter(Boolean))] as string[]
  const equipmentIds = equipmentRows.map((e) => e.id)

  const [{ data: statuses }, { data: employeesData }, { data: passwordsData }] = await Promise.all([
    supabase.from('equipment_statuses').select('id, code, label, color').returns<EquipmentStatusRaw[]>(),
    employeeIds.length > 0
      ? supabase.from('employees').select('id, full_name').in('id', employeeIds).returns<{ id: string; full_name: string }[]>()
      : Promise.resolve({ data: [] as { id: string; full_name: string }[] }),
    equipmentIds.length > 0
      ? supabase.from('equipment').select('id, password').in('id', equipmentIds).returns<{ id: string; password: string | null }[]>()
      : Promise.resolve({ data: [] as { id: string; password: string | null }[] }),
  ])

  const statusMap = new Map((statuses ?? []).map((s) => [s.id, s]))
  const employeeMap = new Map((employeesData ?? []).map((e) => [e.id, e.full_name]))
  const passwordMap = new Map((passwordsData ?? []).map((e) => [e.id, e.password]))

  return equipmentRows.map((eq) => {
    const status = statusMap.get(eq.assignment_status_id)
    return {
      id: eq.id,
      device_name: eq.device_name,
      brand: eq.brand,
      color: eq.color,
      processor: eq.processor,
      ram: eq.ram,
      storage: eq.storage,
      serial_number: eq.serial_number,
      asset_code: eq.asset_code,
      employee_id: eq.employee_id,
      employee_name: eq.employee_id ? employeeMap.get(eq.employee_id) ?? '—' : null,
      password: passwordMap.get(eq.id) ?? null,
      status_code: status?.code ?? 'funcional',
      status_label: status?.label ?? 'Funcional',
      status_color: status?.color ?? 'green',
      current_value: eq.current_value,
    }
  })
}

export type EquipmentEditInput = {
  device_name: string
  brand: string | null
  color: string | null
  processor: string | null
  ram: string | null
  storage: string | null
  asset_code: string | null
  serial_number: string | null
  quantity: number
  purchase_date: string | null
  invoice_number: string | null
  original_value: number | null
  warranty_expiry_date: string | null
  assignment_status_id: number
  employee_id: string | null
  password: string | null
}

export type EquipmentEditData = EquipmentEditInput & { id: string }

export async function getEquipmentForEdit(id: string): Promise<EquipmentEditData | null> {
  const { data, error } = await supabase
    .from('equipment')
    .select('id, employee_id, device_name, brand, color, processor, ram, storage, asset_code, serial_number, quantity, purchase_date, invoice_number, original_value, warranty_expiry_date, assignment_status_id, password')
    .eq('id', id)
    .single<EquipmentEditData>()
  if (error || !data) return null
  return data
}

export async function updateEquipment(id: string, input: EquipmentEditInput): Promise<void> {
  const { error } = await supabase.from('equipment').update(input).eq('id', id)
  if (error) throw error
}

// Libera el equipo al inventario tocando solo employee_id — mismo criterio
// que bulkAssignEquipmentOwners, usado al generar un finiquito (el equipo
// devuelto queda sin colaborador, el resto de sus datos no cambia).
// Los accesorios son independientes del equipo: si alguno todavía colgaba de
// él (vínculo heredado), primero se re-vincula directo al colaborador para
// que siga en su poder — cada accesorio se devuelve con su propio finiquito.
export async function unassignEquipment(id: string, employeeId: string): Promise<void> {
  const { error: accessoriesError } = await supabase
    .from('equipment_accessories')
    .update({ employee_id: employeeId, equipment_id: null })
    .eq('equipment_id', id)
  if (accessoriesError) throw accessoriesError

  const { error } = await supabase.from('equipment').update({ employee_id: null }).eq('id', id)
  if (error) throw error
}

// Eliminación permanente. El historial de mantenimiento no tiene cascada
// desde equipment, así que hay que borrarlo primero o la eliminación falla.
// Los accesorios sí tienen ON DELETE CASCADE y se borran solos.
export async function deleteEquipment(id: string): Promise<void> {
  const { error: maintenanceError } = await supabase.from('maintenance_logs').delete().eq('equipment_id', id)
  if (maintenanceError) throw maintenanceError

  const { error } = await supabase.from('equipment').delete().eq('id', id)
  if (error) throw error
}

export type DocumentRow = {
  id: string
  document_type: string
  file_name: string
  storage_path: string | null
  drive_url: string | null
  created_at: string
}

export async function listEmployeeDocuments(employeeId: string): Promise<DocumentRow[]> {
  const { data, error } = await supabase
    .from('documents')
    .select('id, document_type, file_name, storage_path, drive_url, created_at')
    .eq('employee_id', employeeId)
    .order('created_at', { ascending: false })
  if (error) throw error
  return data ?? []
}

export async function addEmployeeDocument(
  employeeId: string,
  documentType: string,
  fileName: string,
  driveUrl: string
): Promise<void> {
  const { error } = await supabase.from('documents').insert({
    employee_id: employeeId,
    document_type: documentType,
    file_name: fileName,
    drive_url: driveUrl,
  })
  if (error) throw error
}

// Legacy: documentos subidos antes de migrar a Drive, todavia viven en Supabase Storage.
export async function getDocumentSignedUrl(path: string): Promise<string> {
  const { data, error } = await supabase.storage.from('documents').createSignedUrl(path, 300)
  if (error || !data) throw error ?? new Error('No se pudo generar el enlace')
  return data.signedUrl
}

export async function deleteDocument(id: string, storagePath: string | null): Promise<void> {
  if (storagePath) await supabase.storage.from('documents').remove([storagePath])
  const { error } = await supabase.from('documents').delete().eq('id', id)
  if (error) throw error
}

export type ImportEmployeeRow = {
  full_name: string
  email: string
  position: string | null
  department_name: string | null
  manager_email: string | null
}

export type ImportResult = {
  email: string
  status: 'creado' | 'actualizado' | 'error'
  message?: string
}

export async function bulkImportEmployees(rows: ImportEmployeeRow[]): Promise<ImportResult[]> {
  const results: ImportResult[] = []

  const { data: existingDepts } = await supabase.from('departments').select('id, name')
  const deptMap = new Map((existingDepts ?? []).map((d) => [d.name.toLowerCase(), d.id]))

  const { data: existingEmps } = await supabase.from('employees').select('id, email')
  const empMap = new Map((existingEmps ?? []).map((e) => [e.email.toLowerCase(), e.id]))

  for (const row of rows) {
    try {
      let departmentId: string | null = null
      if (row.department_name) {
        const key = row.department_name.trim().toLowerCase()
        if (deptMap.has(key)) {
          departmentId = deptMap.get(key)!
        } else {
          const { data: newDept, error } = await supabase
            .from('departments')
            .insert({ name: row.department_name.trim() })
            .select('id')
            .single<{ id: string }>()
          if (error) throw error
          departmentId = newDept.id
          deptMap.set(key, newDept.id)
        }
      }

      const managerId = row.manager_email
        ? empMap.get(row.manager_email.trim().toLowerCase()) ?? null
        : null

      const existingId = empMap.get(row.email.trim().toLowerCase())

      if (existingId) {
        const { error } = await supabase
          .from('employees')
          .update({
            full_name: row.full_name,
            position: row.position,
            department_id: departmentId,
            manager_id: managerId,
          })
          .eq('id', existingId)
        if (error) throw error
        results.push({ email: row.email, status: 'actualizado' })
      } else {
        const { data: created, error } = await supabase
          .from('employees')
          .insert({
            full_name: row.full_name,
            email: row.email.trim(),
            position: row.position,
            department_id: departmentId,
            manager_id: managerId,
          })
          .select('id')
          .single<{ id: string }>()
        if (error) throw error
        empMap.set(row.email.trim().toLowerCase(), created.id)
        results.push({ email: row.email, status: 'creado' })
      }
    } catch (err) {
      results.push({
        email: row.email || '(sin correo)',
        status: 'error',
        message: err instanceof Error ? err.message : 'Error desconocido',
      })
    }
  }

  return results
}

export type ImportEquipmentRow = {
  device_name: string
  brand: string | null
  color: string | null
  processor: string | null
  ram: string | null
  storage: string | null
  serial_number: string | null
  asset_code: string | null
  purchase_date: string | null
  invoice_number: string | null
  original_value: number | null
  warranty_expiry_date: string | null
  employee_email: string | null
  status_code: string | null
}

export type ImportEquipmentResult = {
  identifier: string
  status: 'creado' | 'actualizado' | 'error'
  message?: string
}

export async function bulkImportEquipment(rows: ImportEquipmentRow[]): Promise<ImportEquipmentResult[]> {
  const results: ImportEquipmentResult[] = []

  const { data: existingEquipment } = await supabase.from('equipment').select('id, asset_code').not('asset_code', 'is', null)
  const assetMap = new Map(
    (existingEquipment ?? [])
      .filter((e): e is { id: string; asset_code: string } => Boolean(e.asset_code))
      .map((e) => [e.asset_code.toLowerCase(), e.id])
  )

  const { data: statusRows } = await supabase.from('equipment_statuses').select('id, code')
  const statusMap = new Map((statusRows ?? []).map((s) => [s.code, s.id]))
  const defaultStatusId = statusMap.get('funcional') ?? 1

  const { data: employeeRows } = await supabase.from('employees').select('id, email')
  const employeeMap = new Map((employeeRows ?? []).map((e) => [e.email.toLowerCase(), e.id]))

  for (const row of rows) {
    const identifier = row.asset_code || row.serial_number || row.device_name || '(sin identificar)'
    try {
      const employeeId = row.employee_email
        ? employeeMap.get(row.employee_email.trim().toLowerCase()) ?? null
        : null
      const statusId = row.status_code
        ? statusMap.get(row.status_code.trim().toLowerCase()) ?? defaultStatusId
        : defaultStatusId

      const payload = {
        device_name: row.device_name,
        brand: row.brand,
        color: row.color,
        processor: row.processor,
        ram: row.ram,
        storage: row.storage,
        serial_number: row.serial_number,
        asset_code: row.asset_code,
        purchase_date: row.purchase_date,
        invoice_number: row.invoice_number,
        original_value: row.original_value,
        warranty_expiry_date: row.warranty_expiry_date,
        employee_id: employeeId,
        assignment_status_id: statusId,
      }

      const existingId = row.asset_code ? assetMap.get(row.asset_code.trim().toLowerCase()) : undefined

      if (existingId) {
        const { error } = await supabase.from('equipment').update(payload).eq('id', existingId)
        if (error) throw error
        results.push({ identifier, status: 'actualizado' })
      } else {
        const { data: created, error } = await supabase
          .from('equipment')
          .insert(payload)
          .select('id')
          .single<{ id: string }>()
        if (error) throw error
        if (row.asset_code) assetMap.set(row.asset_code.trim().toLowerCase(), created.id)
        results.push({ identifier, status: 'creado' })
      }
    } catch (err) {
      results.push({
        identifier,
        status: 'error',
        message: err instanceof Error ? err.message : 'Error desconocido',
      })
    }
  }

  return results
}

// --- Accesorios (módulo propio, todo el inventario) ---
export type AccessoryListRow = {
  id: string
  name: string
  asset_code: string | null
  equipment_id: string | null
  equipment_name: string | null
  employee_id: string | null
  employee_name: string | null
  status_code: string
  status_label: string
  status_color: string
}

type AccessoryRawFull = {
  id: string
  name: string
  asset_code: string | null
  equipment_id: string | null
  employee_id: string | null
  status_id: number | null
}

type EquipmentLinkRaw = { id: string; device_name: string; employee_id: string | null }
type AccessoryStatusRaw = { id: number; code: string; label: string; color: string }

export async function listAllAccessories(): Promise<AccessoryListRow[]> { // LISTA EMPLEADOS QUE QUEREMOS MEJORAR 
  const { data: rows, error } = await supabase
    .from('equipment_accessories')
    .select('id, name, asset_code, equipment_id, employee_id, status_id')
    .order('name')
    .returns<AccessoryRawFull[]>()
  if (error) throw error

  const accessoryRows = rows ?? []
  const equipmentIds = [...new Set(accessoryRows.map((a) => a.equipment_id).filter(Boolean))] as string[]

  const [{ data: equipmentData }, { data: statusesData }] = await Promise.all([
    equipmentIds.length > 0
      ? supabase.from('equipment').select('id, device_name, employee_id').in('id', equipmentIds).returns<EquipmentLinkRaw[]>()
      : Promise.resolve({ data: [] as EquipmentLinkRaw[] }),
    supabase.from('accessory_statuses').select('id, code, label, color').returns<AccessoryStatusRaw[]>(),
  ])

  const equipmentMap = new Map((equipmentData ?? []).map((e) => [e.id, e]))
  const statusMap = new Map((statusesData ?? []).map((s) => [s.id, s]))

  // Un colaborador puede llegar directo (accessory.employee_id) o heredado
  // del equipo al que está vinculado el accesorio — el directo manda.
  const employeeIds = [
    ...new Set([
      ...accessoryRows.map((a) => a.employee_id).filter(Boolean),
      ...(equipmentData ?? []).map((e) => e.employee_id).filter(Boolean),
    ]),
  ] as string[]

  const { data: employeesData } = employeeIds.length > 0
    ? await supabase.from('employees').select('id, full_name').in('id', employeeIds).returns<{ id: string; full_name: string }[]>()
    : { data: [] as { id: string; full_name: string }[] }

  const employeeMap = new Map((employeesData ?? []).map((e) => [e.id, e.full_name]))

  return accessoryRows.map((a) => {
    const equipment = a.equipment_id ? equipmentMap.get(a.equipment_id) : undefined
    const employeeId = a.employee_id ?? equipment?.employee_id ?? null
    const status = a.status_id ? statusMap.get(a.status_id) : undefined
    return {
      id: a.id,
      name: a.name,
      asset_code: a.asset_code,
      equipment_id: a.equipment_id,
      equipment_name: equipment?.device_name ?? null,
      employee_id: employeeId,
      employee_name: employeeId ? employeeMap.get(employeeId) ?? '—' : null,
      status_code: status?.code ?? 'funcional',
      status_label: status?.label ?? 'Funcional',
      status_color: status?.color ?? 'green',
    }
  })
}

export type EquipmentOption = { id: string; device_name: string; asset_code: string | null }

export async function listEquipmentOptions(): Promise<EquipmentOption[]> {
  const { data, error } = await supabase
    .from('equipment')
    .select('id, device_name, asset_code')
    .order('device_name')
    .returns<EquipmentOption[]>()
  if (error) throw error
  return data ?? []
}

export type AccessoryInput = {
  name: string
  asset_code: string | null
  equipment_id: string | null
  employee_id: string | null
  brand: string | null
  serial_number: string | null
}

export async function createAccessory(input: AccessoryInput): Promise<{ id: string }> {
  const { data, error } = await supabase
    .from('equipment_accessories')
    .insert(input)
    .select('id')
    .single<{ id: string }>()
  if (error) throw error
  return data
}

export type AccessoryEditInput = AccessoryInput & { status_id: number }
export type AccessoryEditData = AccessoryEditInput & { id: string }

export async function getAccessoryForEdit(id: string): Promise<AccessoryEditData | null> {
  const { data, error } = await supabase
    .from('equipment_accessories')
    .select('id, name, asset_code, equipment_id, employee_id, status_id, brand, serial_number')
    .eq('id', id)
    .single<AccessoryEditData>()
  if (error || !data) return null
  return data
}

// Accesorios en poder de un colaborador. El accesorio es una pieza
// independiente del equipo: su vínculo es accessory.employee_id. Se incluyen
// también los accesorios que todavía cuelgan de un equipo del colaborador
// (vínculo heredado vía equipment_id, previo a independizarlos) — equipment_id
// y equipment_name vienen llenos solo en ese caso.
export type EmployeeAccessory = {
  id: string
  name: string
  asset_code: string | null
  brand: string | null
  serial_number: string | null
  status_label: string
  status_color: string
  equipment_id: string | null
  equipment_name: string | null
}

export async function getEmployeeAccessories(employeeId: string): Promise<EmployeeAccessory[]> {
  const { data: equipmentRows, error: equipmentError } = await supabase
    .from('equipment')
    .select('id, device_name')
    .eq('employee_id', employeeId)
    .returns<{ id: string; device_name: string }[]>()
  if (equipmentError) throw equipmentError

  const equipmentMap = new Map((equipmentRows ?? []).map((e) => [e.id, e.device_name]))
  const equipmentIds = [...equipmentMap.keys()]

  const baseQuery = supabase.from('equipment_accessories').select('id, name, asset_code, brand, serial_number, status_id, equipment_id')
  const { data: rows, error } = await (equipmentIds.length > 0
    ? baseQuery.or(`employee_id.eq.${employeeId},equipment_id.in.(${equipmentIds.join(',')})`)
    : baseQuery.eq('employee_id', employeeId)
  )
    .order('name')
    .returns<
      { id: string; name: string; asset_code: string | null; brand: string | null; serial_number: string | null; status_id: number | null; equipment_id: string | null }[]
    >()
  if (error) throw error
  if (!rows || rows.length === 0) return []

  const { data: statuses } = await supabase.from('accessory_statuses').select('id, code, label, color').returns<AccessoryStatusRaw[]>()
  const statusMap = new Map((statuses ?? []).map((s) => [s.id, s]))

  return rows.map((a) => {
    const status = a.status_id ? statusMap.get(a.status_id) : undefined
    return {
      id: a.id,
      name: a.name,
      asset_code: a.asset_code,
      brand: a.brand,
      serial_number: a.serial_number,
      status_label: status?.label ?? 'Funcional',
      status_color: status?.color ?? 'green',
      equipment_id: a.equipment_id,
      equipment_name: a.equipment_id ? equipmentMap.get(a.equipment_id) ?? null : null,
    }
  })
}

export async function updateAccessory(id: string, input: AccessoryEditInput): Promise<void> {
  const { error } = await supabase.from('equipment_accessories').update(input).eq('id', id)
  if (error) throw error
}

// Libera el accesorio al inventario, usado al generar su finiquito. Se limpian
// ambos vínculos: el directo (employee_id) y, si todavía colgaba de un equipo,
// el heredado (equipment_id) — si no, seguiría en poder de quien tenga el equipo.
export async function unassignAccessory(id: string): Promise<void> {
  const { error } = await supabase.from('equipment_accessories').update({ employee_id: null, equipment_id: null }).eq('id', id)
  if (error) throw error
}

export type AccessoryStatusOption = { id: number; code: string; label: string; color: string }

export async function listAccessoryStatuses(): Promise<AccessoryStatusOption[]> {
  const { data, error } = await supabase.from('accessory_statuses').select('id, code, label, color').order('id')
  if (error) throw error
  return data ?? []
}

// Eliminación permanente. No hay tablas con cascada rota apuntando a
// equipment_accessories — documents.accessory_id es ON DELETE SET NULL.
export async function deleteAccessory(id: string): Promise<void> {
  const { error } = await supabase.from('equipment_accessories').delete().eq('id', id)
  if (error) throw error
}

export type ImportAccessoryRow = {
  name: string
  asset_code: string | null
  equipment_asset_code: string | null
}

export type ImportAccessoryResult = {
  identifier: string
  status: 'creado' | 'actualizado' | 'error'
  message?: string
}

export async function bulkImportAccessories(rows: ImportAccessoryRow[]): Promise<ImportAccessoryResult[]> {
  const results: ImportAccessoryResult[] = []

  const { data: existingAccessories } = await supabase.from('equipment_accessories').select('id, asset_code').not('asset_code', 'is', null)
  const codeMap = new Map(
    (existingAccessories ?? [])
      .filter((a): a is { id: string; asset_code: string } => Boolean(a.asset_code))
      .map((a) => [a.asset_code.toLowerCase(), a.id])
  )

  const { data: equipmentRows } = await supabase.from('equipment').select('id, asset_code').not('asset_code', 'is', null)
  const equipmentMap = new Map(
    (equipmentRows ?? [])
      .filter((e): e is { id: string; asset_code: string } => Boolean(e.asset_code))
      .map((e) => [e.asset_code.toLowerCase(), e.id])
  )

  for (const row of rows) {
    const identifier = row.asset_code || row.name || '(sin identificar)'
    try {
      const equipmentId = row.equipment_asset_code
        ? equipmentMap.get(row.equipment_asset_code.trim().toLowerCase()) ?? null
        : null

      const payload = {
        name: row.name,
        asset_code: row.asset_code,
        equipment_id: equipmentId,
      }

      const existingId = row.asset_code ? codeMap.get(row.asset_code.trim().toLowerCase()) : undefined

      if (existingId) {
        const { error } = await supabase.from('equipment_accessories').update(payload).eq('id', existingId)
        if (error) throw error
        results.push({ identifier, status: 'actualizado' })
      } else {
        const { data: created, error } = await supabase
          .from('equipment_accessories')
          .insert(payload)
          .select('id')
          .single<{ id: string }>()
        if (error) throw error
        if (row.asset_code) codeMap.set(row.asset_code.trim().toLowerCase(), created.id)
        results.push({ identifier, status: 'creado' })
      }
    } catch (err) {
      results.push({
        identifier,
        status: 'error',
        message: err instanceof Error ? err.message : 'Error desconocido',
      })
    }
  }

  return results
}

export async function listAccessoryDocuments(accessoryId: string): Promise<DocumentRow[]> {
  const { data, error } = await supabase
    .from('documents')
    .select('id, document_type, file_name, storage_path, drive_url, created_at')
    .eq('accessory_id', accessoryId)
    .order('created_at', { ascending: false })
  if (error) throw error
  return data ?? []
}

export async function addAccessoryDocument(
  accessoryId: string,
  documentType: string,
  fileName: string,
  driveUrl: string
): Promise<void> {
  const { error } = await supabase.from('documents').insert({
    accessory_id: accessoryId,
    document_type: documentType,
    file_name: fileName,
    drive_url: driveUrl,
  })
  if (error) throw error
}

// --- Asignar colaborador a equipo existente, sin tocar el resto de sus campos ---
export type AssignEquipmentOwnerRow = {
  asset_code: string
  employee_email: string
}

export type AssignEquipmentOwnerResult = {
  identifier: string
  status: 'asignado' | 'error'
  message?: string
}

export async function bulkAssignEquipmentOwners(rows: AssignEquipmentOwnerRow[]): Promise<AssignEquipmentOwnerResult[]> {
  const results: AssignEquipmentOwnerResult[] = []

  const { data: equipmentRows } = await supabase.from('equipment').select('id, asset_code').not('asset_code', 'is', null)
  const equipmentMap = new Map(
    (equipmentRows ?? [])
      .filter((e): e is { id: string; asset_code: string } => Boolean(e.asset_code))
      .map((e) => [e.asset_code.trim().toLowerCase(), e.id])
  )

  const { data: employeeRows } = await supabase.from('employees').select('id, email')
  const employeeMap = new Map((employeeRows ?? []).map((e) => [e.email.trim().toLowerCase(), e.id]))

  for (const row of rows) {
    const identifier = row.asset_code
    try {
      const equipmentId = equipmentMap.get(row.asset_code.trim().toLowerCase())
      if (!equipmentId) {
        results.push({ identifier, status: 'error', message: 'No existe ningún equipo con ese código interno' })
        continue
      }
      const employeeId = employeeMap.get(row.employee_email.trim().toLowerCase())
      if (!employeeId) {
        results.push({ identifier, status: 'error', message: `No existe ningún colaborador con el correo "${row.employee_email}"` })
        continue
      }
      // Solo se toca employee_id — el resto de los campos del equipo queda intacto.
      const { error } = await supabase.from('equipment').update({ employee_id: employeeId }).eq('id', equipmentId)
      if (error) throw error
      results.push({ identifier, status: 'asignado' })
    } catch (err) {
      results.push({
        identifier,
        status: 'error',
        message: err instanceof Error ? err.message : 'Error desconocido',
      })
    }
  }

  return results
}

// --- Drives Esenciales ---
export type EssentialDrive = {
  id: string
  name: string
  category: string | null
  drive_url: string
  description: string | null
}

export async function listEssentialDrives(): Promise<EssentialDrive[]> {
  const { data, error } = await supabase
    .from('essential_drives')
    .select('id, name, category, drive_url, description')
    .order('category', { ascending: true, nullsFirst: false })
    .order('name', { ascending: true })
  if (error) throw error
  return data ?? []
}

export type EssentialDriveInput = {
  name: string
  category: string | null
  drive_url: string
  description: string | null
}

export async function createEssentialDrive(input: EssentialDriveInput): Promise<EssentialDrive> {
  const { data, error } = await supabase
    .from('essential_drives')
    .insert(input)
    .select('id, name, category, drive_url, description')
    .single<EssentialDrive>()
  if (error) throw error
  return data
}

export async function updateEssentialDrive(id: string, input: EssentialDriveInput): Promise<EssentialDrive> {
  const { data, error } = await supabase
    .from('essential_drives')
    .update(input)
    .eq('id', id)
    .select('id, name, category, drive_url, description')
    .single<EssentialDrive>()
  if (error) throw error
  return data
}

export async function deleteEssentialDrive(id: string): Promise<void> {
  const { error } = await supabase.from('essential_drives').delete().eq('id', id)
  if (error) throw error
}

// --- Gestión de Usuarios (apps, perfiles de acceso, bitácora) ---

// AppRow/listApps ya se definieron arriba (ver sección de Home Menu). AppOption
// es el alias que usa la UI de este módulo.
export type AppOption = AppRow

export type UserProfileRow = {
  employee_id: string
  full_name: string
  email: string
  created_at: string
  apps: string[]
}

type DashboardUserProfileRaw = { employee_id: string; created_at: string }

export async function listUserProfiles(): Promise<UserProfileRow[]> {
  const { data: profiles, error } = await supabase
    .from('dashboard_user_profiles')
    .select('employee_id, created_at')
    .returns<DashboardUserProfileRaw[]>()
  if (error) throw error

  const profileRows = profiles ?? []
  if (profileRows.length === 0) return []

  const employeeIds = profileRows.map((p) => p.employee_id)

  const [{ data: employeesData }, { data: accessRows }] = await Promise.all([
    supabase.from('employees').select('id, full_name, email').in('id', employeeIds).returns<{ id: string; full_name: string; email: string }[]>(),
    supabase
      .from('employee_app_access')
      .select('employee_id, apps ( label )')
      .in('employee_id', employeeIds)
      .returns<{ employee_id: string; apps: { label: string } | null }[]>(),
  ])

  const employeeMap = new Map((employeesData ?? []).map((e) => [e.id, e]))
  const appsMap = new Map<string, string[]>()
  for (const row of accessRows ?? []) {
    if (!row.apps) continue
    const list = appsMap.get(row.employee_id) ?? []
    list.push(row.apps.label)
    appsMap.set(row.employee_id, list)
  }

  return profileRows.map((p) => {
    const employee = employeeMap.get(p.employee_id)
    return {
      employee_id: p.employee_id,
      full_name: employee?.full_name ?? '—',
      email: employee?.email ?? '—',
      created_at: p.created_at,
      apps: (appsMap.get(p.employee_id) ?? []).sort(),
    }
  })
}

export async function listEmployeesWithoutProfile(): Promise<ManagerOption[]> { // LISTA EMPLEADOS QUE QUEREMOS MEJORAR 
  const [allEmployees, { data: profiles, error }] = await Promise.all([
    listManagerOptions(),
    supabase.from('dashboard_user_profiles').select('employee_id').returns<{ employee_id: string }[]>(),
  ])
  if (error) throw error

  const withProfile = new Set((profiles ?? []).map((p) => p.employee_id))
  return allEmployees.filter((e) => !withProfile.has(e.id))
}

export type AuditLogRow = {
  id: string
  employee_id: string
  event_code: string
  payload: Record<string, unknown>
  created_at: string
}

// logEvent ya se definió arriba (ver sección de Home Menu).

export async function listAuditLogForEmployee(employeeId: string): Promise<AuditLogRow[]> {
  const { data, error } = await supabase
    .from('audit_log')
    .select('id, employee_id, event_code, payload, created_at')
    .eq('employee_id', employeeId)
    .order('created_at', { ascending: false })
    .returns<AuditLogRow[]>()
  if (error) throw error
  return data ?? []
}

async function getEmployeeName(employeeId: string): Promise<string> {
  const { data } = await supabase.from('employees').select('full_name').eq('id', employeeId).maybeSingle<{ full_name: string }>()
  return data?.full_name ?? '—'
}

export async function createUserProfile(employeeId: string, createdBy: string): Promise<void> {
  const { error } = await supabase.from('dashboard_user_profiles').insert({ employee_id: employeeId, created_by: createdBy })
  if (error) throw error

  const [employeeName, createdByName] = await Promise.all([getEmployeeName(employeeId), getEmployeeName(createdBy)])
  await logEvent(employeeId, 'user_profile_created', { employeeName, createdByName })
}

export async function deleteUserProfile(employeeId: string, deletedBy: string): Promise<void> {
  const [employeeName, deletedByName] = await Promise.all([getEmployeeName(employeeId), getEmployeeName(deletedBy)])

  // employee_app_access tiene on delete cascade sobre dashboard_user_profiles, se limpia solo.
  const { error } = await supabase.from('dashboard_user_profiles').delete().eq('employee_id', employeeId)
  if (error) throw error

  await logEvent(employeeId, 'user_profile_deleted', { employeeName, deletedByName })
}

export async function grantAppAccess(employeeId: string, appId: number, grantedBy: string): Promise<void> {
  const { error } = await supabase.from('employee_app_access').insert({ employee_id: employeeId, app_id: appId, granted_by: grantedBy })
  if (error) throw error

  const [employeeName, grantedByName, { data: app }] = await Promise.all([
    getEmployeeName(employeeId),
    getEmployeeName(grantedBy),
    supabase.from('apps').select('label').eq('id', appId).maybeSingle<{ label: string }>(),
  ])
  await logEvent(employeeId, 'app_access_granted', { employeeName, grantedByName, appLabel: app?.label ?? '—' })
}

export async function revokeAppAccess(employeeId: string, appId: number, revokedBy: string): Promise<void> {
  const [employeeName, revokedByName, { data: app }] = await Promise.all([
    getEmployeeName(employeeId),
    getEmployeeName(revokedBy),
    supabase.from('apps').select('label').eq('id', appId).maybeSingle<{ label: string }>(),
  ])

  const { error } = await supabase.from('employee_app_access').delete().eq('employee_id', employeeId).eq('app_id', appId)
  if (error) throw error

  await logEvent(employeeId, 'app_access_revoked', { employeeName, revokedByName, appLabel: app?.label ?? '—' })
}

export async function listEmployeeAppAccess(employeeId: string): Promise<number[]> {
  const { data, error } = await supabase
    .from('employee_app_access')
    .select('app_id')
    .eq('employee_id', employeeId)
    .returns<{ app_id: number }[]>()
  if (error) throw error
  return (data ?? []).map((r) => r.app_id)
}

// --- Subroles genéricos por app (catálogo app_subroles) ---

export type AppSubrole = { id: number; code: string; label: string }

export async function listAppSubroles(appId: number): Promise<AppSubrole[]> {
  const { data, error } = await supabase
    .from('app_subroles')
    .select('id, code, label')
    .eq('app_id', appId)
    .order('id')
    .returns<AppSubrole[]>()
  if (error) throw error
  return data ?? []
}

export async function setEmployeeAppSubrole(employeeId: string, appId: number, subroleCode: string | null): Promise<void> {
  const { error } = await supabase
    .from('employee_app_access')
    .update({ subrole_code: subroleCode })
    .eq('employee_id', employeeId)
    .eq('app_id', appId)
  if (error) throw error
}

// Variante de listEmployeeAppAccess con subrole_code, para el employeeId de un
// PERFIL ARBITRARIO que un admin está editando en Gestión de Usuarios — no
// reusa getEmployeeAccess() a propósito: esa resuelve el acceso del usuario de
// la SESIÓN actual (vía auth_is_super_admin), no el de un employeeId cualquiera.
export type EmployeeAppAccessRow = { app_id: number; subrole_code: string | null }

export async function listEmployeeAppAccessWithSubroles(employeeId: string): Promise<EmployeeAppAccessRow[]> {
  const { data, error } = await supabase
    .from('employee_app_access')
    .select('app_id, subrole_code')
    .eq('employee_id', employeeId)
    .returns<EmployeeAppAccessRow[]>()
  if (error) throw error
  return data ?? []
}

// --- Requerimientos (RRHH/IT) ---

export type RecruitmentCatalogOption = { id: number; code: string; label: string }

export async function listRecruitmentAreas(): Promise<RecruitmentCatalogOption[]> {
  const { data, error } = await supabase.from('recruitment_areas').select('id, code, label').order('id')
  if (error) throw error
  return data ?? []
}

export async function listRecruitmentRequirementSets(): Promise<RecruitmentCatalogOption[]> {
  const { data, error } = await supabase.from('recruitment_requirement_sets').select('id, code, label').order('id')
  if (error) throw error
  return data ?? []
}

export async function listRecruitmentEquipmentStatuses(): Promise<RecruitmentCatalogOption[]> {
  const { data, error } = await supabase.from('recruitment_equipment_statuses').select('id, code, label').order('id')
  if (error) throw error
  return data ?? []
}

export async function listRecruitmentAccessoryOptions(): Promise<RecruitmentCatalogOption[]> {
  const { data, error } = await supabase.from('recruitment_accessory_options').select('id, code, label').order('id')
  if (error) throw error
  return data ?? []
}

export type RecruitmentRequestRow = {
  id: string
  tipo: 'nuevo_ingreso' | 'crecimiento_interno'
  plaza: string
  area_id: number
  area_label: string
  requerimiento_especial_id: number | null
  requerimiento_especial_label: string | null
  department_id: string | null
  department_name: string | null
  fecha_tentativa: string | null
  fecha_confirmada: string | null
  colaborador_full_name: string | null
  employee_id: string | null
  employee_name: string | null
  dui: string | null
  dui_pdf_url: string | null
  correo_personal: string | null
  comentarios: string | null
  justificacion_plaza: string | null
  estatus_equipo_id: number | null
  estatus_equipo_label: string | null
  accesorio_adicional_id: number | null
  accesorio_adicional_label: string | null
  accesorio_detalle: string | null
  fecha_entrega_equipo: string | null
  correo_empresarial_borrador: string | null
  resuelta: boolean
  aprobada: boolean | null
  aprobada_by: string | null
  aprobada_at: string | null
  motivo_rechazo: string | null
  resolved_at: string | null
  resolved_by: string | null
  created_by: string
  created_at: string
  salario: number | null
  viaticos: number | null
  equipment_id: string | null
  equipment_label: string | null
  justificacion_equipo_propio: string | null
  por_resolver_forzado: boolean
}

type RecruitmentRequestRaw = {
  id: string
  tipo: 'nuevo_ingreso' | 'crecimiento_interno'
  plaza: string
  area_id: number
  requerimiento_especial_id: number | null
  department_id: string | null
  fecha_tentativa: string | null
  fecha_confirmada: string | null
  colaborador_full_name: string | null
  employee_id: string | null
  dui: string | null
  dui_pdf_url: string | null
  correo_personal: string | null
  comentarios: string | null
  justificacion_plaza: string | null
  accesorio_detalle: string | null
  fecha_entrega_equipo: string | null
  correo_empresarial_borrador: string | null
  resuelta: boolean
  aprobada: boolean | null
  aprobada_by: string | null
  aprobada_at: string | null
  motivo_rechazo: string | null
  resolved_at: string | null
  resolved_by: string | null
  estatus_equipo_id: number | null
  accesorio_adicional_id: number | null
  created_by: string
  created_at: string
  salario: number | null
  viaticos: number | null
  equipment_id: string | null
  justificacion_equipo_propio: string | null
  por_resolver_forzado: boolean
  recruitment_areas: { label: string } | null
  recruitment_requirement_sets: { label: string } | null
  recruitment_equipment_statuses: { label: string } | null
  recruitment_accessory_options: { label: string } | null
  departments: { name: string } | null
}

const RECRUITMENT_REQUEST_SELECT = `
  id, tipo, plaza, area_id, requerimiento_especial_id, department_id, fecha_tentativa, fecha_confirmada,
  colaborador_full_name, employee_id,
  dui, dui_pdf_url, correo_personal, comentarios, justificacion_plaza, accesorio_detalle,
  fecha_entrega_equipo, correo_empresarial_borrador, resuelta, aprobada, aprobada_by, aprobada_at, motivo_rechazo,
  resolved_at, resolved_by, created_by, created_at,
  estatus_equipo_id, accesorio_adicional_id,
  salario, viaticos, equipment_id, justificacion_equipo_propio, por_resolver_forzado,
  recruitment_areas ( label ),
  recruitment_requirement_sets ( label ),
  recruitment_equipment_statuses ( label ),
  recruitment_accessory_options ( label ),
  departments ( name )
`

function toRecruitmentRequestRow(
  row: RecruitmentRequestRaw,
  employeeNameMap: Map<string, string>,
  equipmentNameMap: Map<string, string> = new Map()
): RecruitmentRequestRow {
  return {
    id: row.id,
    tipo: row.tipo,
    plaza: row.plaza,
    area_id: row.area_id,
    area_label: row.recruitment_areas?.label ?? '—',
    requerimiento_especial_id: row.requerimiento_especial_id,
    requerimiento_especial_label: row.recruitment_requirement_sets?.label ?? '—',
    department_id: row.department_id,
    department_name: row.departments?.name ?? null,
    fecha_tentativa: row.fecha_tentativa,
    fecha_confirmada: row.fecha_confirmada,
    colaborador_full_name: row.colaborador_full_name,
    employee_id: row.employee_id,
    employee_name: row.employee_id ? employeeNameMap.get(row.employee_id) ?? '—' : null,
    dui: row.dui,
    dui_pdf_url: row.dui_pdf_url,
    correo_personal: row.correo_personal,
    comentarios: row.comentarios,
    justificacion_plaza: row.justificacion_plaza,
    estatus_equipo_id: row.estatus_equipo_id,
    estatus_equipo_label: row.recruitment_equipment_statuses?.label ?? null,
    accesorio_adicional_id: row.accesorio_adicional_id,
    accesorio_adicional_label: row.recruitment_accessory_options?.label ?? null,
    accesorio_detalle: row.accesorio_detalle,
    correo_empresarial_borrador: row.correo_empresarial_borrador,
    aprobada: row.aprobada,
    aprobada_by: row.aprobada_by,
    aprobada_at: row.aprobada_at,
    motivo_rechazo: row.motivo_rechazo,
    fecha_entrega_equipo: row.fecha_entrega_equipo,
    resuelta: row.resuelta,
    resolved_at: row.resolved_at,
    resolved_by: row.resolved_by,
    created_by: row.created_by,
    created_at: row.created_at,
    salario: row.salario,
    viaticos: row.viaticos,
    equipment_id: row.equipment_id,
    equipment_label: row.equipment_id ? equipmentNameMap.get(row.equipment_id) ?? '—' : null,
    justificacion_equipo_propio: row.justificacion_equipo_propio,
    por_resolver_forzado: row.por_resolver_forzado,
  }
}

async function buildEquipmentNameMap(equipmentIds: string[]): Promise<Map<string, string>> {
  if (equipmentIds.length === 0) return new Map()
  const { data, error } = await supabase
    .from('equipment')
    .select('id, device_name, asset_code')
    .in('id', equipmentIds)
    .returns<{ id: string; device_name: string; asset_code: string | null }[]>()
  if (error) throw error
  return new Map((data ?? []).map((e) => [e.id, e.asset_code ? `${e.device_name} (${e.asset_code})` : e.device_name]))
}

export async function listRecruitmentRequests(createdBy?: string): Promise<RecruitmentRequestRow[]> {
  let query = supabase
    .from('recruitment_requests')
    .select(RECRUITMENT_REQUEST_SELECT)
    .order('created_at', { ascending: false })
  if (createdBy) query = query.eq('created_by', createdBy)

  const { data, error } = await query.returns<RecruitmentRequestRaw[]>()
  if (error) throw error

  const rows = data ?? []
  const employeeIds = [...new Set(rows.map((r) => r.employee_id).filter(Boolean))] as string[]
  const equipmentNameMap = await buildEquipmentNameMap([...new Set(rows.map((r) => r.equipment_id).filter(Boolean))] as string[])

  let employeeNameMap = new Map<string, string>()
  if (employeeIds.length > 0) {
    const { data: employeesData, error: employeesError } = await supabase
      .from('employees')
      .select('id, full_name')
      .in('id', employeeIds)
      .returns<{ id: string; full_name: string }[]>()
    if (employeesError) throw employeesError
    employeeNameMap = new Map((employeesData ?? []).map((e) => [e.id, e.full_name]))
  }

  return rows.map((row) => toRecruitmentRequestRow(row, employeeNameMap, equipmentNameMap))
}

export type RecruitmentRequestDetail = RecruitmentRequestRow & {
  employee_email: string | null
  employee_drive_folder_url: string | null
}

export async function getRecruitmentRequest(id: string): Promise<RecruitmentRequestDetail | null> {
  const { data, error } = await supabase
    .from('recruitment_requests')
    .select(RECRUITMENT_REQUEST_SELECT)
    .eq('id', id)
    .maybeSingle<RecruitmentRequestRaw>()
  if (error) throw error
  if (!data) return null

  let employeeNameMap = new Map<string, string>()
  let employeeEmail: string | null = null
  let employeeDriveFolderUrl: string | null = null
  if (data.employee_id) {
    const { data: employee } = await supabase
      .from('employees')
      .select('full_name, email, drive_folder_url')
      .eq('id', data.employee_id)
      .maybeSingle<{ full_name: string; email: string; drive_folder_url: string | null }>()
    if (employee) {
      employeeNameMap = new Map([[data.employee_id, employee.full_name]])
      employeeEmail = employee.email
      employeeDriveFolderUrl = employee.drive_folder_url
    }
  }

  const equipmentNameMap = await buildEquipmentNameMap(data.equipment_id ? [data.equipment_id] : [])

  return {
    ...toRecruitmentRequestRow(data, employeeNameMap, equipmentNameMap),
    employee_email: employeeEmail,
    employee_drive_folder_url: employeeDriveFolderUrl,
  }
}

export type RecruitmentRequestInput = {
  tipo: 'nuevo_ingreso' | 'crecimiento_interno'
  plaza: string
  areaId: number
  departmentId?: string
  fechaTentativa?: string
  fechaConfirmada?: string
  colaboradorFullName?: string
  existingEmployeeId?: string
  dui?: string
  correoPersonal?: string
  comentarios?: string
  justificacionPlaza?: string
  salario?: number | null
  viaticos?: number | null
  createdBy: string
}

// Solo plaza y área son obligatorios para registrar la plaza — el
// reclutador la recibe así, sin persona confirmada todavía. El resto
// (fecha, nombre, DUI, correo personal) se completa después desde el
// detalle. La creación del colaborador real en `employees` (para
// "nuevo_ingreso") pasa recién en confirmEmployeeForRequest, cuando ya hay
// nombre completo — ver nota ahí. Para "crecimiento_interno" el colaborador
// ya existe, así que employee_id se resuelve de una vez.
export async function createRecruitmentRequest(input: RecruitmentRequestInput): Promise<{ id: string }> {
  if (input.tipo === 'crecimiento_interno' && !input.existingEmployeeId) {
    throw new Error('Falta el colaborador existente para una solicitud de crecimiento interno')
  }

  const { data, error } = await supabase
    .from('recruitment_requests')
    .insert({
      tipo: input.tipo,
      plaza: input.plaza,
      area_id: input.areaId,
      department_id: input.departmentId ?? null,
      fecha_tentativa: input.fechaTentativa ?? null,
      fecha_confirmada: input.fechaConfirmada ?? null,
      colaborador_full_name: input.colaboradorFullName ?? null,
      employee_id: input.tipo === 'crecimiento_interno' ? input.existingEmployeeId : null,
      dui: input.dui ?? null,
      correo_personal: input.correoPersonal ?? null,
      comentarios: input.comentarios ?? null,
      justificacion_plaza: input.justificacionPlaza ?? null,
      salario: input.salario ?? null,
      viaticos: input.viaticos ?? null,
      created_by: input.createdBy,
    })
    .select('id')
    .single<{ id: string }>()
  if (error) throw error

  return { id: data.id }
}

// Aprobar ya NO da de alta al colaborador — eso se difirió hasta
// markRequestResolved (ver nota ahí), para no tener que inventar un correo
// corporativo placeholder. Aprobar solo cambia el estado de la solicitud.
export async function approveRecruitmentRequest(requestId: string, approvedBy: string): Promise<void> {
  const { error } = await supabase
    .from('recruitment_requests')
    .update({
      aprobada: true,
      aprobada_by: approvedBy,
      aprobada_at: new Date().toISOString(),
      motivo_rechazo: null,
    })
    .eq('id', requestId)
  if (error) throw error
}

export async function rejectRecruitmentRequest(requestId: string, rejectedBy: string, reason?: string): Promise<void> {
  const { error } = await supabase
    .from('recruitment_requests')
    .update({
      aprobada: false,
      aprobada_by: rejectedBy,
      aprobada_at: new Date().toISOString(),
      motivo_rechazo: reason?.trim() || null,
    })
    .eq('id', requestId)
  if (error) throw error
}

export async function deleteRecruitmentRequest(requestId: string): Promise<void> {
  const { error } = await supabase.from('recruitment_requests').delete().eq('id', requestId)
  if (error) throw error
}

export type RecruitmentRequestEditableFields = {
  plaza: string
  areaId: number
  fechaTentativa?: string
  // string | null (no solo string): mientras la solicitud sigue "en
  // revisión", el radio tentativa/confirmada del formulario puede mandar
  // null explícito para borrar una fecha confirmada que ya no aplica (ver
  // RequestInfoCard) — distinto de no mandar el campo, que deja el valor
  // existente intacto.
  fechaConfirmada?: string | null
  colaboradorFullName?: string
  dui?: string
  correoPersonal?: string
  comentarios?: string
  justificacionPlaza?: string
  salario?: number | null
  viaticos?: number | null
}

// Edición de los campos "de RRHH" (no los de equipo, que son de
// updateRecruitmentRequestEquipo). Si la solicitud estaba rechazada, guardar
// la reenvía a revisión (resetea aprobada/aprobada_by/aprobada_at/motivo_rechazo
// a null) — es la única transición que el trigger de BD permite a alguien
// que no es Super Admin. `fechaTentativa`/`colaboradorFullName` pueden venir
// vacíos — la plaza todavía puede no tener fecha ni persona confirmada.
export async function updateRecruitmentRequestFields(
  requestId: string,
  fields: RecruitmentRequestEditableFields,
  wasRejected: boolean
): Promise<void> {
  const payload: Record<string, unknown> = {
    plaza: fields.plaza,
    area_id: fields.areaId,
    fecha_tentativa: fields.fechaTentativa || null,
    colaborador_full_name: fields.colaboradorFullName || null,
    dui: fields.dui ?? null,
    correo_personal: fields.correoPersonal ?? null,
    comentarios: fields.comentarios ?? null,
    justificacion_plaza: fields.justificacionPlaza ?? null,
  }
  if (fields.fechaConfirmada !== undefined) payload.fecha_confirmada = fields.fechaConfirmada
  if (fields.salario !== undefined) payload.salario = fields.salario
  if (fields.viaticos !== undefined) payload.viaticos = fields.viaticos
  if (wasRejected) {
    payload.aprobada = null
    payload.aprobada_by = null
    payload.aprobada_at = null
    payload.motivo_rechazo = null
  }

  const { error } = await supabase.from('recruitment_requests').update(payload).eq('id', requestId)
  if (error) throw error
}

// Al resolver se exige el correo empresarial (@qudox.io) real del
// colaborador. Para "nuevo_ingreso" es también el momento en que se da de
// alta en employees (antes pasaba al aprobar, usando correo_personal como
// placeholder de employees.email — se difirió hasta aquí para que
// employees.email nunca sea un clon del correo personal, siempre el
// corporativo real desde el insert). Para "crecimiento_interno" el
// colaborador ya existe (employee_id viene desde createRecruitmentRequest),
// así que solo se actualiza su correo.
// ⚠️ Esto mueve el insert en employees fuera de approveRecruitmentRequest —
// sigue exigiendo rol admin/rrhh por RLS (crear_empleados), así que la UI
// debe seguir restringiendo "Marcar como resuelta" a Super Admin mientras
// la solicitud sea un nuevo_ingreso sin employee_id todavía.
// Da de alta al colaborador (o actualiza su correo si ya existía) y resuelve
// su carpeta de Drive, sin tocar `resuelta` — separado de markRequestResolved
// para que el subrol Colaborador pueda confirmar el correo empresarial sin
// tener permiso de RRHH/IT para cerrar la solicitud (ver updateRequestAsColaborador).
export async function confirmEmployeeForRequest(
  requestId: string,
  correoEmpresarial: string,
  confirmedBy: string
): Promise<{ employeeId: string }> {
  const email = correoEmpresarial.trim().toLowerCase()
  if (!email.endsWith('@qudox.io')) {
    throw new Error('El correo empresarial debe ser un correo @qudox.io')
  }

  const { data: req, error: reqError } = await supabase
    .from('recruitment_requests')
    .select('tipo, employee_id, colaborador_full_name, plaza, department_id, dui_pdf_url, recruitment_areas ( label )')
    .eq('id', requestId)
    .single<{
      tipo: string
      employee_id: string | null
      colaborador_full_name: string | null
      plaza: string
      department_id: string | null
      dui_pdf_url: string | null
      recruitment_areas: { label: string } | null
    }>()
  if (reqError || !req) throw reqError ?? new Error('Solicitud no encontrada')
  if (req.tipo === 'nuevo_ingreso' && !isFullNameComplete(req.colaborador_full_name ?? '')) {
    throw new Error('Completa el nombre del colaborador (Nombre Nombre Apellido Apellido) antes de confirmarlo.')
  }

  // El área y el departamento son el mismo catálogo (mismo nombre en ambas
  // tablas) — si la solicitud no trae department_id (p.ej. las creadas antes
  // de sincronizar los catálogos), se resuelve aquí por nombre en vez de
  // dejarlo en null para siempre.
  let departmentId = req.department_id
  if (!departmentId && req.recruitment_areas?.label) {
    const { data: dept } = await supabase
      .from('departments')
      .select('id')
      .ilike('name', req.recruitment_areas.label)
      .maybeSingle<{ id: string }>()
    departmentId = dept?.id ?? null
  }

  let employeeId = req.employee_id

  if (req.tipo === 'nuevo_ingreso' && !employeeId) {
    let created: { id: string }
    try {
      created = await createEmployee({
        full_name: req.colaborador_full_name as string,
        email,
        position: req.plaza,
        department_id: departmentId,
        manager_id: null,
      })
    } catch (err) {
      if (err instanceof Error && err.message.includes('employees_email_key')) {
        throw new Error(`Ya existe un colaborador con el correo ${email}. Usa un correo distinto o revisa en Colaboradores si ya fue dado de alta.`)
      }
      throw err
    }
    employeeId = created.id

    // Carpeta de Drive: solo si ya hay DUI subido — es la señal de que la
    // persona está confirmada. Sin DUI, el colaborador queda dado de alta
    // pero sin carpeta todavía (se crea/enlaza más tarde desde uploadDuiPdf,
    // ver nota ahí). Busca/reusa por nombre — si ya se subió el DUI antes,
    // createEmployeeFolder encuentra esa misma carpeta.
    if (req.dui_pdf_url) {
      try {
        const res = await fetch('/api/employees/create-drive-folder', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fullName: req.colaborador_full_name }),
        })
        if (res.ok) {
          const data = await res.json()
          await updateEmployeeDriveFolder(employeeId, data.webViewLink)
        }
      } catch {
        // Best-effort, mismo criterio que employees/new/page.tsx.
      }
    }
  } else if (employeeId) {
    const { error: empError } = await supabase.from('employees').update({ email }).eq('id', employeeId)
    if (empError) {
      if (empError.message.includes('employees_email_key')) {
        throw new Error(`Ya existe otro colaborador con el correo ${email}.`)
      }
      throw empError
    }
  }

  if (!employeeId) throw new Error('No se pudo resolver el colaborador de esta solicitud')

  const { error } = await supabase
    .from('recruitment_requests')
    .update({ employee_id: employeeId, department_id: departmentId })
    .eq('id', requestId)
  if (error) throw error

  await logEvent(confirmedBy, 'recruitment_employee_confirmed', { requestId, employeeId })

  return { employeeId }
}

// Al resolver se exige el correo empresarial (@qudox.io) real del
// colaborador. Si el flujo nuevo ya pasó por confirmEmployeeForRequest
// (employee_id ya está guardado), esto solo cierra la solicitud. Si no —
// compatibilidad con el flujo viejo de un solo paso—, resuelve el alta aquí
// mismo antes de cerrar.
export async function markRequestResolved(requestId: string, resolvedBy: string, correoEmpresarial: string): Promise<void> {
  const { data: current, error: currentError } = await supabase
    .from('recruitment_requests')
    .select('employee_id')
    .eq('id', requestId)
    .single<{ employee_id: string | null }>()
  if (currentError || !current) throw currentError ?? new Error('Solicitud no encontrada')

  let employeeId = current.employee_id
  if (!employeeId) {
    const confirmed = await confirmEmployeeForRequest(requestId, correoEmpresarial, resolvedBy)
    employeeId = confirmed.employeeId
  }

  // Pedido del cliente: "resuelta" solo se marca una vez generado el
  // contrato -- gate único aquí porque esta función es el único camino
  // real que marca resuelta (equipo IT y BYOD comparten el mismo botón).
  if (employeeId) {
    const { count, error: contractError } = await supabase
      .from('employment_contracts')
      .select('id', { count: 'exact', head: true })
      .eq('employee_id', employeeId)
    if (contractError) throw contractError
    if (!count) throw new Error('Todavía no se ha generado el contrato de este colaborador -- hay que generarlo antes de marcar la solicitud como resuelta.')
  }

  const { error } = await supabase
    .from('recruitment_requests')
    .update({
      resuelta: true,
      resolved_at: new Date().toISOString(),
      resolved_by: resolvedBy,
    })
    .eq('id', requestId)
  if (error) throw error
}

// Edición restringida al subrol Colaborador sobre SU PROPIA solicitud (la que
// ella creó, created_by === employeeId — no confundir con
// recruitment_requests.employee_id, que es el colaborador NUEVO que se está
// contratando y suele ser null mientras está "en revisión"). Reusa
// RecruitmentRequestEditableFields (el mismo tipo de updateRecruitmentRequestFields)
// para no duplicar la forma de los campos "de RRHH". Editable en cualquier
// bucket mientras no esté Resuelta ni Rechazada — incluyendo plaza/área/fecha
// venga vencida o no. El nombre del colaborador es la única excepción: se
// puede escribir mientras siga vacío (la plaza puede registrarse sin persona
// confirmada todavía), pero en cuanto ya tiene un valor guardado, queda
// bloqueado para siempre, ni siquiera un Super Admin lo reabre.
export async function updateRequestAsColaborador(
  requestId: string,
  employeeId: string,
  fields: Partial<RecruitmentRequestEditableFields>
): Promise<void> {
  const { data: req, error: reqError } = await supabase
    .from('recruitment_requests')
    .select('created_by, aprobada, resuelta, colaborador_full_name')
    .eq('id', requestId)
    .single<{
      created_by: string
      aprobada: boolean | null
      resuelta: boolean
      colaborador_full_name: string | null
    }>()
  if (reqError || !req) throw reqError ?? new Error('Solicitud no encontrada')
  if (req.created_by !== employeeId) throw new Error('No tienes permiso para editar esta solicitud')
  if (req.aprobada === false) throw new Error('Esta solicitud fue rechazada — contacta a un Super Admin')
  if (req.resuelta) throw new Error('Esta solicitud ya está resuelta — no se puede editar')
  if ('colaboradorFullName' in fields && req.colaborador_full_name?.trim()) {
    throw new Error('El nombre del colaborador ya no se puede editar una vez guardado.')
  }

  const payload: Record<string, unknown> = {}
  if (fields.plaza !== undefined) payload.plaza = fields.plaza
  if (fields.areaId !== undefined) payload.area_id = fields.areaId
  if (fields.fechaTentativa !== undefined) payload.fecha_tentativa = fields.fechaTentativa ?? null
  if (fields.fechaConfirmada !== undefined) payload.fecha_confirmada = fields.fechaConfirmada
  if (fields.colaboradorFullName !== undefined) payload.colaborador_full_name = fields.colaboradorFullName ?? null
  if (fields.dui !== undefined) payload.dui = fields.dui ?? null
  if (fields.correoPersonal !== undefined) payload.correo_personal = fields.correoPersonal ?? null
  if (fields.comentarios !== undefined) payload.comentarios = fields.comentarios ?? null
  if (fields.justificacionPlaza !== undefined) payload.justificacion_plaza = fields.justificacionPlaza ?? null
  if (fields.salario !== undefined) payload.salario = fields.salario
  if (fields.viaticos !== undefined) payload.viaticos = fields.viaticos
  if (Object.keys(payload).length === 0) return

  const { error } = await supabase.from('recruitment_requests').update(payload).eq('id', requestId)
  if (error) throw error
}

export type RecruitmentRequestEquipoFields = {
  estatusEquipoId?: number
  accesorioAdicionalId?: number
  requerimientoEspecialId?: number
  accesorioDetalle?: string
  fechaEntregaEquipo?: string
  fechaConfirmada?: string
  correoEmpresarialBorrador?: string
}

export async function updateRecruitmentRequestEquipo(id: string, fields: RecruitmentRequestEquipoFields): Promise<void> {
  const payload: Record<string, unknown> = {}
  if (fields.estatusEquipoId !== undefined) payload.estatus_equipo_id = fields.estatusEquipoId
  if (fields.accesorioAdicionalId !== undefined) payload.accesorio_adicional_id = fields.accesorioAdicionalId
  if (fields.requerimientoEspecialId !== undefined) payload.requerimiento_especial_id = fields.requerimientoEspecialId
  if (fields.accesorioDetalle !== undefined) payload.accesorio_detalle = fields.accesorioDetalle
  if (fields.fechaEntregaEquipo !== undefined) payload.fecha_entrega_equipo = fields.fechaEntregaEquipo
  if (fields.fechaConfirmada !== undefined) payload.fecha_confirmada = fields.fechaConfirmada
  if (fields.correoEmpresarialBorrador !== undefined) payload.correo_empresarial_borrador = fields.correoEmpresarialBorrador
  if (Object.keys(payload).length === 0) return

  const { error } = await supabase.from('recruitment_requests').update(payload).eq('id', id)
  if (error) throw error
}

// --- Asignación de equipo/accesorios reales a una solicitud ---

export type UnassignedEquipmentOption = { id: string; device_name: string; device_type: string | null; asset_code: string | null }

// Query propio (no reusar listAllEquipment): esa trae joins de status/empleado
// que aquí no hacen falta, solo equipo libre (employee_id IS NULL). Además
// excluye lo que YA está reservado por otra solicitud vía
// recruitment_requests.equipment_id — antes de que exista employee_id en la
// solicitud (ver confirmEmployeeForRequest), equipment.employee_id todavía no
// se toca, así que sin este filtro el mismo equipo podría elegirse dos veces.
// Solo cuentan solicitudes sin resolver: una solicitud resuelta es historial,
// no una reserva activa — sin `resuelta = false`, un equipo que ya se liberó
// por finiquito (unassignEquipment solo toca equipment.employee_id, nunca el
// equipment_id de la solicitud vieja que lo asignó) queda bloqueado para
// siempre en este picker aunque esté libre de verdad.
export async function listUnassignedEquipment(): Promise<UnassignedEquipmentOption[]> {
  const { data: reservedRows, error: reservedError } = await supabase
    .from('recruitment_requests')
    .select('equipment_id')
    .not('equipment_id', 'is', null)
    .eq('resuelta', false)
    .returns<{ equipment_id: string }[]>()
  if (reservedError) throw reservedError
  const reservedIds = (reservedRows ?? []).map((r) => r.equipment_id)

  let query = supabase.from('equipment').select('id, device_name, device_type, asset_code').is('employee_id', null).is('deleted_at', null)
  if (reservedIds.length > 0) query = query.not('id', 'in', `(${reservedIds.join(',')})`)

  const { data, error } = await query.order('device_name').returns<UnassignedEquipmentOption[]>()
  if (error) throw error
  return data ?? []
}

export type UnassignedAccessoryOption = { id: string; name: string; asset_code: string | null; brand: string | null }

// Mismo criterio que listUnassignedEquipment (mismo motivo: una solicitud
// resuelta es historial, no una reserva activa) — excluye lo ya reservado vía
// recruitment_request_accessories, pero solo de solicitudes sin resolver,
// aunque equipment_accessories.employee_id todavía esté en null.
export async function listUnassignedAccessories(): Promise<UnassignedAccessoryOption[]> {
  const { data: reservedRows, error: reservedError } = await supabase
    .from('recruitment_request_accessories')
    .select('accessory_id, recruitment_requests!inner(resuelta)')
    .eq('recruitment_requests.resuelta', false)
    .returns<{ accessory_id: string }[]>()
  if (reservedError) throw reservedError
  const reservedIds = (reservedRows ?? []).map((r) => r.accessory_id)

  let query = supabase.from('equipment_accessories').select('id, name, asset_code, brand').is('employee_id', null).is('equipment_id', null)
  if (reservedIds.length > 0) query = query.not('id', 'in', `(${reservedIds.join(',')})`)

  const { data, error } = await query.order('name').returns<UnassignedAccessoryOption[]>()
  if (error) throw error
  return data ?? []
}

// Si la solicitud ya tiene employee_id (ver confirmEmployeeForRequest), el
// equipo también se refleja como asignado a ese colaborador en el inventario
// general — para que dashboard/equipment y los contract cards existentes
// (que leen por employee_id) lo vean igual que cualquier otro equipo asignado.
// Limpia justificacion_equipo_propio: asignar equipo real y usar equipo propio
// son mutuamente excluyentes (ver setRequestOwnEquipment).
export async function assignEquipmentToRequest(requestId: string, equipmentId: string): Promise<void> {
  const { data: req, error: reqError } = await supabase
    .from('recruitment_requests')
    .select('employee_id')
    .eq('id', requestId)
    .single<{ employee_id: string | null }>()
  if (reqError || !req) throw reqError ?? new Error('Solicitud no encontrada')

  const { error } = await supabase
    .from('recruitment_requests')
    .update({ equipment_id: equipmentId, justificacion_equipo_propio: null })
    .eq('id', requestId)
  if (error) throw error

  if (req.employee_id) {
    const { error: equipError } = await supabase.from('equipment').update({ employee_id: req.employee_id }).eq('id', equipmentId)
    if (equipError) throw equipError
  }
}

// Antes de soltar el employee_id del equipo hay que confirmar que sigue
// apuntando a ESTA solicitud — si ya se reasignó a otra cosa desde que se
// vinculó aquí, desasignar no debe robárselo a su dueño actual.
export async function unassignEquipmentFromRequest(requestId: string): Promise<void> {
  const { data: req, error: reqError } = await supabase
    .from('recruitment_requests')
    .select('equipment_id, employee_id')
    .eq('id', requestId)
    .single<{ equipment_id: string | null; employee_id: string | null }>()
  if (reqError || !req) throw reqError ?? new Error('Solicitud no encontrada')

  const { error } = await supabase.from('recruitment_requests').update({ equipment_id: null }).eq('id', requestId)
  if (error) throw error

  if (req.equipment_id) {
    const { error: equipError } = await supabase
      .from('equipment')
      .update({ employee_id: null })
      .eq('id', req.equipment_id)
      .eq('employee_id', req.employee_id ?? '')
    if (equipError) throw equipError
  }
}

// El colaborador usará su propio equipo (no se le asigna uno del inventario)
// — limpia cualquier equipo vinculado y guarda la justificación en texto libre.
export async function setRequestOwnEquipment(requestId: string, justificacion: string): Promise<void> {
  await unassignEquipmentFromRequest(requestId)
  const { error } = await supabase
    .from('recruitment_requests')
    .update({ justificacion_equipo_propio: justificacion.trim() || null })
    .eq('id', requestId)
  if (error) throw error
}

export async function assignAccessoryToRequest(requestId: string, accessoryId: string): Promise<void> {
  const { data: req, error: reqError } = await supabase
    .from('recruitment_requests')
    .select('employee_id')
    .eq('id', requestId)
    .single<{ employee_id: string | null }>()
  if (reqError || !req) throw reqError ?? new Error('Solicitud no encontrada')

  const { error } = await supabase.from('recruitment_request_accessories').insert({ request_id: requestId, accessory_id: accessoryId })
  if (error) throw error

  if (req.employee_id) {
    const { error: accError } = await supabase.from('equipment_accessories').update({ employee_id: req.employee_id }).eq('id', accessoryId)
    if (accError) throw accError
  }
}

export async function unassignAccessoryFromRequest(requestId: string, accessoryId: string): Promise<void> {
  const { data: req } = await supabase
    .from('recruitment_requests')
    .select('employee_id')
    .eq('id', requestId)
    .single<{ employee_id: string | null }>()

  const { error } = await supabase
    .from('recruitment_request_accessories')
    .delete()
    .eq('request_id', requestId)
    .eq('accessory_id', accessoryId)
  if (error) throw error

  const { error: accError } = await supabase
    .from('equipment_accessories')
    .update({ employee_id: null })
    .eq('id', accessoryId)
    .eq('employee_id', req?.employee_id ?? '')
  if (accError) throw accError
}

export async function listRequestAccessories(requestId: string): Promise<EmployeeAccessory[]> {
  type Raw = { equipment_accessories: { id: string; name: string; asset_code: string | null; brand: string | null; serial_number: string | null; status_id: number | null; equipment_id: string | null } | null }
  const { data: rows, error } = await supabase
    .from('recruitment_request_accessories')
    .select('equipment_accessories ( id, name, asset_code, brand, serial_number, status_id, equipment_id )')
    .eq('request_id', requestId)
    .returns<Raw[]>()
  if (error) throw error

  const accessories = (rows ?? []).map((r) => r.equipment_accessories).filter((a): a is NonNullable<Raw['equipment_accessories']> => !!a)
  if (accessories.length === 0) return []

  const equipmentIds = [...new Set(accessories.map((a) => a.equipment_id).filter(Boolean))] as string[]
  const [{ data: statuses }, { data: equipmentRows }] = await Promise.all([
    supabase.from('accessory_statuses').select('id, code, label, color').returns<AccessoryStatusRaw[]>(),
    equipmentIds.length > 0
      ? supabase.from('equipment').select('id, device_name').in('id', equipmentIds).returns<{ id: string; device_name: string }[]>()
      : Promise.resolve({ data: [] as { id: string; device_name: string }[] }),
  ])
  const statusMap = new Map((statuses ?? []).map((s) => [s.id, s]))
  const equipmentMap = new Map((equipmentRows ?? []).map((e) => [e.id, e.device_name]))

  return accessories.map((a) => {
    const status = a.status_id ? statusMap.get(a.status_id) : undefined
    return {
      id: a.id,
      name: a.name,
      asset_code: a.asset_code,
      brand: a.brand,
      serial_number: a.serial_number,
      status_label: status?.label ?? 'Funcional',
      status_color: status?.color ?? 'green',
      equipment_id: a.equipment_id,
      equipment_name: a.equipment_id ? equipmentMap.get(a.equipment_id) ?? null : null,
    }
  })
}

// --- Catálogos editables en línea (equipo/accesorios de reclutamiento) ---

function slugifyLabel(label: string): string {
  return (
    label
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || `opcion_${Date.now()}`
  )
}

export async function createRecruitmentEquipmentStatus(label: string): Promise<RecruitmentCatalogOption> {
  const { data, error } = await supabase
    .from('recruitment_equipment_statuses')
    .insert({ code: slugifyLabel(label), label })
    .select('id, code, label')
    .single<RecruitmentCatalogOption>()
  if (error) throw error
  return data
}

export async function createRecruitmentRequirementSet(label: string): Promise<RecruitmentCatalogOption> {
  const { data, error } = await supabase
    .from('recruitment_requirement_sets')
    .insert({ code: slugifyLabel(label), label })
    .select('id, code, label')
    .single<RecruitmentCatalogOption>()
  if (error) throw error
  return data
}

export async function createRecruitmentAccessoryOption(label: string): Promise<RecruitmentCatalogOption> {
  const { data, error } = await supabase
    .from('recruitment_accessory_options')
    .insert({ code: slugifyLabel(label), label })
    .select('id, code, label')
    .single<RecruitmentCatalogOption>()
  if (error) throw error
  return data
}

// --- "Por resolver" forzado a mano (Super Admin) ---

export async function forceRequestPorResolver(requestId: string): Promise<void> {
  const { error } = await supabase.from('recruitment_requests').update({ por_resolver_forzado: true }).eq('id', requestId)
  if (error) throw error
}

export async function unforceRequestPorResolver(requestId: string): Promise<void> {
  const { error } = await supabase.from('recruitment_requests').update({ por_resolver_forzado: false }).eq('id', requestId)
  if (error) throw error
}

// Sube el DUI a la carpeta de Drive del colaborador, identificada SOLO por
// nombre — en "nuevo_ingreso" puede que todavía no exista el employee (la
// plaza se puede registrar sin persona confirmada), así que no hay
// employee_id del cual partir. createEmployeeFolder (llamada por la API
// route cuando no se manda driveFolderUrl) crea la carpeta o reusa una
// existente por nombre exacto. Este es el disparador real de Drive: sin DUI
// subido, confirmEmployeeForRequest nunca crea ni enlaza ninguna carpeta
// (ver nota ahí).
export async function uploadDuiPdf(requestId: string, colaboradorFullName: string, file: File): Promise<{ url: string }> {
  const formData = new FormData()
  formData.append('fullName', colaboradorFullName)
  formData.append('file', file)

  const res = await fetch('/api/recruitment/upload-dui', { method: 'POST', body: formData })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data.error ?? 'No se pudo subir el DUI')
  }
  const { url } = await res.json()

  const { error } = await supabase.from('recruitment_requests').update({ dui_pdf_url: url }).eq('id', requestId)
  if (error) throw error

  // Caso borde: el colaborador ya fue confirmado (employee_id existe) ANTES
  // de que hubiera DUI — confirmEmployeeForRequest se saltó Drive por falta
  // de DUI en ese momento, así que la carpeta nunca se creó ni se enlazó.
  // Ahora que ya hay DUI, se resuelve aquí mismo: por nombre no existe
  // todavía (nadie la creó), create-drive-folder la crea por primera vez, y
  // se enlaza al employee ya existente — mismo patrón que
  // confirmEmployeeForRequest. Best-effort: un fallo en Drive no debe tumbar
  // la subida del DUI, que ya quedó guardada arriba.
  try {
    const { data: req } = await supabase
      .from('recruitment_requests')
      .select('employee_id')
      .eq('id', requestId)
      .single<{ employee_id: string | null }>()
    if (req?.employee_id) {
      const res2 = await fetch('/api/employees/create-drive-folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName: colaboradorFullName }),
      })
      if (res2.ok) {
        const data = await res2.json()
        await updateEmployeeDriveFolder(req.employee_id, data.webViewLink)
      }
    }
  } catch {
    // Best-effort — ver comentario arriba.
  }

  return { url }
}

// --- Contratos laborales (Gestión de Contratos, app 'contratos') — ⚠️ 2026-11-27 ---

export type EmploymentContractRow = {
  id: string
  employee_id: string
  employee_name: string
  employee_email: string
  tipo_contrato: 'estandar' | 'aumento_salarial'
  sexo: 'M' | 'F' | null
  edad: string | null
  estado_familiar: string | null
  profesion: string | null
  domicilio: string | null
  residencia: string | null
  nacionalidad: string | null
  dui: string | null
  dui_expedido_en: string | null
  nit: string | null
  representante_legal_nombre: string | null
  representante_legal_edad: string | null
  plazo_contrato: string | null
  fecha_ingreso: string | null
  cargo_anterior: string | null
  salario_mensual: string | null
  fecha_firma: string | null
  cargo_funciones: RichTextSegment[]
  equipo_detalle: RichTextSegment[]
  accesorios_detalle: RichTextSegment[]
  drive_document_id: string | null
  drive_url: string | null
  // Versionado (2026-12-02): cada regeneración crea un documento nuevo en
  // vez de sobrescribir — version_number identifica cuál es, fecha_ingreso
  // sigue fija (no se toca) y fecha_modificacion es la de la última versión.
  version_number: number
  fecha_modificacion: string | null
  created_by: string
  created_at: string
  updated_by: string | null
  updated_at: string | null
}

type EmploymentContractRaw = Omit<EmploymentContractRow, 'employee_name' | 'employee_email' | 'cargo_funciones' | 'equipo_detalle' | 'accesorios_detalle'> & {
  cargo_funciones: RichTextSegment[] | null
  equipo_detalle: RichTextSegment[] | null
  accesorios_detalle: RichTextSegment[] | null
  employees: { full_name: string; email: string } | null
}

const EMPLOYMENT_CONTRACT_SELECT = `
  id, employee_id, tipo_contrato, sexo, edad, estado_familiar, profesion, domicilio, residencia,
  nacionalidad, dui, dui_expedido_en, nit, representante_legal_nombre, representante_legal_edad,
  plazo_contrato, fecha_ingreso, cargo_anterior, salario_mensual, fecha_firma,
  cargo_funciones, equipo_detalle, accesorios_detalle, drive_document_id, drive_url,
  version_number, fecha_modificacion,
  created_by, created_at, updated_by, updated_at,
  employees!employment_contracts_employee_id_fkey ( full_name, email )
`

function toEmploymentContractRow(row: EmploymentContractRaw): EmploymentContractRow {
  return {
    ...row,
    employee_name: row.employees?.full_name ?? '—',
    employee_email: row.employees?.email ?? '—',
    cargo_funciones: row.cargo_funciones ?? [],
    equipo_detalle: row.equipo_detalle ?? [],
    accesorios_detalle: row.accesorios_detalle ?? [],
  }
}

export async function listEmploymentContracts(): Promise<EmploymentContractRow[]> {
  const { data, error } = await supabase
    .from('employment_contracts')
    .select(EMPLOYMENT_CONTRACT_SELECT)
    .order('created_at', { ascending: false })
    .returns<EmploymentContractRaw[]>()
  if (error) throw error
  return (data ?? []).map(toEmploymentContractRow)
}

export async function getEmploymentContract(id: string): Promise<EmploymentContractRow | null> {
  const { data, error } = await supabase
    .from('employment_contracts')
    .select(EMPLOYMENT_CONTRACT_SELECT)
    .eq('id', id)
    .maybeSingle<EmploymentContractRaw>()
  if (error) throw error
  if (!data) return null
  return toEmploymentContractRow(data)
}

export type EmploymentContractInput = {
  employeeId: string
  tipoContrato: 'estandar' | 'aumento_salarial'
  sexo: 'M' | 'F'
  edad: string
  estadoFamiliar: string
  profesion: string
  domicilio: string
  residencia: string
  nacionalidad: string
  dui: string
  duiExpedidoEn: string
  nit: string
  representanteLegalNombre: string
  representanteLegalEdad: string
  plazoContrato: string
  fechaIngreso: string
  cargoAnterior: string
  salarioMensual: string
  fechaFirma: string
  cargoFunciones: RichTextSegment[]
  equipoDetalle: RichTextSegment[]
  accesoriosDetalle: RichTextSegment[]
  createdBy: string
}

// cargo_nombre (el puesto ACTUAL del colaborador) no es columna de
// employment_contracts — se resuelve en vivo desde employees.position, igual
// que nombre_colaborador desde employees.full_name, para no duplicar un dato
// que ya vive en employees y podría desincronizarse.
async function resolveEmployeeForContract(employeeId: string): Promise<{ fullName: string; cargoNombre: string; driveFolderUrl: string }> {
  const { data, error } = await supabase
    .from('employees')
    .select('full_name, position, drive_folder_url')
    .eq('id', employeeId)
    .single<{ full_name: string; position: string | null; drive_folder_url: string | null }>()
  if (error || !data) throw error ?? new Error('Colaborador no encontrado')

  let driveFolderUrl = data.drive_folder_url
  if (!driveFolderUrl) {
    // Mismo patrón que approveRecruitmentRequest, pero NO best-effort: sin
    // carpeta no hay dónde generar el contrato, así que un fallo aquí debe
    // detener la operación en vez de seguir en silencio.
    const res = await fetch('/api/employees/create-drive-folder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: data.full_name }),
    })
    const folder = await res.json().catch(() => ({}))
    if (!res.ok || !folder.webViewLink) throw new Error(folder.error ?? 'No se pudo crear la carpeta de Drive del colaborador')
    driveFolderUrl = folder.webViewLink as string
    await updateEmployeeDriveFolder(employeeId, driveFolderUrl)
  }

  return { fullName: data.full_name, cargoNombre: data.position ?? '—', driveFolderUrl }
}

// Duplica la extracción de ID de carpeta de extractDriveFolderId
// (lib/google/contracts.ts) a propósito — ver nota de import type al inicio
// del archivo, esa función no se puede importar aquí.
function extractFolderIdFromUrl(url: string): string {
  const match = url.match(/folders\/([a-zA-Z0-9_-]+)/)
  if (!match) throw new Error('No se pudo extraer el ID de carpeta del link de Drive del colaborador')
  return match[1]
}

function buildEmploymentContractTokens(fullName: string, cargoNombre: string, input: EmploymentContractInput): EmploymentContractTokens {
  return {
    nombre_colaborador: fullName,
    sexo: input.sexo === 'M' ? 'Masculino' : 'Femenino',
    edad: input.edad,
    estado_familiar: input.estadoFamiliar,
    profesion: input.profesion,
    domicilio: input.domicilio,
    residencia: input.residencia,
    nacionalidad: input.nacionalidad,
    dui: input.dui,
    dui_expedido_en: input.duiExpedidoEn,
    nit: input.nit,
    representante_legal_nombre: input.representanteLegalNombre,
    representante_legal_edad: input.representanteLegalEdad,
    cargo_nombre: cargoNombre,
    plazo_contrato: input.plazoContrato,
    fecha_ingreso: formatFechaLegalFromIso(input.fechaIngreso),
    cargo_anterior: input.cargoAnterior,
    salario_mensual: input.salarioMensual,
    fecha_firma: formatFechaLegalFromIso(input.fechaFirma),
  }
}

function buildRichBlocks(input: EmploymentContractInput): EmploymentContractRichBlocks {
  return {
    cargo_funciones: input.cargoFunciones,
    equipo_detalle: input.equipoDetalle,
    accesorios_detalle: input.accesoriosDetalle,
  }
}

function employmentContractRowPayload(input: EmploymentContractInput) {
  return {
    employee_id: input.employeeId,
    tipo_contrato: input.tipoContrato,
    sexo: input.sexo,
    edad: input.edad,
    estado_familiar: input.estadoFamiliar,
    profesion: input.profesion,
    domicilio: input.domicilio,
    residencia: input.residencia,
    nacionalidad: input.nacionalidad,
    dui: input.dui,
    dui_expedido_en: input.duiExpedidoEn,
    nit: input.nit,
    representante_legal_nombre: input.representanteLegalNombre,
    representante_legal_edad: input.representanteLegalEdad,
    plazo_contrato: input.plazoContrato,
    fecha_ingreso: input.fechaIngreso,
    cargo_anterior: input.cargoAnterior,
    salario_mensual: input.salarioMensual,
    fecha_firma: input.fechaFirma,
    cargo_funciones: input.cargoFunciones,
    equipo_detalle: input.equipoDetalle,
    accesorios_detalle: input.accesoriosDetalle,
  }
}

export async function createEmploymentContract(input: EmploymentContractInput): Promise<{ id: string }> {
  const employee = await resolveEmployeeForContract(input.employeeId)
  const folderId = extractFolderIdFromUrl(employee.driveFolderUrl)
  const fileName = `Contrato Individual de Trabajo - ${employee.fullName} - Versión 1`

  const res = await fetch('/api/contratos/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sexo: input.sexo,
      destinationFolderId: folderId,
      fileName,
      tokens: buildEmploymentContractTokens(employee.fullName, employee.cargoNombre, input),
      richBlocks: buildRichBlocks(input),
    }),
  })
  const generated = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(generated.error ?? 'No se pudo generar el contrato')

  const { data, error } = await supabase
    .from('employment_contracts')
    .insert({
      ...employmentContractRowPayload(input),
      drive_document_id: generated.id,
      drive_url: generated.webViewLink,
      version_number: 1,
      fecha_modificacion: new Date().toISOString().slice(0, 10),
      created_by: input.createdBy,
    })
    .select('id')
    .single<{ id: string }>()
  if (error) throw error
  return data
}

// Re-edita un contrato ya generado — crea una VERSIÓN NUEVA del documento
// en Drive (2026-12-02: ya no se sobrescribe el anterior, ver
// regenerateEmploymentContractDoc) y actualiza la fila con el nuevo
// drive_document_id/drive_url + version_number/fecha_modificacion.
export async function updateEmploymentContract(id: string, input: EmploymentContractInput): Promise<{ driveUrl: string }> {
  const { data: existing, error: existingError } = await supabase
    .from('employment_contracts')
    .select('drive_document_id, version_number')
    .eq('id', id)
    .single<{ drive_document_id: string | null; version_number: number | null }>()
  if (existingError || !existing) throw existingError ?? new Error('Contrato no encontrado')
  if (!existing.drive_document_id) throw new Error('Este contrato no tiene documento de Drive asociado')

  const employee = await resolveEmployeeForContract(input.employeeId)
  const nextVersion = (existing.version_number ?? 1) + 1
  const fileName = `Contrato Individual de Trabajo - ${employee.fullName} - Versión ${nextVersion}`

  const res = await fetch('/api/contratos/regenerate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      documentId: existing.drive_document_id,
      sexo: input.sexo,
      tokens: buildEmploymentContractTokens(employee.fullName, employee.cargoNombre, input),
      richBlocks: buildRichBlocks(input),
      fileName,
    }),
  })
  const regenerated = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(regenerated.error ?? 'No se pudo regenerar el contrato')

  const { error } = await supabase
    .from('employment_contracts')
    .update({
      ...employmentContractRowPayload(input),
      drive_document_id: regenerated.id,
      drive_url: regenerated.webViewLink,
      version_number: nextVersion,
      fecha_modificacion: new Date().toISOString().slice(0, 10),
      // EmploymentContractInput no trae un actor separado para "quién edita"
      // — se reusa createdBy como el actor de ESTA operación (igual que
      // approveRecruitmentRequest reusa el id de quien aprueba).
      updated_by: input.createdBy,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
  if (error) throw error
  return { driveUrl: regenerated.webViewLink }
}

export type RecruitmentAutofillForContract = {
  tipo: 'nuevo_ingreso' | 'crecimiento_interno' | null
  plaza: string | null
  areaLabel: string | null
  fechaTentativa: string | null
  fechaConfirmada: string | null
  fechaIngreso: string | null
  equipoLabel: string | null
  accesorioLabel: string | null
  dui: string | null
  salario: number | null
  duiPdfUrl: string | null
  correoPersonal: string | null
  comentarios: string | null
  justificacionPlaza: string | null
}

// Autocompletado del formulario "nuevo contrato": trae la solicitud de
// reclutamiento más reciente de este colaborador (ya aprobada por Adriana).
// fechaIngreso prioriza fecha_confirmada (la real) sobre fecha_tentativa.
export async function getLatestRecruitmentDataForEmployee(employeeId: string): Promise<RecruitmentAutofillForContract | null> {
  const { data, error } = await supabase
    .from('recruitment_requests')
    .select(`
      tipo, plaza, fecha_confirmada, fecha_tentativa, dui, salario, dui_pdf_url,
      correo_personal, comentarios, justificacion_plaza,
      recruitment_areas ( label ),
      recruitment_equipment_statuses ( label ),
      recruitment_accessory_options ( label )
    `)
    .eq('employee_id', employeeId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle<{
      tipo: 'nuevo_ingreso' | 'crecimiento_interno'
      plaza: string
      fecha_confirmada: string | null
      fecha_tentativa: string | null
      dui: string | null
      salario: number | null
      dui_pdf_url: string | null
      correo_personal: string | null
      comentarios: string | null
      justificacion_plaza: string | null
      recruitment_areas: { label: string } | null
      recruitment_equipment_statuses: { label: string } | null
      recruitment_accessory_options: { label: string } | null
    }>()
  if (error) throw error
  if (!data) return null

  return {
    tipo: data.tipo,
    plaza: data.plaza,
    areaLabel: data.recruitment_areas?.label ?? null,
    fechaTentativa: data.fecha_tentativa,
    fechaConfirmada: data.fecha_confirmada,
    fechaIngreso: data.fecha_confirmada ?? data.fecha_tentativa,
    equipoLabel: data.recruitment_equipment_statuses?.label ?? null,
    accesorioLabel: data.recruitment_accessory_options?.label ?? null,
    dui: data.dui,
    salario: data.salario,
    duiPdfUrl: data.dui_pdf_url,
    correoPersonal: data.correo_personal,
    comentarios: data.comentarios,
    justificacionPlaza: data.justificacion_plaza,
  }
}

// RLS (política eliminar_contratos_laborales) ya solo lo permite a Super
// Admin — se expone igual para que la UI pueda llamarla; el gate real es la
// policy, aquí no se re-valida el rol.
export async function deleteEmploymentContract(id: string): Promise<void> {
  const { error } = await supabase.from('employment_contracts').delete().eq('id', id)
  if (error) throw error
}
