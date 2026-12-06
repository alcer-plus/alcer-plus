-- ============================================================================
-- Fidelización-Alcer+ — Migración 02: RPCs transaccionales de Fase 1
-- Todas las funciones SECURITY DEFINER fijan search_path = public, pg_temp,
-- revocan permisos a PUBLIC y usan exclusivamente auth.uid().
-- ============================================================================

-- 1. Cálculo determinístico de puntos
CREATE OR REPLACE FUNCTION public.calcular_puntos(
  p_monto_centavos bigint,
  p_pesos_base_centavos bigint,
  p_puntos_por_base bigint,
  p_regla_redondeo text
)
RETURNS bigint
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_exacto numeric;
BEGIN
  IF p_monto_centavos <= 0 OR p_pesos_base_centavos <= 0 OR p_puntos_por_base <= 0 THEN
    RETURN 0;
  END IF;

  v_exacto := (p_monto_centavos::numeric * p_puntos_por_base::numeric) / p_pesos_base_centavos::numeric;

  IF p_regla_redondeo = 'arriba' THEN
    RETURN ceil(v_exacto)::bigint;
  ELSIF p_regla_redondeo = 'cercano' THEN
    RETURN round(v_exacto)::bigint;
  ELSE
    RETURN floor(v_exacto)::bigint;
  END IF;
END;
$$;

-- 2. Helper interno: liberación perezosa de reservas vencidas + vencimiento de lotes
-- NO se expone a clientes ni a PUBLIC (solo invocada desde RPCs internas).
CREATE OR REPLACE FUNCTION public._mantener_saldo_cliente(p_cliente_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_canje record;
  v_lote record;
  v_total_vencido bigint := 0;
BEGIN
  -- Bloquear fila de saldo del cliente para evitar condiciones de carrera
  PERFORM 1 FROM public.saldos WHERE cliente_id = p_cliente_id FOR UPDATE;

  -- A) Liberar reservas de canjes vencidas
  FOR v_canje IN
    SELECT id, beneficio_id, puntos_usados
    FROM public.canjes
    WHERE cliente_id = p_cliente_id
      AND estado = 'reservado'
      AND expira_en <= now()
    FOR UPDATE
  LOOP
    UPDATE public.canjes
    SET estado = 'expirado'
    WHERE id = v_canje.id;

    UPDATE public.saldos
    SET puntos_reservados = GREATEST(0, puntos_reservados - v_canje.puntos_usados),
        puntos_disponibles = puntos_disponibles + v_canje.puntos_usados,
        updated_at = now()
    WHERE cliente_id = p_cliente_id;

    -- Devolver stock si el beneficio tenía stock finito
    UPDATE public.beneficios
    SET stock = stock + 1,
        updated_at = now()
    WHERE id = v_canje.beneficio_id
      AND stock IS NOT NULL;
  END LOOP;

  -- B) Vencer lotes cuya fecha vence_en ya pasó
  FOR v_lote IN
    SELECT id, puntos_restantes
    FROM public.lotes_puntos
    WHERE cliente_id = p_cliente_id
      AND estado = 'activo'
      AND puntos_restantes > 0
      AND vence_en IS NOT NULL
      AND vence_en <= now()
    ORDER BY vence_en ASC
    FOR UPDATE
  LOOP
    UPDATE public.lotes_puntos
    SET puntos_restantes = 0,
        estado = 'vencido'
    WHERE id = v_lote.id;

    INSERT INTO public.movimientos_puntos (
      cliente_id, tipo, puntos, referencia_id, motivo, idempotency_key
    )
    VALUES (
      p_cliente_id,
      'vencimiento',
      -v_lote.puntos_restantes,
      v_lote.id,
      'Vencimiento automático de lote de puntos',
      'vencimiento:' || v_lote.id::text
    )
    ON CONFLICT (idempotency_key) DO NOTHING;

    v_total_vencido := v_total_vencido + v_lote.puntos_restantes;
  END LOOP;

  IF v_total_vencido > 0 THEN
    UPDATE public.saldos
    SET puntos_disponibles = GREATEST(0, puntos_disponibles - v_total_vencido),
        updated_at = now()
    WHERE cliente_id = p_cliente_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public._mantener_saldo_cliente(uuid) FROM PUBLIC;

