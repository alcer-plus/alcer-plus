-- ============================================================================
-- Fidelización-Alcer+ — Migración 06: Hardening de Auditoría + Storage de Fotos
-- Corrige todos los hallazgos P0 y P1 de Claude y ChatGPT + bucket de imágenes.
-- ============================================================================

-- 1. BLINDAJE DE PERFILES (P0: corta escalamiento caja->admin y bypass de onboarding)
REVOKE UPDATE ON public.perfiles FROM authenticated;
GRANT UPDATE (nombre, localidad) ON public.perfiles TO authenticated;

CREATE OR REPLACE FUNCTION public.before_update_perfiles()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at := now();

  IF NEW.localidad IS DISTINCT FROM OLD.localidad THEN
    NEW.localidad_normalizada := public.normalizar_texto(NEW.localidad);
  END IF;

  -- Ningún usuario autenticado que no sea admin (ni cliente ni caja) puede alterar campos sensibles
  IF auth.uid() IS NOT NULL AND OLD.rol <> 'admin' AND current_user IN ('authenticated', 'anon') THEN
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
    IF NEW.perfil_completo IS DISTINCT FROM OLD.perfil_completo THEN
      RAISE EXCEPTION 'perfil_completo solo puede actualizarse mediante completar_onboarding';
    END IF;
    IF NEW.fecha_nacimiento IS DISTINCT FROM OLD.fecha_nacimiento THEN
      RAISE EXCEPTION 'La fecha de nacimiento solo puede fijarse mediante completar_onboarding';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- Quitar acceso directo de caja a perfiles (no debe leer fecha_nacimiento ni genero)
DROP POLICY IF EXISTS perfiles_select_propio ON public.perfiles;
CREATE POLICY perfiles_select_propio ON public.perfiles
  FOR SELECT TO authenticated
  USING (id = auth.uid() OR public.mi_rol() = 'admin');

-- 2. REVOCAR FUNCIONES INTERNAS A ANON Y AUTHENTICATED
REVOKE ALL ON FUNCTION public._mantener_saldo_cliente(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._tutor_plazo_vencido(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cron_liberar_reservas_vencidas() FROM PUBLIC, anon, authenticated;

-- 3. BLINDAJE DE TUTORES 13-17 (P0: no exponer codigo_hash ni permitir RPC directa al cliente)
DROP POLICY IF EXISTS autorizaciones_select ON public.autorizaciones_tutor;
CREATE POLICY autorizaciones_select_admin ON public.autorizaciones_tutor
  FOR SELECT TO authenticated
  USING (public.mi_rol() = 'admin');

REVOKE ALL ON FUNCTION public.cliente_solicitar_codigo_tutor(text, text, text, text, text)
  FROM PUBLIC, anon, authenticated;

-- RPC exclusiva de service_role (invocada desde Netlify Function enviar-codigo-tutor)
CREATE OR REPLACE FUNCTION public.srv_registrar_codigo_tutor(
  p_cliente_id uuid,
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
  v_perfil public.perfiles%ROWTYPE;
  v_email_norm text;
  v_ultima public.autorizaciones_tutor%ROWTYPE;
  v_reenvios_hoy integer;
  v_plazo timestamptz;
BEGIN
  SELECT * INTO v_perfil FROM public.perfiles WHERE id = p_cliente_id;
  IF NOT FOUND OR v_perfil.rol <> 'cliente' THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'cliente_no_encontrado');
  END IF;

  v_email_norm := lower(btrim(COALESCE(p_tutor_email, '')));
  IF v_email_norm = '' OR position('@' IN v_email_norm) < 2 THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'email_tutor_invalido');
  END IF;

  IF v_email_norm = lower(v_perfil.email) THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'email_tutor_igual_al_menor');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.autorizaciones_tutor
    WHERE cliente_id = p_cliente_id AND estado = 'aprobada'
  ) THEN
    RETURN jsonb_build_object('ok', true, 'ya_aprobada', true);
  END IF;

  SELECT * INTO v_ultima
  FROM public.autorizaciones_tutor
  WHERE cliente_id = p_cliente_id
    AND tutor_email <> ''
  ORDER BY created_at DESC
  LIMIT 1;

  IF FOUND THEN
    IF v_ultima.ultimo_envio_en > now() - interval '60 seconds' THEN
      RETURN jsonb_build_object('ok', false, 'motivo', 'esperar_un_minuto');
    END IF;

    SELECT count(*)::integer INTO v_reenvios_hoy
    FROM public.autorizaciones_tutor
    WHERE cliente_id = p_cliente_id
      AND tutor_email <> ''
      AND created_at > now() - interval '24 hours';

    IF v_reenvios_hoy >= 5 THEN
      RETURN jsonb_build_object('ok', false, 'motivo', 'limite_diario_alcanzado');
    END IF;
  END IF;

  SELECT MIN(plazo_limite_en) INTO v_plazo
  FROM public.autorizaciones_tutor
  WHERE cliente_id = p_cliente_id;

  IF v_plazo IS NULL THEN
    v_plazo := now() + interval '72 hours';
  END IF;

  UPDATE public.autorizaciones_tutor
  SET estado = 'expirada'
  WHERE cliente_id = p_cliente_id AND estado = 'pendiente';

  INSERT INTO public.autorizaciones_tutor (
    cliente_id, tutor_email, tutor_telefono, codigo_hash, token_enlace_hash,
    estado, plazo_limite_en, codigo_expira_en, version_texto
  )
  VALUES (
    p_cliente_id,
    v_email_norm,
    NULLIF(btrim(COALESCE(p_tutor_telefono, '')), ''),
    p_codigo_hash,
    p_token_enlace_hash,
    'pendiente',
    v_plazo,
    now() + interval '24 hours',
    COALESCE(NULLIF(btrim(p_version_texto), ''), '1.0')
  );

  RETURN jsonb_build_object('ok', true, 'plazo_limite_en', v_plazo, 'nombre_menor', v_perfil.nombre);
