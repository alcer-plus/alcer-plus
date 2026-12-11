# Plan Técnico v3 (Final): Modo Pesos Alcer (`$ Alcer`) en Fidelización-Alcer+

*(Versión 3 — cierra el 100% de los hallazgos P0/P1 de Claude y ChatGPT, contrastado contra el esquema real de migraciones 01–09)*

**Objetivo:** Permitir que el administrador elija desde `/admin` si el programa opera en **Sistema de Puntos** o en **Pesos Alcer (`$ Alcer`)**, reutilizando el motor transaccional ya auditado (`saldos`, `lotes_puntos`, `movimientos_puntos`, `canjes`, FIFO y RLS) con garantías completas de integridad contable, concurrencia y transición segura.

---

## 1. Principio arquitectónico y regla de integridad contable

- **Un solo modo activo a la vez** (`configuracion_puntos.modo_programa IN ('puntos', 'pesos_alcer')`).
- **Sin tablas paralelas de saldos:** se reutilizan `saldos`, `lotes_puntos`, `movimientos_puntos` y `canjes`.
- **Unidad histórica obligatoria:** `lotes_puntos` y `movimientos_puntos` incorporan columna `unidad` (`'puntos' | 'pesos_alcer'`) y un trigger `BEFORE INSERT` que la completa automáticamente desde el modo vigente si no viene explícita (cubriendo las 17 inserciones existentes en migraciones 02–08 sin riesgo de olvido, y respetando la unidad explícita en conversiones).
- **Conversión explícita y atómica:** un saldo jamás cambia de significado sin conversión transaccional auditable ni conciliación previa.

---

## 2. Cambios en Base de Datos (Migración `10_modo_pesos_alcer.sql`)

### 2.1 Extensión de `configuracion_puntos` (tabla inmutable por versión)
Columnas nuevas con defaults retrocompatibles:
- `modo_programa text NOT NULL DEFAULT 'puntos' CHECK (modo_programa IN ('puntos', 'pesos_alcer'))`
- `porcentaje_pesos_alcer numeric(5,2) NOT NULL DEFAULT 2.00 CHECK (porcentaje_pesos_alcer >= 0.01 AND porcentaje_pesos_alcer <= 50.00)`
- `redondeo_pesos_alcer text NOT NULL DEFAULT 'abajo' CHECK (redondeo_pesos_alcer IN ('abajo', 'cercano', 'arriba'))`
- `pesos_alcer_bienvenida bigint NOT NULL DEFAULT 0 CHECK (pesos_alcer_bienvenida >= 0)`
- `minimo_pesos_alcer_canje bigint NOT NULL DEFAULT 100 CHECK (minimo_pesos_alcer_canje >= 0)`
- `vencimiento_pesos_alcer_dias integer DEFAULT 90 CHECK (vencimiento_pesos_alcer_dias IS NULL OR vencimiento_pesos_alcer_dias > 0)` *(editable; `NULL` = sin vencimiento)*
- `tope_diario_pesos_alcer bigint CHECK (tope_diario_pesos_alcer IS NULL OR tope_diario_pesos_alcer > 0)` *(por cliente y día calendario `America/Argentina/Buenos_Aires`, editable; `NULL` = sin tope)*

*(Campos compartidos entre ambos modos: `permitir_menores_13_17`, `tope_monto_qr_centavos`, `vigencia_qr_minutos`, `vigencia_reserva_canje_minutos`).*

### 2.2 Unidad histórica en `lotes_puntos`, `movimientos_puntos` y `qr_emisiones`
- **`lotes_puntos`:**
  - `ALTER TABLE public.lotes_puntos ADD COLUMN IF NOT EXISTS unidad text;`
  - Backfill: `UPDATE public.lotes_puntos SET unidad = 'puntos' WHERE unidad IS NULL;`
  - `ALTER TABLE public.lotes_puntos ALTER COLUMN unidad SET NOT NULL;` + `CHECK (unidad IN ('puntos', 'pesos_alcer'))`.
  - Mantener `'agotado'` y agregar `'convertido'` al CHECK de estado:
    `CHECK (estado IN ('activo', 'agotado', 'vencido', 'convertido'))` *(preserva filas existentes en `'agotado'`, columnas reales `puntos_originales` y `movimiento_origen_id`)*.
- **`movimientos_puntos`:**
  - `ALTER TABLE public.movimientos_puntos ADD COLUMN IF NOT EXISTS unidad text;`
  - Backfill a `'puntos'`, `SET NOT NULL`, `CHECK (unidad IN ('puntos', 'pesos_alcer'))`.
- **Trigger `BEFORE INSERT` en `lotes_puntos` y `movimientos_puntos` (`trg_asignar_unidad_vigente`):**
  - Si `NEW.unidad IS NULL`, asigna el `modo_programa` vigente de `configuracion_puntos`. Si `NEW.unidad` viene explícita (ej. durante la conversión atómica), se respeta tal cual.
