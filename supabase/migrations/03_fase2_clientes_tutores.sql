-- ============================================================================
-- Fidelización-Alcer+ — Migración 03: Fase 2 (Clientes, Ajustes, Auditoría y Tutores 13-17)
-- Todas las RPC SECURITY DEFINER fijan search_path y usan auth.uid().
-- ============================================================================

-- 1. Helper interno: verifica si un cliente 13-17 tiene el plazo de 72 hs vencido sin aprobación
CREATE OR REPLACE FUNCTION public._tutor_plazo_vencido(p_cliente_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_fecha date;
  v_edad integer;
  v_aprobada boolean;
  v_plazo timestamptz;
BEGIN
  SELECT fecha_nacimiento INTO v_fecha FROM public.perfiles WHERE id = p_cliente_id;
  IF v_fecha IS NULL THEN
    RETURN false;
  END IF;

  v_edad := extract(year FROM age(current_date, v_fecha))::integer;
  IF v_edad >= 18 THEN
    RETURN false;
  END IF;

  -- Si ya tiene alguna autorización aprobada, está OK
  SELECT EXISTS (
    SELECT 1 FROM public.autorizaciones_tutor
    WHERE cliente_id = p_cliente_id AND estado = 'aprobada'
  ) INTO v_aprobada;

  IF v_aprobada THEN
    RETURN false;
  END IF;

  -- Buscar el plazo de la primera solicitud pendiente (o la última)
  SELECT MIN(plazo_limite_en) INTO v_plazo
  FROM public.autorizaciones_tutor
  WHERE cliente_id = p_cliente_id;

  IF v_plazo IS NULL THEN
    RETURN false;
  END IF;

  RETURN now() > v_plazo;
END;
$$;

REVOKE ALL ON FUNCTION public._tutor_plazo_vencido(uuid) FROM PUBLIC;

-- 2. RPC: Estado de autorización de tutor del cliente actual
CREATE OR REPLACE FUNCTION public.cliente_estado_tutor()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_perfil public.perfiles%ROWTYPE;
  v_edad integer;
  v_aut public.autorizaciones_tutor%ROWTYPE;
  v_plazo_inicial timestamptz;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  SELECT * INTO v_perfil FROM public.perfiles WHERE id = v_uid;
  IF NOT FOUND OR v_perfil.fecha_nacimiento IS NULL THEN
    RETURN jsonb_build_object('requiere_tutor', false);
  END IF;

  v_edad := extract(year FROM age(current_date, v_perfil.fecha_nacimiento))::integer;
  IF v_edad >= 18 THEN
    RETURN jsonb_build_object('requiere_tutor', false, 'edad', v_edad);
  END IF;

  SELECT * INTO v_aut
  FROM public.autorizaciones_tutor
  WHERE cliente_id = v_uid
  ORDER BY created_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'requiere_tutor', true,
      'estado', 'sin_solicitud',
      'bloqueado_por_plazo', false
    );
  END IF;

  IF v_aut.estado = 'aprobada' THEN
    RETURN jsonb_build_object(
      'requiere_tutor', true,
      'estado', 'aprobada',
      'tutor_email', v_aut.tutor_email,
      'aprobada_en', v_aut.aprobada_en,
      'bloqueado_por_plazo', false
    );
  END IF;

  SELECT MIN(plazo_limite_en) INTO v_plazo_inicial
  FROM public.autorizaciones_tutor
  WHERE cliente_id = v_uid;

  RETURN jsonb_build_object(
    'requiere_tutor', true,
    'estado', 'pendiente',
    'tutor_email', v_aut.tutor_email,
    'plazo_limite_en', v_plazo_inicial,
    'bloqueado_por_plazo', (now() > v_plazo_inicial),
    'horas_restantes', GREATEST(0, floor(extract(epoch FROM (v_plazo_inicial - now())) / 3600))::integer
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cliente_estado_tutor() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cliente_estado_tutor() TO authenticated;

-- 3. RPC: Registrar / reenviar solicitud de código de tutor (invocada desde Netlify Function con JWT del cliente)
CREATE OR REPLACE FUNCTION public.cliente_solicitar_codigo_tutor(
  p_tutor_email text,
  p_tutor_telefono text,
  p_codigo_hash text,
  p_token_enlace_hash text,
  p_version_texto text DEFAULT '1.0'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_perfil public.perfiles%ROWTYPE;
  v_email_norm text;
  v_ultima public.autorizaciones_tutor%ROWTYPE;
  v_reenvios_hoy integer;
  v_plazo timestamptz;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  SELECT * INTO v_perfil FROM public.perfiles WHERE id = v_uid;
  IF NOT FOUND OR v_perfil.rol <> 'cliente' THEN
    RAISE EXCEPTION 'Solo clientes pueden solicitar autorización de tutor';
  END IF;

  v_email_norm := lower(btrim(COALESCE(p_tutor_email, '')));
  IF v_email_norm = '' OR position('@' IN v_email_norm) < 2 THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'email_tutor_invalido');
  END IF;

  -- Prohibir que el email del tutor sea igual al del menor
  IF v_email_norm = lower(v_perfil.email) THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'email_tutor_igual_al_menor');
  END IF;

  -- Si ya tiene aprobación vigente, no hace falta reenviar
  IF EXISTS (
    SELECT 1 FROM public.autorizaciones_tutor
    WHERE cliente_id = v_uid AND estado = 'aprobada'
  ) THEN
    RETURN jsonb_build_object('ok', true, 'ya_aprobada', true);
  END IF;

  -- Verificar rate limit: máx 1 envío por minuto y máx 5 por día
  SELECT * INTO v_ultima
  FROM public.autorizaciones_tutor
  WHERE cliente_id = v_uid
  ORDER BY created_at DESC
  LIMIT 1;

  IF FOUND THEN
    IF v_ultima.ultimo_envio_en > now() - interval '60 seconds' THEN
      RETURN jsonb_build_object('ok', false, 'motivo', 'esperar_un_minuto');
    END IF;

    SELECT count(*)::integer INTO v_reenvios_hoy
    FROM public.autorizaciones_tutor
    WHERE cliente_id = v_uid
      AND created_at > now() - interval '24 hours';

    IF v_reenvios_hoy >= 5 THEN
      RETURN jsonb_build_object('ok', false, 'motivo', 'limite_diario_alcanzado');
    END IF;
  END IF;

  -- Mantener el plazo original de 72 hs si ya existía (para no extender infinitamente reenviando)
  SELECT MIN(plazo_limite_en) INTO v_plazo
  FROM public.autorizaciones_tutor
  WHERE cliente_id = v_uid;

  IF v_plazo IS NULL THEN
    v_plazo := now() + interval '72 hours';
  END IF;

  -- Invalidar códigos pendientes anteriores
  UPDATE public.autorizaciones_tutor
  SET estado = 'expirada'
  WHERE cliente_id = v_uid AND estado = 'pendiente';

  INSERT INTO public.autorizaciones_tutor (
    cliente_id,
    tutor_email,
    tutor_telefono,
    codigo_hash,
    token_enlace_hash,
    estado,
    plazo_limite_en,
    codigo_expira_en,
    version_texto
  )
  VALUES (
    v_uid,
    v_email_norm,
    NULLIF(btrim(COALESCE(p_tutor_telefono, '')), ''),
    p_codigo_hash,
    p_token_enlace_hash,
    'pendiente',
    v_plazo,
    now() + interval '24 hours',
    COALESCE(NULLIF(btrim(p_version_texto), ''), '1.0')
  );

  RETURN jsonb_build_object('ok', true, 'plazo_limite_en', v_plazo);