END;
$$;

REVOKE ALL ON FUNCTION public.srv_registrar_codigo_tutor(uuid, text, text, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.srv_registrar_codigo_tutor(uuid, text, text, text, text, text)
  TO service_role;

-- Actualizar completar_onboarding para iniciar el reloj de 72 hs de inmediato si es 13-17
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

  -- Si es 13-17, arrancar inmediatamente el reloj de 72 hs (aunque cierre la app)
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

-- 4. INTEGRIDAD DE SALDOS CON LOTES VENCIDOS + ORDEN UNIFICADO DE LOCKS (cero deadlocks)
CREATE OR REPLACE FUNCTION public._mantener_saldo_cliente(p_cliente_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_canje record;
  v_lote record;
  v_suma_lotes bigint := 0;
  v_reservados bigint := 0;
BEGIN
  -- Orden único de bloqueo en todo el sistema: saldos -> canjes -> beneficios -> lotes_puntos
  SELECT puntos_reservados INTO v_reservados
  FROM public.saldos
  WHERE cliente_id = p_cliente_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- A) Liberar reservas vencidas
  FOR v_canje IN
    SELECT id, beneficio_id, puntos_usados
    FROM public.canjes
    WHERE cliente_id = p_cliente_id
      AND estado = 'reservado'
      AND expira_en <= now()
    FOR UPDATE
  LOOP
    UPDATE public.canjes SET estado = 'expirado' WHERE id = v_canje.id;
    v_reservados := GREATEST(0, v_reservados - v_canje.puntos_usados);

    UPDATE public.beneficios
    SET stock = stock + 1, updated_at = now()
    WHERE id = v_canje.beneficio_id AND stock IS NOT NULL;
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
    SET puntos_restantes = 0, estado = 'vencido'
    WHERE id = v_lote.id;

    INSERT INTO public.movimientos_puntos (
      cliente_id, tipo, puntos, referencia_id, motivo, idempotency_key
    )
    VALUES (
      p_cliente_id, 'vencimiento', -v_lote.puntos_restantes, v_lote.id,
      'Vencimiento automático de lote de puntos', 'vencimiento:' || v_lote.id::text
    )
    ON CONFLICT (idempotency_key) DO NOTHING;
  END LOOP;

  -- C) Calcular suma real de lotes activos vigentes
  SELECT COALESCE(sum(puntos_restantes), 0) INTO v_suma_lotes
  FROM public.lotes_puntos
  WHERE cliente_id = p_cliente_id
    AND estado = 'activo'
    AND puntos_restantes > 0;

  -- Si tras vencer lotes ya no alcanzan a respaldar las reservas activas, expirar reservas afectadas
  IF v_reservados > v_suma_lotes THEN
    FOR v_canje IN
      SELECT id, beneficio_id, puntos_usados
      FROM public.canjes
      WHERE cliente_id = p_cliente_id AND estado = 'reservado'
      ORDER BY created_at DESC
      FOR UPDATE
    LOOP
      EXIT WHEN v_reservados <= v_suma_lotes;
      UPDATE public.canjes SET estado = 'expirado' WHERE id = v_canje.id;
      v_reservados := GREATEST(0, v_reservados - v_canje.puntos_usados);
      UPDATE public.beneficios
      SET stock = stock + 1, updated_at = now()
      WHERE id = v_canje.beneficio_id AND stock IS NOT NULL;
    END LOOP;
  END IF;

  -- D) Recalcular saldo disponible exacto a partir de los lotes activos reales (nunca reviven vencidos)
  UPDATE public.saldos
  SET puntos_reservados = v_reservados,
      puntos_disponibles = GREATEST(0, v_suma_lotes - v_reservados),
      updated_at = now()
  WHERE cliente_id = p_cliente_id;