- **`qr_emisiones`:**
  - `ALTER TABLE public.qr_emisiones ADD COLUMN IF NOT EXISTS modo_programa_emision text NOT NULL DEFAULT 'puntos' CHECK (modo_programa_emision IN ('puntos', 'pesos_alcer'));`
  - `caja_emitir_qr` guarda siempre el `modo_programa` vigente en `modo_programa_emision`.

### 2.3 Extensión de `canjes` (`beneficio_id NULL`) e integridad FIFO
- `ALTER TABLE public.canjes ALTER COLUMN beneficio_id DROP NOT NULL;`
- CHECK: `(snapshot_tipo = 'pesos_alcer' AND beneficio_id IS NULL) OR (snapshot_tipo <> 'pesos_alcer' AND beneficio_id IS NOT NULL)`.
- Confirmado contra el código real: ninguna RPC ni UI hace `INNER JOIN beneficios` sobre `canjes`; las 4 devoluciones de stock ya filtran `WHERE id = v_canje.beneficio_id AND stock IS NOT NULL` (se refuerza con `IF v_canje.beneficio_id IS NOT NULL`).
- **Integridad FIFO de reservas:** `_mantener_saldo_cliente` (migración 06, paso D) ya recalcula `puntos_disponibles = GREATEST(0, sum(lotes activos) - puntos_reservados)` y expira automáticamente reservas sin respaldo si un lote vence durante una reserva abierta. `caja_confirmar_canje` consume los lotes activos en orden FIFO (`vence_en ASC NULLS LAST, created_at ASC`). Así, una reserva de Pesos Alcer cancelada o expirada jamás revive fondos de un lote vencido.

### 2.4 Cálculo exacto sin desbordamiento (`calcular_pesos_alcer`)
- `IMMUTABLE`, `REVOKE ALL FROM PUBLIC, anon; GRANT EXECUTE TO authenticated;`
- Valida `p_monto_centavos > 0 AND p_monto_centavos <= 999999999999` y `p_porcentaje >= 0.01 AND p_porcentaje <= 50.00`.
- Usa aritmética exacta `numeric` sin flotantes ni riesgo de overflow de `bigint`:
  - `v_bps := round(p_porcentaje * 100);` (puntos básicos enteros)
  - `v_exacto := (p_monto_centavos::numeric * v_bps) / 1000000;`
  - `'abajo'` → `floor(v_exacto)::bigint`
  - `'cercano'` (half-up) → `floor(v_exacto + 0.5)::bigint`
  - `'arriba'` → `ceil(v_exacto)::bigint`
- Si resulta `0`, `caja_emitir_qr` devuelve `monto_insuficiente` con mensaje adaptado al modo.

### 2.5 Serialización sin deadlocks ni "sin configuración" (Advisory Lock)
- **Problema resuelto:** `FOR SHARE` sobre `configuracion_puntos WHERE vigente_hasta IS NULL` falla cuando el admin cierra esa fila e inserta una versión nueva, y bloquear `saldos` antes que la config causa deadlock.
- **Regla única en TODAS las RPCs:**
  1. **Primero:** adquirir el lock de configuración a nivel de transacción:
     - Lectores operativos (`caja_emitir_qr`, `cliente_consultar_qr`, `cliente_acreditar_qr`, `completar_onboarding`, `cliente_reservar_canje`, `cliente_reservar_pesos_alcer`, `admin_ajustar_puntos`): **`PERFORM pg_advisory_xact_lock_shared(948272);`** y luego `SELECT * FROM configuracion_puntos WHERE vigente_hasta IS NULL LIMIT 1`.
     - Escritores de configuración/cambio de modo: **`PERFORM pg_advisory_xact_lock(948272);`**.
  2. **Segundo:** recién después ejecutar `_mantener_saldo_cliente` y bloquear `saldos FOR UPDATE`.
  3. **Tercero:** `canjes` → `beneficios` → `lotes_puntos`.
- Orden estrictamente uniforme en todo el sistema (`advisory_config → saldos → canjes → beneficios → lotes`), eliminando tanto deadlocks como la ventana de "sin configuración".

