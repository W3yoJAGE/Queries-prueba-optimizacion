'use client'

import { useState } from 'react'
import { listAllAccessories } from '@/lib/supabase/queries'

export default function TestAccessories() {
  const [result, setResult] = useState<{ count: number; ms: number } | string | null>(null)
  const [running, setRunning] = useState(false)

  const run = async () => {
    setRunning(true)
    const start = performance.now()
    try {
      const rows = await listAllAccessories()
      setResult({ count: rows.length, ms: performance.now() - start })
    } catch (e) {
      setResult(`Error: ${e instanceof Error ? e.message : String(e)} (¿iniciaste sesión?)`)
    } finally {
      setRunning(false)
    }
  }

  return (
    <main>
      <h1>listAllAccessories()</h1>
      <button onClick={run} disabled={running}>{running ? 'Corriendo...' : 'Ejecutar'}</button>
      {result && (
        <pre style={{ background: '#f4f4f4', padding: 12, marginTop: 12 }}>
          {typeof result === 'string' ? result : `${result.count} filas en ${result.ms.toFixed(1)} ms`}
        </pre>
      )}
    </main>
  )
}
