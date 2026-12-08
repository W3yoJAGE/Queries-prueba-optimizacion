'use client'

import { useState } from 'react'
import { supabase } from '@/lib/supabase/client'

// Mismo flow OAuth que app/login/page.tsx del repo principal, sin estilos —
// esto es solo una herramienta de medición, no un producto.
export default function LoginPage() {
  const [loading, setLoading] = useState(false)

  const handleGoogleLogin = async () => {
    setLoading(true)
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: `${window.location.origin}/auth/callback?next=/test` },
    })
    if (error) {
      console.error('Error al iniciar sesión:', error.message)
      setLoading(false)
    }
  }

  return (
    <main>
      <h1>Iniciar sesión</h1>
      <p>
        Necesita que <code>{typeof window !== 'undefined' ? window.location.origin : 'esta URL'}/auth/callback</code> esté en la lista de
        Redirect URLs del proyecto Supabase (Authentication → URL Configuration). Si no está, agrégala ahí primero.
      </p>
      <button onClick={handleGoogleLogin} disabled={loading}>
        {loading ? 'Redirigiendo...' : 'Continuar con Google'}
      </button>
    </main>
  )
}
