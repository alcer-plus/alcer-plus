import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import pg from 'pg';

function loadEnvLocal() {
  const content = fs.readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim();
    if (!(k in process.env)) process.env[k] = v;
  }
}

loadEnvLocal();
const dbUrl = process.env.SUPABASE_DB_URL;

async function connect() {
  const c = new pg.Client({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } });
  await c.connect();
  return c;
}

async function asUser(client, userId, fn) {
  await client.query('BEGIN');
  try {
    await client.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [userId]);
    await client.query(`SELECT set_config('request.jwt.claim.role', 'authenticated', true)`);
    await client.query('SET LOCAL ROLE authenticated');
    const res = await fn();
    await client.query('COMMIT');
    return res;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

const adminClient = await connect();
const testIds = [];
let testCajaId = null;
let testBenId = null;
let origCfgId = null;
let origModo = 'puntos';

try {
  console.log('--- Iniciando pruebas Pesos Alcer (Migración 10) ---');

  const { rows: origCfgRows } = await adminClient.query(
    `SELECT id, version, modo_programa FROM public.configuracion_puntos WHERE vigente_hasta IS NULL LIMIT 1`
  );
  origCfgId = origCfgRows[0].id;
  origModo = origCfgRows[0].modo_programa;

  // Crear usuarios de prueba: admin, caja, cliente adulto, cliente menor 13-17
  const suffix = Date.now();
  const emails = [
    `test_pa_admin_${suffix}@alcer.test`,
    `test_pa_caja_${suffix}@alcer.test`,
    `test_pa_cli_${suffix}@alcer.test`,
    `test_pa_menor_${suffix}@alcer.test`,
  ];

  for (const email of emails) {
    const { rows } = await adminClient.query(
      `INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_user_meta_data)
       VALUES (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $1, extensions.crypt('TestPass123!', extensions.gen_salt('bf')), now(), now(), now(), '{"full_name":"Test PA"}'::jsonb)
       RETURNING id`,
      [email]
    );
    testIds.push(rows[0].id);
  }
  const [adminId, cajaUserId, cliId, menorId] = testIds;

  await adminClient.query(`UPDATE public.perfiles SET rol = 'admin', perfil_completo = true WHERE id = $1`, [adminId]);
  await adminClient.query(`UPDATE public.perfiles SET rol = 'caja', perfil_completo = true WHERE id = $1`, [cajaUserId]);
  await adminClient.query(
    `UPDATE public.perfiles SET perfil_completo = true, fecha_nacimiento = '1990-05-10', localidad = 'Carlos Tejedor', localidad_normalizada = 'carlos tejedor' WHERE id = $1`,
    [cliId]
  );
  await adminClient.query(
    `UPDATE public.perfiles SET perfil_completo = true, fecha_nacimiento = (current_date - interval '15 years')::date, localidad = 'Carlos Tejedor', localidad_normalizada = 'carlos tejedor' WHERE id = $1`,
    [menorId]
  );

  const { rows: cRows } = await adminClient.query(
    `INSERT INTO public.cajas (codigo, nombre, usuario_auth_id) VALUES ($1, 'Caja PA', $2) RETURNING id`,
    [`caja_pa_${suffix}`, cajaUserId]
  );
  testCajaId = cRows[0].id;

  const { rows: bRows } = await adminClient.query(
    `INSERT INTO public.beneficios (tipo, titulo, puntos_requeridos, porcentaje_descuento, activo)
     VALUES ('oferta_descuento', 'Desc PA Test', 100, 10, true) RETURNING id`
  );
  testBenId = bRows[0].id;

  // Si la base arrancó en pesos_alcer, pasar limpiamente a puntos usando la RPC real (mantiene lotes consistentes)
  if (origModo !== 'puntos') {
    const prep = await asUser(adminClient, adminId, async () => {
      const { rows } = await adminClient.query(
        `SELECT public.admin_cambiar_modo_programa('puntos', $1, true, 'Prep test suite') AS r`,
        [origCfgRows[0].version]
      );
      return rows[0].r;
    });
    assert.equal(prep.ok, true, 'No se pudo preparar estado inicial puntos: ' + JSON.stringify(prep));
  }

  // TEST 1: calcular_pesos_alcer (1%, 2%, 3%, 3 redondeos, compra chica = 0, monto grande sin overflow)
  const calcRes = await adminClient.query(`
    SELECT
      public.calcular_pesos_alcer(5000000, 2.00, 'abajo') AS c50k_2,
      public.calcular_pesos_alcer(12550, 2.00, 'abajo') AS c_abajo,
      public.calcular_pesos_alcer(12550, 2.00, 'cercano') AS c_cercano,
      public.calcular_pesos_alcer(12550, 2.00, 'arriba') AS c_arriba,
      public.calcular_pesos_alcer(1000, 1.00, 'abajo') AS c_chico,
      public.calcular_pesos_alcer(999999999999, 50.00, 'abajo') AS c_max,
      public.calcular_pesos_alcer(1000000000000, 2.00, 'abajo') AS c_over
  `);
  assert.equal(Number(calcRes.rows[0].c50k_2), 1000, '$50.000 al 2% = $1.000');
  assert.equal(Number(calcRes.rows[0].c_abajo), 2, '$125.50 al 2% abajo = 2');
  assert.equal(Number(calcRes.rows[0].c_cercano), 3, '$125.50 al 2% cercano = 3');
  assert.equal(Number(calcRes.rows[0].c_arriba), 3, '$125.50 al 2% arriba = 3');
  assert.equal(Number(calcRes.rows[0].c_chico), 0, '$10 al 1% abajo = 0');
  assert.equal(Number(calcRes.rows[0].c_max), 4999999999, 'Tope máximo sin overflow');
  assert.equal(Number(calcRes.rows[0].c_over), 0, 'Por encima del límite máximo devuelve 0');
  console.log('OK 1: calcular_pesos_alcer exacto sin overflow.');

  // TEST 2: Firma vieja admin_actualizar_configuracion eliminada y anon sin EXECUTE
  const oldFn = await adminClient.query(`
    SELECT count(*) AS cnt FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'admin_actualizar_configuracion'
  `);
  assert.equal(Number(oldFn.rows[0].cnt), 0, 'Firma vieja admin_actualizar_configuracion debe estar eliminada');

  const anonPriv = await adminClient.query(`
    SELECT
      has_function_privilege('anon', 'public.cliente_reservar_pesos_alcer(bigint)', 'EXECUTE') AS r_pa,
      has_function_privilege('anon', 'public.calcular_pesos_alcer(bigint, numeric, text)', 'EXECUTE') AS c_pa,
      has_function_privilege('anon', 'public.admin_previsualizar_cambio_modo(text)', 'EXECUTE') AS p_pa,
      has_function_privilege('anon', 'public.admin_cambiar_modo_programa(text, integer, boolean, text)', 'EXECUTE') AS m_pa
  `);
  assert.equal(anonPriv.rows[0].r_pa, false);
  assert.equal(anonPriv.rows[0].c_pa, false);
  assert.equal(anonPriv.rows[0].p_pa, false);
  assert.equal(anonPriv.rows[0].m_pa, false);
  console.log('OK 2: Firma vieja eliminada y permisos de anon revocados.');

  // TEST 3: En modo 'puntos', cliente_reservar_pesos_alcer queda bloqueado
  const resPaEnPuntos = await asUser(adminClient, cliId, async () => {
    const { rows } = await adminClient.query(`SELECT public.cliente_reservar_pesos_alcer(100) AS r`);
    return rows[0].r;
  });
  assert.equal(resPaEnPuntos.ok, false);
  assert.equal(resPaEnPuntos.motivo, 'modo_no_habilitado');
  console.log('OK 3: cliente_reservar_pesos_alcer bloqueado en modo puntos.');

  // Acreditar un QR en modo puntos para testear QR pendiente + conversión
  const qrPuntos1 = await asUser(adminClient, cajaUserId, async () => {
    const { rows } = await adminClient.query(`SELECT public.caja_emitir_qr(1000000) AS r`); // $10.000
    return rows[0].r;
  });
  assert.equal(qrPuntos1.ok, true);
  assert.equal(qrPuntos1.modo_programa, 'puntos');

  const credPuntos = await asUser(adminClient, cliId, async () => {
    const { rows } = await adminClient.query(`SELECT public.cliente_acreditar_qr($1, NULL) AS r`, [qrPuntos1.token]);
    return rows[0].r;
  });
  assert.equal(credPuntos.ok, true);

  // Emitir segundo QR pendiente que será anulado al cambiar de modo
  const qrPendientePuntos = await asUser(adminClient, cajaUserId, async () => {
    const { rows } = await adminClient.query(`SELECT public.caja_emitir_qr(500000) AS r`);
    return rows[0].r;
  });
  assert.equal(qrPendientePuntos.ok, true);

  // TEST 4: Preview + cambio de modo Puntos -> Pesos Alcer (conversión atómica + anulación de QR pendiente)
  const preview = await asUser(adminClient, adminId, async () => {
    const { rows } = await adminClient.query(`SELECT public.admin_previsualizar_cambio_modo('pesos_alcer') AS r`);
    return rows[0].r;
  });
  assert.equal(preview.ok, true);
  assert.equal(preview.inconsistencias, 0, 'No debe haber inconsistencias');

  const cambioAPesos = await asUser(adminClient, adminId, async () => {
    const { rows } = await adminClient.query(
      `SELECT public.admin_cambiar_modo_programa('pesos_alcer', $1, true, 'Test cambio a pesos') AS r`,
      [preview.version_actual]
    );
    return rows[0].r;
  });
  assert.equal(cambioAPesos.ok, true);
  assert.equal(cambioAPesos.modo_programa, 'pesos_alcer');
  assert.ok(cambioAPesos.qr_anulados >= 1, 'QR pendiente de modo anterior debe anularse');

  // Verificar que el QR emitido en puntos ya no se puede acreditar
  const credViejo = await asUser(adminClient, cliId, async () => {
    const { rows } = await adminClient.query(`SELECT public.cliente_acreditar_qr($1, NULL) AS r`, [qrPendientePuntos.token]);
    return rows[0].r;
  });
  assert.equal(credViejo.ok, false);

  // Verificar lotes convertidos y unidad histórica en cliente (calculado dinámicamente según % vigente)
  const cfgParaAssert = await adminClient.query(`SELECT porcentaje_pesos_alcer, redondeo_pesos_alcer FROM public.configuracion_puntos WHERE vigente_hasta IS NULL LIMIT 1`);
  const esperadoPa = await adminClient.query(
    `SELECT public.calcular_pesos_alcer(1000000, $1, $2) AS esperado`,
    [cfgParaAssert.rows[0].porcentaje_pesos_alcer, cfgParaAssert.rows[0].redondeo_pesos_alcer]
  );
  const esperadoNum = Number(esperadoPa.rows[0].esperado);
  const lotesCli = await adminClient.query(
    `SELECT estado, unidad, puntos_restantes FROM public.lotes_puntos WHERE cliente_id = $1`,
    [cliId]
  );
  assert.ok(lotesCli.rows.some((r) => r.estado === 'convertido' && r.unidad === 'puntos'));
  assert.ok(lotesCli.rows.some((r) => r.estado === 'activo' && r.unidad === 'pesos_alcer' && Number(r.puntos_restantes) === esperadoNum));
  console.log(`OK 4: Conversión atómica Puntos -> Pesos Alcer ($10.000 -> $${esperadoNum} Alcer) + QR anulado.`);

  // TEST 5: Guardar Config Puntos estando en modo pesos_alcer conserva modo y parámetros de Pesos
  const cfgV = await adminClient.query(`SELECT * FROM public.configuracion_puntos WHERE vigente_hasta IS NULL LIMIT 1`);
  const vNow = cfgV.rows[0];
  const savePts = await asUser(adminClient, adminId, async () => {
    const { rows } = await adminClient.query(
      `SELECT public.admin_guardar_config_puntos($1, $2, $3, $4, $5, $6, NULL, $7, $8, $9, $10, 'Test preservar modo') AS r`,
      [
        vNow.version, vNow.pesos_base_centavos, vNow.puntos_por_base, vNow.regla_redondeo,
        vNow.puntos_bienvenida, vNow.minimo_puntos_canje, vNow.vigencia_qr_minutos,
        vNow.vigencia_reserva_canje_minutos, vNow.tope_monto_qr_centavos, vNow.permitir_menores_13_17,
      ]
    );
    return rows[0].r;
  });
  assert.equal(savePts.ok, true);
  const cfgAfterPts = await adminClient.query(`SELECT modo_programa, dias_vencimiento, version FROM public.configuracion_puntos WHERE vigente_hasta IS NULL LIMIT 1`);
  assert.equal(cfgAfterPts.rows[0].modo_programa, 'pesos_alcer', 'Modo debe preservarse');
  assert.equal(cfgAfterPts.rows[0].dias_vencimiento, null, 'NULL en dias_vencimiento debe guardarse');
  console.log('OK 5: Guardar subpestaña Puntos preserva modo Pesos Alcer y admite NULL.');

  // TEST 6: Guardar Pesos Alcer con tope diario = 500 y luego volver a NULL
  const savePaTope = await asUser(adminClient, adminId, async () => {
    const { rows } = await adminClient.query(
      `SELECT public.admin_guardar_config_pesos_alcer($1, 2.00, 'abajo', 0, 100, 90, 500, 5, 20, 50000000, true, 'Test tope diario 500') AS r`,
      [cfgAfterPts.rows[0].version]
    );
    return rows[0].r;
  });
  assert.equal(savePaTope.ok, true);

  // Emitir QR por $40.000 (2% = $800 Alcer), debe truncarse a tope diario $500
  const qrTope = await asUser(adminClient, cajaUserId, async () => {
    const { rows } = await adminClient.query(`SELECT public.caja_emitir_qr(4000000) AS r`);
    return rows[0].r;
  });
  assert.equal(qrTope.ok, true);
  assert.equal(Number(qrTope.puntos_calculados), 800);

  const credTope = await asUser(adminClient, cliId, async () => {
    const { rows } = await adminClient.query(`SELECT public.cliente_acreditar_qr($1, NULL) AS r`, [qrTope.token]);
    return rows[0].r;
  });
  assert.equal(credTope.ok, true);
  assert.equal(Number(credTope.puntos_acreditados), 500, 'Debe truncar al tope diario de $500');
  assert.equal(credTope.tope_parcial, true);

  // Segundo QR el mismo día debe rechazarse con tope_diario_alcanzado
  const qrTope2 = await asUser(adminClient, cajaUserId, async () => {
    const { rows } = await adminClient.query(`SELECT public.caja_emitir_qr(1000000) AS r`);
    return rows[0].r;
  });
  const credTope2 = await asUser(adminClient, cliId, async () => {
    const { rows } = await adminClient.query(`SELECT public.cliente_acreditar_qr($1, NULL) AS r`, [qrTope2.token]);
    return rows[0].r;
  });
  assert.equal(credTope2.ok, false);
  assert.equal(credTope2.motivo, 'tope_diario_alcanzado');

  // Volver tope diario y vencimiento a NULL
  const savePaNull = await asUser(adminClient, adminId, async () => {
    const { rows } = await adminClient.query(
      `SELECT public.admin_guardar_config_pesos_alcer($1, 2.00, 'abajo', 0, 100, NULL, NULL, 5, 20, 50000000, true, 'Test NULL tope y venc') AS r`,
      [savePaTope.version]
    );
    return rows[0].r;
  });
  assert.equal(savePaNull.ok, true);
  const cfgNull = await adminClient.query(`SELECT vencimiento_pesos_alcer_dias, tope_diario_pesos_alcer FROM public.configuracion_puntos WHERE vigente_hasta IS NULL LIMIT 1`);
  assert.equal(cfgNull.rows[0].vencimiento_pesos_alcer_dias, null);
  assert.equal(cfgNull.rows[0].tope_diario_pesos_alcer, null);
  console.log('OK 6: Tope diario hora AR con truncamiento/bloqueo + volver a NULL verificado.');

  // TEST 7: Bloqueo cruzado (cliente_reservar_canje bloqueado en pesos_alcer) + menor 13-17 sin tutor bloqueado
  const resBenEnPa = await asUser(adminClient, cliId, async () => {
    const { rows } = await adminClient.query(`SELECT public.cliente_reservar_canje($1) AS r`, [testBenId]);
    return rows[0].r;
  });
  assert.equal(resBenEnPa.ok, false);
  assert.equal(resBenEnPa.motivo, 'modo_no_habilitado');

  const resMenor = await asUser(adminClient, menorId, async () => {
    const { rows } = await adminClient.query(`SELECT public.cliente_reservar_pesos_alcer(100) AS r`);
    return rows[0].r;
  });
  assert.equal(resMenor.ok, false);
  assert.equal(resMenor.motivo, 'requiere_validacion_tutor');
  console.log('OK 7: Bloqueo cruzado de catálogo y bloqueo de menor 13-17 sin tutor.');

  // TEST 8: Dos reservas simultáneas de Pesos Alcer (saldo actual: $700 -> dos de $500 -> solo 1 pasa)
  const c1 = await connect();
  const c2 = await connect();
  try {
    const [r1, r2] = await Promise.all([
      asUser(c1, cliId, async () => (await c1.query(`SELECT public.cliente_reservar_pesos_alcer(500) AS r`)).rows[0].r),
      asUser(c2, cliId, async () => (await c2.query(`SELECT public.cliente_reservar_pesos_alcer(500) AS r`)).rows[0].r),
    ]);
    const okCount = [r1, r2].filter((r) => r.ok).length;
    assert.equal(okCount, 1, 'Solo una de las dos reservas simultáneas de $500 debe pasar');
    const reservaOk = r1.ok ? r1 : r2;

    // TEST 9: Cambio de modo bloqueado mientras hay canje reservado
    const cambioBloq = await asUser(adminClient, adminId, async () => {
      const { rows } = await adminClient.query(
        `SELECT public.admin_cambiar_modo_programa('puntos', $1, true, 'Intento con canje') AS r`,
        [savePaNull.version]
      );
      return rows[0].r;
    });
    assert.equal(cambioBloq.ok, false);
    assert.equal(cambioBloq.motivo, 'canjes_pendientes_en_curso');

    // Confirmar canje en caja (beneficio_id NULL + FIFO)
    const confCaja = await asUser(adminClient, cajaUserId, async () => {
      const { rows } = await adminClient.query(`SELECT public.caja_confirmar_canje($1) AS r`, [reservaOk.id]);
      return rows[0].r;
    });
    assert.equal(confCaja.ok, true);
    assert.equal(confCaja.snapshot_tipo, 'pesos_alcer');
    assert.equal(Number(confCaja.puntos_usados), 500);
  } finally {
    await c1.end();
    await c2.end();
  }
  console.log('OK 8 y 9: Concurrencia en reserva Pesos Alcer, bloqueo de cambio de modo y confirmación FIFO con beneficio_id NULL.');

  // TEST 10: Reserva y cancelación de Pesos Alcer con beneficio_id NULL + concurrencia cancelar vs cambio de modo
  const resCancel = await asUser(adminClient, cliId, async () => {
    const { rows } = await adminClient.query(`SELECT public.cliente_reservar_pesos_alcer(100) AS r`);
    return rows[0].r;
  });
  assert.equal(resCancel.ok, true);

  // Concurrencia: cancelar canje simultáneamente con intento de cambio de modo (sin deadlock)
  const cc1 = await connect();
  const cc2 = await connect();
  let versionTrasConcurrencia = savePaNull.version;
  let yaVolvioAPuntos = false;
  try {
    const [rCancel, rCambio] = await Promise.all([
      asUser(cc1, cliId, async () => (await cc1.query(`SELECT public.cliente_cancelar_canje($1) AS r`, [resCancel.id])).rows[0].r),
      asUser(cc2, adminId, async () => (await cc2.query(
        `SELECT public.admin_cambiar_modo_programa('puntos', $1, true, 'Concurrencia cancelar vs cambio') AS r`,
        [savePaNull.version]
      )).rows[0].r),
    ]);
    assert.equal(rCancel.ok, true, 'La cancelación debe completarse sin deadlock');
    if (rCambio.ok) {
      yaVolvioAPuntos = true;
      versionTrasConcurrencia = rCambio.version;
    } else {
      assert.equal(rCambio.motivo, 'canjes_pendientes_en_curso');
    }
  } finally {
    await cc1.end();
    await cc2.end();
  }

  // Verificar que todos los movimientos en modo pesos_alcer tienen unidad = 'pesos_alcer'
  const movPa = await adminClient.query(
    `SELECT count(*) AS cnt FROM public.movimientos_puntos WHERE cliente_id = $1 AND tipo = 'canje' AND unidad = 'pesos_alcer'`,
    [cliId]
  );
  assert.equal(Number(movPa.rows[0].cnt), 1, 'Movimiento de canje debe registrar unidad pesos_alcer');
  console.log('OK 10: Cancelación con beneficio_id NULL + concurrencia cancelar vs cambio de modo sin deadlock.');

  // TEST 11: Si ya volvió a puntos en la carrera anterior, volvemos a pesos_alcer para testear menores y vencimiento
  if (yaVolvioAPuntos) {
    const rev = await asUser(adminClient, adminId, async () => {
      const { rows } = await adminClient.query(
        `SELECT public.admin_cambiar_modo_programa('pesos_alcer', $1, true, 'Re-entrar a pesos') AS r`,
        [versionTrasConcurrencia]
      );
      return rows[0].r;
    });
    assert.equal(rev.ok, true);
    versionTrasConcurrencia = rev.version;
  }

  // TEST 12: Menor 13-17 rechazado con requiere_18_mas cuando permitir_menores_13_17 = false
  const saveSinMenores = await asUser(adminClient, adminId, async () => {
    const { rows } = await adminClient.query(
      `SELECT public.admin_guardar_config_pesos_alcer($1, 2.00, 'abajo', 0, 100, NULL, NULL, 5, 20, 50000000, false, 'Desactivar menores') AS r`,
      [versionTrasConcurrencia]
    );
    return rows[0].r;
  });
  assert.equal(saveSinMenores.ok, true);
  versionTrasConcurrencia = saveSinMenores.version;

  const resMenorDeshab = await asUser(adminClient, menorId, async () => {
    const { rows } = await adminClient.query(`SELECT public.cliente_reservar_pesos_alcer(100) AS r`);
    return rows[0].r;
  });
  assert.equal(resMenorDeshab.ok, false);
  assert.equal(resMenorDeshab.motivo, 'requiere_18_mas');
  console.log('OK 11: Menor 13-17 rechazado con requiere_18_mas cuando permitir_menores_13_17 = false.');

  // TEST 13: Lote vencido al cambiar de modo pesos_alcer -> puntos debe registrar vencimiento con unidad 'pesos_alcer'
  await adminClient.query(
    `UPDATE public.lotes_puntos SET vence_en = now() - interval '1 hour' WHERE cliente_id = $1 AND estado = 'activo' AND unidad = 'pesos_alcer'`,
    [cliId]
  );

  const cambioVuelta = await asUser(adminClient, adminId, async () => {
    const { rows } = await adminClient.query(
      `SELECT public.admin_cambiar_modo_programa('puntos', $1, true, 'Vuelta a puntos con lote vencido') AS r`,
      [versionTrasConcurrencia]
    );
    return rows[0].r;
  });
  assert.equal(cambioVuelta.ok, true);
  assert.equal(cambioVuelta.modo_programa, 'puntos');

  const movVenc = await adminClient.query(
    `SELECT unidad FROM public.movimientos_puntos WHERE cliente_id = $1 AND tipo = 'vencimiento' ORDER BY created_at DESC LIMIT 1`,
    [cliId]
  );
  assert.equal(movVenc.rows[0]?.unidad, 'pesos_alcer', 'El vencimiento previo al cambio debe quedar en unidad pesos_alcer');
  console.log('OK 12: Lote vencido durante cambio de modo registrado con la unidad anterior (pesos_alcer).');

  console.log('--- TODAS LAS PRUEBAS PESOS ALCER (12/12) PASARON OK ---');
} finally {
  // Limpieza total de datos sintéticos y restauración de modo original (vía RPC real si era pesos_alcer)
  try {
    if (testCajaId) {
      await adminClient.query(`DELETE FROM public.qr_emisiones WHERE caja_id = $1`, [testCajaId]);
      await adminClient.query(`DELETE FROM public.canjes WHERE validado_por_caja_id = $1`, [testCajaId]);
    }
    if (testIds.length > 0) {
      await adminClient.query(`DELETE FROM public.canjes WHERE cliente_id = ANY($1::uuid[])`, [testIds]);
      await adminClient.query(`DELETE FROM public.consumos_lotes WHERE lote_id IN (SELECT id FROM public.lotes_puntos WHERE cliente_id = ANY($1::uuid[]))`, [testIds]);
      await adminClient.query(`DELETE FROM public.lotes_puntos WHERE cliente_id = ANY($1::uuid[])`, [testIds]);
      await adminClient.query(`UPDATE public.saldos SET puntos_disponibles = 0, puntos_reservados = 0 WHERE cliente_id = ANY($1::uuid[])`, [testIds]);
      if (testBenId) await adminClient.query(`DELETE FROM public.beneficios WHERE id = $1`, [testBenId]);
    }
    const { rows: curCfg } = await adminClient.query(`SELECT version, modo_programa FROM public.configuracion_puntos WHERE vigente_hasta IS NULL LIMIT 1`);
    if (curCfg[0] && curCfg[0].modo_programa !== origModo && testIds[0]) {
      await asUser(adminClient, testIds[0], async () => {
        await adminClient.query(
          `SELECT public.admin_cambiar_modo_programa($1, $2, true, 'Restaurar modo tras test')`,
          [origModo, curCfg[0].version]
        );
      });
    }
  } catch (cleanErr) {
    console.warn('Limpieza parcial (inmutabilidad esperada en movimientos):', cleanErr.message);
  }
  await adminClient.end();
}