END;
$$;

REVOKE ALL ON FUNCTION public.cliente_solicitar_codigo_tutor(text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cliente_solicitar_codigo_tutor(text, text, text, text, text) TO authenticated;

-- 4. RPC: Cliente ingresa código de 6 dígitos recibido por su tutor
CREATE OR REPLACE FUNCTION public.cliente_validar_codigo_tutor(p_codigo text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_aut public.autorizaciones_tutor%ROWTYPE;
  v_hash text;
  v_intentos integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  SELECT * INTO v_aut
  FROM public.autorizaciones_tutor
  WHERE cliente_id = v_uid
    AND estado = 'pendiente'
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'sin_codigo_pendiente');
  END IF;

  IF v_aut.bloqueado_hasta IS NOT NULL AND v_aut.bloqueado_hasta > now() THEN
    RETURN jsonb_build_object(
      'ok', false,
      'motivo', 'bloqueado_temporalmente',
      'bloqueado_hasta', v_aut.bloqueado_hasta
    );
  END IF;

  IF v_aut.codigo_expira_en <= now() THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'codigo_expirado');
  END IF;

  v_hash := encode(extensions.digest(btrim(COALESCE(p_codigo, '')), 'sha256'), 'hex');

  IF v_hash <> v_aut.codigo_hash THEN
    v_intentos := v_aut.intentos + 1;
    UPDATE public.autorizaciones_tutor
    SET intentos = v_intentos,
        bloqueado_hasta = CASE WHEN v_intentos >= 5 THEN now() + interval '15 minutes' ELSE NULL END
    WHERE id = v_aut.id;

    RETURN jsonb_build_object(
      'ok', false,
      'motivo', CASE WHEN v_intentos >= 5 THEN 'bloqueado_temporalmente' ELSE 'codigo_incorrecto' END,
      'intentos_restantes', GREATEST(0, 5 - v_intentos)
    );
  END IF;

  UPDATE public.autorizaciones_tutor
  SET estado = 'aprobada',
      aprobada_en = now(),
      intentos = 0,
      bloqueado_hasta = NULL
  WHERE id = v_aut.id;

  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.cliente_validar_codigo_tutor(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cliente_validar_codigo_tutor(text) TO authenticated;

-- 5. RPC pública (por enlace único de 1 clic en el mail del tutor)
CREATE OR REPLACE FUNCTION public.tutor_aprobar_por_enlace(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_hash text;
  v_aut public.autorizaciones_tutor%ROWTYPE;
  v_nombre_menor text;
BEGIN
  IF NULLIF(btrim(COALESCE(p_token, '')), '') IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'token_invalido');
  END IF;

  v_hash := encode(extensions.digest(btrim(p_token), 'sha256'), 'hex');

  SELECT * INTO v_aut
  FROM public.autorizaciones_tutor
  WHERE token_enlace_hash = v_hash
    AND estado = 'pendiente'
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'enlace_invalido_o_usado');
  END IF;

  IF v_aut.codigo_expira_en <= now() THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'enlace_expirado');
  END IF;

  UPDATE public.autorizaciones_tutor
  SET estado = 'aprobada',
      aprobada_en = now()
  WHERE id = v_aut.id;

  SELECT nombre INTO v_nombre_menor FROM public.perfiles WHERE id = v_aut.cliente_id;

  RETURN jsonb_build_object('ok', true, 'nombre_menor', v_nombre_menor);
