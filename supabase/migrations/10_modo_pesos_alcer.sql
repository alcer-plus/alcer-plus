-- ============================================================================
-- Fidelización-Alcer+ — Migración 10: Modo Pesos Alcer ($ Alcer)
-- Incorpora el modo configurable 'pesos_alcer' en paralelo al modo 'puntos',
-- manteniendo un único motor transaccional auditado, unidad histórica,
-- advisory locks sin deadlocks y conversión atómica por regla comercial.
-- ============================================================================

-- 1. Extensión de configuracion_puntos
ALTER TABLE public.configuracion_puntos
  ADD COLUMN IF NOT EXISTS modo_programa text NOT NULL DEFAULT 'puntos'
    CHECK (modo_programa IN ('puntos', 'pesos_alcer')),
  ADD COLUMN IF NOT EXISTS porcentaje_pesos_alcer numeric(5,2) NOT NULL DEFAULT 2.00
    CHECK (porcentaje_pesos_alcer >= 0.01 AND porcentaje_pesos_alcer <= 50.00),
  ADD COLUMN IF NOT EXISTS redondeo_pesos_alcer text NOT NULL DEFAULT 'abajo'
    CHECK (redondeo_pesos_alcer IN ('abajo', 'cercano', 'arriba')),
  ADD COLUMN IF NOT EXISTS pesos_alcer_bienvenida bigint NOT NULL DEFAULT 0
    CHECK (pesos_alcer_bienvenida >= 0),
  ADD COLUMN IF NOT EXISTS minimo_pesos_alcer_canje bigint NOT NULL DEFAULT 100
    CHECK (minimo_pesos_alcer_canje >= 0),
  ADD COLUMN IF NOT EXISTS vencimiento_pesos_alcer_dias integer DEFAULT 90
    CHECK (vencimiento_pesos_alcer_dias IS NULL OR vencimiento_pesos_alcer_dias > 0),
  ADD COLUMN IF NOT EXISTS tope_diario_pesos_alcer bigint
    CHECK (tope_diario_pesos_alcer IS NULL OR tope_diario_pesos_alcer > 0);

-- 2. Unidad histórica en lotes_puntos, movimientos_puntos y qr_emisiones
-- Usamos DEFAULT 'puntos' al agregar la columna (backfill instantáneo sin disparar triggers de inmutabilidad)
-- y luego DROP DEFAULT para que el trigger BEFORE INSERT asigne siempre el modo vigente si viene NULL.
ALTER TABLE public.lotes_puntos ADD COLUMN IF NOT EXISTS unidad text NOT NULL DEFAULT 'puntos';
ALTER TABLE public.lotes_puntos ALTER COLUMN unidad DROP DEFAULT;
ALTER TABLE public.lotes_puntos DROP CONSTRAINT IF EXISTS chk_lotes_puntos_unidad;
ALTER TABLE public.lotes_puntos ADD CONSTRAINT chk_lotes_puntos_unidad
  CHECK (unidad IN ('puntos', 'pesos_alcer'));

-- Preservar 'agotado' y sumar 'convertido' al CHECK de lotes_puntos.estado
DO $$
DECLARE
  v_con record;
BEGIN
  FOR v_con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.lotes_puntos'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%estado%'
  LOOP
    EXECUTE format('ALTER TABLE public.lotes_puntos DROP CONSTRAINT %I', v_con.conname);
  END LOOP;
END $$;

ALTER TABLE public.lotes_puntos
  ADD CONSTRAINT chk_lotes_puntos_estado
  CHECK (estado IN ('activo', 'agotado', 'vencido', 'convertido'));

ALTER TABLE public.movimientos_puntos ADD COLUMN IF NOT EXISTS unidad text NOT NULL DEFAULT 'puntos';
ALTER TABLE public.movimientos_puntos ALTER COLUMN unidad DROP DEFAULT;
ALTER TABLE public.movimientos_puntos DROP CONSTRAINT IF EXISTS chk_movimientos_puntos_unidad;
ALTER TABLE public.movimientos_puntos ADD CONSTRAINT chk_movimientos_puntos_unidad
  CHECK (unidad IN ('puntos', 'pesos_alcer'));

ALTER TABLE public.qr_emisiones
  ADD COLUMN IF NOT EXISTS modo_programa_emision text NOT NULL DEFAULT 'puntos'
    CHECK (modo_programa_emision IN ('puntos', 'pesos_alcer'));

-- Trigger BEFORE INSERT que completa unidad desde el modo vigente si no viene explícita
CREATE OR REPLACE FUNCTION public._trg_asignar_unidad_vigente()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_modo text;
BEGIN
  IF NEW.unidad IS NULL THEN
    SELECT modo_programa INTO v_modo
    FROM public.configuracion_puntos
    WHERE vigente_hasta IS NULL
    LIMIT 1;
    NEW.unidad := COALESCE(v_modo, 'puntos');
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public._trg_asignar_unidad_vigente() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_lotes_asignar_unidad ON public.lotes_puntos;
CREATE TRIGGER trg_lotes_asignar_unidad
  BEFORE INSERT ON public.lotes_puntos
  FOR EACH ROW EXECUTE FUNCTION public._trg_asignar_unidad_vigente();

DROP TRIGGER IF EXISTS trg_movimientos_asignar_unidad ON public.movimientos_puntos;
CREATE TRIGGER trg_movimientos_asignar_unidad
  BEFORE INSERT ON public.movimientos_puntos
  FOR EACH ROW EXECUTE FUNCTION public._trg_asignar_unidad_vigente();

-- 3. Extensión de canjes para permitir canjes directos de Pesos Alcer (beneficio_id NULL)
ALTER TABLE public.canjes ALTER COLUMN beneficio_id DROP NOT NULL;
ALTER TABLE public.canjes DROP CONSTRAINT IF EXISTS chk_canjes_beneficio_o_pesos;
ALTER TABLE public.canjes ADD CONSTRAINT chk_canjes_beneficio_o_pesos
  CHECK (
    (snapshot_tipo = 'pesos_alcer' AND beneficio_id IS NULL)
    OR
    (snapshot_tipo <> 'pesos_alcer' AND beneficio_id IS NOT NULL)
  );

-- 4. Función exacta de cálculo para Pesos Alcer (aritmética numeric sin overflow)
CREATE OR REPLACE FUNCTION public.calcular_pesos_alcer(
  p_monto_centavos bigint,
  p_porcentaje numeric,
  p_regla_redondeo text
)
RETURNS bigint
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_bps numeric;
  v_exacto numeric;