END;
$$;

REVOKE ALL ON FUNCTION public._mantener_saldo_cliente(uuid) FROM PUBLIC, anon, authenticated;

-- Unificar orden de locks en cliente_cancelar_canje (saldos -> canjes -> beneficios)
CREATE OR REPLACE FUNCTION public.cliente_cancelar_canje(p_canje_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_canje public.canjes%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  -- Primero bloquear saldo y correr mantenimiento (evita deadlock y evita revivir lotes vencidos)
  PERFORM public._mantener_saldo_cliente(v_uid);

  SELECT * INTO v_canje
  FROM public.canjes
  WHERE id = p_canje_id
    AND cliente_id = v_uid
    AND estado = 'reservado'
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'canje_no_encontrado');
  END IF;

  UPDATE public.canjes SET estado = 'cancelado' WHERE id = v_canje.id;

  UPDATE public.beneficios
  SET stock = stock + 1, updated_at = now()
  WHERE id = v_canje.beneficio_id AND stock IS NOT NULL;

  UPDATE public.saldos
  SET puntos_reservados = GREATEST(0, puntos_reservados - v_canje.puntos_usados),
      puntos_disponibles = puntos_disponibles + v_canje.puntos_usados,
      updated_at = now()
  WHERE cliente_id = v_uid;

  RETURN jsonb_build_object('ok', true);
END;
$$;

