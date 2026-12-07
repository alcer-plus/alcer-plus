# Plan del Módulo de Emails y Novedades (Brevo) — Fidelización-Alcer+

Extensión acotada para incorporar envíos automáticos y campañas desde `/admin` usando **Brevo + Netlify Functions**, sin modificar ni romper el núcleo ya probado de puntos, lotes FIFO, canjes ni RLS.

---

## 1. Tipos de Emails (Separación estricta Transaccional vs. Promocional)

### A. Transaccionales (no requieren suscripción comercial)
1. **Código de adulto responsable (13–17 años):** ya diseñado en Fase 2 (`enviar-codigo-tutor.mjs`).
2. **Mail de bienvenida (nuevo):** se envía una sola vez cuando el cliente completa el onboarding. Incluye logo de Alcer, saludo personalizado, su código de cliente de 6 letras, puntos de bienvenida (si aplican) y cómo sumar puntos en caja.

### B. Promocionales / Novedades (requieren opt-in explícito + baja en 1 clic)
3. **Campaña manual desde `/admin` → nueva pestaña `Emails`:**
   - Redacción simple: **Asunto**, **Mensaje** y tilde opcional **"Incluir bloque con beneficios activos"** (inserta automáticamente las ofertas y productos activos del catálogo).
   - Filtros opcionales de segmentación: **Localidad normalizada**, **Franja etaria** (`18+`) y **Género**.
   - **Vista previa** del correo antes de confirmar + contador exacto de destinatarios alcanzados.
   - Botón **"Enviar prueba a mi email"** (para que el admin revise cómo llega antes de enviarlo a los clientes).
4. **Resumen semanal automático — Todos los LUNES (09:00 hs AR):**
   - Implementado con **Netlify Scheduled Functions** (`0 12 * * 1` UTC = lunes 09:00 hs Argentina).
   - Solo se ejecuta si el interruptor **`resumen_semanal_activo`** está encendido en `/admin` y existe al menos 1 beneficio activo.
   - Idempotencia por semana ISO (`YYYY-WW`) para garantizar que nunca se envíe dos veces el mismo lunes.

---

## 2. Cambios Mínimos al Modelo de Datos (Supabase)

Sin alterar tablas críticas (`saldos`, `movimientos_puntos`, `lotes_puntos`, `canjes`):

1. **Columnas nuevas en `public.perfiles`:**
   - `acepta_marketing boolean NOT NULL DEFAULT false` (editable por el cliente en onboarding y en Perfil).
   - `marketing_actualizado_en timestamptz`.
   - `token_baja_marketing text UNIQUE NOT NULL DEFAULT encode(extensions.gen_random_bytes(16), 'hex')` (token opaco para desuscribirse en 1 clic sin loguearse).
2. **En `public.configuracion_puntos`:**
   - `resumen_semanal_activo boolean NOT NULL DEFAULT false` (interruptor configurable en `/admin` para prender/apagar el envío automático de los lunes).
3. **Nueva tabla `public.campanas_email` (historial de envíos):**
   - `id uuid PRIMARY KEY`, `tipo` (`manual` | `resumen_lunes`), `clave_semana text UNIQUE` (solo para `resumen_lunes`, ej. `'2026-W50'`, evita duplicados), `asunto text`, `cuerpo_texto text`, `incluye_beneficios boolean`, `filtros_json jsonb`, `destinatarios_total int`, `enviados_ok int`, `enviados_error int`, `estado` (`enviando` | `completada` | `parcial` | `error`), `creado_por uuid`, `created_at timestamptz`.
   - RLS: solo lectura para `admin`; escritura exclusiva desde Netlify Functions (`service_role`).
4. **RPC pública para baja en 1 clic:**
   - `public.baja_marketing_por_token(p_token text)` (`SECURITY DEFINER`, `SET search_path = public, pg_temp`, ejecutable por `anon` y `authenticated`): marca `acepta_marketing = false` y `marketing_actualizado_en = now()` usando el token opaco.

---

## 3. Arquitectura de Envío (Netlify Functions + Brevo)

Todas las claves privadas (`BREVO_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `BREVO_SENDER_EMAIL`) viven **únicamente** en variables de entorno de Netlify (nunca en el frontend ni en el APK).

1. **`netlify/functions/enviar-bienvenida.mjs`**:
   - Valida el JWT del cliente; verifica que no se haya enviado antes (o falla silenciosamente sin frenar el registro si Brevo no está configurado).
2. **`netlify/functions/admin-enviar-campana.mjs`**:
   - Valida JWT del usuario y confirma rol `admin` en Supabase antes de procesar nada.
   - Filtra destinatarios: `rol = 'cliente'`, `perfil_completo = true`, `estado_cuenta = 'activa'`, `acepta_marketing = true` y **mayores de 18 años** (menores de 18 excluidos de marketing comercial por precaución legal).
   - **Control de cuota gratuita de Brevo (300 mails/día):** verifica cuántos mails se enviaron en las últimas 24 hs y deja un margen reservado (ej. tope de 250 promocionales/día en plan Free para no bloquear mails transaccionales de bienvenida o tutores).
   - Envía mediante la API transaccional/lotes de Brevo, guarda métricas en `campanas_email` y registra el evento en `auditoria`.
3. **`netlify/functions/resumen-semanal-lunes.mjs`** (Scheduled Function: `0 12 * * 1`):
   - Verifica `resumen_semanal_activo = true` y beneficios activos `> 0`.
   - Aplica la misma lógica de destinatarios suscriptos + idempotencia por `clave_semana` + registro en `campanas_email`.
4. **Ruta frontend `/baja-emails?token=...`**:
   - Pantalla simple que llama a `baja_marketing_por_token` y confirma al cliente que fue dado de baja de correos promocionales (con opción de volver a activarlo desde su Perfil si cambia de idea).

---

## 4. Seguridad, Legal (Ley 25.326) y Entregabilidad

- **Consentimiento libre y separado:** 3° checkbox en onboarding **opcional y destildado por defecto** (*"Quiero recibir ofertas, beneficios y novedades por email"*), modificable en cualquier momento desde el **Perfil**.
- **Menores excluidos de marketing:** los clientes de 13 a 17 años no reciben campañas promocionales ni el resumen semanal.
- **Baja en 1 clic:** todos los mails promocionales incluyen enlace directo `/baja-emails?token=...` y cabecera estándar `List-Unsubscribe`.
- **Anti-doble envío:** bloqueo del botón en UI + verificación en servidor (cooldown mínimo entre campañas manuales e idempotencia semanal para el lunes).
- **Entregabilidad (Anti-Spam):** en pruebas iniciales se puede usar un remitente verificado en Brevo; para producción con envíos masivos se recomienda verificar un dominio propio (SPF, DKIM y DMARC) para evitar carpeta de Spam en Gmail/Hotmail.
- **Límite de timeout en Netlify Functions:** si la base crece por encima de ~200–300 suscriptos, el envío masivo deberá pasar a **Brevo Campaigns API / listas sincronizadas** (una sola llamada a Brevo en vez de un bucle de envíos individuales dentro de la Function).

---

## 5. Orden de Pestañas en `/admin` (con esta incorporación)
`Clientes` → `Ofertas y Catálogo` → `Emails` → `Puntos`