END;
$$;

REVOKE ALL ON FUNCTION public.tutor_aprobar_por_enlace(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.tutor_aprobar_por_enlace(text) TO anon, authenticated;

-- 6. Actualizar cliente_acreditar_qr para respetar el bloqueo tras 72 hs de tutor pendiente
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

  -- Si es 13-17 y pasaron las 72 hs sin validar tutor, bloquear nuevas operaciones
  IF public._tutor_plazo_vencido(v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'tutor_plazo_vencido');
  END IF;

  IF NULLIF(btrim(COALESCE(p_token, '')), '') IS NULL
     AND NULLIF(btrim(COALESCE(p_codigo_corto, '')), '') IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'parametros_invalidos');
  END IF;

  PERFORM public._mantener_saldo_cliente(v_uid);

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

    UPDATE public.intentos_codigo
    SET fallidos = 0, bloqueado_hasta = NULL, updated_at = now()
    WHERE cliente_id = v_uid;
  ELSE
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

  SELECT * INTO v_config
  FROM public.configuracion_puntos
  WHERE id = v_qr.configuracion_id;

  v_vence_en := CASE
    WHEN v_config.dias_vencimiento IS NOT NULL
    THEN now() + make_interval(days => v_config.dias_vencimiento)
    ELSE NULL
  END;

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

  INSERT INTO public.lotes_puntos (
    cliente_id, movimiento_origen_id, puntos_originales, puntos_restantes, vence_en
  )
  VALUES (
    v_uid, v_mov_id, v_qr.puntos_calculados, v_qr.puntos_calculados, v_vence_en
  );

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

