-- ============================================================================
-- Fidelización-Alcer+ — Migración 01: Esquema completo, índices, triggers y RLS
-- Idempotente: segura para ejecutar en Supabase SQL Editor
-- ============================================================================

-- 1. Extensiones necesarias
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 2. Funciones auxiliares puras
CREATE OR REPLACE FUNCTION public.normalizar_texto(p_texto text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN p_texto IS NULL THEN NULL
    ELSE lower(
      regexp_replace(
        btrim(
          translate(
            p_texto,
            'áéíóúüñÁÉÍÓÚÜÑàèìòùÀÈÌÒÙ',
            'aeiouunAEIOUUNaeiouAEIOU'
          )
        ),
        '\s+',
        ' ',
        'g'
      )
    )
  END;
$$;

-- Generador de códigos cortos sin ambigüedades (sin 0/O ni 1/I/L)
CREATE OR REPLACE FUNCTION public.generar_codigo_alfanumerico(p_largo integer)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_alfabeto CONSTANT text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_bytes bytea;
  v_resultado text := '';
  v_i integer;
  v_idx integer;
BEGIN
  v_bytes := gen_random_bytes(p_largo);
  FOR v_i IN 0..(p_largo - 1) LOOP
    v_idx := (get_byte(v_bytes, v_i) % length(v_alfabeto)) + 1;
    v_resultado := v_resultado || substr(v_alfabeto, v_idx, 1);
  END LOOP;
  RETURN v_resultado;
END;
$$;

-- 3. Tablas principales

CREATE TABLE IF NOT EXISTS public.perfiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  codigo_cliente text UNIQUE NOT NULL DEFAULT public.generar_codigo_alfanumerico(6),
  rol text NOT NULL DEFAULT 'cliente' CHECK (rol IN ('cliente', 'caja', 'admin')),
  nombre text,
  email text UNIQUE NOT NULL,
  fecha_nacimiento date,
  genero text CHECK (
    genero IS NULL OR genero IN (
      'femenino', 'masculino', 'no_binario', 'otro', 'prefiero_no_responder'
    )
  ),
  localidad text,
  localidad_normalizada text,
  perfil_completo boolean NOT NULL DEFAULT false,
  estado_cuenta text NOT NULL DEFAULT 'activa' CHECK (
    estado_cuenta IN ('activa', 'suspendida', 'anonimizada', 'bloqueada_menor_13')
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.aceptaciones_legales (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cliente_id uuid NOT NULL REFERENCES public.perfiles(id) ON DELETE CASCADE,
  tipo text NOT NULL CHECK (tipo IN ('tyc', 'privacidad')),
  version text NOT NULL,
  aceptado_en timestamptz NOT NULL DEFAULT now(),
  ip text,
  user_agent text,
  UNIQUE (cliente_id, tipo, version)
);

CREATE TABLE IF NOT EXISTS public.autorizaciones_tutor (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cliente_id uuid NOT NULL REFERENCES public.perfiles(id) ON DELETE CASCADE,
  tutor_email text NOT NULL,
  tutor_telefono text,
  codigo_hash text NOT NULL,
  token_enlace_hash text,
  intentos integer NOT NULL DEFAULT 0,
  bloqueado_hasta timestamptz,
  reenvios_hoy integer NOT NULL DEFAULT 1,
  ultimo_envio_en timestamptz NOT NULL DEFAULT now(),
  estado text NOT NULL DEFAULT 'pendiente' CHECK (
    estado IN ('pendiente', 'aprobada', 'expirada', 'revocada')
  ),
  plazo_limite_en timestamptz NOT NULL,
  codigo_expira_en timestamptz NOT NULL,
  aprobada_en timestamptz,
  version_texto text NOT NULL,
  ip text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.configuracion_puntos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version integer NOT NULL UNIQUE,
  pesos_base_centavos bigint NOT NULL CHECK (pesos_base_centavos > 0),
  puntos_por_base bigint NOT NULL CHECK (puntos_por_base > 0),
  regla_redondeo text NOT NULL DEFAULT 'abajo' CHECK (
    regla_redondeo IN ('abajo', 'cercano', 'arriba')
  ),
  puntos_bienvenida bigint NOT NULL DEFAULT 0 CHECK (puntos_bienvenida >= 0),
  minimo_puntos_canje bigint NOT NULL DEFAULT 0 CHECK (minimo_puntos_canje >= 0),
  dias_vencimiento integer CHECK (dias_vencimiento IS NULL OR dias_vencimiento > 0),
  vigencia_qr_minutos integer NOT NULL DEFAULT 5 CHECK (vigencia_qr_minutos BETWEEN 1 AND 60),
  vigencia_reserva_canje_minutos integer NOT NULL DEFAULT 20 CHECK (
    vigencia_reserva_canje_minutos BETWEEN 5 AND 120
  ),
  tope_monto_qr_centavos bigint NOT NULL DEFAULT 50000000 CHECK (tope_monto_qr_centavos > 0),
  permitir_menores_13_17 boolean NOT NULL DEFAULT false,
  vigente_desde timestamptz NOT NULL DEFAULT now(),
  vigente_hasta timestamptz,
  creado_por uuid REFERENCES public.perfiles(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.saldos (
  cliente_id uuid PRIMARY KEY REFERENCES public.perfiles(id) ON DELETE CASCADE,
  puntos_disponibles bigint NOT NULL DEFAULT 0 CHECK (puntos_disponibles >= 0),
  puntos_reservados bigint NOT NULL DEFAULT 0 CHECK (puntos_reservados >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.cajas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo text UNIQUE NOT NULL,
  nombre text NOT NULL,
  usuario_auth_id uuid UNIQUE REFERENCES public.perfiles(id),
  activa boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.movimientos_puntos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cliente_id uuid NOT NULL REFERENCES public.perfiles(id),
  tipo text NOT NULL CHECK (
    tipo IN (
      'bienvenida', 'compra_caja', 'compra_abaco',
      'canje', 'vencimiento', 'ajuste', 'reversa'
    )
  ),
  puntos bigint NOT NULL CHECK (puntos <> 0),
  monto_centavos bigint,
  referencia_id uuid,
  caja_id uuid REFERENCES public.cajas(id),
  configuracion_id uuid REFERENCES public.configuracion_puntos(id),
  motivo text,
  idempotency_key text UNIQUE,
  creado_por uuid REFERENCES public.perfiles(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.lotes_puntos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cliente_id uuid NOT NULL REFERENCES public.perfiles(id),
  movimiento_origen_id uuid NOT NULL REFERENCES public.movimientos_puntos(id),
  puntos_originales bigint NOT NULL CHECK (puntos_originales > 0),
  puntos_restantes bigint NOT NULL CHECK (
    puntos_restantes >= 0 AND puntos_restantes <= puntos_originales
  ),
  vence_en timestamptz,
  estado text NOT NULL DEFAULT 'activo' CHECK (estado IN ('activo', 'agotado', 'vencido')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.consumos_lotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  movimiento_egreso_id uuid NOT NULL REFERENCES public.movimientos_puntos(id),
  lote_id uuid NOT NULL REFERENCES public.lotes_puntos(id),
  puntos_consumidos bigint NOT NULL CHECK (puntos_consumidos > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.qr_emisiones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token text UNIQUE NOT NULL,
  codigo_corto text NOT NULL,
  caja_id uuid NOT NULL REFERENCES public.cajas(id),
  monto_centavos bigint NOT NULL CHECK (monto_centavos > 0),
  puntos_calculados bigint NOT NULL CHECK (puntos_calculados > 0),
  configuracion_id uuid NOT NULL REFERENCES public.configuracion_puntos(id),
  estado text NOT NULL DEFAULT 'pendiente' CHECK (
    estado IN ('pendiente', 'usado', 'expirado', 'anulado')
  ),
  expira_en timestamptz NOT NULL,
  usado_por_cliente_id uuid REFERENCES public.perfiles(id),
  usado_en timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.intentos_codigo (
  cliente_id uuid PRIMARY KEY REFERENCES public.perfiles(id) ON DELETE CASCADE,
  fallidos integer NOT NULL DEFAULT 0,
  bloqueado_hasta timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.beneficios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tipo text NOT NULL CHECK (tipo IN ('oferta_descuento', 'producto_catalogo')),
  titulo text NOT NULL,
  descripcion text,
  puntos_requeridos bigint NOT NULL CHECK (puntos_requeridos > 0),
  porcentaje_descuento numeric(5,2) CHECK (
    porcentaje_descuento IS NULL OR (porcentaje_descuento > 0 AND porcentaje_descuento <= 100)
  ),
  imagen_url text,
  stock integer CHECK (stock IS NULL OR stock >= 0),
  solo_mayores_18 boolean NOT NULL DEFAULT false,
  activo boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.canjes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cliente_id uuid NOT NULL REFERENCES public.perfiles(id),
  beneficio_id uuid NOT NULL REFERENCES public.beneficios(id),
  snapshot_titulo text NOT NULL,
  snapshot_tipo text NOT NULL,
  snapshot_porcentaje_descuento numeric(5,2),
  puntos_usados bigint NOT NULL CHECK (puntos_usados > 0),
  token_qr text UNIQUE NOT NULL,
  codigo_corto text NOT NULL,
  estado text NOT NULL DEFAULT 'reservado' CHECK (
    estado IN ('reservado', 'validado', 'expirado', 'cancelado', 'revertido')
  ),
  expira_en timestamptz NOT NULL,
  validado_por_caja_id uuid REFERENCES public.cajas(id),
  validado_en timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.auditoria (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid REFERENCES public.perfiles(id),
  rol text NOT NULL,
  accion text NOT NULL,
  entidad text NOT NULL,
  entidad_id text,
  antes_json jsonb,
  despues_json jsonb,
  motivo text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Preparada para Fase 5 (integración futura con Ábaco)
CREATE TABLE IF NOT EXISTS public.tickets_abaco (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nro_ticket text UNIQUE NOT NULL,
  monto_centavos bigint NOT NULL CHECK (monto_centavos > 0),
  hash_recibido text NOT NULL,
  cliente_id uuid NOT NULL REFERENCES public.perfiles(id),
  puntos bigint NOT NULL CHECK (puntos > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 4. Índices de rendimiento y unicidad

CREATE UNIQUE INDEX IF NOT EXISTS uq_configuracion_vigente
  ON public.configuracion_puntos ((true))
  WHERE vigente_hasta IS NULL;

CREATE INDEX IF NOT EXISTS idx_perfiles_localidad_norm
  ON public.perfiles (localidad_normalizada);

CREATE INDEX IF NOT EXISTS idx_perfiles_estado_cuenta
  ON public.perfiles (estado_cuenta);

CREATE INDEX IF NOT EXISTS idx_perfiles_nombre_trgm
  ON public.perfiles USING gin (nombre gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_movimientos_cliente_fecha
  ON public.movimientos_puntos (cliente_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_movimientos_tipo_referencia
  ON public.movimientos_puntos (tipo, referencia_id)
  WHERE referencia_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_movimientos_bienvenida_cliente
  ON public.movimientos_puntos (cliente_id)
  WHERE tipo = 'bienvenida';

CREATE INDEX IF NOT EXISTS idx_lotes_cliente_vence
  ON public.lotes_puntos (cliente_id, vence_en NULLS LAST)
  WHERE puntos_restantes > 0 AND estado = 'activo';

CREATE INDEX IF NOT EXISTS idx_qr_emisiones_caja_fecha
  ON public.qr_emisiones (caja_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_qr_emisiones_pendientes
  ON public.qr_emisiones (expira_en)
  WHERE estado = 'pendiente';

CREATE UNIQUE INDEX IF NOT EXISTS uq_qr_emisiones_codigo_activo
  ON public.qr_emisiones (codigo_corto)
  WHERE estado = 'pendiente';

CREATE INDEX IF NOT EXISTS idx_canjes_cliente_fecha
  ON public.canjes (cliente_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_canjes_estado_expira
  ON public.canjes (estado, expira_en);

CREATE UNIQUE INDEX IF NOT EXISTS uq_canjes_codigo_reservado
  ON public.canjes (codigo_corto)
  WHERE estado = 'reservado';

CREATE INDEX IF NOT EXISTS idx_autorizaciones_cliente_estado
  ON public.autorizaciones_tutor (cliente_id, estado);

CREATE INDEX IF NOT EXISTS idx_beneficios_activo_tipo
  ON public.beneficios (activo, tipo);

CREATE INDEX IF NOT EXISTS idx_auditoria_entidad
  ON public.auditoria (entidad, entidad_id, created_at DESC);

-- 5. Triggers de integridad e inmutabilidad

-- Libro mayor y auditoría son append-only (no se editan ni borran)
CREATE OR REPLACE FUNCTION public.bloquear_modificacion_inmutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'La tabla %.% es inmutable (solo se permiten inserciones)', TG_TABLE_SCHEMA, TG_TABLE_NAME;
END;
$$;

DROP TRIGGER IF EXISTS trg_movimientos_inmutable ON public.movimientos_puntos;
CREATE TRIGGER trg_movimientos_inmutable
  BEFORE UPDATE OR DELETE ON public.movimientos_puntos
  FOR EACH ROW EXECUTE FUNCTION public.bloquear_modificacion_inmutable();

DROP TRIGGER IF EXISTS trg_auditoria_inmutable ON public.auditoria;
CREATE TRIGGER trg_auditoria_inmutable
  BEFORE UPDATE OR DELETE ON public.auditoria
  FOR EACH ROW EXECUTE FUNCTION public.bloquear_modificacion_inmutable();

-- Normalización automática de localidad + protección de columnas sensibles en perfiles
CREATE OR REPLACE FUNCTION public.before_update_perfiles()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_es_cliente boolean;
BEGIN
  NEW.updated_at := now();

  IF NEW.localidad IS DISTINCT FROM OLD.localidad THEN
    NEW.localidad_normalizada := public.normalizar_texto(NEW.localidad);
  END IF;

  -- Si hay usuario autenticado y no es admin (es decir, un cliente actualizando su fila):
  IF auth.uid() IS NOT NULL AND OLD.rol = 'cliente' AND current_user IN ('authenticated', 'anon') THEN
    IF NEW.rol IS DISTINCT FROM OLD.rol THEN
      RAISE EXCEPTION 'No tenés permiso para modificar el rol';
    END IF;
    IF NEW.estado_cuenta IS DISTINCT FROM OLD.estado_cuenta THEN
      RAISE EXCEPTION 'No tenés permiso para modificar el estado de cuenta';
    END IF;
    IF NEW.codigo_cliente IS DISTINCT FROM OLD.codigo_cliente THEN
      RAISE EXCEPTION 'No tenés permiso para modificar el código de cliente';
    END IF;
    IF NEW.email IS DISTINCT FROM OLD.email THEN
      RAISE EXCEPTION 'No tenés permiso para modificar el email';
    END IF;
    IF OLD.fecha_nacimiento IS NOT NULL AND NEW.fecha_nacimiento IS DISTINCT FROM OLD.fecha_nacimiento THEN
      RAISE EXCEPTION 'La fecha de nacimiento no puede modificarse una vez registrada';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_perfiles_before_update ON public.perfiles;
CREATE TRIGGER trg_perfiles_before_update
  BEFORE UPDATE ON public.perfiles
  FOR EACH ROW EXECUTE FUNCTION public.before_update_perfiles();

-- Alta automática de perfil + saldo cuando un usuario se registra en Supabase Auth
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_nombre text;
BEGIN
  v_nombre := COALESCE(
    NEW.raw_user_meta_data ->> 'full_name',
    NEW.raw_user_meta_data ->> 'name',
    split_part(NEW.email, '@', 1)
  );

  INSERT INTO public.perfiles (id, email, nombre, rol)
  VALUES (NEW.id, lower(NEW.email), v_nombre, 'cliente')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.saldos (cliente_id, puntos_disponibles, puntos_reservados)
  VALUES (NEW.id, 0, 0)
  ON CONFLICT (cliente_id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();

-- 6. Helpers de rol para RLS (SECURITY DEFINER sin recursión)

CREATE OR REPLACE FUNCTION public.mi_rol()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT rol FROM public.perfiles WHERE id = auth.uid();
$$;

REVOKE ALL ON FUNCTION public.mi_rol() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mi_rol() TO authenticated;

CREATE OR REPLACE FUNCTION public.mi_caja_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT id FROM public.cajas WHERE usuario_auth_id = auth.uid() AND activa = true;
$$;

REVOKE ALL ON FUNCTION public.mi_caja_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mi_caja_id() TO authenticated;

-- 7. Row Level Security (RLS) en todas las tablas

ALTER TABLE public.perfiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.aceptaciones_legales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.autorizaciones_tutor ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.configuracion_puntos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saldos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cajas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.movimientos_puntos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lotes_puntos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consumos_lotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.qr_emisiones ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.intentos_codigo ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.beneficios ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.canjes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auditoria ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tickets_abaco ENABLE ROW LEVEL SECURITY;

-- PERFILES
DROP POLICY IF EXISTS perfiles_select_propio ON public.perfiles;
CREATE POLICY perfiles_select_propio ON public.perfiles
  FOR SELECT TO authenticated
  USING (id = auth.uid() OR public.mi_rol() IN ('admin', 'caja'));

DROP POLICY IF EXISTS perfiles_update_propio ON public.perfiles;
CREATE POLICY perfiles_update_propio ON public.perfiles
  FOR UPDATE TO authenticated
  USING (id = auth.uid() OR public.mi_rol() = 'admin')
  WITH CHECK (id = auth.uid() OR public.mi_rol() = 'admin');

-- ACEPTACIONES LEGALES (lectura propia o admin; escritura solo por RPC)
DROP POLICY IF EXISTS aceptaciones_select ON public.aceptaciones_legales;
CREATE POLICY aceptaciones_select ON public.aceptaciones_legales
  FOR SELECT TO authenticated
  USING (cliente_id = auth.uid() OR public.mi_rol() = 'admin');

-- AUTORIZACIONES TUTOR (lectura propia o admin; escritura solo por RPC/Function)
DROP POLICY IF EXISTS autorizaciones_select ON public.autorizaciones_tutor;
CREATE POLICY autorizaciones_select ON public.autorizaciones_tutor
  FOR SELECT TO authenticated
  USING (cliente_id = auth.uid() OR public.mi_rol() = 'admin');

-- CONFIGURACION PUNTOS (lectura autenticados; escritura solo por RPC de admin)
DROP POLICY IF EXISTS config_select ON public.configuracion_puntos;
CREATE POLICY config_select ON public.configuracion_puntos
  FOR SELECT TO authenticated
  USING (vigente_hasta IS NULL OR public.mi_rol() = 'admin');

-- SALDOS (lectura propia, caja o admin; escritura solo por RPC)
DROP POLICY IF EXISTS saldos_select ON public.saldos;
CREATE POLICY saldos_select ON public.saldos
  FOR SELECT TO authenticated
  USING (cliente_id = auth.uid() OR public.mi_rol() IN ('admin', 'caja'));

-- CAJAS
DROP POLICY IF EXISTS cajas_select ON public.cajas;
CREATE POLICY cajas_select ON public.cajas
  FOR SELECT TO authenticated
  USING (usuario_auth_id = auth.uid() OR public.mi_rol() = 'admin');

-- MOVIMIENTOS PUNTOS (lectura propia, caja o admin; escritura solo por RPC)
DROP POLICY IF EXISTS movimientos_select ON public.movimientos_puntos;
CREATE POLICY movimientos_select ON public.movimientos_puntos
  FOR SELECT TO authenticated
  USING (cliente_id = auth.uid() OR public.mi_rol() IN ('admin', 'caja'));

-- LOTES PUNTOS (lectura propia o admin; escritura solo por RPC)
DROP POLICY IF EXISTS lotes_select ON public.lotes_puntos;
CREATE POLICY lotes_select ON public.lotes_puntos
  FOR SELECT TO authenticated
  USING (cliente_id = auth.uid() OR public.mi_rol() = 'admin');

-- CONSUMOS LOTES (lectura propia o admin)
DROP POLICY IF EXISTS consumos_lotes_select ON public.consumos_lotes;
CREATE POLICY consumos_lotes_select ON public.consumos_lotes
  FOR SELECT TO authenticated
  USING (
    public.mi_rol() = 'admin' OR
    EXISTS (
      SELECT 1 FROM public.movimientos_puntos m
      WHERE m.id = movimiento_egreso_id AND m.cliente_id = auth.uid()
    )
  );

-- QR EMISIONES (cada caja ve SOLO sus propios QRs — también aplica a Realtime; admin ve todos)
DROP POLICY IF EXISTS qr_emisiones_select ON public.qr_emisiones;
CREATE POLICY qr_emisiones_select ON public.qr_emisiones
  FOR SELECT TO authenticated
  USING (caja_id = public.mi_caja_id() OR public.mi_rol() = 'admin');

-- BENEFICIOS (clientes ven activos; admin y caja ven todos)
DROP POLICY IF EXISTS beneficios_select ON public.beneficios;
CREATE POLICY beneficios_select ON public.beneficios
  FOR SELECT TO authenticated
  USING (activo = true OR public.mi_rol() IN ('admin', 'caja'));

DROP POLICY IF EXISTS beneficios_admin_all ON public.beneficios;
CREATE POLICY beneficios_admin_all ON public.beneficios
  FOR ALL TO authenticated
  USING (public.mi_rol() = 'admin')
  WITH CHECK (public.mi_rol() = 'admin');

-- CANJES (cliente ve los suyos; caja y admin ven todos)
DROP POLICY IF EXISTS canjes_select ON public.canjes;
CREATE POLICY canjes_select ON public.canjes
  FOR SELECT TO authenticated
  USING (cliente_id = auth.uid() OR public.mi_rol() IN ('admin', 'caja'));

-- AUDITORIA (solo lectura para admin; escritura por RPC)
DROP POLICY IF EXISTS auditoria_select ON public.auditoria;
CREATE POLICY auditoria_select ON public.auditoria
  FOR SELECT TO authenticated
  USING (public.mi_rol() = 'admin');

-- TICKETS ABACO (solo admin por ahora)
DROP POLICY IF EXISTS tickets_abaco_select ON public.tickets_abaco;
CREATE POLICY tickets_abaco_select ON public.tickets_abaco
  FOR SELECT TO authenticated
  USING (public.mi_rol() = 'admin');

-- 8. Habilitar Supabase Realtime para qr_emisiones (confirmación en vivo en /caja)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'qr_emisiones'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.qr_emisiones;
  END IF;
END $$;

-- 9. Configuración inicial por defecto (versión 1: $1.000 = 100 pts, 0 bienvenida, 18+ por defecto)
INSERT INTO public.configuracion_puntos (
  version,
  pesos_base_centavos,
  puntos_por_base,
  regla_redondeo,
  puntos_bienvenida,
  minimo_puntos_canje,
  dias_vencimiento,
  vigencia_qr_minutos,
  vigencia_reserva_canje_minutos,
  tope_monto_qr_centavos,
  permitir_menores_13_17
)
VALUES (
  1,
  100000,    -- $1.000,00
  100,       -- 100 puntos
  'abajo',
  0,         -- configurable desde /admin
  1000,      -- mínimo para canjear (configurable desde /admin)
  365,       -- vencimiento 365 días (configurable desde /admin)
  5,         -- QR de caja dura 5 minutos
  20,        -- reserva de canje dura 20 minutos
  50000000,  -- tope $500.000 por QR
  false      -- feature flag 13-17 apagado por defecto hasta confirmar con abogado
)
ON CONFLICT (version) DO NOTHING;
