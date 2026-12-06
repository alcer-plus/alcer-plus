# Plan de Implementación — Fidelización-Alcer+

Plan consolidado (incorporando auditorías técnicas, de seguridad, modelo de datos y UX) para las 3 vistas (`/`, `/caja`, `/admin`), priorizando el **QR generado en caja (Opción D)** y dejando la arquitectura preparada para conectar el **QR en ticket de Ábaco (Opción C)** a futuro.

---

## 1. Identidad Visual (desde `Alcer.jpg` y `alcer2.jpg`)

- **Logo oficial:** `Alcer.jpg` (ALCER SUPERMERCADO).
- **Paleta institucional:**
  - **Primario (Azul Alcer):** `#003893` (encabezados, navegación, títulos).
  - **Secundario (Azul vibrante):** `#2845B8` (tarjetas de saldo, paneles destacados).
  - **Acento / CTA (Naranja Alcer):** `#F96302` (botón principal de escanear, etiquetas de puntos, confirmaciones).
  - **Acento suave (Ámbar):** `#FF9900` (degradados y detalles).
  - **Fondos neutros:** `#FFFFFF` y `#F5F7FA` (alto contraste para lectura cómoda en celulares modestos, personas mayores y lectura rápida de QR).

---

## 2. Arquitectura, Stack y Optimización

Una sola base web en **React + Vite** desplegada en **Netlify**, con *code-splitting* por ruta para que el cliente (`/`) no descargue código de `/caja` ni `/admin`:

| Componente | Tecnología | Responsabilidad |
| :--- | :--- | :--- |
| **Frontend Cliente (`/`)** | React + Vite -> **PWA (iOS)** + **APK con Capacitor (Android)** | Interfaz liviana, cámara (`qr-scanner`, compatible con iOS Safari y Android gama baja). |
| **Frontend Operativo (`/caja`, `/admin`)** | Web común en **Netlify** | Pantallas de alta velocidad para caja y panel de gestión para admin. |
| **Base de datos, Auth y Realtime** | **Supabase** (PostgreSQL + Auth + RLS + Realtime) | Almacenamiento, sesiones, permisos por fila y confirmación en vivo en `/caja`. |
| **Lógica transaccional crítica** | **PostgreSQL RPC (`SECURITY DEFINER`)** | Acreditación de puntos, lotes FIFO, reservas, canjes, stock e idempotencia en una sola transacción atómica. |
| **Servicios externos / Emails** | **Netlify Functions** + **Brevo** | Envío de códigos a tutores, rate limiting y tareas con claves privadas. |
| **Repositorio y Deploy** | **GitHub** -> **Netlify** | Entornos separados (pruebas y producción). |

### Consideraciones técnicas clave desde Fase 0
- **Google OAuth en APK (Capacitor):** Google bloquea OAuth en WebViews comunes; se implementará mediante **Chrome Custom Tabs / plugin nativo de Google Sign-In** con retorno por deep link a la app.
- **Claves y permisos:** `service_role` nunca se expone en el frontend ni en el APK; `rol` y `estado_cuenta` no son editables por el cliente. Todas las RPC `SECURITY DEFINER` fijan `SET search_path = public, pg_temp`, revocan permisos públicos, toman el usuario exclusivamente desde `auth.uid()` (nunca del frontend) y actualizan `saldos`, `lotes_puntos` y `movimientos_puntos` dentro de la misma transacción.
- **Tipos de datos:** puntos en `bigint` (soporta millones de puntos) e importes en enteros (centavos) para evitar errores de redondeo.
- **Código corto de respaldo seguro (puntos y canjes):** mínimo 8 caracteres con alfabeto sin ambigüedades (sin `0/O` ni `1/I`), único entre QRs activos y protegido en RPC con máximo 5 intentos fallidos + bloqueo temporal.

---

## 3. Registro, Perfil Obligatorio y Reglas por Edad (`/`)

