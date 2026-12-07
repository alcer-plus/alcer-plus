-- ============================================================================
-- Fidelización-Alcer+ — Migración 05: Módulo de Emails, Cola por Lotes y Baja RFC 8058
-- Agrega tablas y RPCs sin alterar tablas críticas (saldos, movimientos, lotes, canjes).
-- ============================================================================

-- 1. Tabla separada de preferencias de marketing (aislada de perfiles para que /caja nunca vea token_baja)
CREATE TABLE IF NOT EXISTS public.preferencias_marketing (
  cliente_id uuid PRIMARY KEY REFERENCES public.perfiles(id) ON DELETE CASCADE,
  acepta_marketing boolean NOT NULL DEFAULT false,
  token_baja text UNIQUE NOT NULL DEFAULT encode(extensions.gen_random_bytes(16), 'hex'),
  bienvenida_enviada_en timestamptz,
  actualizado_en timestamptz NOT NULL DEFAULT now()
);

-- Backfill para clientes ya registrados
INSERT INTO public.preferencias_marketing (cliente_id)
SELECT id FROM public.perfiles WHERE rol = 'cliente'
ON CONFLICT (cliente_id) DO NOTHING;

-- Actualizar trigger de alta para crear también preferencias_marketing automáticamente
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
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

  INSERT INTO public.preferencias_marketing (cliente_id)
  VALUES (NEW.id)
  ON CONFLICT (cliente_id) DO NOTHING;

  RETURN NEW;
END;
$$;

-- 2. Ampliar aceptaciones_legales para registrar altas/bajas verificables de marketing
ALTER TABLE public.aceptaciones_legales
  DROP CONSTRAINT IF EXISTS aceptaciones_legales_tipo_check;

ALTER TABLE public.aceptaciones_legales
  ADD CONSTRAINT aceptaciones_legales_tipo_check
  CHECK (tipo IN ('tyc', 'privacidad', 'marketing_alta', 'marketing_baja'));

-- Permitir múltiples registros históricos de marketing_alta / marketing_baja
ALTER TABLE public.aceptaciones_legales
  DROP CONSTRAINT IF EXISTS aceptaciones_legales_cliente_id_tipo_version_key;

CREATE UNIQUE INDEX IF NOT EXISTS uq_aceptaciones_tyc_privacidad
  ON public.aceptaciones_legales (cliente_id, tipo, version)
  WHERE tipo IN ('tyc', 'privacidad');

-- 3. Interruptor de resumen semanal de los lunes en configuracion_puntos
ALTER TABLE public.configuracion_puntos
  ADD COLUMN IF NOT EXISTS resumen_semanal_activo boolean NOT NULL DEFAULT false;