-- 3. RPC: Completar onboarding obligatorio del cliente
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

  -- Menor de 13 años: bloquear sin guardar datos personales innecesarios
  IF v_edad < 13 THEN
    UPDATE public.perfiles
    SET estado_cuenta = 'bloqueada_menor_13',
        updated_at = now()
    WHERE id = v_uid;

    RETURN jsonb_build_object('ok', false, 'motivo', 'menor_13');
  END IF;

  -- Feature flag 13-17 apagado: bloquear menores de 18 con mensaje claro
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

  -- Dos aceptaciones legales separadas y versionadas
  INSERT INTO public.aceptaciones_legales (cliente_id, tipo, version)
  VALUES
    (v_uid, 'tyc', COALESCE(NULLIF(btrim(p_version_tyc), ''), '1.0')),
    (v_uid, 'privacidad', COALESCE(NULLIF(btrim(p_version_privacidad), ''), '1.0'))
  ON CONFLICT (cliente_id, tipo, version) DO NOTHING;

  -- Puntos de bienvenida (una sola vez por cliente gracias a índice único)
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
      v_uid,
      'bienvenida',
      v_config.puntos_bienvenida,
      v_config.id,
      'Puntos de bienvenida por registro',
      'bienvenida:' || v_uid::text,
      v_uid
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

