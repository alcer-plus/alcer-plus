-- ============================================================================
-- Fidelización-Alcer+ — Migración 04: Fase 3 (Ofertas, Catálogo, Reservas y Canjes)
-- Todas las operaciones de reserva, stock, lotes FIFO y confirmación son atómicas.
-- ============================================================================

-- 1. RPC: Cliente reserva un beneficio y genera QR de canje (reserva puntos + stock temporalmente)
CREATE OR REPLACE FUNCTION public.cliente_reservar_canje(p_beneficio_id uuid)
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
  v_edad integer;
  v_tutor_ok boolean;
  v_token text;
  v_codigo text;
  v_expira timestamptz;
  v_canje public.canjes%ROWTYPE;
  v_intento integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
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

  -- Si es menor de 18, requiere autorización de tutor APROBADA para poder canjear
  IF v_edad < 18 THEN
    SELECT EXISTS (
      SELECT 1 FROM public.autorizaciones_tutor
      WHERE cliente_id = v_uid AND estado = 'aprobada'
    ) INTO v_tutor_ok;

    IF NOT v_tutor_ok THEN
      RETURN jsonb_build_object('ok', false, 'motivo', 'requiere_validacion_tutor');
    END IF;
  END IF;

  -- Liberación perezosa de reservas vencidas y lotes vencidos antes de evaluar saldo
  PERFORM public._mantener_saldo_cliente(v_uid);

  SELECT * INTO v_config
  FROM public.configuracion_puntos
  WHERE vigente_hasta IS NULL
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No hay configuración vigente';
  END IF;

  -- Bloquear saldo y beneficio en orden consistente para evitar deadlocks
  SELECT * INTO v_saldo
  FROM public.saldos
  WHERE cliente_id = v_uid
  FOR UPDATE;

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

  -- Control de stock transaccional si es producto con stock finito
  IF v_ben.stock IS NOT NULL THEN
    IF v_ben.stock <= 0 THEN
      RETURN jsonb_build_object('ok', false, 'motivo', 'sin_stock');
    END IF;

    UPDATE public.beneficios
    SET stock = stock - 1,
        updated_at = now()
    WHERE id = v_ben.id AND stock > 0;
  END IF;

  -- Mover puntos de disponible -> reservado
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
        cliente_id,
        beneficio_id,
        snapshot_titulo,
        snapshot_tipo,
        snapshot_porcentaje_descuento,
        puntos_usados,
        token_qr,
        codigo_corto,
        estado,
        expira_en
      )
      VALUES (
        v_uid,
        v_ben.id,
        v_ben.titulo,
        v_ben.tipo,
        v_ben.porcentaje_descuento,
        v_ben.puntos_requeridos,
        v_token,
        v_codigo,
        'reservado',
        v_expira
      )
      RETURNING * INTO v_canje;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      IF v_intento >= 5 THEN
        RAISE EXCEPTION 'No se pudo generar código único de canje';
      END IF;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'id', v_canje.id,
    'token_qr', v_canje.token_qr,
    'codigo_corto', v_canje.codigo_corto,
    'puntos_usados', v_canje.puntos_usados,
    'snapshot_titulo', v_canje.snapshot_titulo,
    'snapshot_tipo', v_canje.snapshot_tipo,
    'snapshot_porcentaje_descuento', v_canje.snapshot_porcentaje_descuento,
    'expira_en', v_canje.expira_en
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cliente_reservar_canje(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cliente_reservar_canje(uuid) TO authenticated;

-- 2. RPC: Cliente cancela su propia reserva de canje (devuelve puntos y stock)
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

  SELECT * INTO v_canje
  FROM public.canjes
  WHERE id = p_canje_id
    AND cliente_id = v_uid
    AND estado = 'reservado'
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'canje_no_encontrado');
  END IF;

  UPDATE public.canjes
  SET estado = 'cancelado'
  WHERE id = v_canje.id;

  UPDATE public.saldos
  SET puntos_reservados = GREATEST(0, puntos_reservados - v_canje.puntos_usados),
      puntos_disponibles = puntos_disponibles + v_canje.puntos_usados,
      updated_at = now()
  WHERE cliente_id = v_uid;

  UPDATE public.beneficios
  SET stock = stock + 1,
      updated_at = now()
  WHERE id = v_canje.beneficio_id
    AND stock IS NOT NULL;

  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.cliente_cancelar_canje(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cliente_cancelar_canje(uuid) TO authenticated;

-- 3. RPC: Caja consulta un QR o código corto de canje antes de confirmar
CREATE OR REPLACE FUNCTION public.caja_consultar_canje(
  p_token text DEFAULT NULL,
  p_codigo_corto text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caja_id uuid := public.mi_caja_id();
  v_canje public.canjes%ROWTYPE;
  v_cli record;
  v_codigo_norm text;
BEGIN
  IF auth.uid() IS NULL OR v_caja_id IS NULL THEN
    RAISE EXCEPTION 'Acceso denegado: solo cajas activas';
  END IF;

  IF NULLIF(btrim(COALESCE(p_codigo_corto, '')), '') IS NOT NULL THEN
    v_codigo_norm := upper(regexp_replace(btrim(p_codigo_corto), '[^A-Za-z0-9]', '', 'g'));
    SELECT * INTO v_canje
    FROM public.canjes
    WHERE codigo_corto = v_codigo_norm
      AND estado = 'reservado'
      AND expira_en > now();
  ELSIF NULLIF(btrim(COALESCE(p_token, '')), '') IS NOT NULL THEN
    SELECT * INTO v_canje
    FROM public.canjes
    WHERE token_qr = btrim(p_token)
      AND estado = 'reservado'
      AND expira_en > now();
  ELSE
    RETURN jsonb_build_object('ok', false, 'motivo', 'parametros_invalidos');
  END IF;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'canje_invalido_o_expirado');
  END IF;

  SELECT nombre, codigo_cliente INTO v_cli
  FROM public.perfiles
  WHERE id = v_canje.cliente_id;

  RETURN jsonb_build_object(
    'ok', true,
    'id', v_canje.id,
    'snapshot_titulo', v_canje.snapshot_titulo,
    'snapshot_tipo', v_canje.snapshot_tipo,
    'snapshot_porcentaje_descuento', v_canje.snapshot_porcentaje_descuento,
    'puntos_usados', v_canje.puntos_usados,
    'codigo_corto', v_canje.codigo_corto,
    'expira_en', v_canje.expira_en,
    'cliente_nombre', v_cli.nombre,
    'cliente_codigo', v_cli.codigo_cliente
  );
END;
$$;

REVOKE ALL ON FUNCTION public.caja_consultar_canje(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.caja_consultar_canje(text, text) TO authenticated;

-- 4. RPC: Caja confirma canje atómicamente (re-chequea vencimiento de lotes + consume FIFO)
CREATE OR REPLACE FUNCTION public.caja_confirmar_canje(p_canje_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caja_id uuid := public.mi_caja_id();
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

  SELECT * INTO v_canje
  FROM public.canjes
  WHERE id = p_canje_id
  FOR UPDATE;

  IF NOT FOUND OR v_canje.estado <> 'reservado' THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'canje_ya_procesado_o_invalido');
  END IF;

  -- Si la reserva venció, liberarla inmediatamente y rechazar confirmación
  IF v_canje.expira_en <= now() THEN
    PERFORM public._mantener_saldo_cliente(v_canje.cliente_id);
    RETURN jsonb_build_object('ok', false, 'motivo', 'canje_expirado');
  END IF;

  -- Bloquear saldo del cliente
  PERFORM 1 FROM public.saldos WHERE cliente_id = v_canje.cliente_id FOR UPDATE;

  -- Re-chequear que los lotes vigentes (no vencidos durante la reserva) cubran los puntos
  SELECT COALESCE(sum(puntos_restantes), 0) INTO v_lotes_validos
  FROM public.lotes_puntos
  WHERE cliente_id = v_canje.cliente_id
    AND estado = 'activo'
    AND puntos_restantes > 0
    AND (vence_en IS NULL OR vence_en > now());

  IF v_lotes_validos < v_canje.puntos_usados THEN
    -- Lotes vencieron durante la reserva: cancelar reserva, devolver stock y vencer lotes
    UPDATE public.canjes SET estado = 'expirado' WHERE id = v_canje.id;
    UPDATE public.saldos
    SET puntos_reservados = GREATEST(0, puntos_reservados - v_canje.puntos_usados),
        puntos_disponibles = puntos_disponibles + v_canje.puntos_usados,
        updated_at = now()
    WHERE cliente_id = v_canje.cliente_id;
    UPDATE public.beneficios
    SET stock = stock + 1, updated_at = now()
    WHERE id = v_canje.beneficio_id AND stock IS NOT NULL;
    PERFORM public._mantener_saldo_cliente(v_canje.cliente_id);

    RETURN jsonb_build_object('ok', false, 'motivo', 'lotes_vencidos_durante_reserva');
  END IF;

  -- Consolidar canje
  UPDATE public.canjes
  SET estado = 'validado',
      validado_por_caja_id = v_caja_id,
      validado_en = now()
  WHERE id = v_canje.id;

  -- Registrar egreso en libro mayor inmutable
  INSERT INTO public.movimientos_puntos (
    cliente_id, tipo, puntos, referencia_id, caja_id, motivo, idempotency_key, creado_por
  )
  VALUES (
    v_canje.cliente_id,
    'canje',
    -v_canje.puntos_usados,
    v_canje.id,
    v_caja_id,
    v_canje.snapshot_titulo,
    'canje:' || v_canje.id::text,
    auth.uid()
  )
  RETURNING id INTO v_mov_id;

  -- Consumir lotes FIFO (los que vencen antes primero)
  v_restante := v_canje.puntos_usados;
  FOR v_lote IN
    SELECT id, puntos_restantes
    FROM public.lotes_puntos
    WHERE cliente_id = v_canje.cliente_id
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

  -- Descontar de puntos_reservados
  UPDATE public.saldos
  SET puntos_reservados = GREATEST(0, puntos_reservados - v_canje.puntos_usados),
      updated_at = now()
  WHERE cliente_id = v_canje.cliente_id;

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

REVOKE ALL ON FUNCTION public.caja_confirmar_canje(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.caja_confirmar_canje(uuid) TO authenticated;

-- 5. Función batch para limpieza programada (cron) de reservas vencidas
CREATE OR REPLACE FUNCTION public.cron_liberar_reservas_vencidas()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cli_id uuid;
  v_count integer := 0;
BEGIN
  FOR v_cli_id IN
    SELECT DISTINCT cliente_id
    FROM public.canjes
    WHERE estado = 'reservado' AND expira_en <= now()
  LOOP
    PERFORM public._mantener_saldo_cliente(v_cli_id);
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.cron_liberar_reservas_vencidas() FROM PUBLIC;

-- 6. Habilitar Realtime en canjes (confirmación instantánea en el celular del cliente)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'canjes'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.canjes;
  END IF;
END $$;
