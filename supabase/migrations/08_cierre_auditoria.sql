-- ============================================================================
-- Fidelización-Alcer+ — Migración 08: Cierre final de auditoría
-- 1) Bloquea reintento de onboarding si estado_cuenta <> 'activa' (<13)
-- 2) Quita acceso SELECT directo de caja a saldos, movimientos_puntos y canjes
-- 3) Agrega RPC caja_ver_movimientos_cliente controlada
-- 4) Serializa cupo diario en srv_reclamar_lote_emails con advisory lock
-- ============================================================================

-- 1. Bloquear reintento de onboarding si la cuenta ya fue bloqueada (<13 o suspendida)
CREATE OR REPLACE FUNCTION public.completar_onboarding(
  p_nombre text,
  p_fecha_nacimiento date,
  p_genero text,
  p_localidad text,
  p_version_tyc text,
  p_version_privacidad text,
  p_acepta_tyc boolean,
  p_acepta_privacidad boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_perfil public.perfiles%ROWTYPE;
  v_config public.configuracion_puntos%ROWTYPE;
  v_edad integer;
  v_localidad_limpia text;
  v_mov_id uuid;
  v_vence_en timestamptz;
  v_bienvenida_acreditada bigint := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  SELECT * INTO v_perfil
  FROM public.perfiles
  WHERE id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Perfil no encontrado';
  END IF;

  IF v_perfil.rol <> 'cliente' THEN
    RAISE EXCEPTION 'Solo los clientes completan el onboarding';
  END IF;

  IF v_perfil.estado_cuenta <> 'activa' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'motivo', CASE WHEN v_perfil.estado_cuenta = 'bloqueada_menor_13' THEN 'menor_13' ELSE 'cuenta_no_activa' END
    );
  END IF;

  IF v_perfil.perfil_completo THEN
    RETURN jsonb_build_object('ok', true, 'ya_completo', true);
  END IF;

  IF COALESCE(p_acepta_tyc, false) = false OR COALESCE(p_acepta_privacidad, false) = false THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'faltan_aceptaciones_legales');
  END IF;

  IF p_fecha_nacimiento IS NULL OR p_fecha_nacimiento > current_date THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'fecha_nacimiento_invalida');
  END IF;

  IF btrim(COALESCE(p_nombre, '')) = '' OR btrim(COALESCE(p_localidad, '')) = '' THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'campos_obligatorios_faltantes');
  END IF;

  v_edad := extract(year FROM age(current_date, p_fecha_nacimiento))::integer;

  SELECT * INTO v_config
  FROM public.configuracion_puntos
  WHERE vigente_hasta IS NULL
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No hay configuración de puntos vigente';
  END IF;

  IF v_edad < 13 THEN
    UPDATE public.perfiles
    SET estado_cuenta = 'bloqueada_menor_13',
        updated_at = now()
    WHERE id = v_uid;

    RETURN jsonb_build_object('ok', false, 'motivo', 'menor_13');
  END IF;

  IF v_edad < 18 AND NOT v_config.permitir_menores_13_17 THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'requiere_18_mas');
  END IF;

  v_localidad_limpia := initcap(regexp_replace(btrim(p_localidad), '\s+', ' ', 'g'));

  UPDATE public.perfiles
  SET nombre = btrim(p_nombre),
      fecha_nacimiento = p_fecha_nacimiento,
      genero = NULLIF(btrim(COALESCE(p_genero, '')), ''),
      localidad = v_localidad_limpia,
      localidad_normalizada = public.normalizar_texto(v_localidad_limpia),
      perfil_completo = true,
      updated_at = now()
  WHERE id = v_uid;

  INSERT INTO public.aceptaciones_legales (cliente_id, tipo, version)
  VALUES
    (v_uid, 'tyc', COALESCE(NULLIF(btrim(p_version_tyc), ''), '1.0')),
    (v_uid, 'privacidad', COALESCE(NULLIF(btrim(p_version_privacidad), ''), '1.0'))
  ON CONFLICT DO NOTHING;

  IF v_edad < 18 THEN
    INSERT INTO public.autorizaciones_tutor (
      cliente_id, tutor_email, codigo_hash, estado,
      plazo_limite_en, codigo_expira_en, version_texto
    )
    VALUES (
      v_uid, '', 'pendiente_envio', 'pendiente',
      now() + interval '72 hours', now(), '1.0'
    );
  END IF;

  IF v_config.puntos_bienvenida > 0 THEN
    v_vence_en := CASE
      WHEN v_config.dias_vencimiento IS NOT NULL
      THEN now() + make_interval(days => v_config.dias_vencimiento)
      ELSE NULL
    END;

    INSERT INTO public.movimientos_puntos (
      cliente_id, tipo, puntos, configuracion_id, motivo, idempotency_key, creado_por
    )
    VALUES (
      v_uid, 'bienvenida', v_config.puntos_bienvenida, v_config.id,
      'Puntos de bienvenida por registro', 'bienvenida:' || v_uid::text, v_uid
    )
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING id INTO v_mov_id;

    IF v_mov_id IS NOT NULL THEN
      INSERT INTO public.lotes_puntos (
        cliente_id, movimiento_origen_id, puntos_originales, puntos_restantes, vence_en
      )
      VALUES (
        v_uid, v_mov_id, v_config.puntos_bienvenida, v_config.puntos_bienvenida, v_vence_en
      );

      UPDATE public.saldos
      SET puntos_disponibles = puntos_disponibles + v_config.puntos_bienvenida,
          updated_at = now()
      WHERE cliente_id = v_uid;

      v_bienvenida_acreditada := v_config.puntos_bienvenida;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'puntos_bienvenida', v_bienvenida_acreditada,
    'requiere_tutor', (v_edad < 18)
  );
