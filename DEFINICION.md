# Fidelización-Alcer+ — Definición del Proyecto

## Objetivo
Aplicación de fidelización para **Supermercado Alcer** (Av. Garré 626, Carlos Tejedor) centrada en la **gestión de puntos por compra**, **ofertas de descuento**, **catálogo de premios** y **conocimiento de clientes**.

## Identidad Visual (basada en `Alcer.jpg` y `alcer2.jpg`)
- **Logo:** `Alcer.jpg` (triángulo naranja con curva blanca y tipografía **ALCER SUPERMERCADO** en azul rey).
- **Paleta de colores:**
  - **Azul institucional primario:** `#003893` (encabezados, tipografía principal, identidad).
  - **Azul medio secundario:** `#2845B8` (tarjetas destacadas, acentos secundarios).
  - **Naranja institucional (CTA / acción principal):** `#F96302` (botón escanear, badges de puntos, destacados).
  - **Ámbar / Naranja claro:** `#FF9900` (degradados y detalles suaves).
  - **Fondos claros y neutros:** `#FFFFFF` y `#F5F7FA` (alto contraste para lectura cómoda en celulares modestos y códigos QR nítidos).

## Arquitectura y Distribución (1 base web optimizada, 3 vistas)
Una sola base web en **React + Vite** con *code-splitting* por ruta (cada vista descarga solo lo que necesita):
1. **Cliente (`/`)**:
   - **iPhone (iOS):** PWA instalable desde la URL pública.
   - **Android:** APK empaquetado con **Capacitor** (con login de Google mediante Chrome Custom Tabs / plugin nativo, evitando bloqueos de OAuth en WebView).
   - **Onboarding obligatorio al primer ingreso:** Login con Google (solo datos básicos) -> formulario obligatorio (nombre editable, fecha de nacimiento inmodificable tras el alta, género con opción *"Prefiero no responder"*, localidad con sugerencias y normalización automática) -> aceptación **separada y versionada** de **Términos y Condiciones** y **Política de Privacidad**.
   - **Reglas por edad (con interruptor configurable `permitir_menores_13_17`):**
     - Si el interruptor está apagado: solo `18+` (bloquea `< 18` con aviso claro).
     - Si está encendido: `< 13` bloqueado; `13 a 17` con validación de adulto responsable por email (código de 6 dígitos con hash, vencimiento, límite de intentos y reenvíos) y plazo de 72 hs (suma habilitada, canje bloqueado hasta validar; bloqueo tras 72 hs sin perder puntos) + restricción de beneficios marcados como **Solo +18**; `18+` acceso completo.
   - **Pantallas:** Barra superior con saldo y **Perfil** arriba a la derecha; **Escanear puntos** (principal); **Movimientos** (con aviso de puntos próximos a vencer); **Beneficios y Canjes** (ofertas de descuento y catálogo de productos).
2. **Admin (`/admin` — Web común)**:
   - Login con usuario y contraseña (`admin`, precargado en BD y con MFA/TOTP recomendado).
   - **Configuración de puntos (versionada):** conversión pesos -> puntos, redondeo, puntos de bienvenida (primer registro), mínimo para canjear, vencimiento de puntos, vigencia del QR de caja y tope máximo por QR.
   - **Ofertas y Catálogo:** ABM de descuentos por puntos (ej. `1.000.000 pts = 10%`) y productos físicos (ej. `2.000.000 pts = Pava eléctrica`) con stock, estado activo/inactivo y opción **Solo +18**.
   - **Clientes y Auditoría:** búsqueda y filtros por localidad normalizada, franja etaria, género y estado de tutor; historial completo de puntos, canjes, ajustes/reversas con motivo y registro de auditoría.
3. **Caja (`/caja` — Web común)**:
   - Acceso rápido con login simple (`caja1`, `caja2`, `caja3` precargados en BD, escalable a usuarios individuales).
   - **Generar QR (Sumar puntos):** teclado numérico grande, cálculo automático de puntos, 1 solo QR activo por caja con vencimiento corto, código corto de respaldo seguro (8 caracteres sin `0/O` ni `1/I`, máx. 5 intentos) y confirmación en vivo por Supabase Realtime cuando el cliente escanea.
   - **Aceptar Canjes:** escaneo/validación del QR de canje del cliente con pantalla clara de confirmación y descuento atómico de puntos/stock.
   - **Clientes:** consulta rápida de saldo, historial y canjes (buscando por código corto de cliente, nombre o email).

## Suma de puntos (prioridad Opción D, preparada Opción C)
- **Opción D (principal — manual en `/caja`):** el cajero ingresa el importe de la compra y genera un QR único (token opaco, un solo uso, vencimiento corto) para que el cliente escanee y sume los puntos.
- **Opción C (a futuro — integración con Ábaco):** estructura preparada para que, cuando se coordine con el desarrollador de Ábaco, el ticket impreso incluya un QR con `nro_ticket + monto + hash de seguridad` escaneable desde el mismo lector.

## Canje de puntos
- **Reserva al generar QR:** al iniciar un canje desde `/`, se reservan temporalmente los puntos (y el stock si es producto físico) por 15–30 min para evitar dobles canjes simultáneos; al confirmar en `/caja`, el canje se consolida de forma atómica verificando que los lotes no hayan vencido. Las reservas expiradas se liberan automáticamente (por cron y de forma perezosa al iniciar cualquier RPC que toque el saldo).
- **Descuentos en mercadería:** se validan y registran en este sistema y el descuento monetario se aplica aparte en Ábaco.

## Stack tecnológico
- **Frontend:** React + Vite (PWA iOS + APK Android con Capacitor + Web `/caja` y `/admin`) alojado en **Netlify**.
- **Base de datos, Auth, Realtime y Lógica Transaccional:** **Supabase** (PostgreSQL + RLS + RPC `SECURITY DEFINER`).
- **Funciones externas / Emails:** **Netlify Functions** + **Brevo** (plan gratuito).
- **Repositorio y Deploy:** **GitHub** -> **Netlify**.