-- 7. RPC: Caja busca clientes (sin exponer fecha_nacimiento)
CREATE OR REPLACE FUNCTION public.caja_buscar_clientes(p_query text DEFAULT '')
RETURNS TABLE (
  id uuid,
  codigo_cliente text,
  nombre text,
  email text,
  localidad text,
  estado_cuenta text,
  puntos_disponibles bigint,
  puntos_reservados bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_q text := btrim(COALESCE(p_query, ''));
BEGIN
  IF auth.uid() IS NULL OR public.mi_rol() NOT IN ('caja', 'admin') THEN
    RAISE EXCEPTION 'Acceso denegado';
  END IF;

  RETURN QUERY
  SELECT
    p.id,
    p.codigo_cliente,
    p.nombre,
    p.email,
    p.localidad,
    p.estado_cuenta,
    COALESCE(s.puntos_disponibles, 0),
    COALESCE(s.puntos_reservados, 0)
  FROM public.perfiles p
  LEFT JOIN public.saldos s ON s.cliente_id = p.id
  WHERE p.rol = 'cliente'
    AND (
      v_q = ''
      OR upper(p.codigo_cliente) = upper(v_q)
      OR p.nombre ILIKE '%' || v_q || '%'
      OR p.email ILIKE '%' || v_q || '%'
    )
  ORDER BY p.created_at DESC
  LIMIT 30;
END;
$$;

REVOKE ALL ON FUNCTION public.caja_buscar_clientes(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.caja_buscar_clientes(text) TO authenticated;

-- 8. RPC: Admin lista clientes con segmentación (localidad, franja etaria, género y tutor)
CREATE OR REPLACE FUNCTION public.admin_listar_clientes(
  p_query text DEFAULT '',
  p_localidad text DEFAULT '',
  p_franja text DEFAULT '',
  p_genero text DEFAULT ''
)
RETURNS TABLE (
  id uuid,
  codigo_cliente text,
  nombre text,
  email text,
  fecha_nacimiento date,
  edad integer,
  franja_etaria text,
  genero text,
  localidad text,
  localidad_normalizada text,
  perfil_completo boolean,
  estado_cuenta text,
  puntos_disponibles bigint,
  puntos_reservados bigint,
  tutor_estado text,
  tutor_email text,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_q text := btrim(COALESCE(p_query, ''));
  v_loc text := public.normalizar_texto(NULLIF(btrim(COALESCE(p_localidad, '')), ''));
BEGIN
  IF auth.uid() IS NULL OR public.mi_rol() <> 'admin' THEN
    RAISE EXCEPTION 'Acceso denegado: se requiere rol admin';
  END IF;

  RETURN QUERY
  WITH base AS (
    SELECT
      p.id,
      p.codigo_cliente,
      p.nombre,
      p.email,
      p.fecha_nacimiento,
      CASE
        WHEN p.fecha_nacimiento IS NOT NULL
        THEN extract(year FROM age(current_date, p.fecha_nacimiento))::integer
        ELSE NULL
      END AS edad_calc,
      p.genero,
      p.localidad,
      p.localidad_normalizada,
      p.perfil_completo,
      p.estado_cuenta,
      COALESCE(s.puntos_disponibles, 0) AS pts_disp,
      COALESCE(s.puntos_reservados, 0) AS pts_res,
      t.estado AS t_estado,
      t.tutor_email AS t_email,
      p.created_at
    FROM public.perfiles p
    LEFT JOIN public.saldos s ON s.cliente_id = p.id
    LEFT JOIN LATERAL (
      SELECT a.estado, a.tutor_email
      FROM public.autorizaciones_tutor a
      WHERE a.cliente_id = p.id
      ORDER BY a.created_at DESC
      LIMIT 1
    ) t ON true
    WHERE p.rol = 'cliente'
  )
  SELECT
    b.id,
    b.codigo_cliente,
    b.nombre,
    b.email,
    b.fecha_nacimiento,
    b.edad_calc,
    CASE
      WHEN b.edad_calc IS NULL THEN 'sin_dato'
      WHEN b.edad_calc < 13 THEN '<13'
      WHEN b.edad_calc < 18 THEN '13-17'
      ELSE '18+'
    END AS franja,
    b.genero,
    b.localidad,
    b.localidad_normalizada,
    b.perfil_completo,
    b.estado_cuenta,
    b.pts_disp,
    b.pts_res,
    b.t_estado,
    b.t_email,
    b.created_at
  FROM base b
  WHERE (
      v_q = ''
      OR upper(b.codigo_cliente) = upper(v_q)
      OR b.nombre ILIKE '%' || v_q || '%'
      OR b.email ILIKE '%' || v_q || '%'
    )
    AND (v_loc IS NULL OR b.localidad_normalizada = v_loc)
    AND (
      COALESCE(p_franja, '') = ''
      OR (p_franja = '13-17' AND b.edad_calc BETWEEN 13 AND 17)
      OR (p_franja = '18+' AND b.edad_calc >= 18)
      OR (p_franja = '<13' AND b.edad_calc < 13)
    )
    AND (COALESCE(p_genero, '') = '' OR b.genero = p_genero)
  ORDER BY b.created_at DESC
  LIMIT 100;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_listar_clientes(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_listar_clientes(text, text, text, text) TO authenticated;

-- 9. RPC: Admin aplica ajuste o reversa de puntos (con motivo obligatorio, lotes FIFO y auditoría)
CREATE OR REPLACE FUNCTION public.admin_ajustar_puntos(
  p_cliente_id uuid,
  p_puntos bigint,
  p_tipo text,
  p_motivo text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_admin_id uuid := auth.uid();
  v_config public.configuracion_puntos%ROWTYPE;
  v_saldo_antes bigint;
  v_saldo_despues bigint;
  v_mov_id uuid;
  v_vence_en timestamptz;
  v_restante_a_descontar bigint;
  v_lote record;
  v_tomar bigint;
BEGIN
  IF v_admin_id IS NULL OR public.mi_rol() <> 'admin' THEN
    RAISE EXCEPTION 'Acceso denegado: se requiere rol admin';
  END IF;

  IF p_tipo NOT IN ('ajuste', 'reversa') THEN
    RAISE EXCEPTION 'Tipo inválido (debe ser ajuste o reversa)';
  END IF;

  IF p_puntos IS NULL OR p_puntos = 0 THEN
    RAISE EXCEPTION 'La cantidad de puntos no puede ser cero';
  END IF;

  IF btrim(COALESCE(p_motivo, '')) = '' THEN
    RAISE EXCEPTION 'El motivo es obligatorio para ajustes y reversas';
  END IF;

  PERFORM public._mantener_saldo_cliente(p_cliente_id);

  SELECT puntos_disponibles INTO v_saldo_antes
  FROM public.saldos
  WHERE cliente_id = p_cliente_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cliente no encontrado';
  END IF;

  SELECT * INTO v_config
  FROM public.configuracion_puntos
  WHERE vigente_hasta IS NULL
  LIMIT 1;

  IF p_puntos > 0 THEN
    v_vence_en := CASE
      WHEN v_config.dias_vencimiento IS NOT NULL
      THEN now() + make_interval(days => v_config.dias_vencimiento)
      ELSE NULL
    END;

    INSERT INTO public.movimientos_puntos (
      cliente_id, tipo, puntos, configuracion_id, motivo, creado_por
    )
    VALUES (
      p_cliente_id, p_tipo, p_puntos, v_config.id, btrim(p_motivo), v_admin_id
    )
    RETURNING id INTO v_mov_id;

    INSERT INTO public.lotes_puntos (
      cliente_id, movimiento_origen_id, puntos_originales, puntos_restantes, vence_en
    )
    VALUES (
      p_cliente_id, v_mov_id, p_puntos, p_puntos, v_vence_en
    );

    UPDATE public.saldos
    SET puntos_disponibles = puntos_disponibles + p_puntos,
        updated_at = now()
    WHERE cliente_id = p_cliente_id
    RETURNING puntos_disponibles INTO v_saldo_despues;
  ELSE
    v_restante_a_descontar := abs(p_puntos);
    IF v_saldo_antes < v_restante_a_descontar THEN
      RAISE EXCEPTION 'Saldo insuficiente para descontar % puntos (disponible: %)', v_restante_a_descontar, v_saldo_antes;
    END IF;

    INSERT INTO public.movimientos_puntos (
      cliente_id, tipo, puntos, configuracion_id, motivo, creado_por
    )
    VALUES (
      p_cliente_id, p_tipo, p_puntos, v_config.id, btrim(p_motivo), v_admin_id
    )
    RETURNING id INTO v_mov_id;

    -- Descontar lotes FIFO (los que vencen antes primero)
    FOR v_lote IN
      SELECT id, puntos_restantes
      FROM public.lotes_puntos
      WHERE cliente_id = p_cliente_id
        AND estado = 'activo'
        AND puntos_restantes > 0
      ORDER BY vence_en ASC NULLS LAST, created_at ASC
      FOR UPDATE
    LOOP
      EXIT WHEN v_restante_a_descontar <= 0;
      v_tomar := LEAST(v_lote.puntos_restantes, v_restante_a_descontar);

      UPDATE public.lotes_puntos
      SET puntos_restantes = puntos_restantes - v_tomar,
          estado = CASE WHEN puntos_restantes - v_tomar = 0 THEN 'agotado' ELSE 'activo' END
      WHERE id = v_lote.id;

      INSERT INTO public.consumos_lotes (movimiento_egreso_id, lote_id, puntos_consumidos)
      VALUES (v_mov_id, v_lote.id, v_tomar);

      v_restante_a_descontar := v_restante_a_descontar - v_tomar;
    END LOOP;

    UPDATE public.saldos
    SET puntos_disponibles = puntos_disponibles - abs(p_puntos),
        updated_at = now()
    WHERE cliente_id = p_cliente_id
    RETURNING puntos_disponibles INTO v_saldo_despues;
  END IF;

  INSERT INTO public.auditoria (
    actor_id, rol, accion, entidad, entidad_id, antes_json, despues_json, motivo
  )
  VALUES (
    v_admin_id,
    'admin',
    'admin_ajustar_puntos_' || p_tipo,
    'saldos',
    p_cliente_id::text,
    jsonb_build_object('puntos_disponibles', v_saldo_antes),
    jsonb_build_object('puntos_disponibles', v_saldo_despues, 'delta', p_puntos, 'movimiento_id', v_mov_id),
    btrim(p_motivo)
  );

  RETURN jsonb_build_object('ok', true, 'saldo_disponible', v_saldo_despues, 'movimiento_id', v_mov_id);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_ajustar_puntos(uuid, bigint, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_ajustar_puntos(uuid, bigint, text, text) TO authenticated;