BEGIN
  IF p_monto_centavos IS NULL OR p_monto_centavos <= 0 OR p_monto_centavos > 999999999999 THEN
    RETURN 0;
  END IF;
  IF p_porcentaje IS NULL OR p_porcentaje < 0.01 OR p_porcentaje > 50.00 THEN
    RETURN 0;
  END IF;

  v_bps := round(p_porcentaje * 100);
  v_exacto := (p_monto_centavos::numeric * v_bps) / 1000000;

  IF p_regla_redondeo = 'arriba' THEN
    RETURN ceil(v_exacto)::bigint;
  ELSIF p_regla_redondeo = 'cercano' THEN
    RETURN floor(v_exacto + 0.5)::bigint;
  ELSE
    RETURN floor(v_exacto)::bigint;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.calcular_pesos_alcer(bigint, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.calcular_pesos_alcer(bigint, numeric, text) TO authenticated;

-- Helper interno: conversión exacta del total económico de un cliente entre modos
CREATE OR REPLACE FUNCTION public._calcular_conversion_total(
  p_total bigint,
  p_desde text,
  p_cfg public.configuracion_puntos
)
RETURNS bigint
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_gasto_centavos numeric;
  v_bps numeric;
  v_exacto numeric;
BEGIN
  IF p_total IS NULL OR p_total <= 0 THEN
    RETURN 0;
  END IF;

  v_bps := round(p_cfg.porcentaje_pesos_alcer * 100);

  IF p_desde = 'puntos' THEN
    -- Puntos -> gasto equivalente en centavos -> Pesos Alcer
    v_gasto_centavos := (p_total::numeric * p_cfg.pesos_base_centavos::numeric) / p_cfg.puntos_por_base::numeric;
    v_exacto := (v_gasto_centavos * v_bps) / 1000000;
    IF p_cfg.redondeo_pesos_alcer = 'arriba' THEN
      RETURN ceil(v_exacto)::bigint;
    ELSIF p_cfg.redondeo_pesos_alcer = 'cercano' THEN
      RETURN floor(v_exacto + 0.5)::bigint;
    ELSE
      RETURN floor(v_exacto)::bigint;
    END IF;
  ELSE
    -- Pesos Alcer -> gasto equivalente en centavos -> Puntos
    v_gasto_centavos := (p_total::numeric * 1000000) / v_bps;
    v_exacto := (v_gasto_centavos * p_cfg.puntos_por_base::numeric) / p_cfg.pesos_base_centavos::numeric;
    IF p_cfg.regla_redondeo = 'arriba' THEN
      RETURN ceil(v_exacto)::bigint;
    ELSIF p_cfg.regla_redondeo = 'cercano' THEN
      RETURN floor(v_exacto + 0.5)::bigint;
    ELSE
      RETURN floor(v_exacto)::bigint;
    END IF;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public._calcular_conversion_total(bigint, text, public.configuracion_puntos) FROM PUBLIC, anon, authenticated;

-- 5. Eliminar firma vieja de admin_actualizar_configuracion (evitar sobrecarga expuesta)
DROP FUNCTION IF EXISTS public.admin_actualizar_configuracion(
  bigint, bigint, text, bigint, bigint, integer, integer, integer, bigint, boolean, text
);

-- 5.1 RPC Admin: Guardar configuración de Puntos (sin tocar Pesos Alcer ni modo)
CREATE OR REPLACE FUNCTION public.admin_guardar_config_puntos(
  p_version_esperada integer,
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
  p_motivo text DEFAULT 'Actualización configuración de puntos'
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
  v_next_version integer;
BEGIN
  IF v_uid IS NULL OR public.mi_rol() <> 'admin' THEN
    RAISE EXCEPTION 'Acceso denegado: se requiere rol admin';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('alcer_config'));

  SELECT * INTO v_actual
  FROM public.configuracion_puntos
  WHERE vigente_hasta IS NULL
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No hay configuración vigente';
  END IF;

  IF p_version_esperada IS NULL THEN
    RAISE EXCEPTION 'p_version_esperada es obligatorio';
  END IF;

  IF v_actual.version <> p_version_esperada THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'version_desactualizada', 'version_actual', v_actual.version);
  END IF;

  SELECT COALESCE(max(version), 0) + 1 INTO v_next_version FROM public.configuracion_puntos;

  UPDATE public.configuracion_puntos
  SET vigente_hasta = now()
  WHERE id = v_actual.id;

  INSERT INTO public.configuracion_puntos (
    version,
    modo_programa,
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
    resumen_semanal_activo,
    porcentaje_pesos_alcer,
    redondeo_pesos_alcer,
    pesos_alcer_bienvenida,
    minimo_pesos_alcer_canje,
    vencimiento_pesos_alcer_dias,
    tope_diario_pesos_alcer,
    creado_por
  )
  VALUES (
    v_next_version,
    v_actual.modo_programa,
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
    COALESCE(v_actual.resumen_semanal_activo, false),
    v_actual.porcentaje_pesos_alcer,
    v_actual.redondeo_pesos_alcer,
    v_actual.pesos_alcer_bienvenida,
    v_actual.minimo_pesos_alcer_canje,
    v_actual.vencimiento_pesos_alcer_dias,
    v_actual.tope_diario_pesos_alcer,
    v_uid
  )
  RETURNING * INTO v_nueva;

  INSERT INTO public.auditoria (
    actor_id, rol, accion, entidad, entidad_id, antes_json, despues_json, motivo
  )
  VALUES (
    v_uid, 'admin', 'guardar_config_puntos', 'configuracion_puntos', v_nueva.id::text,
    to_jsonb(v_actual), to_jsonb(v_nueva),
    COALESCE(NULLIF(btrim(p_motivo), ''), 'Actualización configuración de puntos')
  );

  RETURN jsonb_build_object('ok', true, 'version', v_nueva.version, 'id', v_nueva.id);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_guardar_config_puntos(integer, bigint, bigint, text, bigint, bigint, integer, integer, integer, bigint, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_guardar_config_puntos(integer, bigint, bigint, text, bigint, bigint, integer, integer, integer, bigint, boolean, text) TO authenticated;

-- 5.2 RPC Admin: Guardar configuración de Pesos Alcer (permite NULL en vencimiento y tope diario)
CREATE OR REPLACE FUNCTION public.admin_guardar_config_pesos_alcer(
  p_version_esperada integer,
  p_porcentaje_pesos_alcer numeric,
  p_redondeo_pesos_alcer text,
  p_pesos_alcer_bienvenida bigint,
  p_minimo_pesos_alcer_canje bigint,
  p_vencimiento_pesos_alcer_dias integer,
  p_tope_diario_pesos_alcer bigint,
  p_vigencia_qr_minutos integer,
  p_vigencia_reserva_canje_minutos integer,
  p_tope_monto_qr_centavos bigint,
  p_permitir_menores_13_17 boolean,
  p_motivo text DEFAULT 'Actualización configuración de Pesos Alcer'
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
  v_next_version integer;
BEGIN
  IF v_uid IS NULL OR public.mi_rol() <> 'admin' THEN
    RAISE EXCEPTION 'Acceso denegado: se requiere rol admin';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('alcer_config'));

  SELECT * INTO v_actual
  FROM public.configuracion_puntos
  WHERE vigente_hasta IS NULL
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No hay configuración vigente';
  END IF;

  IF p_version_esperada IS NULL THEN
    RAISE EXCEPTION 'p_version_esperada es obligatorio';
  END IF;

  IF v_actual.version <> p_version_esperada THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'version_desactualizada', 'version_actual', v_actual.version);
  END IF;

  SELECT COALESCE(max(version), 0) + 1 INTO v_next_version FROM public.configuracion_puntos;

  UPDATE public.configuracion_puntos
  SET vigente_hasta = now()
  WHERE id = v_actual.id;

  INSERT INTO public.configuracion_puntos (
    version,
    modo_programa,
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
    resumen_semanal_activo,
    porcentaje_pesos_alcer,
    redondeo_pesos_alcer,
    pesos_alcer_bienvenida,
    minimo_pesos_alcer_canje,
    vencimiento_pesos_alcer_dias,
    tope_diario_pesos_alcer,
    creado_por
  )
  VALUES (
    v_next_version,
    v_actual.modo_programa,
    v_actual.pesos_base_centavos,
    v_actual.puntos_por_base,
    v_actual.regla_redondeo,
    v_actual.puntos_bienvenida,
    v_actual.minimo_puntos_canje,
    v_actual.dias_vencimiento,
    p_vigencia_qr_minutos,
    p_vigencia_reserva_canje_minutos,
    p_tope_monto_qr_centavos,
    p_permitir_menores_13_17,
    COALESCE(v_actual.resumen_semanal_activo, false),
    p_porcentaje_pesos_alcer,
    p_redondeo_pesos_alcer,
    p_pesos_alcer_bienvenida,
    p_minimo_pesos_alcer_canje,
    p_vencimiento_pesos_alcer_dias,
    p_tope_diario_pesos_alcer,
    v_uid
  )
  RETURNING * INTO v_nueva;

  INSERT INTO public.auditoria (
    actor_id, rol, accion, entidad, entidad_id, antes_json, despues_json, motivo
  )
  VALUES (
    v_uid, 'admin', 'guardar_config_pesos_alcer', 'configuracion_puntos', v_nueva.id::text,
    to_jsonb(v_actual), to_jsonb(v_nueva),
    COALESCE(NULLIF(btrim(p_motivo), ''), 'Actualización configuración de Pesos Alcer')
  );

  RETURN jsonb_build_object('ok', true, 'version', v_nueva.version, 'id', v_nueva.id);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_guardar_config_pesos_alcer(integer, numeric, text, bigint, bigint, integer, bigint, integer, integer, bigint, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_guardar_config_pesos_alcer(integer, numeric, text, bigint, bigint, integer, bigint, integer, integer, bigint, boolean, text) TO authenticated;

-- 5.3 RPC Admin: Previsualizar cambio de modo (incluye conciliación previa)
CREATE OR REPLACE FUNCTION public.admin_previsualizar_cambio_modo(p_nuevo_modo text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_actual public.configuracion_puntos%ROWTYPE;
  v_canjes_reservados integer := 0;
  v_emails_pendientes integer := 0;
  v_emails_enviando integer := 0;
  v_inconsistencias integer := 0;
  v_clientes_afectados integer := 0;
  v_total_actual bigint := 0;
  v_total_nuevo bigint := 0;
  v_ejemplo_origen bigint;
  v_ejemplo_destino bigint;
  v_cli record;
BEGIN
  IF v_uid IS NULL OR public.mi_rol() <> 'admin' THEN
    RAISE EXCEPTION 'Acceso denegado: se requiere rol admin';
  END IF;

  IF p_nuevo_modo NOT IN ('puntos', 'pesos_alcer') THEN
    RAISE EXCEPTION 'Modo inválido';
  END IF;

  SELECT * INTO v_actual
  FROM public.configuracion_puntos
  WHERE vigente_hasta IS NULL
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No hay configuración vigente';
  END IF;

  SELECT count(*) INTO v_canjes_reservados
  FROM public.canjes
  WHERE estado = 'reservado' AND expira_en > now();

  SELECT count(*) INTO v_emails_pendientes
  FROM public.envios_email
  WHERE estado = 'pendiente';

  SELECT count(*) INTO v_emails_enviando
  FROM public.envios_email
  WHERE estado = 'enviando';

  -- Conciliación previa de clientes con saldo o lotes activos
  SELECT count(*) INTO v_inconsistencias
  FROM public.saldos s
  WHERE (s.puntos_disponibles + s.puntos_reservados) <> COALESCE((
    SELECT sum(l.puntos_restantes)
    FROM public.lotes_puntos l
    WHERE l.cliente_id = s.cliente_id
      AND l.estado = 'activo'
      AND l.puntos_restantes > 0
      AND (l.vence_en IS NULL OR l.vence_en > now())
  ), 0);

  FOR v_cli IN
    SELECT cliente_id, COALESCE(sum(puntos_restantes), 0)::bigint AS total_cli
    FROM public.lotes_puntos
    WHERE estado = 'activo'
      AND puntos_restantes > 0
      AND (vence_en IS NULL OR vence_en > now())
    GROUP BY cliente_id
  LOOP
    v_clientes_afectados := v_clientes_afectados + 1;
    v_total_actual := v_total_actual + v_cli.total_cli;
    v_total_nuevo := v_total_nuevo + public._calcular_conversion_total(v_cli.total_cli, v_actual.modo_programa, v_actual);
  END LOOP;

  v_ejemplo_origen := CASE WHEN v_actual.modo_programa = 'puntos' THEN v_actual.puntos_por_base * 10 ELSE 1000 END;
  v_ejemplo_destino := public._calcular_conversion_total(v_ejemplo_origen, v_actual.modo_programa, v_actual);

  RETURN jsonb_build_object(
    'ok', true,
    'version_actual', v_actual.version,
    'modo_actual', v_actual.modo_programa,
    'modo_destino', p_nuevo_modo,
    'canjes_reservados', v_canjes_reservados,
    'emails_pendientes', v_emails_pendientes,
    'emails_enviando', v_emails_enviando,
    'inconsistencias', v_inconsistencias,
    'clientes_afectados', v_clientes_afectados,
    'total_unidad_actual', v_total_actual,
    'total_unidad_nueva', v_total_nuevo,
    'ejemplo_origen', v_ejemplo_origen,
    'ejemplo_destino', v_ejemplo_destino
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_previsualizar_cambio_modo(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_previsualizar_cambio_modo(text) TO authenticated;

-- 5.4 RPC Admin: Cambio de modo atómico con conversión exacta por cliente (sin inflación artificial)
CREATE OR REPLACE FUNCTION public.admin_cambiar_modo_programa(
  p_nuevo_modo text,
  p_version_esperada integer,
  p_cancelar_emails_pendientes boolean DEFAULT false,
  p_motivo text DEFAULT 'Cambio de modo del programa'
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
  v_next_version integer;
  v_canjes_reservados integer;
  v_emails_enviando integer;
  v_emails_pendientes integer;
  v_qr_anulados integer := 0;
  v_cli_id uuid;
  v_saldo public.saldos%ROWTYPE;
  v_suma_lotes bigint;
  v_lotes_otra_unidad integer;
  v_nuevo_total_cli bigint;
  v_asignado_cli bigint;
  v_lotes_count integer;
  v_idx integer;
  v_lote record;
  v_monto_lote_nuevo bigint;
  v_mov_neg_id uuid;
  v_mov_pos_id uuid;
  v_clientes_convertidos integer := 0;
  v_total_viejo_global bigint := 0;
  v_total_nuevo_global bigint := 0;
BEGIN
  IF v_uid IS NULL OR public.mi_rol() <> 'admin' THEN
    RAISE EXCEPTION 'Acceso denegado: se requiere rol admin';
  END IF;

  IF p_nuevo_modo NOT IN ('puntos', 'pesos_alcer') THEN
    RAISE EXCEPTION 'Modo inválido';
  END IF;

  SET LOCAL statement_timeout = '60s';
  PERFORM pg_advisory_xact_lock(hashtext('alcer_config'));

  SELECT * INTO v_actual
  FROM public.configuracion_puntos
  WHERE vigente_hasta IS NULL
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No hay configuración vigente';
  END IF;

  IF v_actual.version <> p_version_esperada THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'version_desactualizada', 'version_actual', v_actual.version);
  END IF;

  IF v_actual.modo_programa = p_nuevo_modo THEN
    RETURN jsonb_build_object('ok', true, 'sin_cambios', true, 'version', v_actual.version);
  END IF;

  -- Liberar primero reservas ya vencidas
  PERFORM public.cron_liberar_reservas_vencidas();

  SELECT count(*) INTO v_canjes_reservados
  FROM public.canjes
  WHERE estado = 'reservado';

  IF v_canjes_reservados > 0 THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'canjes_pendientes_en_curso', 'cantidad', v_canjes_reservados);
  END IF;

  SELECT count(*) INTO v_emails_enviando
  FROM public.envios_email
  WHERE estado = 'enviando';

  IF v_emails_enviando > 0 THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'emails_enviando_en_curso', 'cantidad', v_emails_enviando);
  END IF;

  SELECT count(*) INTO v_emails_pendientes
  FROM public.envios_email
  WHERE estado = 'pendiente';

  IF v_emails_pendientes > 0 THEN
    IF NOT COALESCE(p_cancelar_emails_pendientes, false) THEN
      RETURN jsonb_build_object('ok', false, 'motivo', 'emails_pendientes_en_cola', 'cantidad', v_emails_pendientes);
    END IF;

    UPDATE public.envios_email
    SET estado = 'cancelado',
        ultimo_error = 'Cancelado por cambio de modo del programa'
    WHERE estado = 'pendiente';
  END IF;

  -- Anular QR pendientes del modo anterior
  UPDATE public.qr_emisiones
  SET estado = 'anulado'
  WHERE estado = 'pendiente';
  GET DIAGNOSTICS v_qr_anulados = ROW_COUNT;

  -- Ejecutar mantenimiento de vencimientos de todos los clientes ANTES de cambiar la configuración vigente,
  -- para que cualquier lote vencido quede registrado con la unidad ANTERIOR (v_actual.modo_programa).
  FOR v_cli_id IN
    SELECT s.cliente_id
    FROM public.saldos s
    WHERE s.puntos_disponibles > 0
       OR s.puntos_reservados > 0
       OR EXISTS (
         SELECT 1 FROM public.lotes_puntos l
         WHERE l.cliente_id = s.cliente_id AND l.estado = 'activo' AND l.puntos_restantes > 0
       )
    ORDER BY s.cliente_id ASC
  LOOP
    PERFORM public._mantener_saldo_cliente(v_cli_id);
  END LOOP;

  -- Cerrar versión actual e insertar nueva versión con el modo destino
  SELECT COALESCE(max(version), 0) + 1 INTO v_next_version FROM public.configuracion_puntos;

  UPDATE public.configuracion_puntos
  SET vigente_hasta = now()
  WHERE id = v_actual.id;

  INSERT INTO public.configuracion_puntos (
    version,
    modo_programa,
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
    resumen_semanal_activo,
    porcentaje_pesos_alcer,
    redondeo_pesos_alcer,
    pesos_alcer_bienvenida,
    minimo_pesos_alcer_canje,
    vencimiento_pesos_alcer_dias,
    tope_diario_pesos_alcer,
    creado_por
  )
  VALUES (
    v_next_version,
    p_nuevo_modo,
    v_actual.pesos_base_centavos,
    v_actual.puntos_por_base,
    v_actual.regla_redondeo,
    v_actual.puntos_bienvenida,
    v_actual.minimo_puntos_canje,
    v_actual.dias_vencimiento,
    v_actual.vigencia_qr_minutos,
    v_actual.vigencia_reserva_canje_minutos,
    v_actual.tope_monto_qr_centavos,
    v_actual.permitir_menores_13_17,
    COALESCE(v_actual.resumen_semanal_activo, false),
    v_actual.porcentaje_pesos_alcer,
    v_actual.redondeo_pesos_alcer,
    v_actual.pesos_alcer_bienvenida,
    v_actual.minimo_pesos_alcer_canje,
    v_actual.vencimiento_pesos_alcer_dias,
    v_actual.tope_diario_pesos_alcer,
    v_uid
  )
  RETURNING * INTO v_nueva;

  -- Conversión atómica por cliente (orden determinístico por cliente_id; vencimientos ya mantenidos arriba)
  FOR v_cli_id IN
    SELECT s.cliente_id
    FROM public.saldos s
    WHERE s.puntos_disponibles > 0
       OR s.puntos_reservados > 0
       OR EXISTS (
         SELECT 1 FROM public.lotes_puntos l
         WHERE l.cliente_id = s.cliente_id AND l.estado = 'activo' AND l.puntos_restantes > 0
       )
    ORDER BY s.cliente_id ASC
  LOOP
    SELECT * INTO v_saldo
    FROM public.saldos
    WHERE cliente_id = v_cli_id
    FOR UPDATE;

    IF v_saldo.puntos_reservados <> 0 THEN
      RAISE EXCEPTION 'inconsistencia_saldo_cliente: cliente % tiene saldo reservado sin canje activo', v_cli_id;
    END IF;

    SELECT count(*) INTO v_lotes_otra_unidad
    FROM public.lotes_puntos
    WHERE cliente_id = v_cli_id
      AND estado = 'activo'
      AND puntos_restantes > 0
      AND unidad <> v_actual.modo_programa;

    IF v_lotes_otra_unidad > 0 THEN
      RAISE EXCEPTION 'inconsistencia_saldo_cliente: cliente % tiene lotes activos de otra unidad', v_cli_id;
    END IF;

    SELECT COALESCE(sum(puntos_restantes), 0), count(*)
    INTO v_suma_lotes, v_lotes_count
    FROM public.lotes_puntos
    WHERE cliente_id = v_cli_id
      AND estado = 'activo'
      AND puntos_restantes > 0;

    IF v_suma_lotes <> v_saldo.puntos_disponibles THEN
      RAISE EXCEPTION 'inconsistencia_saldo_cliente: cliente % difiere entre lotes (%) y saldo (%)',
        v_cli_id, v_suma_lotes, v_saldo.puntos_disponibles;
    END IF;

    IF v_suma_lotes <= 0 THEN
      CONTINUE;
    END IF;

    -- Total económico convertido sobre el conjunto del cliente (preserva exactitud, sin inflación)
    v_nuevo_total_cli := public._calcular_conversion_total(v_suma_lotes, v_actual.modo_programa, v_actual);
    v_asignado_cli := 0;
    v_idx := 0;

    -- Movimiento negativo de cierre en la unidad anterior
    INSERT INTO public.movimientos_puntos (
      cliente_id, tipo, puntos, configuracion_id, motivo, unidad, creado_por
    )
    VALUES (
      v_cli_id, 'ajuste', -v_suma_lotes, v_nueva.id,
      'Conversión por cambio de modo (' || v_actual.modo_programa || ' -> ' || p_nuevo_modo || ')',
      v_actual.modo_programa, v_uid
    )
    RETURNING id INTO v_mov_neg_id;

    -- Movimiento positivo en la unidad nueva (si > 0)
    v_mov_pos_id := NULL;
    IF v_nuevo_total_cli > 0 THEN
      INSERT INTO public.movimientos_puntos (
        cliente_id, tipo, puntos, configuracion_id, motivo, unidad, creado_por
      )
      VALUES (
        v_cli_id, 'ajuste', v_nuevo_total_cli, v_nueva.id,
        'Conversión por cambio de modo (' || v_actual.modo_programa || ' -> ' || p_nuevo_modo || ')',
        p_nuevo_modo, v_uid
      )
      RETURNING id INTO v_mov_pos_id;
    END IF;

    -- Cerrar lotes viejos y distribuir el total convertido en lotes nuevos respetando vencimientos FIFO
    FOR v_lote IN
      SELECT id, puntos_restantes, vence_en
      FROM public.lotes_puntos
      WHERE cliente_id = v_cli_id
        AND estado = 'activo'
        AND puntos_restantes > 0
      ORDER BY vence_en ASC NULLS LAST, created_at ASC
      FOR UPDATE
    LOOP
      v_idx := v_idx + 1;

      UPDATE public.lotes_puntos
      SET puntos_restantes = 0,
          estado = 'convertido'
      WHERE id = v_lote.id;

      IF v_nuevo_total_cli > 0 THEN
        IF v_idx = v_lotes_count THEN
          v_monto_lote_nuevo := v_nuevo_total_cli - v_asignado_cli;
        ELSE
          v_monto_lote_nuevo := floor((v_lote.puntos_restantes::numeric * v_nuevo_total_cli::numeric) / v_suma_lotes::numeric)::bigint;
        END IF;

        IF v_monto_lote_nuevo > 0 THEN
          INSERT INTO public.lotes_puntos (
            cliente_id, movimiento_origen_id, puntos_originales, puntos_restantes, vence_en, estado, unidad
          )
          VALUES (
            v_cli_id, v_mov_pos_id, v_monto_lote_nuevo, v_monto_lote_nuevo, v_lote.vence_en, 'activo', p_nuevo_modo
          );
          v_asignado_cli := v_asignado_cli + v_monto_lote_nuevo;
        END IF;
      END IF;
    END LOOP;

    UPDATE public.saldos
    SET puntos_disponibles = v_nuevo_total_cli,
        updated_at = now()
    WHERE cliente_id = v_cli_id;

    v_clientes_convertidos := v_clientes_convertidos + 1;
    v_total_viejo_global := v_total_viejo_global + v_suma_lotes;
    v_total_nuevo_global := v_total_nuevo_global + v_nuevo_total_cli;
  END LOOP;

  INSERT INTO public.auditoria (
    actor_id, rol, accion, entidad, entidad_id, antes_json, despues_json, motivo
  )
  VALUES (
    v_uid, 'admin', 'cambiar_modo_programa', 'configuracion_puntos', v_nueva.id::text,
    jsonb_build_object(
      'modo_anterior', v_actual.modo_programa,
      'version_anterior', v_actual.version,
      'total_anterior', v_total_viejo_global
    ),
    jsonb_build_object(
      'modo_nuevo', p_nuevo_modo,
      'version_nueva', v_nueva.version,
      'clientes_convertidos', v_clientes_convertidos,
      'total_nuevo', v_total_nuevo_global,
      'qr_anulados', v_qr_anulados,
      'emails_cancelados', CASE WHEN p_cancelar_emails_pendientes THEN v_emails_pendientes ELSE 0 END
    ),
    COALESCE(NULLIF(btrim(p_motivo), ''), 'Cambio de modo del programa')
  );

  RETURN jsonb_build_object(
    'ok', true,
    'version', v_nueva.version,
    'modo_programa', p_nuevo_modo,
    'clientes_convertidos', v_clientes_convertidos,
    'total_anterior', v_total_viejo_global,
    'total_nuevo', v_total_nuevo_global,
    'qr_anulados', v_qr_anulados
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_cambiar_modo_programa(text, integer, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_cambiar_modo_programa(text, integer, boolean, text) TO authenticated;

-- 6. Actualizar caja_emitir_qr (advisory_xact_lock_shared + soporte Pesos Alcer + modo_programa_emision)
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

  -- Orden estándar: advisory lock compartido de config ANTES de bloqueos de caja/saldos
  PERFORM pg_advisory_xact_lock_shared(hashtext('alcer_config'));

  SELECT * INTO v_config
  FROM public.configuracion_puntos
  WHERE vigente_hasta IS NULL
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No hay configuración vigente';
  END IF;

  PERFORM 1 FROM public.cajas WHERE id = v_caja_id FOR UPDATE;

  IF p_monto_centavos > v_config.tope_monto_qr_centavos THEN
    RAISE EXCEPTION 'El importe supera el tope máximo permitido por QR';
  END IF;

  IF v_config.modo_programa = 'pesos_alcer' THEN
    v_puntos := public.calcular_pesos_alcer(
      p_monto_centavos,
      v_config.porcentaje_pesos_alcer,
      v_config.redondeo_pesos_alcer
    );
  ELSE
    v_puntos := public.calcular_puntos(
      p_monto_centavos,
      v_config.pesos_base_centavos,
      v_config.puntos_por_base,
      v_config.regla_redondeo
    );
  END IF;

  IF v_puntos <= 0 THEN
    RETURN jsonb_build_object(
      'ok', false,
      'motivo', 'monto_insuficiente_para_sumar_puntos',
      'modo_programa', v_config.modo_programa
    );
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
        token, codigo_corto, caja_id, monto_centavos, puntos_calculados,
        configuracion_id, modo_programa_emision, expira_en
      )
      VALUES (
        v_token, v_codigo, v_caja_id, p_monto_centavos, v_puntos,
        v_config.id, v_config.modo_programa, v_expira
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
    'modo_programa', v_qr.modo_programa_emision,
    'expira_en', v_qr.expira_en
  );
END;
$$;

-- 7. Actualizar cliente_consultar_qr (advisory lock + validación qr_modo_distinto)
CREATE OR REPLACE FUNCTION public.cliente_consultar_qr(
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
  v_config public.configuracion_puntos%ROWTYPE;
  v_intentos public.intentos_codigo%ROWTYPE;
  v_qr record;
  v_codigo_norm text;
  v_fallidos_nuevo integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  PERFORM pg_advisory_xact_lock_shared(hashtext('alcer_config'));

  SELECT * INTO v_config
  FROM public.configuracion_puntos
  WHERE vigente_hasta IS NULL
  LIMIT 1;

  SELECT * INTO v_perfil FROM public.perfiles WHERE id = v_uid;
  IF NOT FOUND OR v_perfil.rol <> 'cliente' THEN
    RAISE EXCEPTION 'Acceso denegado: solo clientes';
  END IF;

  IF NOT v_perfil.perfil_completo THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'perfil_incompleto');
  END IF;

  IF v_perfil.estado_cuenta <> 'activa' THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'cuenta_no_activa');
  END IF;

  IF public._tutor_plazo_vencido(v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'tutor_plazo_vencido');
  END IF;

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

    SELECT q.monto_centavos, q.puntos_calculados, q.expira_en, q.modo_programa_emision, c.nombre AS caja_nombre
    INTO v_qr
    FROM public.qr_emisiones q
    JOIN public.cajas c ON c.id = q.caja_id
    WHERE q.codigo_corto = v_codigo_norm
      AND q.estado = 'pendiente'
      AND q.expira_en > now();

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
  ELSIF NULLIF(btrim(COALESCE(p_token, '')), '') IS NOT NULL THEN
    SELECT q.monto_centavos, q.puntos_calculados, q.expira_en, q.modo_programa_emision, c.nombre AS caja_nombre
    INTO v_qr
    FROM public.qr_emisiones q
    JOIN public.cajas c ON c.id = q.caja_id
    WHERE q.token = btrim(p_token)
      AND q.estado = 'pendiente'
      AND q.expira_en > now();

    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'motivo', 'qr_invalido_o_expirado');
    END IF;
  ELSE
    RETURN jsonb_build_object('ok', false, 'motivo', 'parametros_invalidos');
  END IF;

  IF v_qr.modo_programa_emision <> v_config.modo_programa THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'qr_modo_distinto');
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'monto_centavos', v_qr.monto_centavos,
    'puntos_calculados', v_qr.puntos_calculados,
    'modo_programa', v_qr.modo_programa_emision,
    'expira_en', v_qr.expira_en,
    'caja_nombre', v_qr.caja_nombre
  );