### Flujo de primer ingreso (Onboarding obligatorio)
1. El cliente toca **"Ingresar con Google"** (solo toma nombre, email e ID; la foto de Google se usa solo si aporta valor visual en confirmación de canje o se minimiza).
2. Si es su primera vez (perfil incompleto), ingresa **obligatoriamente** al formulario de alta antes de operar:
   - **Nombre** (prellenado de Google, **editable**).
   - **Fecha de nacimiento** (**inmodificable** por el cliente una vez guardada; cualquier corrección pasa por `/admin` con auditoría).
   - **Género** (opcional / incluye *"Prefiero no responder"*).
   - **Localidad** (catálogo de localidades de la zona con autocompletado + opción de escritura libre con **normalización automática** sin tildes/mayúsculas para que `CARLOS TEJEDOR`, `carlos tejedor` y `Carlos Tejedor` agrupen igual).
3. Si la fecha de nacimiento indica **13 a 17 años**, se despliegan automáticamente los campos del adulto responsable:
   - **Email del tutor / adulto responsable** (obligatorio; el servidor rechaza que sea igual al email del menor).
   - **Teléfono del tutor** (opcional / minimización de datos).
4. **Abajo del formulario — Dos aceptaciones separadas y versionadas (Ley 25.326 y 24.240):**
   - Checkbox 1: **Términos y Condiciones del programa** (reglas de puntos, vencimientos, devoluciones y edades).
   - Checkbox 2: **Política de Privacidad y tratamiento de datos personales**.

### Reglas según la edad al confirmar (con *feature flag* `permitir_menores_13_17`)
- **Interruptor configurable (`permitir_menores_13_17` en `configuracion_puntos`):** si está apagado, el onboarding bloquea a `< 18` con un aviso claro (permite salir primero solo con `18+` mientras se valida legalmente sin reescribir código); si está encendido, aplica la tabla siguiente:
- **Menor de 13 años (`< 13`):** **No puede usar la app.** Se bloquea el acceso sin guardar datos personales innecesarios (solo el identificador mínimo para evitar reintentos inmediatos).
- **18 años o más (`18+`):** Acceso completo inmediato.
- **De 13 a 17 años (`13–17`):**
  - El servidor envía un **email vía Brevo** al correo del tutor con la declaración de autorización, el detalle de datos tratados y un **código de 6 dígitos** (almacenado con **hash**, nunca en texto plano) + opción de confirmación por enlace.
  - **Seguridad del código:** máximo 5 intentos (con bloqueo temporal), tope de reenvíos (ej. 1 por minuto / 5 por día) y rate limit por IP para evitar abuso de Brevo; cada nuevo código invalida el anterior.
  - **Plazo de 72 horas (calculado por timestamp `now() > plazo_limite_en`):**
    - Durante las 72 hs: el menor puede **sumar puntos** (quedan registrados/pendientes de habilitar canje) y ver movimientos, pero **no puede canjear**. Ve un aviso con horas restantes y accesos para ingresar el código, reenviar el mail o corregir el correo del tutor (con límite de cambios).
    - Pasadas las 72 hs sin validar: la app se **bloquea** en la pantalla de validación (sin borrar los puntos acumulados) hasta solicitar un nuevo código y validarlo.
  - **Una vez validado:** cuenta habilitada (registrando fecha/hora, versión del texto e IP), manteniendo ocultos/bloqueados los beneficios marcados como **Solo +18**.

> **Nota legal recomendada antes de producción:** validar con abogado/contador los textos de TyC y Política de Privacidad, la política de menores (13–17) y si corresponde la inscripción de la base en el Registro Nacional de Bases de Datos (AAIP), además de definir el procedimiento de derechos ARCO (anonimización del perfil conservando el libro contable inmutable).

---

## 4. Alcance y UX Optimizada por Vista

