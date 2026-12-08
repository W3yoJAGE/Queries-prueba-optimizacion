# Qudox queries playground

Banco de pruebas aislado para modificar `lib/supabase/queries.ts` (copia exacta del repo principal `qudoxdashboardit`) y medir si los cambios (ej. paginar `listEmployees`/`listAllEquipment`/`listAllAccessories`) realmente bajan el consumo de memoria/tiempo en Supabase — sin tocar el proyecto real.

Apunta a la **misma base de datos** (`qudox-dashboard`, mismo `NEXT_PUBLIC_SUPABASE_URL`/`ANON_KEY` del `.env.local` del repo principal) para que las mediciones sean representativas. No se copió `SUPABASE_SERVICE_ROLE_KEY` ni ninguna credencial de Google — este proyecto solo necesita el cliente anónimo.

## Setup

```
npm install
npm run dev
```

Antes de poder iniciar sesión, agrega `http://localhost:3000/auth/callback` a **Authentication → URL Configuration → Redirect URLs** en el dashboard de Supabase del proyecto `qudox-dashboard` (si no está ya). Es un cambio aditivo, no quita nada de lo que ya funciona en producción.

Abre `http://localhost:3000`, inicia sesión con Google (misma cuenta Workspace de siempre) y entra a cualquiera de las 3 páginas de prueba.

## Cómo medir si una modificación mejora algo

Cada página de prueba (`/test/employees`, `/test/equipment`, `/test/accessories`) mide tiempo en el navegador (`performance.now()`), pero el dato que realmente importa es el lado de Postgres. Usa `pg_stat_statements` (ya está instalada en el proyecto) desde el SQL Editor de Supabase:

```sql
-- 1. Resetear contadores antes de la prueba
select pg_stat_statements_reset();

-- 2. Click "Ejecutar" varias veces (5-10) en la página de prueba

-- 3. Leer los números
select calls, rows,
       round(total_exec_time::numeric,1) as total_ms,
       round(mean_exec_time::numeric,2) as mean_ms,
       shared_blks_hit, temp_blks_written
from pg_stat_statements
where query ilike '%employees%'  -- o equipment/accessories según la página
order by total_exec_time desc
limit 10;
```

Compara `mean_ms` y `shared_blks_hit` ANTES vs DESPUÉS de tu cambio (ej. agregar `.range(0, 49)` a la query en `queries.ts`). `shared_blks_hit` dividido entre `calls` es la mejor aproximación a "cuánta memoria/caché toca cada ejecución" — bajar eso es la señal de que la mejora es real, no solo percibida.

## Qué NO está incluido a propósito
- Sin animaciones, sin estilos, sin el resto de páginas del dashboard real — esto es solo para aislar las 3 funciones pesadas.
- Sin `admin.ts` (service role) — las pruebas pasan por las mismas políticas RLS que un usuario real, que es justo lo que se quiere medir.
- `lib/google/contracts.ts` es un stub (solo los 3 tipos que `queries.ts` importa) — las funciones de contratos/Drive de `queries.ts` existen en el archivo pero no se pueden probar aquí sin esas credenciales; no hace falta para este experimento.