END;
$$;

-- 8. Actualizar cliente_acreditar_qr (advisory lock + qr_modo_distinto + tope diario hora AR + unidad)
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
  v_config public.configuracion_puntos%ROWTYPE;
  v_qr public.qr_emisiones%ROWTYPE;
  v_intentos public.intentos_codigo%ROWTYPE;
  v_codigo_norm text;
  v_fallidos_nuevo integer;
  v_acreditado_hoy bigint := 0;
  v_remanente bigint;
  v_monto_final bigint;
  v_tope_parcial boolean := false;
  v_vence_en timestamptz;
  v_mov_id uuid;
  v_saldo_nuevo bigint;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  IF NULLIF(btrim(COALESCE(p_token, '')), '') IS NULL
     AND NULLIF(btrim(COALESCE(p_codigo_corto, '')), '') IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'parametros_invalidos');
  END IF;

  -- Orden estándar: advisory lock compartido ANTES de saldos
  PERFORM pg_advisory_xact_lock_shared(hashtext('alcer_config'));

  SELECT * INTO v_config
  FROM public.configuracion_puntos
  WHERE vigente_hasta IS NULL
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No hay configuración vigente';
  END IF;

  SELECT * INTO v_perfil FROM public.perfiles WHERE id = v_uid;
  IF NOT FOUND OR v_perfil.rol <> 'cliente' THEN
    RAISE EXCEPTION 'Acceso denegado: solo clientes';
  END IF;

  IF NOT v_perfil.perfil_completo THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'perfil_incompleto');
  END IF;

  IF v_perfil.estado_cuenta <> 'activa' THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'cuenta_no_activa');
  END IF;

  IF public._tutor_plazo_vencido(v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'tutor_plazo_vencido');
  END IF;

  -- Mantener y bloquear saldo del cliente ANTES de chequear tope diario y reclamar QR
  PERFORM public._mantener_saldo_cliente(v_uid);
  PERFORM 1 FROM public.saldos WHERE cliente_id = v_uid FOR UPDATE;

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

    SELECT * INTO v_qr
    FROM public.qr_emisiones
    WHERE codigo_corto = v_codigo_norm
      AND estado = 'pendiente'
      AND expira_en > now()
    FOR UPDATE;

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

    IF v_qr.modo_programa_emision <> v_config.modo_programa THEN
      RETURN jsonb_build_object('ok', false, 'motivo', 'qr_modo_distinto');
    END IF;

    UPDATE public.intentos_codigo
    SET fallidos = 0, bloqueado_hasta = NULL, updated_at = now()
    WHERE cliente_id = v_uid;
  ELSE
    SELECT * INTO v_qr
    FROM public.qr_emisiones
    WHERE token = btrim(p_token)
      AND estado = 'pendiente'
      AND expira_en > now()
    FOR UPDATE;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'motivo', 'qr_invalido_o_expirado');
    END IF;

    IF v_qr.modo_programa_emision <> v_config.modo_programa THEN
      RETURN jsonb_build_object('ok', false, 'motivo', 'qr_modo_distinto');
    END IF;
  END IF;

  v_monto_final := v_qr.puntos_calculados;

  -- Tope diario por cliente en Pesos Alcer (día calendario hora Argentina)
  IF v_config.modo_programa = 'pesos_alcer' AND v_config.tope_diario_pesos_alcer IS NOT NULL THEN
    SELECT COALESCE(sum(puntos), 0) INTO v_acreditado_hoy
    FROM public.movimientos_puntos
    WHERE cliente_id = v_uid
      AND tipo IN ('compra_caja', 'compra_abaco')
      AND unidad = 'pesos_alcer'
      AND (created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
          = (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date;

    v_remanente := GREATEST(0, v_config.tope_diario_pesos_alcer - v_acreditado_hoy);

    IF v_remanente <= 0 THEN
      RETURN jsonb_build_object(
        'ok', false,
        'motivo', 'tope_diario_alcanzado',
        'tope_diario', v_config.tope_diario_pesos_alcer
      );
    END IF;

    IF v_monto_final > v_remanente THEN
      v_monto_final := v_remanente;
      v_tope_parcial := true;
    END IF;
  END IF;

  -- Marcar QR como usado solo después de superar el tope diario
  UPDATE public.qr_emisiones
  SET estado = 'usado',
      usado_por_cliente_id = v_uid,
      usado_en = now()
  WHERE id = v_qr.id;

  IF v_config.modo_programa = 'pesos_alcer' THEN
    v_vence_en := CASE
      WHEN v_config.vencimiento_pesos_alcer_dias IS NOT NULL
      THEN now() + make_interval(days => v_config.vencimiento_pesos_alcer_dias)
      ELSE NULL
    END;
  ELSE
    v_vence_en := CASE
      WHEN v_config.dias_vencimiento IS NOT NULL
      THEN now() + make_interval(days => v_config.dias_vencimiento)
      ELSE NULL
    END;
  END IF;

  INSERT INTO public.movimientos_puntos (
    cliente_id, tipo, puntos, monto_centavos, referencia_id,
    caja_id, configuracion_id, motivo, unidad, idempotency_key, creado_por
  )
  VALUES (
    v_uid,
    'compra_caja',
    v_monto_final,
    v_qr.monto_centavos,
    v_qr.id,
    v_qr.caja_id,
    v_qr.configuracion_id,
    CASE WHEN v_tope_parcial THEN 'Tope diario aplicado' ELSE NULL END,
    v_config.modo_programa,
    'qr:' || v_qr.id::text,
    v_uid
  )
  RETURNING id INTO v_mov_id;

  INSERT INTO public.lotes_puntos (
    cliente_id, movimiento_origen_id, puntos_originales, puntos_restantes, vence_en, unidad
  )
  VALUES (
    v_uid, v_mov_id, v_monto_final, v_monto_final, v_vence_en, v_config.modo_programa
  );

  UPDATE public.saldos
  SET puntos_disponibles = puntos_disponibles + v_monto_final,
      updated_at = now()
  WHERE cliente_id = v_uid
  RETURNING puntos_disponibles INTO v_saldo_nuevo;

  RETURN jsonb_build_object(
    'ok', true,
    'puntos_acreditados', v_monto_final,
    'tope_parcial', v_tope_parcial,
    'modo_programa', v_config.modo_programa,
    'monto_centavos', v_qr.monto_centavos,
    'saldo_disponible', v_saldo_nuevo,
    'vence_en', v_vence_en
  );
END;
$$;

-- 9. Actualizar completar_onboarding (advisory lock + bienvenida según modo + T&C v1.1)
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
  v_bienvenida_monto bigint := 0;
  v_bienvenida_acreditada bigint := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  PERFORM pg_advisory_xact_lock_shared(hashtext('alcer_config'));

  SELECT * INTO v_config
  FROM public.configuracion_puntos
  WHERE vigente_hasta IS NULL
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No hay configuración vigente';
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
    (v_uid, 'tyc', COALESCE(NULLIF(btrim(p_version_tyc), ''), '1.1')),
    (v_uid, 'privacidad', COALESCE(NULLIF(btrim(p_version_privacidad), ''), '1.0'))
  ON CONFLICT DO NOTHING;

  IF v_edad < 18 THEN
    INSERT INTO public.autorizaciones_tutor (
      cliente_id, tutor_email, codigo_hash, estado,
      plazo_limite_en, codigo_expira_en, version_texto
    )
    VALUES (
      v_uid, '', 'pendiente_envio', 'pendiente',
      now() + interval '72 hours', now(), '1.1'
    );
  END IF;

  IF v_config.modo_programa = 'pesos_alcer' THEN
    v_bienvenida_monto := v_config.pesos_alcer_bienvenida;
    v_vence_en := CASE
      WHEN v_config.vencimiento_pesos_alcer_dias IS NOT NULL
      THEN now() + make_interval(days => v_config.vencimiento_pesos_alcer_dias)
      ELSE NULL
    END;
  ELSE
    v_bienvenida_monto := v_config.puntos_bienvenida;
    v_vence_en := CASE
      WHEN v_config.dias_vencimiento IS NOT NULL
      THEN now() + make_interval(days => v_config.dias_vencimiento)
      ELSE NULL
    END;
  END IF;

  IF v_bienvenida_monto > 0 THEN
    INSERT INTO public.movimientos_puntos (
      cliente_id, tipo, puntos, configuracion_id, motivo, unidad, idempotency_key, creado_por
    )
    VALUES (
      v_uid, 'bienvenida', v_bienvenida_monto, v_config.id,
      CASE WHEN v_config.modo_programa = 'pesos_alcer'
        THEN 'Pesos Alcer de bienvenida por registro'
        ELSE 'Puntos de bienvenida por registro'
      END,
      v_config.modo_programa,
      'bienvenida:' || v_uid::text,
      v_uid
    )
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING id INTO v_mov_id;

    IF v_mov_id IS NOT NULL THEN
      INSERT INTO public.lotes_puntos (
        cliente_id, movimiento_origen_id, puntos_originales, puntos_restantes, vence_en, unidad
      )
      VALUES (
        v_uid, v_mov_id, v_bienvenida_monto, v_bienvenida_monto, v_vence_en, v_config.modo_programa
      );

      UPDATE public.saldos
      SET puntos_disponibles = puntos_disponibles + v_bienvenida_monto,
          updated_at = now()
      WHERE cliente_id = v_uid;

      v_bienvenida_acreditada := v_bienvenida_monto;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'puntos_bienvenida', v_bienvenida_acreditada,
    'modo_programa', v_config.modo_programa,
    'requiere_tutor', (v_edad < 18)
  );
END;
$$;

-- 10. Actualizar cliente_reservar_canje (advisory lock primero + bloqueo si modo <> 'puntos')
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

  PERFORM public._mantener_saldo_cliente(v_uid);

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
        cliente_id, beneficio_id, snapshot_titulo, snapshot_tipo,
        snapshot_porcentaje_descuento, puntos_usados, token_qr, codigo_corto,
        estado, expira_en
      )
      VALUES (
        v_uid, v_ben.id, v_ben.titulo, v_ben.tipo,
        v_ben.porcentaje_descuento, v_ben.puntos_requeridos, v_token, v_codigo,
        'reservado', v_expira
      )
      RETURNING * INTO v_canje;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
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
    'snapshot_titulo', v_canje.snapshot_titulo
  );