REVOKE ALL ON FUNCTION public.completar_onboarding(text, date, text, text, text, text, boolean, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.completar_onboarding(text, date, text, text, text, text, boolean, boolean) TO authenticated;

-- 4. RPC: Admin actualiza configuración de puntos (versionada + auditoría)
CREATE OR REPLACE FUNCTION public.admin_actualizar_configuracion(
  p_pesos_base_centavos bigint,
  p_puntos_por_base bigint,
  p_regla_redondeo text,
  p_puntos_bienvenida bigint,
  p_minimo_puntos_canje bigint,
  p_dias_vencimiento integer,
  p_vigencia_qr_minutos integer,
  p_vigencia_reserva_canje_minutos integer,
  p_tope_monto_qr_centavos bigint,
  p_permitir_menores_13_17 boolean,
  p_motivo text DEFAULT 'Actualización desde panel admin'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_actual public.configuracion_puntos%ROWTYPE;
  v_nueva public.configuracion_puntos%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR public.mi_rol() <> 'admin' THEN
    RAISE EXCEPTION 'Acceso denegado: se requiere rol admin';
  END IF;

  SELECT * INTO v_actual
  FROM public.configuracion_puntos
  WHERE vigente_hasta IS NULL
  FOR UPDATE;

  IF FOUND THEN
    UPDATE public.configuracion_puntos
    SET vigente_hasta = now()
    WHERE id = v_actual.id;
  END IF;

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
    permitir_menores_13_17,
    creado_por
  )
  VALUES (
    COALESCE(v_actual.version, 0) + 1,
    p_pesos_base_centavos,
    p_puntos_por_base,
    p_regla_redondeo,
    p_puntos_bienvenida,
    p_minimo_puntos_canje,
    p_dias_vencimiento,
    p_vigencia_qr_minutos,
    p_vigencia_reserva_canje_minutos,
    p_tope_monto_qr_centavos,
    p_permitir_menores_13_17,
    v_uid
  )
  RETURNING * INTO v_nueva;

  INSERT INTO public.auditoria (
    actor_id, rol, accion, entidad, entidad_id, antes_json, despues_json, motivo
  )
  VALUES (
    v_uid,
    'admin',
    'actualizar_configuracion_puntos',
    'configuracion_puntos',
    v_nueva.id::text,
    CASE WHEN v_actual.id IS NOT NULL THEN to_jsonb(v_actual) ELSE NULL END,
    to_jsonb(v_nueva),
    COALESCE(NULLIF(btrim(p_motivo), ''), 'Actualización desde panel admin')
  );

  RETURN jsonb_build_object('ok', true, 'version', v_nueva.version, 'id', v_nueva.id);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_actualizar_configuracion(bigint, bigint, text, bigint, bigint, integer, integer, integer, bigint, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_actualizar_configuracion(bigint, bigint, text, bigint, bigint, integer, integer, integer, bigint, boolean, text) TO authenticated;

-- 5. RPC: Caja emite QR de puntos (1 solo QR activo por caja)
CREATE OR REPLACE FUNCTION public.caja_emitir_qr(p_monto_centavos bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_caja_id uuid;
  v_config public.configuracion_puntos%ROWTYPE;
  v_puntos bigint;
  v_token text;
  v_codigo text;
  v_expira timestamptz;
  v_qr public.qr_emisiones%ROWTYPE;
  v_intento integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  v_caja_id := public.mi_caja_id();
  IF v_caja_id IS NULL THEN
    RAISE EXCEPTION 'Acceso denegado: usuario no asociado a una caja activa';
  END IF;

  IF p_monto_centavos IS NULL OR p_monto_centavos <= 0 THEN
    RAISE EXCEPTION 'El importe debe ser mayor a cero';
  END IF;

  SELECT * INTO v_config
  FROM public.configuracion_puntos
  WHERE vigente_hasta IS NULL
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No hay configuración de puntos vigente';
  END IF;

  IF p_monto_centavos > v_config.tope_monto_qr_centavos THEN
    RAISE EXCEPTION 'El importe supera el tope máximo permitido por QR';
  END IF;

  v_puntos := public.calcular_puntos(
    p_monto_centavos,
    v_config.pesos_base_centavos,
    v_config.puntos_por_base,
    v_config.regla_redondeo
  );

  IF v_puntos <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'monto_insuficiente_para_sumar_puntos');
  END IF;

  -- Un solo QR activo por caja: anular cualquier QR pendiente previo de esta caja
  UPDATE public.qr_emisiones
  SET estado = 'anulado'
  WHERE caja_id = v_caja_id
    AND estado = 'pendiente';

  v_token := encode(gen_random_bytes(16), 'hex');
  v_expira := now() + make_interval(mins => v_config.vigencia_qr_minutos);

  -- Generar código corto único de 8 caracteres sin ambigüedades
  LOOP
    v_intento := v_intento + 1;
    v_codigo := public.generar_codigo_alfanumerico(8);
    BEGIN
      INSERT INTO public.qr_emisiones (
        token, codigo_corto, caja_id, monto_centavos, puntos_calculados, configuracion_id, expira_en
      )
      VALUES (
        v_token, v_codigo, v_caja_id, p_monto_centavos, v_puntos, v_config.id, v_expira
      )
      RETURNING * INTO v_qr;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      IF v_intento >= 5 THEN
        RAISE EXCEPTION 'No se pudo generar un código corto único';
      END IF;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'id', v_qr.id,
    'token', v_qr.token,
    'codigo_corto', v_qr.codigo_corto,
    'monto_centavos', v_qr.monto_centavos,
    'puntos_calculados', v_qr.puntos_calculados,
    'expira_en', v_qr.expira_en
  );
END;
$$;

REVOKE ALL ON FUNCTION public.caja_emitir_qr(bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.caja_emitir_qr(bigint) TO authenticated;

-- 6. RPC: Caja anula su propio QR pendiente
CREATE OR REPLACE FUNCTION public.caja_anular_qr(p_qr_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caja_id uuid := public.mi_caja_id();
  v_count integer;
BEGIN
  IF auth.uid() IS NULL OR v_caja_id IS NULL THEN
    RAISE EXCEPTION 'Acceso denegado';
  END IF;

  UPDATE public.qr_emisiones
  SET estado = 'anulado'
  WHERE id = p_qr_id
    AND caja_id = v_caja_id
    AND estado = 'pendiente';

  GET DIAGNOSTICS v_count = ROW_COUNT;

  RETURN jsonb_build_object('ok', v_count > 0);
END;
$$;

REVOKE ALL ON FUNCTION public.caja_anular_qr(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.caja_anular_qr(uuid) TO authenticated;

-- 7. RPC: Cliente acredita puntos escaneando QR o ingresando código corto (atómico + anti brute-force)
CREATE OR REPLACE FUNCTION public.cliente_acreditar_qr(
  p_token text DEFAULT NULL,
  p_codigo_corto text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_perfil public.perfiles%ROWTYPE;
  v_intentos public.intentos_codigo%ROWTYPE;
  v_qr public.qr_emisiones%ROWTYPE;
  v_config public.configuracion_puntos%ROWTYPE;
  v_mov_id uuid;
  v_vence_en timestamptz;
  v_saldo_nuevo bigint;
  v_codigo_norm text;
  v_fallidos_nuevo integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  SELECT * INTO v_perfil FROM public.perfiles WHERE id = v_uid;
  IF NOT FOUND OR v_perfil.rol <> 'cliente' THEN
    RAISE EXCEPTION 'Acceso denegado: solo clientes pueden acreditar puntos';
  END IF;

  IF NOT v_perfil.perfil_completo THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'perfil_incompleto');
  END IF;

  IF v_perfil.estado_cuenta <> 'activa' THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'cuenta_no_activa');
  END IF;

  IF NULLIF(btrim(COALESCE(p_token, '')), '') IS NULL
     AND NULLIF(btrim(COALESCE(p_codigo_corto, '')), '') IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'parametros_invalidos');
  END IF;

  -- Liberación perezosa de reservas y lotes vencidos antes de tocar saldo
  PERFORM public._mantener_saldo_cliente(v_uid);

  -- Si usa código corto, verificar rate-limit (máx. 5 fallidos -> bloqueo 15 min)
  IF NULLIF(btrim(COALESCE(p_codigo_corto, '')), '') IS NOT NULL THEN
    v_codigo_norm := upper(regexp_replace(btrim(p_codigo_corto), '[^A-Za-z0-9]', '', 'g'));

    INSERT INTO public.intentos_codigo (cliente_id, fallidos)
    VALUES (v_uid, 0)
    ON CONFLICT (cliente_id) DO NOTHING;

    SELECT * INTO v_intentos
    FROM public.intentos_codigo
    WHERE cliente_id = v_uid
    FOR UPDATE;

    IF v_intentos.bloqueado_hasta IS NOT NULL AND v_intentos.bloqueado_hasta > now() THEN
      RETURN jsonb_build_object(
        'ok', false,
        'motivo', 'bloqueado_temporalmente',
        'bloqueado_hasta', v_intentos.bloqueado_hasta
      );
    END IF;

    -- Reclamo atómico por código corto
    UPDATE public.qr_emisiones
    SET estado = 'usado',
        usado_por_cliente_id = v_uid,
        usado_en = now()
    WHERE codigo_corto = v_codigo_norm
      AND estado = 'pendiente'
      AND expira_en > now()
    RETURNING * INTO v_qr;

    IF NOT FOUND THEN
      v_fallidos_nuevo := CASE
        WHEN v_intentos.bloqueado_hasta IS NOT NULL AND v_intentos.bloqueado_hasta <= now() THEN 1
        ELSE v_intentos.fallidos + 1
      END;

      UPDATE public.intentos_codigo
      SET fallidos = v_fallidos_nuevo,
          bloqueado_hasta = CASE
            WHEN v_fallidos_nuevo >= 5 THEN now() + interval '15 minutes'
            ELSE NULL
          END,
          updated_at = now()
      WHERE cliente_id = v_uid;

      RETURN jsonb_build_object(
        'ok', false,
        'motivo', CASE WHEN v_fallidos_nuevo >= 5 THEN 'bloqueado_temporalmente' ELSE 'qr_invalido_o_expirado' END,
        'intentos_restantes', GREATEST(0, 5 - v_fallidos_nuevo)
      );
    END IF;

    -- Código válido: reiniciar contador de fallidos
    UPDATE public.intentos_codigo
    SET fallidos = 0, bloqueado_hasta = NULL, updated_at = now()
    WHERE cliente_id = v_uid;
  ELSE
    -- Reclamo atómico por token opaco del QR
    UPDATE public.qr_emisiones
    SET estado = 'usado',
        usado_por_cliente_id = v_uid,
        usado_en = now()
    WHERE token = btrim(p_token)
      AND estado = 'pendiente'
      AND expira_en > now()
    RETURNING * INTO v_qr;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'motivo', 'qr_invalido_o_expirado');
    END IF;
  END IF;

  -- Obtener días de vencimiento de la configuración usada en ese QR
  SELECT * INTO v_config
  FROM public.configuracion_puntos
  WHERE id = v_qr.configuracion_id;

  v_vence_en := CASE
    WHEN v_config.dias_vencimiento IS NOT NULL
    THEN now() + make_interval(days => v_config.dias_vencimiento)
    ELSE NULL
  END;

  -- Insertar en libro mayor inmutable (idempotente)
  INSERT INTO public.movimientos_puntos (
    cliente_id, tipo, puntos, monto_centavos, referencia_id,
    caja_id, configuracion_id, idempotency_key, creado_por
  )
  VALUES (
    v_uid,
    'compra_caja',
    v_qr.puntos_calculados,
    v_qr.monto_centavos,
    v_qr.id,
    v_qr.caja_id,
    v_qr.configuracion_id,
    'qr:' || v_qr.id::text,
    v_uid
  )
  RETURNING id INTO v_mov_id;

  -- Crear lote FIFO
  INSERT INTO public.lotes_puntos (
    cliente_id, movimiento_origen_id, puntos_originales, puntos_restantes, vence_en
  )
  VALUES (
    v_uid, v_mov_id, v_qr.puntos_calculados, v_qr.puntos_calculados, v_vence_en
  );

  -- Actualizar saldo precalculado atómicamente
  UPDATE public.saldos
  SET puntos_disponibles = puntos_disponibles + v_qr.puntos_calculados,
      updated_at = now()
  WHERE cliente_id = v_uid
  RETURNING puntos_disponibles INTO v_saldo_nuevo;

  RETURN jsonb_build_object(
    'ok', true,
    'puntos_acreditados', v_qr.puntos_calculados,
    'monto_centavos', v_qr.monto_centavos,
    'saldo_disponible', v_saldo_nuevo,
    'vence_en', v_vence_en
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cliente_acreditar_qr(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cliente_acreditar_qr(text, text) TO authenticated;

-- 8. RPC: Resumen rápido del cliente (ejecuta mantenimiento perezoso de saldo/lotes)
CREATE OR REPLACE FUNCTION public.cliente_obtener_resumen()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_saldo public.saldos%ROWTYPE;
  v_proximo record;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  PERFORM public._mantener_saldo_cliente(v_uid);

  SELECT * INTO v_saldo FROM public.saldos WHERE cliente_id = v_uid;

  SELECT vence_en, sum(puntos_restantes) AS puntos
  INTO v_proximo
  FROM public.lotes_puntos
  WHERE cliente_id = v_uid
    AND estado = 'activo'
    AND puntos_restantes > 0
    AND vence_en IS NOT NULL
    AND vence_en <= now() + interval '30 days'
  GROUP BY vence_en
  ORDER BY vence_en ASC
  LIMIT 1;

  RETURN jsonb_build_object(
    'puntos_disponibles', COALESCE(v_saldo.puntos_disponibles, 0),
    'puntos_reservados', COALESCE(v_saldo.puntos_reservados, 0),
    'proximo_vencimiento_puntos', COALESCE(v_proximo.puntos, 0),
    'proximo_vencimiento_fecha', v_proximo.vence_en
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cliente_obtener_resumen() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cliente_obtener_resumen() TO authenticated;
