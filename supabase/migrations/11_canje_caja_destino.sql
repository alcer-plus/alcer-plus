-- ============================================================================
-- Fidelización-Alcer+ — Migración 11: Selección de Caja Destino en Canjes
-- + Máximo 1 canje reservado activo por cliente (uq_canjes_cliente_reservado)
-- + Blindaje de bandeja de caja y permisos explícitos.
-- ============================================================================

BEGIN;

-- 1. Columna opcional caja_destino_id en canjes (NULL permitido para históricos)
ALTER TABLE public.canjes
  ADD COLUMN IF NOT EXISTS caja_destino_id uuid REFERENCES public.cajas(id);

-- Liberar primero reservas ya vencidas (si existieran 2 vigentes de un mismo cliente,
-- el índice único abortará la transacción sin alterar saldos).
SELECT public.cron_liberar_reservas_vencidas();

CREATE UNIQUE INDEX IF NOT EXISTS uq_canjes_cliente_reservado
  ON public.canjes (cliente_id)
  WHERE estado = 'reservado';

CREATE INDEX IF NOT EXISTS idx_canjes_reservados_caja
  ON public.canjes (caja_destino_id, created_at DESC)
  WHERE estado = 'reservado';

-- 2. RPC read-only mínima para que el cliente liste las cajas activas (sin abrir RLS de cajas)
CREATE OR REPLACE FUNCTION public.listar_cajas_activas()
RETURNS TABLE (
  id uuid,
  codigo text,
  nombre text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  RETURN QUERY
  SELECT c.id, c.codigo, c.nombre
  FROM public.cajas c
  WHERE c.activa = true
  ORDER BY c.codigo ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.listar_cajas_activas() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.listar_cajas_activas() TO authenticated;

-- 3. Recrear cliente_reservar_canje sin sobrecarga vieja (copiada desde commit 973e939)
DROP FUNCTION IF EXISTS public.cliente_reservar_canje(uuid);

CREATE OR REPLACE FUNCTION public.cliente_reservar_canje(
  p_beneficio_id uuid,
  p_caja_destino_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_perfil public.perfiles%ROWTYPE;
  v_config public.configuracion_puntos%ROWTYPE;
  v_saldo public.saldos%ROWTYPE;
  v_ben public.beneficios%ROWTYPE;
  v_caja_nombre text := NULL;
  v_edad integer;
  v_tutor_ok boolean;
  v_token text;
  v_codigo text;
  v_expira timestamptz;
  v_canje public.canjes%ROWTYPE;
  v_intento integer := 0;
  v_constraint text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  -- Orden uniforme: config shared lock ANTES de saldos
  PERFORM pg_advisory_xact_lock_shared(hashtext('alcer_config'));

  SELECT * INTO v_config
  FROM public.configuracion_puntos
  WHERE vigente_hasta IS NULL
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No hay configuración vigente';
  END IF;

  IF v_config.modo_programa <> 'puntos' THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'modo_no_habilitado');
  END IF;

  IF p_caja_destino_id IS NOT NULL THEN
    SELECT nombre INTO v_caja_nombre
    FROM public.cajas
    WHERE id = p_caja_destino_id AND activa = true;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'motivo', 'caja_invalida');
    END IF;
  END IF;

  SELECT * INTO v_perfil FROM public.perfiles WHERE id = v_uid;
  IF NOT FOUND OR v_perfil.rol <> 'cliente' THEN
    RAISE EXCEPTION 'Solo clientes pueden solicitar canjes';
  END IF;

  IF NOT v_perfil.perfil_completo OR v_perfil.estado_cuenta <> 'activa' THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'cuenta_no_habilitada');
  END IF;

  v_edad := CASE
    WHEN v_perfil.fecha_nacimiento IS NOT NULL
    THEN extract(year FROM age(current_date, v_perfil.fecha_nacimiento))::integer
    ELSE 0
  END;

  IF v_edad < 13 THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'menor_13');
  END IF;

  IF v_edad < 18 AND NOT v_config.permitir_menores_13_17 THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'requiere_18_mas');
  END IF;

  IF v_edad < 18 THEN
    SELECT EXISTS (
      SELECT 1 FROM public.autorizaciones_tutor
      WHERE cliente_id = v_uid AND estado = 'aprobada'
    ) INTO v_tutor_ok;

    IF NOT v_tutor_ok THEN
      RETURN jsonb_build_object('ok', false, 'motivo', 'requiere_validacion_tutor');
    END IF;
  END IF;

  -- Mantener vencimientos (libera reservas vencidas) ANTES de chequear canje pendiente
  PERFORM public._mantener_saldo_cliente(v_uid);

  SELECT * INTO v_saldo
  FROM public.saldos
  WHERE cliente_id = v_uid
  FOR UPDATE;

  IF EXISTS (
    SELECT 1 FROM public.canjes
    WHERE cliente_id = v_uid AND estado = 'reservado'
  ) THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'ya_tenes_canje_pendiente');
  END IF;

  SELECT * INTO v_ben
  FROM public.beneficios
  WHERE id = p_beneficio_id
  FOR UPDATE;

  IF NOT FOUND OR NOT v_ben.activo THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'beneficio_no_disponible');
  END IF;

  IF v_ben.solo_mayores_18 AND v_edad < 18 THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'solo_mayores_18');
  END IF;

  IF v_saldo.puntos_disponibles < v_config.minimo_puntos_canje THEN
    RETURN jsonb_build_object(
      'ok', false,
      'motivo', 'no_alcanza_minimo_canje',
      'minimo_requerido', v_config.minimo_puntos_canje
    );
  END IF;

  IF v_saldo.puntos_disponibles < v_ben.puntos_requeridos THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'saldo_insuficiente');
  END IF;

  IF v_ben.stock IS NOT NULL THEN
    IF v_ben.stock <= 0 THEN
      RETURN jsonb_build_object('ok', false, 'motivo', 'sin_stock');
    END IF;

    UPDATE public.beneficios
    SET stock = stock - 1,
        updated_at = now()
    WHERE id = v_ben.id AND stock > 0;
  END IF;

  UPDATE public.saldos
  SET puntos_disponibles = puntos_disponibles - v_ben.puntos_requeridos,
      puntos_reservados = puntos_reservados + v_ben.puntos_requeridos,
      updated_at = now()
  WHERE cliente_id = v_uid;

  v_token := encode(gen_random_bytes(16), 'hex');
  v_expira := now() + make_interval(mins => v_config.vigencia_reserva_canje_minutos);

  LOOP
    v_intento := v_intento + 1;
    v_codigo := public.generar_codigo_alfanumerico(8);
    BEGIN
      INSERT INTO public.canjes (
        cliente_id, beneficio_id, caja_destino_id, snapshot_titulo, snapshot_tipo,
        snapshot_porcentaje_descuento, puntos_usados, token_qr, codigo_corto,
        estado, expira_en
      )
      VALUES (
        v_uid, v_ben.id, p_caja_destino_id, v_ben.titulo, v_ben.tipo,
        v_ben.porcentaje_descuento, v_ben.puntos_requeridos, v_token, v_codigo,
        'reservado', v_expira
      )
      RETURNING * INTO v_canje;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
      IF v_constraint = 'uq_canjes_cliente_reservado' THEN
        -- Última barrera ante concurrencia extrema (rollback implícito del subbloque)
        RETURN jsonb_build_object('ok', false, 'motivo', 'ya_tenes_canje_pendiente');
      END IF;
      IF v_intento >= 5 THEN
        RAISE EXCEPTION 'No se pudo generar código de canje único';
      END IF;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'id', v_canje.id,
    'token_qr', v_canje.token_qr,
    'codigo_corto', v_canje.codigo_corto,
    'expira_en', v_canje.expira_en,
    'puntos_usados', v_canje.puntos_usados,
    'snapshot_titulo', v_canje.snapshot_titulo,
    'caja_destino_id', v_canje.caja_destino_id,
    'caja_destino_nombre', v_caja_nombre
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cliente_reservar_canje(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cliente_reservar_canje(uuid, uuid) TO authenticated;

-- 4. Recrear cliente_reservar_pesos_alcer sin sobrecarga vieja (copiada desde commit 973e939)
DROP FUNCTION IF EXISTS public.cliente_reservar_pesos_alcer(bigint);

CREATE OR REPLACE FUNCTION public.cliente_reservar_pesos_alcer(
  p_monto_pesos bigint,
  p_caja_destino_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_perfil public.perfiles%ROWTYPE;
  v_config public.configuracion_puntos%ROWTYPE;
  v_saldo public.saldos%ROWTYPE;
  v_caja_nombre text := NULL;
  v_edad integer;
  v_tutor_ok boolean;
  v_token text;
  v_codigo text;
  v_expira timestamptz;
  v_canje public.canjes%ROWTYPE;
  v_intento integer := 0;
  v_constraint text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  -- Orden uniforme: config shared lock ANTES de _mantener y saldos
  PERFORM pg_advisory_xact_lock_shared(hashtext('alcer_config'));

  SELECT * INTO v_config
  FROM public.configuracion_puntos
  WHERE vigente_hasta IS NULL
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No hay configuración vigente';
  END IF;

  IF v_config.modo_programa <> 'pesos_alcer' THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'modo_no_habilitado');
  END IF;

  IF p_caja_destino_id IS NOT NULL THEN
    SELECT nombre INTO v_caja_nombre
    FROM public.cajas
    WHERE id = p_caja_destino_id AND activa = true;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'motivo', 'caja_invalida');
    END IF;
  END IF;

  IF p_monto_pesos IS NULL OR p_monto_pesos <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'monto_invalido');
  END IF;

  IF p_monto_pesos < v_config.minimo_pesos_alcer_canje THEN
    RETURN jsonb_build_object(
      'ok', false,
      'motivo', 'no_alcanza_minimo_canje',
      'minimo_requerido', v_config.minimo_pesos_alcer_canje
    );
  END IF;

  SELECT * INTO v_perfil FROM public.perfiles WHERE id = v_uid;
  IF NOT FOUND OR v_perfil.rol <> 'cliente' THEN
    RAISE EXCEPTION 'Solo clientes pueden solicitar canjes';
  END IF;

  IF NOT v_perfil.perfil_completo OR v_perfil.estado_cuenta <> 'activa' THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'cuenta_no_habilitada');
  END IF;

  v_edad := CASE
    WHEN v_perfil.fecha_nacimiento IS NOT NULL
    THEN extract(year FROM age(current_date, v_perfil.fecha_nacimiento))::integer
    ELSE 0
  END;

  IF v_edad < 13 THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'menor_13');
  END IF;

  IF v_edad < 18 AND NOT v_config.permitir_menores_13_17 THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'requiere_18_mas');
  END IF;

  IF v_edad < 18 THEN
    SELECT EXISTS (
      SELECT 1 FROM public.autorizaciones_tutor
      WHERE cliente_id = v_uid AND estado = 'aprobada'
    ) INTO v_tutor_ok;

    IF NOT v_tutor_ok THEN
      RETURN jsonb_build_object('ok', false, 'motivo', 'requiere_validacion_tutor');
    END IF;
  END IF;

  -- Mantener vencimientos (libera reservas vencidas) ANTES de chequear canje pendiente
  PERFORM public._mantener_saldo_cliente(v_uid);

  SELECT * INTO v_saldo
  FROM public.saldos
  WHERE cliente_id = v_uid
  FOR UPDATE;

  IF EXISTS (
    SELECT 1 FROM public.canjes
    WHERE cliente_id = v_uid AND estado = 'reservado'
  ) THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'ya_tenes_canje_pendiente');
  END IF;

  IF v_saldo.puntos_disponibles < p_monto_pesos THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'saldo_insuficiente');
  END IF;

  UPDATE public.saldos
  SET puntos_disponibles = puntos_disponibles - p_monto_pesos,
      puntos_reservados = puntos_reservados + p_monto_pesos,
      updated_at = now()
  WHERE cliente_id = v_uid;

  v_token := encode(gen_random_bytes(16), 'hex');
  v_expira := now() + make_interval(mins => v_config.vigencia_reserva_canje_minutos);

  LOOP
    v_intento := v_intento + 1;
    v_codigo := public.generar_codigo_alfanumerico(8);
    BEGIN
      INSERT INTO public.canjes (
        cliente_id, beneficio_id, caja_destino_id, snapshot_titulo, snapshot_tipo,
        snapshot_porcentaje_descuento, puntos_usados, token_qr, codigo_corto,
        estado, expira_en
      )
      VALUES (
        v_uid, NULL, p_caja_destino_id, 'Canje de $ ' || p_monto_pesos || ' Alcer', 'pesos_alcer',
        NULL, p_monto_pesos, v_token, v_codigo,
        'reservado', v_expira
      )
      RETURNING * INTO v_canje;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
      IF v_constraint = 'uq_canjes_cliente_reservado' THEN
        RETURN jsonb_build_object('ok', false, 'motivo', 'ya_tenes_canje_pendiente');
      END IF;
      IF v_intento >= 5 THEN
        RAISE EXCEPTION 'No se pudo generar código de canje único';
      END IF;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'id', v_canje.id,
    'token_qr', v_canje.token_qr,
    'codigo_corto', v_canje.codigo_corto,
    'expira_en', v_canje.expira_en,
    'monto_pesos', v_canje.puntos_usados,
    'snapshot_titulo', v_canje.snapshot_titulo,
    'caja_destino_id', v_canje.caja_destino_id,
    'caja_destino_nombre', v_caja_nombre
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cliente_reservar_pesos_alcer(bigint, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cliente_reservar_pesos_alcer(bigint, uuid) TO authenticated;

-- 5. Recrear caja_listar_canjes_pendientes con filtro por caja destino + opción incluir otras cajas
DROP FUNCTION IF EXISTS public.caja_listar_canjes_pendientes();

CREATE OR REPLACE FUNCTION public.caja_listar_canjes_pendientes(
  p_incluir_otras_cajas boolean DEFAULT false
)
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
  cliente_codigo text,
  caja_destino_id uuid,
  caja_destino_nombre text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rol text := public.mi_rol();
  v_mi_caja uuid := public.mi_caja_id();
BEGIN
  IF auth.uid() IS NULL OR v_rol NOT IN ('caja', 'admin') THEN
    RAISE EXCEPTION 'Acceso denegado';
  END IF;

  IF v_rol = 'caja' AND v_mi_caja IS NULL THEN
    RAISE EXCEPTION 'Acceso denegado: caja inactiva o no asociada';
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
    p.nombre AS cliente_nombre,
    p.codigo_cliente AS cliente_codigo,
    c.caja_destino_id,
    cd.nombre AS caja_destino_nombre
  FROM public.canjes c
  JOIN public.perfiles p ON p.id = c.cliente_id
  LEFT JOIN public.cajas cd ON cd.id = c.caja_destino_id
  WHERE c.estado = 'reservado'
    AND c.expira_en > now()
    AND (
      COALESCE(p_incluir_otras_cajas, false) = true
      OR v_rol = 'admin'
      OR c.caja_destino_id IS NULL
      OR c.caja_destino_id = v_mi_caja
    )
  ORDER BY c.created_at DESC
  LIMIT 30;
END;
$$;

REVOKE ALL ON FUNCTION public.caja_listar_canjes_pendientes(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.caja_listar_canjes_pendientes(boolean) TO authenticated;

-- 6. Reafirmar permisos explícitos en cliente_cancelar_canje
REVOKE ALL ON FUNCTION public.cliente_cancelar_canje(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cliente_cancelar_canje(uuid) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