-- Unificar orden de locks en caja_confirmar_canje (saldos -> canjes -> beneficios -> lotes)
CREATE OR REPLACE FUNCTION public.caja_confirmar_canje(p_canje_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caja_id uuid := public.mi_caja_id();
  v_cliente_id uuid;
  v_canje public.canjes%ROWTYPE;
  v_lotes_validos bigint;
  v_mov_id uuid;
  v_restante bigint;
  v_lote record;
  v_tomar bigint;
BEGIN
  IF auth.uid() IS NULL OR v_caja_id IS NULL THEN
    RAISE EXCEPTION 'Acceso denegado: solo cajas activas';
  END IF;

  -- Lectura sin lock para obtener cliente_id y bloquear en el orden estándar (saldos -> canjes)
  SELECT cliente_id INTO v_cliente_id FROM public.canjes WHERE id = p_canje_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'canje_ya_procesado_o_invalido');
  END IF;

  PERFORM public._mantener_saldo_cliente(v_cliente_id);

  SELECT * INTO v_canje
  FROM public.canjes
  WHERE id = p_canje_id
  FOR UPDATE;

  IF NOT FOUND OR v_canje.estado <> 'reservado' THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'canje_ya_procesado_o_invalido');
  END IF;

  IF v_canje.expira_en <= now() THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'canje_expirado');
  END IF;

  SELECT COALESCE(sum(puntos_restantes), 0) INTO v_lotes_validos
  FROM public.lotes_puntos
  WHERE cliente_id = v_cliente_id
    AND estado = 'activo'
    AND puntos_restantes > 0
    AND (vence_en IS NULL OR vence_en > now());

  IF v_lotes_validos < v_canje.puntos_usados THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'lotes_vencidos_durante_reserva');
  END IF;

  UPDATE public.canjes
  SET estado = 'validado',
      validado_por_caja_id = v_caja_id,
      validado_en = now()
  WHERE id = v_canje.id;

  INSERT INTO public.movimientos_puntos (
    cliente_id, tipo, puntos, referencia_id, caja_id, motivo, idempotency_key, creado_por
  )
  VALUES (
    v_cliente_id, 'canje', -v_canje.puntos_usados, v_canje.id,
    v_caja_id, v_canje.snapshot_titulo, 'canje:' || v_canje.id::text, auth.uid()
  )
  RETURNING id INTO v_mov_id;

  v_restante := v_canje.puntos_usados;
  FOR v_lote IN
    SELECT id, puntos_restantes
    FROM public.lotes_puntos
    WHERE cliente_id = v_cliente_id
      AND estado = 'activo'
      AND puntos_restantes > 0
      AND (vence_en IS NULL OR vence_en > now())
    ORDER BY vence_en ASC NULLS LAST, created_at ASC
    FOR UPDATE
  LOOP
    EXIT WHEN v_restante <= 0;
    v_tomar := LEAST(v_lote.puntos_restantes, v_restante);

    UPDATE public.lotes_puntos
    SET puntos_restantes = puntos_restantes - v_tomar,
        estado = CASE WHEN puntos_restantes - v_tomar = 0 THEN 'agotado' ELSE 'activo' END
    WHERE id = v_lote.id;

    INSERT INTO public.consumos_lotes (movimiento_egreso_id, lote_id, puntos_consumidos)
    VALUES (v_mov_id, v_lote.id, v_tomar);

    v_restante := v_restante - v_tomar;
  END LOOP;

  UPDATE public.saldos
  SET puntos_reservados = GREATEST(0, puntos_reservados - v_canje.puntos_usados),
      updated_at = now()
  WHERE cliente_id = v_cliente_id;

  RETURN jsonb_build_object(
    'ok', true,
    'canje_id', v_canje.id,
    'puntos_usados', v_canje.puntos_usados,
    'snapshot_titulo', v_canje.snapshot_titulo,
    'snapshot_tipo', v_canje.snapshot_tipo,
    'snapshot_porcentaje_descuento', v_canje.snapshot_porcentaje_descuento
  );
END;
$$;

-- 5. 1 SOLO QR ACTIVO POR CAJA CON BLOQUEO + INDICE UNICO PARCIAL
CREATE UNIQUE INDEX IF NOT EXISTS uq_qr_emisiones_caja_pendiente
  ON public.qr_emisiones (caja_id)
  WHERE estado = 'pendiente';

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

  -- Bloquear la fila de esta caja para serializar emisiones concurrentes
  PERFORM 1 FROM public.cajas WHERE id = v_caja_id FOR UPDATE;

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

  UPDATE public.qr_emisiones
  SET estado = 'anulado'
  WHERE caja_id = v_caja_id AND estado = 'pendiente';

  v_token := encode(gen_random_bytes(16), 'hex');
  v_expira := now() + make_interval(mins => v_config.vigencia_qr_minutos);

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