END;
$$;

-- 11. Nueva RPC: cliente_reservar_pesos_alcer(p_monto_pesos bigint)
CREATE OR REPLACE FUNCTION public.cliente_reservar_pesos_alcer(p_monto_pesos bigint)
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

  PERFORM public._mantener_saldo_cliente(v_uid);

  SELECT * INTO v_saldo
  FROM public.saldos
  WHERE cliente_id = v_uid
  FOR UPDATE;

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
        cliente_id, beneficio_id, snapshot_titulo, snapshot_tipo,
        snapshot_porcentaje_descuento, puntos_usados, token_qr, codigo_corto,
        estado, expira_en
      )
      VALUES (
        v_uid, NULL, 'Canje de $ ' || p_monto_pesos || ' Alcer', 'pesos_alcer',
        NULL, p_monto_pesos, v_token, v_codigo,
        'reservado', v_expira
      )
      RETURNING * INTO v_canje;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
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
    'snapshot_titulo', v_canje.snapshot_titulo
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cliente_reservar_pesos_alcer(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cliente_reservar_pesos_alcer(bigint) TO authenticated;

-- 12. Incluir advisory_xact_lock_shared en cliente_cancelar_canje, caja_confirmar_canje, cron_liberar_reservas_vencidas y admin_ajustar_puntos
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

  -- Orden estándar: advisory lock compartido de config -> saldos -> canjes -> beneficios
  PERFORM pg_advisory_xact_lock_shared(hashtext('alcer_config'));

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

  IF v_canje.beneficio_id IS NOT NULL THEN
    UPDATE public.beneficios
    SET stock = stock + 1, updated_at = now()
    WHERE id = v_canje.beneficio_id AND stock IS NOT NULL;
  END IF;

  UPDATE public.saldos
  SET puntos_reservados = GREATEST(0, puntos_reservados - v_canje.puntos_usados),
      puntos_disponibles = puntos_disponibles + v_canje.puntos_usados,
      updated_at = now()
  WHERE cliente_id = v_uid;

  RETURN jsonb_build_object('ok', true);
END;
$$;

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

  PERFORM pg_advisory_xact_lock_shared(hashtext('alcer_config'));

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
  PERFORM pg_advisory_xact_lock_shared(hashtext('alcer_config'));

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

REVOKE ALL ON FUNCTION public.cron_liberar_reservas_vencidas() FROM PUBLIC, anon, authenticated;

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
  v_vence_en timestamptz;
  v_mov_id uuid;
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
    RAISE EXCEPTION 'La cantidad no puede ser cero';
  END IF;

  IF btrim(COALESCE(p_motivo, '')) = '' THEN
    RAISE EXCEPTION 'El motivo es obligatorio para ajustes y reversas';
  END IF;

  PERFORM pg_advisory_xact_lock_shared(hashtext('alcer_config'));

  SELECT * INTO v_config
  FROM public.configuracion_puntos
  WHERE vigente_hasta IS NULL
  LIMIT 1;

  PERFORM public._mantener_saldo_cliente(p_cliente_id);

  SELECT puntos_disponibles INTO v_saldo_antes
  FROM public.saldos
  WHERE cliente_id = p_cliente_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cliente no encontrado';
  END IF;

  IF p_puntos > 0 THEN
    IF v_config.modo_programa = 'pesos_alcer' THEN
      v_vence_en := CASE
        WHEN v_config.vencimiento_pesos_alcer_dias IS NOT NULL
        THEN now() + make_interval(days => v_config.vencimiento_pesos_alcer_dias)
        ELSE NULL
      END;
    ELSE
      v_vence_en := CASE
        WHEN v_config.dias_vencimiento IS NOT NULL
        THEN now() + make_interval(days => v_config.dias_vencimiento)
        ELSE NULL
      END;
    END IF;

    INSERT INTO public.movimientos_puntos (
      cliente_id, tipo, puntos, configuracion_id, motivo, unidad, creado_por
    )
    VALUES (
      p_cliente_id, p_tipo, p_puntos, v_config.id, btrim(p_motivo), v_config.modo_programa, v_admin_id
    )
    RETURNING id INTO v_mov_id;

    INSERT INTO public.lotes_puntos (
      cliente_id, movimiento_origen_id, puntos_originales, puntos_restantes, vence_en, unidad
    )
    VALUES (
      p_cliente_id, v_mov_id, p_puntos, p_puntos, v_vence_en, v_config.modo_programa
    );

    UPDATE public.saldos
    SET puntos_disponibles = puntos_disponibles + p_puntos,
        updated_at = now()
    WHERE cliente_id = p_cliente_id
    RETURNING puntos_disponibles INTO v_saldo_despues;
  ELSE
    v_restante_a_descontar := abs(p_puntos);
    IF v_saldo_antes < v_restante_a_descontar THEN
      RAISE EXCEPTION 'Saldo insuficiente para descontar % (disponible: %)', v_restante_a_descontar, v_saldo_antes;
    END IF;

    INSERT INTO public.movimientos_puntos (
      cliente_id, tipo, puntos, configuracion_id, motivo, unidad, creado_por
    )
    VALUES (
      p_cliente_id, p_tipo, p_puntos, v_config.id, btrim(p_motivo), v_config.modo_programa, v_admin_id
    )
    RETURNING id INTO v_mov_id;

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
    v_admin_id, 'admin', 'admin_' || p_tipo, 'saldos', p_cliente_id::text,
    jsonb_build_object('saldo_disponible', v_saldo_antes),
    jsonb_build_object('saldo_disponible', v_saldo_despues, 'delta', p_puntos, 'unidad', v_config.modo_programa),
    btrim(p_motivo)
  );

  RETURN jsonb_build_object('ok', true, 'saldo_disponible', v_saldo_despues);