-- 4. Tablas de campañas y cola por destinatario
CREATE TABLE IF NOT EXISTS public.campanas_email (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tipo text NOT NULL CHECK (tipo IN ('manual', 'resumen_lunes')),
  clave_semana text UNIQUE,
  asunto text NOT NULL,
  cuerpo_texto text NOT NULL,
  incluye_beneficios boolean NOT NULL DEFAULT true,
  filtros_json jsonb,
  destinatarios_total integer NOT NULL DEFAULT 0,
  enviados_ok integer NOT NULL DEFAULT 0,
  enviados_error integer NOT NULL DEFAULT 0,
  estado text NOT NULL DEFAULT 'en_cola' CHECK (
    estado IN ('en_cola', 'enviando', 'completada', 'parcial', 'error')
  ),
  creado_por uuid REFERENCES public.perfiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.envios_email (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campana_id uuid NOT NULL REFERENCES public.campanas_email(id) ON DELETE CASCADE,
  cliente_id uuid NOT NULL REFERENCES public.perfiles(id) ON DELETE CASCADE,
  email_destino text NOT NULL,
  nombre_destino text,
  token_baja text NOT NULL,
  estado text NOT NULL DEFAULT 'pendiente' CHECK (
    estado IN ('pendiente', 'enviado', 'error', 'cancelado')
  ),
  intentos integer NOT NULL DEFAULT 0,
  ultimo_error text,
  enviado_en timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (campana_id, cliente_id)
);

CREATE INDEX IF NOT EXISTS idx_envios_email_pendientes
  ON public.envios_email (created_at ASC)
  WHERE estado = 'pendiente';

CREATE INDEX IF NOT EXISTS idx_envios_email_dia
  ON public.envios_email (enviado_en DESC)
  WHERE estado = 'enviado';

CREATE INDEX IF NOT EXISTS idx_campanas_email_fecha
  ON public.campanas_email (created_at DESC);

-- 5. RLS en las nuevas tablas
ALTER TABLE public.preferencias_marketing ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.campanas_email ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.envios_email ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pref_mkt_select ON public.preferencias_marketing;
CREATE POLICY pref_mkt_select ON public.preferencias_marketing
  FOR SELECT TO authenticated
  USING (cliente_id = auth.uid() OR public.mi_rol() = 'admin');

DROP POLICY IF EXISTS campanas_select ON public.campanas_email;
CREATE POLICY campanas_select ON public.campanas_email
  FOR SELECT TO authenticated
  USING (public.mi_rol() = 'admin');

DROP POLICY IF EXISTS envios_select ON public.envios_email;
CREATE POLICY envios_select ON public.envios_email
  FOR SELECT TO authenticated
  USING (public.mi_rol() = 'admin');

-- 6. RPC: Cliente activa o desactiva consentimiento comercial (con registro verificable)
CREATE OR REPLACE FUNCTION public.cliente_actualizar_marketing(
  p_acepta boolean,
  p_origen text DEFAULT 'perfil'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_tipo text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  INSERT INTO public.preferencias_marketing (cliente_id, acepta_marketing, actualizado_en)
  VALUES (v_uid, COALESCE(p_acepta, false), now())
  ON CONFLICT (cliente_id) DO UPDATE
  SET acepta_marketing = COALESCE(p_acepta, false),
      actualizado_en = now();

  v_tipo := CASE WHEN COALESCE(p_acepta, false) THEN 'marketing_alta' ELSE 'marketing_baja' END;

  INSERT INTO public.aceptaciones_legales (cliente_id, tipo, version)
  VALUES (v_uid, v_tipo, COALESCE(NULLIF(btrim(p_origen), ''), 'perfil') || ':1.0');

  -- Si se dio de baja, cancelar cualquier envío pendiente en cola inmediatamente
  IF NOT COALESCE(p_acepta, false) THEN
    UPDATE public.envios_email
    SET estado = 'cancelado'
    WHERE cliente_id = v_uid AND estado = 'pendiente';
  END IF;

  RETURN jsonb_build_object('ok', true, 'acepta_marketing', COALESCE(p_acepta, false));
END;
$$;

REVOKE ALL ON FUNCTION public.cliente_actualizar_marketing(boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cliente_actualizar_marketing(boolean, text) TO authenticated;

-- 7. RPC pública: Baja inmediata por token opaco (sin exponer datos personales)
CREATE OR REPLACE FUNCTION public.baja_marketing_por_token(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cliente_id uuid;
BEGIN
  IF NULLIF(btrim(COALESCE(p_token, '')), '') IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'token_invalido');
  END IF;

  UPDATE public.preferencias_marketing
  SET acepta_marketing = false,
      actualizado_en = now()
  WHERE token_baja = btrim(p_token)
  RETURNING cliente_id INTO v_cliente_id;

  IF v_cliente_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'token_no_encontrado');
  END IF;

  UPDATE public.envios_email
  SET estado = 'cancelado'
  WHERE cliente_id = v_cliente_id AND estado = 'pendiente';

  INSERT INTO public.aceptaciones_legales (cliente_id, tipo, version)
  VALUES (v_cliente_id, 'marketing_baja', 'enlace_baja:1.0');

  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.baja_marketing_por_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.baja_marketing_por_token(text) TO anon, authenticated;

-- 8. RPC: Admin prende/apaga resumen semanal automático de los lunes
CREATE OR REPLACE FUNCTION public.admin_toggle_resumen_semanal(p_activo boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_cfg_id uuid;
BEGIN
  IF v_uid IS NULL OR public.mi_rol() <> 'admin' THEN
    RAISE EXCEPTION 'Acceso denegado: se requiere rol admin';
  END IF;

  UPDATE public.configuracion_puntos
  SET resumen_semanal_activo = COALESCE(p_activo, false)
  WHERE vigente_hasta IS NULL
  RETURNING id INTO v_cfg_id;

  INSERT INTO public.auditoria (actor_id, rol, accion, entidad, entidad_id, despues_json, motivo)
  VALUES (
    v_uid,
    'admin',
    'toggle_resumen_semanal_lunes',
    'configuracion_puntos',
    v_cfg_id::text,
    jsonb_build_object('resumen_semanal_activo', COALESCE(p_activo, false)),
    'Cambio desde pestaña Emails'
  );

  RETURN jsonb_build_object('ok', true, 'resumen_semanal_activo', COALESCE(p_activo, false));
END;
$$;

REVOKE ALL ON FUNCTION public.admin_toggle_resumen_semanal(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_toggle_resumen_semanal(boolean) TO authenticated;