-- 6. RPC SEGURA PARA BANDEJA DE CANJES EN CAJA (solo devuelve nombre y código del cliente)
CREATE OR REPLACE FUNCTION public.caja_listar_canjes_pendientes()
RETURNS TABLE (
  id uuid,
  snapshot_titulo text,
  snapshot_tipo text,
  snapshot_porcentaje_descuento numeric,
  puntos_usados bigint,
  codigo_corto text,
  expira_en timestamptz,
  created_at timestamptz,
  cliente_nombre text,
  cliente_codigo text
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
  SELECT
    c.id,
    c.snapshot_titulo,
    c.snapshot_tipo,
    c.snapshot_porcentaje_descuento,
    c.puntos_usados,
    c.codigo_corto,
    c.expira_en,
    c.created_at,
    p.nombre,
    p.codigo_cliente
  FROM public.canjes c
  JOIN public.perfiles p ON p.id = c.cliente_id
  WHERE c.estado = 'reservado'
    AND c.expira_en > now()
  ORDER BY c.created_at ASC
  LIMIT 50;
END;
$$;

REVOKE ALL ON FUNCTION public.caja_listar_canjes_pendientes() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.caja_listar_canjes_pendientes() TO authenticated;

-- 7. COLA DE EMAILS ATÓMICA (FOR UPDATE SKIP LOCKED + estado 'enviando')
ALTER TABLE public.envios_email
  DROP CONSTRAINT IF EXISTS envios_email_estado_check;

ALTER TABLE public.envios_email
  ADD CONSTRAINT envios_email_estado_check
  CHECK (estado IN ('pendiente', 'enviando', 'enviado', 'error', 'cancelado'));

ALTER TABLE public.envios_email
  ADD COLUMN IF NOT EXISTS reclamado_en timestamptz;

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
  -- Recuperar trabajos colgados en 'enviando' hace más de 5 minutos
  UPDATE public.envios_email
  SET estado = CASE WHEN intentos >= 3 THEN 'error' ELSE 'pendiente' END,
      reclamado_en = NULL
  WHERE estado = 'enviando'
    AND reclamado_en < now() - interval '5 minutes';

  SELECT count(*)::integer INTO v_enviados_hoy
  FROM public.envios_email
  WHERE estado = 'enviado'
    AND enviado_en >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';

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

-- Permitir que service_role ejecute cron_liberar_reservas_vencidas desde Scheduled Function
GRANT EXECUTE ON FUNCTION public.cron_liberar_reservas_vencidas() TO service_role;

-- Hacer idempotente baja_marketing_por_token (no registrar bajas duplicadas)
CREATE OR REPLACE FUNCTION public.baja_marketing_por_token(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cliente_id uuid;
  v_estaba_activo boolean;
BEGIN
  IF NULLIF(btrim(COALESCE(p_token, '')), '') IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'token_invalido');
  END IF;

  SELECT cliente_id, acepta_marketing INTO v_cliente_id, v_estaba_activo
  FROM public.preferencias_marketing
  WHERE token_baja = btrim(p_token)
  FOR UPDATE;

  IF v_cliente_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'token_no_encontrado');
  END IF;

  IF v_estaba_activo THEN
    UPDATE public.preferencias_marketing
    SET acepta_marketing = false, actualizado_en = now()
    WHERE cliente_id = v_cliente_id;

    UPDATE public.envios_email
    SET estado = 'cancelado'
    WHERE cliente_id = v_cliente_id AND estado = 'pendiente';

    INSERT INTO public.aceptaciones_legales (cliente_id, tipo, version)
    VALUES (v_cliente_id, 'marketing_baja', 'enlace_baja:1.0');
  END IF;

  RETURN jsonb_build_object('ok', true);
END;
$$;

-- 8. SUPABASE STORAGE: BUCKET PÚBLICO DE IMÁGENES DEL CATÁLOGO (solo admin sube/borra)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'beneficios-imagenes',
  'beneficios-imagenes',
  true,
  2097152,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS beneficios_img_public_read ON storage.objects;
CREATE POLICY beneficios_img_public_read ON storage.objects
  FOR SELECT TO public
  USING (bucket_id = 'beneficios-imagenes');

DROP POLICY IF EXISTS beneficios_img_admin_insert ON storage.objects;
CREATE POLICY beneficios_img_admin_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'beneficios-imagenes' AND public.mi_rol() = 'admin');

DROP POLICY IF EXISTS beneficios_img_admin_update ON storage.objects;
CREATE POLICY beneficios_img_admin_update ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'beneficios-imagenes' AND public.mi_rol() = 'admin');

DROP POLICY IF EXISTS beneficios_img_admin_delete ON storage.objects;
CREATE POLICY beneficios_img_admin_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'beneficios-imagenes' AND public.mi_rol() = 'admin');