### A. App Pública / Cliente (`/`)
- **Barra superior:** Saldo disponible, aviso de **puntos próximos a vencer** (si aplica) e **ícono de Perfil arriba a la derecha** (código corto de cliente de 6 caracteres, edición de nombre/localidad, estado de validación, TyC/Privacidad y cerrar sesión).
- **Sección 1 — Escanear puntos (Principal):**
  - Botón grande anclado abajo al alcance del pulgar para abrir la cámara.
  - Alternativa de ingresar el **código corto** del QR si falla alguna cámara.
  - Feedback inmediato a pantalla completa (`+X puntos sumados`) + vibración, volviendo sola al inicio.
  - Preparado a futuro para reconocer automáticamente el QR del ticket de Ábaco (Opción C).
- **Sección 2 — Movimientos:**
  - Historial cronológico de puntos (bienvenida, compras, canjes, vencimientos, ajustes) y detalle de lotes próximos a vencer.
- **Sección 3 — Beneficios y Canjes:**
  - **Ofertas de descuento** (ej. `1.000.000 pts = 10%`) y **Catálogo de productos** (ej. `2.000.000 pts = Pava eléctrica`) con indicador de progreso hacia cada premio.
  - Filtra automáticamente beneficios **Solo +18** para menores de 18.
  - Al iniciar un canje (cumpliendo el mínimo configurado), **reserva los puntos y el stock** por 15–30 minutos y genera un **QR de canje** grande con cuenta regresiva. Las reservas vencidas se liberan tanto por cron como de forma perezosa al inicio de cada RPC que toque `saldos`, y al confirmar el canje se vuelve a verificar que los lotes elegidos no hayan vencido durante la reserva.

### B. Vista Caja (`/caja` — Web común ultra ágil)
- Acceso precargado (`caja1`, `caja2`, `caja3`, con tabla `cajas` preparada para pasar a usuarios individuales por cajero si se requiere).
- **Pestaña 1 — Generar QR (Sumar puntos):**
  - Teclado numérico grande, confirmación rápida con `Enter`, cálculo automático según regla vigente y tope máximo configurable por QR.
  - **Un solo QR activo por caja** (generar uno nuevo anula el pendiente anterior).
  - Pantalla de QR grande y alto contraste + cuenta regresiva + **código corto de respaldo**.
  - **Confirmación en vivo por Supabase Realtime** cuando el cliente escanea (`"✔ Juan P. +1.250 pts"`) y retorno automático al teclado.
  - Listado rápido de las últimas operaciones de la caja.
- **Pestaña 2 — Aceptar Canjes:**
  - Escáner directo (o ingreso de código corto).
  - Pantalla de confirmación clara: beneficio/producto, puntos a descontar, nombre del cliente y botón grande **"Aceptar canje"**.
  - Consolidación atómica en servidor (convierte reserva en canje; los descuentos en mercadería se aplican aparte en Ábaco).
- **Pestaña 3 — Clientes (Solo consulta):**
  - Buscador rápido por **código corto de cliente**, nombre o email (índice `pg_trgm`) para ver saldo, historial y canjes (sin exponer fecha de nacimiento innecesariamente ni permitir editar puntos desde caja).

### C. Vista Admin (`/admin` — Web común)
- Acceso precargado (`admin`, con **MFA/TOTP** recomendado desde Supabase Auth).
- **Pestaña 1 — Configuración de Puntos (versionada):**
  - Conversión pesos -> puntos y regla de redondeo.
  - Puntos de bienvenida (primer registro, con índice único para evitar cobros múltiples; `0` para desactivar).
  - Mínimo de puntos para canjear.
  - Días de vencimiento de puntos (por lote FIFO).
  - Vigencia del QR de caja (minutos) y tope máximo de importe/puntos por QR.
- **Pestaña 2 — Ofertas y Catálogo:**
  - ABM de **ofertas de descuento** y **productos físicos** (título, descripción, imagen opcional, puntos requeridos, porcentaje de descuento, stock transaccional, vigencia opcional, **Solo +18**, estado activo/inactivo).