### 2.6 Reemplazo limpio de `admin_actualizar_configuracion` (3 RPCs específicas, sin `COALESCE`)
- `DROP FUNCTION IF EXISTS public.admin_actualizar_configuracion(...)` sobre la firma vieja de 11 parámetros para eliminar sobrecargas expuestas.
- Se reemplaza por **3 RPCs chicas** (`SECURITY DEFINER`, solo rol `admin`, `REVOKE ALL FROM PUBLIC, anon; GRANT EXECUTE TO authenticated;`, todas toman `pg_advisory_xact_lock(948272)`):
  1. **`admin_guardar_config_puntos(...)`**: copia los campos de Pesos Alcer intactos desde `v_actual` y actualiza los de Puntos + `permitir_menores_13_17` (permite setear `dias_vencimiento = NULL` libremente).
  2. **`admin_guardar_config_pesos_alcer(...)`**: copia los campos de Puntos intactos desde `v_actual` y actualiza los de Pesos Alcer + `permitir_menores_13_17` (permite setear `vencimiento_pesos_alcer_dias = NULL` y `tope_diario_pesos_alcer = NULL` libremente).
  3. **`admin_previsualizar_cambio_modo(p_nuevo_modo text)`** (read-only, solo admin, `REVOKE FROM PUBLIC, anon`): devuelve `version_actual`, `clientes_afectados`, `total_unidad_actual`, `total_unidad_nueva`, `canjes_reservados`, `emails_pendientes` y un ejemplo numérico.
  4. **`admin_cambiar_modo_programa(p_nuevo_modo text, p_version_esperada integer, p_cancelar_emails_pendientes boolean DEFAULT false)`**:
     - `SET LOCAL statement_timeout = '60s';`
     - Verifica `v_actual.version = p_version_esperada` (garantiza que se confirma la misma config que se previsualizó).
     - Si hay `canjes` en estado `'reservado'` → rechaza con `canjes_pendientes_en_curso`.
     - Si hay `envios_email` en `('pendiente', 'enviando')`: si `p_cancelar_emails_pendientes = false`, rechaza informando la cantidad; si es `true`, los marca `'cancelado'`.
     - Anula todos los `qr_emisiones` en estado `'pendiente'`.
     - **Conciliación + Conversión atómica** (recorriendo clientes con saldo/lotes ordenados por `cliente_id ASC`):
       - Ejecuta `_mantener_saldo_cliente(v_cli_id)` y bloquea `saldos FOR UPDATE`.
       - **Validación de conciliación obligatoria:** verifica que `puntos_reservados = 0`, que todos los lotes activos pertenezcan a la unidad vieja y que `COALESCE(SUM(lotes activos), 0) = saldos.puntos_disponibles`. Si algún cliente presenta discrepancia, **aborta toda la transacción** (`RAISE EXCEPTION 'inconsistencia_saldo_cliente'`) sin convertir a medias.
       - Convierte cada lote activo usando la fórmula exacta de las reglas vigentes (`Puntos → Pesos Alcer` o `Pesos Alcer → Puntos`). Para lotes chicos con `puntos_restantes > 0` cuyo cálculo con `'abajo'` daría `0`, aplica `GREATEST(1, nuevo_monto)` para no perder saldo positivo del cliente.
       - Marca lote viejo como `estado = 'convertido', puntos_restantes = 0` + movimiento `ajuste` negativo en unidad vieja (motivo `'Conversión por cambio de modo'`).
       - Inserta lote nuevo (`puntos_originales`, `puntos_restantes`, `movimiento_origen_id`, `unidad` nueva, conservando el `vence_en` original) + movimiento `ajuste` positivo en unidad nueva.
       - Actualiza `saldos.puntos_disponibles` con la suma exacta de los lotes nuevos.
     - Inserta la nueva versión de `configuracion_puntos` y registra tasa, totales y `clientes_afectados` en `auditoria`.

### 2.7 Validación de QR y tope diario real en `cliente_acreditar_qr`
- `cliente_consultar_qr` y `cliente_acreditar_qr` adquieren `pg_advisory_xact_lock_shared(948272)` y verifican `v_qr.modo_programa_emision = v_config.modo_programa`; si difieren, rechazan con `qr_modo_distinto`.
- En modo `pesos_alcer`, dentro del `FOR UPDATE` sobre `saldos` (serializado por cliente):
  - Si `tope_diario_pesos_alcer IS NOT NULL`, suma `COALESCE(SUM(puntos), 0)` de `movimientos_puntos` donde `cliente_id = v_uid`, `tipo IN ('compra_caja', 'compra_abaco')`, `unidad = 'pesos_alcer'` y `(created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date = (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date`.
  - Si ya alcanzó el tope → rechaza con `tope_diario_alcanzado`.
  - Si el QR excede el remanente del día → acredita el monto truncado al tope, registra el motivo (`'Tope diario aplicado'`) y retorna `tope_parcial: true` para informar claramente en pantalla al cliente y a caja.

