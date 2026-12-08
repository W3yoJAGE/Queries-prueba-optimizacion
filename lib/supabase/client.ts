import { createBrowserClient } from '@supabase/ssr'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error(
    `Faltan variables de entorno de Supabase. URL: ${supabaseUrl ? 'OK' : 'FALTA'}, KEY: ${supabaseAnonKey ? 'OK' : 'FALTA'}. Revisa tu archivo .env.local y reinicia el servidor con npm run dev.`
  )
}

// createBrowserClient (en vez del createClient plano de @supabase/supabase-js)
// guarda la sesión en cookies, no en localStorage — necesario para que
// proxy.ts (server-side) pueda leerla antes de renderizar cualquier página.
export const supabase = createBrowserClient(supabaseUrl, supabaseAnonKey)