END;
$$;

-- 2. Restringir SELECT directo de caja en saldos, movimientos_puntos y canjes
DROP POLICY IF EXISTS saldos_select ON public.saldos;
CREATE POLICY saldos_select ON public.saldos
  FOR SELECT TO authenticated
  USING (cliente_id = auth.uid() OR public.mi_rol() = 'admin');

DROP POLICY IF EXISTS movimientos_select ON public.movimientos_puntos;
CREATE POLICY movimientos_select ON public.movimientos_puntos
  FOR SELECT TO authenticated
  USING (cliente_id = auth.uid() OR public.mi_rol() = 'admin');

DROP POLICY IF EXISTS canjes_select ON public.canjes;
CREATE POLICY canjes_select ON public.canjes
  FOR SELECT TO authenticated
  USING (cliente_id = auth.uid() OR public.mi_rol() = 'admin');

-- 3. RPC controlada para que caja consulte los últimos movimientos de un cliente puntual
CREATE OR REPLACE FUNCTION public.caja_ver_movimientos_cliente(p_cliente_id uuid)
RETURNS TABLE (
  id uuid,
  tipo text,
  puntos bigint,
  monto_centavos bigint,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL OR public.mi_rol() NOT IN ('caja', 'admin') THEN
    RAISE EXCEPTION 'Acceso denegado';
  END IF;

  RETURN QUERY
  SELECT m.id, m.tipo, m.puntos, m.monto_centavos, m.created_at
  FROM public.movimientos_puntos m
  WHERE m.cliente_id = p_cliente_id
  ORDER BY m.created_at DESC
  LIMIT 20;
END;
$$;

REVOKE ALL ON FUNCTION public.caja_ver_movimientos_cliente(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.caja_ver_movimientos_cliente(uuid) TO authenticated;

-- 4. Serializar reserva de cupo diario en srv_reclamar_lote_emails con advisory lock
CREATE OR REPLACE FUNCTION public.srv_reclamar_lote_emails(
  p_limite integer DEFAULT 10,
  p_limite_diario integer DEFAULT 250
)
RETURNS SETOF public.envios_email
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_enviados_hoy integer;
  v_cupo integer;
BEGIN
  -- Serializa la consulta y reserva del cupo diario entre ejecuciones simultáneas
  PERFORM pg_advisory_xact_lock(948271);

  UPDATE public.envios_email
  SET estado = CASE WHEN intentos >= 3 THEN 'error' ELSE 'pendiente' END,
      reclamado_en = NULL
  WHERE estado = 'enviando'
    AND reclamado_en < now() - interval '5 minutes';

  SELECT count(*)::integer INTO v_enviados_hoy
  FROM public.envios_email
  WHERE estado IN ('enviado', 'enviando')
    AND COALESCE(enviado_en, reclamado_en) >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';

  v_cupo := GREATEST(0, p_limite_diario - COALESCE(v_enviados_hoy, 0));
  IF v_cupo <= 0 THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH seleccionados AS (
    SELECT id
    FROM public.envios_email
    WHERE estado = 'pendiente'
      AND intentos < 3
    ORDER BY created_at ASC
    LIMIT LEAST(p_limite, v_cupo)
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.envios_email e
  SET estado = 'enviando',
      reclamado_en = now(),
      intentos = e.intentos + 1
  FROM seleccionados s
  WHERE e.id = s.id
  RETURNING e.*;
END;
$$;

REVOKE ALL ON FUNCTION public.srv_reclamar_lote_emails(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.srv_reclamar_lote_emails(integer, integer) TO service_role;