- **Pestaña 3 — Clientes y Auditoría:**
  - Listado con filtros por localidad normalizada, franja etaria (`13–17` / `18+`), género y estado de tutor.
  - Ficha individual con saldo (disponible y reservado), historial completo de movimientos y canjes.
  - **Ajustes / Reversas (devoluciones o errores de importe):** botón para registrar un movimiento compensatorio con **motivo obligatorio** (nunca se borra el historial).
  - **Registro de auditoría** de cambios administrativos.

---

## 5. Modelo de Datos Optimizado (Supabase / PostgreSQL)

1. **`perfiles`**: `id` (Auth), `codigo_cliente` (6 chars único), `rol` (`cliente` | `caja` | `admin`, protegido), `nombre` (editable), `email`, `fecha_nacimiento` (inmodificable por cliente), `genero`, `localidad`, `localidad_normalizada`, `perfil_completo`, `estado_cuenta` (`activa` | `suspendida` | `anonimizada`).
2. **`aceptaciones_legales`**: `id`, `cliente_id`, `tipo` (`tyc` | `privacidad`), `version`, `aceptado_en`, `ip`, `user_agent`.
3. **`autorizaciones_tutor`** (`13–17 años`): `id`, `cliente_id`, `tutor_email`, `tutor_telefono`, `codigo_hash`, `token_enlace_hash`, `intentos`, `reenvios_hoy`, `ultimo_envio_en`, `estado` (`pendiente` | `aprobada` | `expirada` | `revocada`), `plazo_limite_en` (+72 hs), `aprobada_en`, `version_texto`, `ip`, `user_agent`.
4. **`configuracion_puntos`** (versionada): `id`, `version`, `pesos_base`, `puntos_por_base`, `regla_redondeo`, `puntos_bienvenida`, `minimo_puntos_canje`, `dias_vencimiento`, `vigencia_qr_minutos`, `tope_monto_qr_centavos`, `permitir_menores_13_17` (boolean), `vigente_desde`, `vigente_hasta`, `creado_por`.
5. **`saldos`** (precalculado, solo modificable por RPC): `cliente_id` (PK), `puntos_disponibles` (`bigint`), `puntos_reservados` (`bigint`), `updated_at`.
6. **`movimientos_puntos`** (libro mayor **inmutable**, append-only): `id`, `cliente_id`, `tipo` (`bienvenida` | `compra_caja` | `compra_abaco` | `canje` | `vencimiento` | `ajuste` | `reversa`), `puntos` (`bigint` +/-), `monto_centavos`, `referencia_id`, `caja_id`, `configuracion_id`, `motivo`, `idempotency_key` (único), `creado_por`, `created_at`.
7. **`lotes_puntos`** (vencimientos FIFO): `id`, `cliente_id`, `movimiento_origen_id`, `puntos_originales` (`bigint`), `puntos_restantes` (`bigint`), `vence_en`, `estado` (`activo` | `agotado` | `vencido`), `created_at`.
8. **`consumos_lotes`**: `id`, `movimiento_egreso_id`, `lote_id`, `puntos_consumidos` (`bigint`).
9. **`cajas`**: `id`, `codigo` (`caja1`..`caja3`), `usuario_auth_id`, `activa`.
10. **`qr_emisiones`** (Opción D): `id`, `token` (aleatorio >=128 bits, único), `codigo_corto`, `caja_id`, `monto_centavos`, `puntos_calculados` (`bigint`), `configuracion_id`, `estado` (`pendiente` | `usado` | `expirado` | `anulado`), `expira_en`, `usado_por_cliente_id`, `usado_en`, `created_at`.
11. **`beneficios`**: `id`, `tipo` (`oferta_descuento` | `producto_catalogo`), `titulo`, `descripcion`, `puntos_requeridos` (`bigint`), `porcentaje_descuento`, `imagen_url`, `stock`, `solo_mayores_18`, `activo`, `created_at`.
12. **`canjes`**: `id`, `cliente_id`, `beneficio_id`, `snapshot_titulo`, `snapshot_tipo`, `puntos_usados` (`bigint`), `token_qr` (único), `codigo_corto`, `estado` (`reservado` | `validado` | `expirado` | `cancelado` | `revertido`), `expira_en`, `validado_por_caja_id`, `validado_en`, `created_at`.
13. **`auditoria`** (append-only): `id`, `actor_id`, `rol`, `accion`, `entidad`, `entidad_id`, `antes_json`, `despues_json`, `motivo`, `created_at`.
14. *(Fase futura — Opción C)* **`tickets_abaco`**: `id`, `nro_ticket` (único), `monto_centavos`, `hash_recibido`, `cliente_id`, `puntos`, `created_at`.