### 2.8 Nueva RPC: `cliente_reservar_pesos_alcer(p_monto_pesos bigint)`
- `SECURITY DEFINER`, `SET search_path = public, extensions, pg_temp`.
- `REVOKE ALL FROM PUBLIC, anon; GRANT EXECUTE TO authenticated;`
- Orden estricto:
  1. Valida `rol = 'cliente'`, `perfil_completo`, `estado_cuenta = 'activa'`, y si `edad < 18` exige `autorizaciones_tutor.estado = 'aprobada'`.
  2. `PERFORM pg_advisory_xact_lock_shared(948272);` y lee `configuracion_puntos` vigente; exige `modo_programa = 'pesos_alcer'`.
  3. Valida `p_monto_pesos > 0` y `p_monto_pesos >= minimo_pesos_alcer_canje`.
  4. `PERFORM public._mantener_saldo_cliente(v_uid);`
  5. Bloquea `saldos FOR UPDATE`, valida `puntos_disponibles >= p_monto_pesos`, mueve a `puntos_reservados` e inserta en `canjes` (`beneficio_id = NULL`, `snapshot_tipo = 'pesos_alcer'`, `snapshot_titulo = 'Canje de $ ' || p_monto_pesos || ' Alcer'`, `puntos_usados = p_monto_pesos`).
- `cliente_reservar_canje` sigue el mismo orden (`advisory_xact_lock_shared` primero) y rechaza con `modo_no_habilitado` si `modo_programa <> 'puntos'`.

---

## 3. Regla en Caja, Frontend, Emails, APK y Legal

- **Caja (`/caja`):** primero aceptar canje de Pesos Alcer → luego emitir QR solo por el **neto pagado** (aviso visible en pantalla). Vista previa exacta, rama `pesos_alcer` en `CajaCanjesTab.jsx`, formato por unidad histórica en `CajaClientesTab.jsx`.
- **Admin (`/admin`):** pestaña `Puntos` → `Configuración` (selector de modo + modal de preview con `admin_previsualizar_cambio_modo` + check compartido 13–17 + subpestañas `Configuración Puntos` y `Pesos Alcer`). En `Ofertas y Catálogo`, banner informativo en modo Pesos Alcer; Promos de portada siguen activas en ambos modos.
- **Cliente (`/`):** textos y unidades dinámicos según el modo del servidor (y por `unidad` histórica en `Mis movimientos`). En `pesos_alcer`, tarjeta *"Tus pesos disponibles"* y pestaña derecha *"Usar pesos"* (monto libre o *"Usar todo mi saldo"*).
- **Emails:** formateador según `modo_programa` en todas las functions; en `pesos_alcer` no se adjuntan premios de puntos ni corre el resumen semanal de beneficios de puntos.
- **APK y T&C v1.1 (tareas explícitas de implementación):** el APK definitivo se compilará **después** de implementar Pesos Alcer (hoy no está distribuido a clientes), y `LegalModal.jsx` + `completar_onboarding` se actualizan a T&C `v1.1` contemplando ambos modos.

---

## 4. Suite de pruebas automatizadas (`scripts/test-pesos-alcer.mjs`)

1. Cálculo exacto `calcular_pesos_alcer` (1%, 2%, 3%, 3 redondeos, compra chica = 0, límites máximos sin overflow).
2. Migración aplicada limpiamente con lotes existentes en estado `'agotado'`.
3. Tope diario con `compra_caja` (hora AR), acreditación parcial y dos acreditaciones simultáneas compitiendo por el último remanente del tope.
4. Bloqueo cruzado entre `cliente_reservar_canje` y `cliente_reservar_pesos_alcer`.
5. Reserva, confirmación FIFO, cancelación y expiración con `beneficio_id IS NULL` (sin tocar stock) + caso de lote vencido durante reserva abierta.
6. Dos reservas simultáneas sobre el mismo saldo (sin doble gasto).
7. Cambio de modo concurrente con reserva / QR pendiente: sin deadlocks y sin error "sin configuración".
8. QR emitido en `puntos` rechazado tras cambio a `pesos_alcer` (`qr_modo_distinto` usando `modo_programa_emision`).
9. Conversión atómica Puntos ↔ Pesos Alcer preservando `vence_en`, `unidad` histórica, mínimo 1 unidad en lotes chicos, y aborto completo ante saldo inconsistente.
10. Guardar `Configuración Puntos` estando en `pesos_alcer` conserva el modo, y volver `tope_diario_pesos_alcer` y `vencimiento_pesos_alcer_dias` a `NULL` funciona.
11. Verificar que todo `INSERT` en `lotes_puntos` y `movimientos_puntos` en modo `pesos_alcer` graba `unidad = 'pesos_alcer'`.
12. Verificar `DROP FUNCTION` de la firma vieja de `admin_actualizar_configuracion`, `REVOKE` a `anon` en todas las funciones nuevas, bloqueo de menor 13–17 sin tutor aprobado, y bloqueo/cancelación controlada con canjes reservados o emails pendientes.
