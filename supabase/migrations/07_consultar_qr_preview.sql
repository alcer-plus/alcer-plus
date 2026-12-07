-- ============================================================================
-- Fidelización-Alcer+ — Migración 07: Vista previa de QR antes de acreditar
-- Permite mostrar al cliente el importe y puntos a sumar para confirmar.
-- Protege también los códigos cortos con el mismo límite de 5 intentos.
-- ============================================================================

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
  v_intentos public.intentos_codigo%ROWTYPE;
  v_qr record;
  v_codigo_norm text;
  v_fallidos_nuevo integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'No autenticado';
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

    SELECT q.monto_centavos, q.puntos_calculados, q.expira_en, c.nombre AS caja_nombre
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
    SELECT q.monto_centavos, q.puntos_calculados, q.expira_en, c.nombre AS caja_nombre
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

  RETURN jsonb_build_object(
    'ok', true,
    'monto_centavos', v_qr.monto_centavos,
    'puntos_calculados', v_qr.puntos_calculados,
    'expira_en', v_qr.expira_en,
    'caja_nombre', v_qr.caja_nombre
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cliente_consultar_qr(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cliente_consultar_qr(text, text) TO authenticated;
