import Link from 'next/link'

export default function Home() {
  return (
    <main>
      <h1>Qudox queries playground</h1>
      <p>Banco de pruebas para medir el impacto en memoria/tiempo de las funciones de <code>lib/supabase/queries.ts</code>.</p>
      <p>Tenés que iniciar sesión con tu cuenta de Qudox antes de probar — las RLS exigen un usuario autenticado real.</p>
      <ul>
        <li><Link href="/login">Iniciar sesión</Link></li>
        <li><Link href="/test/employees">Probar listEmployees()</Link></li>
        <li><Link href="/test/equipment">Probar listAllEquipment()</Link></li>
        <li><Link href="/test/accessories">Probar listAllAccessories()</Link></li>
      </ul>
    </main>
  )
}