### Índices clave para rendimiento
- `movimientos_puntos`: `(cliente_id, created_at DESC)` y único parcial `(tipo, referencia_id)`.
- `lotes_puntos`: `(cliente_id, vence_en)` donde `puntos_restantes > 0`.
- `qr_emisiones`: único `(token)`, `(caja_id, created_at DESC)`, parcial `estado = 'pendiente'`.
- `canjes`: único `(token_qr)`, `(cliente_id, created_at DESC)`, `(estado, expira_en)`.
- `perfiles`: único `(email)`, único `(codigo_cliente)`, `(localidad_normalizada)`, `pg_trgm` en `nombre`.
- `autorizaciones_tutor`: `(cliente_id, estado)`.

---

## 6. Fases de Implementación

- **Fase 0 — Infraestructura, Seguridad y Base de Datos:**
  - Cuenta/proyectos en GitHub, Netlify, Supabase (pruebas y producción) y Brevo.
  - Esquema completo de tablas, índices, políticas RLS y cuentas precargadas (`admin`, `caja1..3`).
  - Implementación y tests de concurrencia/seguridad enfocados primero en las **RPC de Fase 1** (onboarding, bienvenida, emisión/escaneo de QR de caja, lotes FIFO y saldos).
  - Configuración base de React + Vite con identidad visual Alcer (`Alcer.jpg`, paleta azul/naranja) y *code-splitting* por ruta.
- **Fase 1 — Núcleo de Puntos y QR en Caja (Opción D):**
  - `/admin`: configuración versionada de puntos.
  - `/caja`: teclado numérico rápido, generación de QR (1 activo por caja) y confirmación en vivo con Realtime.
  - `/`: Google Login + onboarding obligatorio (perfil + TyC y Privacidad separados + bloqueo `<13`) + puntos de bienvenida + escáner QR + saldo/lotes + movimientos.
- **Fase 2 — Validación de Tutores (13–17 / 72 hs) y Gestión de Clientes:**
  - Envío por Brevo (hash de código + enlace + rate limit), plazo de 72 hs (suma habilitada, canje bloqueado, bloqueo al vencer).
  - `/admin`: clientes con filtros de segmentación, ajustes/reversas con motivo y auditoría.
  - `/caja`: pestaña de consulta rápida de clientes.
- **Fase 3 — Ofertas, Catálogo y Aceptación de Canjes:**
  - RPCs transaccionales de reserva, liberación automática/perezosa de reservas vencidas, re-chequeo de lotes, confirmación de canje y control de stock (con sus tests de concurrencia).
  - `/admin`: ABM de ofertas y catálogo (stock + Solo +18).
  - `/`: beneficios con reserva temporal de puntos/stock y generación de QR de canje.
  - `/caja`: pestaña **Aceptar Canjes** con confirmación atómica.
- **Fase 4 — PWA (iOS) + APK Capacitor (Android) y Pruebas Reales:**
  - Manifest/iconos PWA con `Alcer.jpg`, empaquetado APK con Capacitor + OAuth nativo/Custom Tabs, pruebas reales de cámara en iOS y Android gama baja, y puesta en producción.
- **Fase 5 (Futuro — Ábaco):**
  - Integración del QR impreso en ticket (`tickets_abaco`) sobre el mismo escáner.