END;
$$;

-- 13. Actualizar caja_ver_movimientos_cliente para devolver también unidad histórica
DROP FUNCTION IF EXISTS public.caja_ver_movimientos_cliente(uuid);

CREATE OR REPLACE FUNCTION public.caja_ver_movimientos_cliente(p_cliente_id uuid)
RETURNS TABLE (
  id uuid,
  tipo text,
  puntos bigint,
  monto_centavos bigint,
  unidad text,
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
  SELECT m.id, m.tipo, m.puntos, m.monto_centavos, m.unidad, m.created_at
  FROM public.movimientos_puntos m
  WHERE m.cliente_id = p_cliente_id
  ORDER BY m.created_at DESC
  LIMIT 20;
END;
$$;

REVOKE ALL ON FUNCTION public.caja_ver_movimientos_cliente(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.caja_ver_movimientos_cliente(uuid) TO authenticated;

-- 14. RPC para que clientes existentes reacepten T&C v1.1 cuando corresponda
CREATE OR REPLACE FUNCTION public.cliente_aceptar_tyc(p_version text DEFAULT '1.1')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_ver text := COALESCE(NULLIF(btrim(p_version), ''), '1.1');
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
  END IF;

  IF v_ver NOT IN ('1.1') THEN
    RAISE EXCEPTION 'Versión de Términos y Condiciones inválida';
  END IF;

  INSERT INTO public.aceptaciones_legales (cliente_id, tipo, version)
  VALUES (v_uid, 'tyc', v_ver)
  ON CONFLICT DO NOTHING;

  RETURN jsonb_build_object('ok', true, 'version', v_ver);
END;
$$;

REVOKE ALL ON FUNCTION public.cliente_aceptar_tyc(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cliente_aceptar_tyc(text) TO authenticated;
