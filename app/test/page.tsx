import Link from 'next/link'

export default function TestIndex() {
  return (
    <main>
      <h1>Sesión activa</h1>
      <ul>
        <li><Link href="/test/employees">listEmployees()</Link></li>
        <li><Link href="/test/equipment">listAllEquipment()</Link></li>
        <li><Link href="/test/accessories">listAllAccessories()</Link></li>
      </ul>
    </main>
  )
}
