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
const testCajaIds = [];
let testBenId = null;

try {
  console.log('--- Iniciando pruebas Migración 11 (Caja destino + 1 canje activo) ---');

  // TEST 1: Verificar que NO existan sobrecargas viejas y que anon NO tenga EXECUTE
  const overloads = await adminClient.query(`
    SELECT p.proname, count(*) AS cnt
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('cliente_reservar_canje', 'cliente_reservar_pesos_alcer', 'caja_listar_canjes_pendientes', 'listar_cajas_activas')
    GROUP BY p.proname
  `);
  for (const r of overloads.rows) {
    assert.equal(Number(r.cnt), 1, `No debe haber sobrecargas en ${r.proname}`);
  }

  const anonPriv = await adminClient.query(`
    SELECT
      has_function_privilege('anon', 'public.listar_cajas_activas()', 'EXECUTE') AS l_cajas,
      has_function_privilege('anon', 'public.cliente_reservar_canje(uuid, uuid)', 'EXECUTE') AS r_canje,
      has_function_privilege('anon', 'public.cliente_reservar_pesos_alcer(bigint, uuid)', 'EXECUTE') AS r_pa,
      has_function_privilege('anon', 'public.caja_listar_canjes_pendientes(boolean)', 'EXECUTE') AS c_list,
      has_function_privilege('anon', 'public.cliente_cancelar_canje(uuid)', 'EXECUTE') AS c_canc
  `);
  assert.equal(anonPriv.rows[0].l_cajas, false);
  assert.equal(anonPriv.rows[0].r_canje, false);
  assert.equal(anonPriv.rows[0].r_pa, false);
  assert.equal(anonPriv.rows[0].c_list, false);
  assert.equal(anonPriv.rows[0].c_canc, false);
  console.log('OK 1: Sin sobrecargas viejas y permisos de anon revocados.');

  // Crear usuarios y 3 cajas sintéticas (2 activas + 1 inactiva)
  const suffix = Date.now();
  const emails = [
    `test_m11_caja1_${suffix}@alcer.test`,
    `test_m11_caja2_${suffix}@alcer.test`,
    `test_m11_cli_${suffix}@alcer.test`,
    `test_m11_menor_${suffix}@alcer.test`,
  ];
  for (const email of emails) {
    const { rows } = await adminClient.query(
      `INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_user_meta_data)
       VALUES (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $1, extensions.crypt('TestPass123!', extensions.gen_salt('bf')), now(), now(), now(), '{"full_name":"Test M11"}'::jsonb)
       RETURNING id`,
      [email]
    );
    testIds.push(rows[0].id);
  }
  const [caja1UserId, caja2UserId, cliId, menorId] = testIds;

  await adminClient.query(`UPDATE public.perfiles SET rol = 'caja', perfil_completo = true WHERE id = ANY($1::uuid[])`, [[caja1UserId, caja2UserId]]);
  await adminClient.query(`UPDATE public.perfiles SET perfil_completo = true, fecha_nacimiento = '1990-01-01', localidad = 'Carlos Tejedor', localidad_normalizada = 'carlos tejedor' WHERE id = $1`, [cliId]);
  await adminClient.query(`UPDATE public.perfiles SET perfil_completo = true, fecha_nacimiento = (current_date - interval '15 years')::date, localidad = 'Carlos Tejedor', localidad_normalizada = 'carlos tejedor' WHERE id = $1`, [menorId]);

  const c1Row = (await adminClient.query(`INSERT INTO public.cajas (codigo, nombre, usuario_auth_id, activa) VALUES ($1, 'Caja Test 1', $2, true) RETURNING id`, [`c1_m11_${suffix}`, caja1UserId])).rows[0];
  const c2Row = (await adminClient.query(`INSERT INTO public.cajas (codigo, nombre, usuario_auth_id, activa) VALUES ($1, 'Caja Test 2', $2, true) RETURNING id`, [`c2_m11_${suffix}`, caja2UserId])).rows[0];
  const cInactRow = (await adminClient.query(`INSERT INTO public.cajas (codigo, nombre, activa) VALUES ($1, 'Caja Inactiva', false) RETURNING id`, [`ci_m11_${suffix}`])).rows[0];
  testCajaIds.push(c1Row.id, c2Row.id, cInactRow.id);

  // Ver modo vigente actual (sin modificar configuracion_puntos!)
  const cfg = (await adminClient.query(`SELECT * FROM public.configuracion_puntos WHERE vigente_hasta IS NULL LIMIT 1`)).rows[0];
  const esPesos = cfg.modo_programa === 'pesos_alcer';
  const montoReserva = esPesos ? Math.max(100, Number(cfg.minimo_pesos_alcer_canje || 100)) : Math.max(100, Number(cfg.minimo_puntos_canje || 100));

  if (!esPesos) {
    testBenId = (await adminClient.query(
      `INSERT INTO public.beneficios (tipo, titulo, puntos_requeridos, porcentaje_descuento, activo) VALUES ('oferta_descuento', 'Ben M11', $1, 10, true) RETURNING id`,
      [montoReserva]
    )).rows[0].id;
  }

  // Acreditar saldo suficiente al cliente de prueba (movimiento + lote + saldo)
  const saldoInicial = montoReserva * 5;
  const movOrigId = (await adminClient.query(
    `INSERT INTO public.movimientos_puntos (cliente_id, tipo, puntos, configuracion_id, motivo, unidad, creado_por)
     VALUES ($1, 'ajuste', $2, $3, 'Saldo test M11', $4, $1) RETURNING id`,
    [cliId, saldoInicial, cfg.id, cfg.modo_programa]
  )).rows[0].id;
  await adminClient.query(
    `INSERT INTO public.lotes_puntos (cliente_id, movimiento_origen_id, puntos_originales, puntos_restantes, unidad)
     VALUES ($1, $2, $3, $3, $4)`,
    [cliId, movOrigId, saldoInicial, cfg.modo_programa]
  );
  await adminClient.query(`UPDATE public.saldos SET puntos_disponibles = $2 WHERE cliente_id = $1`, [cliId, saldoInicial]);

  const reservar = async (client, userId, cajaDestId) => {
    return asUser(client, userId, async () => {
      if (esPesos) {
        return (await client.query(`SELECT public.cliente_reservar_pesos_alcer($1, $2) AS r`, [montoReserva, cajaDestId])).rows[0].r;
      }
      return (await client.query(`SELECT public.cliente_reservar_canje($1, $2) AS r`, [testBenId, cajaDestId])).rows[0].r;
    });
  };

  // TEST 2: listar_cajas_activas devuelve solo activas (incluye c1/c2, excluye inactiva)
  const cajasActivas = await asUser(adminClient, cliId, async () => (await adminClient.query(`SELECT * FROM public.listar_cajas_activas()`)).rows);
  assert.ok(cajasActivas.some((c) => c.id === c1Row.id));
  assert.ok(cajasActivas.some((c) => c.id === c2Row.id));
  assert.ok(!cajasActivas.some((c) => c.id === cInactRow.id), 'No debe listar cajas inactivas');
  console.log('OK 2: listar_cajas_activas devuelve solo cajas activas.');

  // TEST 3: Caja inactiva rechazada con caja_invalida + menor 13-17 rechazado
  const rInact = await reservar(adminClient, cliId, cInactRow.id);
  assert.equal(rInact.ok, false);
  assert.equal(rInact.motivo, 'caja_invalida');

  const rMenor = await reservar(adminClient, menorId, c1Row.id);
  assert.equal(rMenor.ok, false);
  assert.ok(['requiere_18_mas', 'requiere_validacion_tutor'].includes(rMenor.motivo));
  console.log('OK 3: Caja inactiva rechazada (caja_invalida) y menor 13-17 protegido.');

  // TEST 4: Reserva a Caja 1 -> visible en Caja 1, oculta en Caja 2, visible en Caja 2 con p_incluir_otras_cajas=true
  const r1 = await reservar(adminClient, cliId, c1Row.id);
  assert.equal(r1.ok, true);
  assert.equal(r1.caja_destino_id, c1Row.id);
  assert.equal(r1.caja_destino_nombre, 'Caja Test 1');

  const listaC1 = await asUser(adminClient, caja1UserId, async () => (await adminClient.query(`SELECT * FROM public.caja_listar_canjes_pendientes(false)`)).rows);
  const listaC2 = await asUser(adminClient, caja2UserId, async () => (await adminClient.query(`SELECT * FROM public.caja_listar_canjes_pendientes(false)`)).rows);
  const listaC2Todas = await asUser(adminClient, caja2UserId, async () => (await adminClient.query(`SELECT * FROM public.caja_listar_canjes_pendientes(true)`)).rows);

  assert.ok(listaC1.some((x) => x.id === r1.id), 'Debe aparecer en Caja 1');
  assert.ok(!listaC2.some((x) => x.id === r1.id), 'NO debe aparecer en Caja 2 por defecto');
  assert.ok(listaC2Todas.some((x) => x.id === r1.id), 'Debe aparecer en Caja 2 con p_incluir_otras_cajas=true');
  console.log('OK 4: Enrutamiento a Caja 1 + rescate Ver otras cajas en Caja 2.');

  // TEST 5: Segunda reserva simultánea/seguida bloqueada con ya_tenes_canje_pendiente
  const r2 = await reservar(adminClient, cliId, c2Row.id);
  assert.equal(r2.ok, false);
  assert.equal(r2.motivo, 'ya_tenes_canje_pendiente');
  console.log('OK 5: Segunda reserva simultánea bloqueada (ya_tenes_canje_pendiente).');

  // TEST 6: Reserva vencida en estado 'reservado' es liberada automáticamente por _mantener_saldo_cliente al pedir nueva reserva
  await adminClient.query(`UPDATE public.canjes SET expira_en = now() - interval '1 minute' WHERE id = $1`, [r1.id]);
  const r3 = await reservar(adminClient, cliId, c1Row.id);
  assert.equal(r3.ok, true, 'Una reserva vencida no debe bloquear una nueva solicitud');
  console.log('OK 6: Reserva vencida liberada automáticamente permite nueva solicitud.');

  // TEST 7: Carrera simultánea entre cancelar (cliente) y confirmar (caja) -> solo UNA gana
  const connA = await connect();
  const connB = await connect();
  try {
    const [resCanc, resConf] = await Promise.all([
      asUser(connA, cliId, async () => (await connA.query(`SELECT public.cliente_cancelar_canje($1) AS r`, [r3.id])).rows[0].r),
      asUser(connB, caja1UserId, async () => (await connB.query(`SELECT public.caja_confirmar_canje($1) AS r`, [r3.id])).rows[0].r),
    ]);
    const ganadoras = [resCanc, resConf].filter((x) => x.ok).length;
    assert.equal(ganadoras, 1, 'Entre cancelar y confirmar simultáneamente, exactamente UNA debe ganar');
  } finally {
    await connA.end();
    await connB.end();
  }

  // TEST 8: Dos reservas REALMENTE concurrentes del mismo cliente -> solo UNA pasa
  const connR1 = await connect();
  const connR2 = await connect();
  let reservaConcurrenteId = null;
  try {
    const [rc1, rc2] = await Promise.all([
      reservar(connR1, cliId, c1Row.id).catch((err) => ({ ok: false, motivo: err.message })),
      reservar(connR2, cliId, c2Row.id).catch((err) => ({ ok: false, motivo: err.message })),
    ]);
    const ganadorasRes = [rc1, rc2].filter((x) => x.ok);
    const rechazadasRes = [rc1, rc2].filter((x) => !x.ok);
    assert.equal(ganadorasRes.length, 1, 'De 2 reservas simultáneas solo 1 debe ganar');
    assert.equal(rechazadasRes.length, 1, 'La otra reserva simultánea debe rechazarse');
    assert.equal(rechazadasRes[0].motivo, 'ya_tenes_canje_pendiente');
    reservaConcurrenteId = ganadorasRes[0].id;
  } finally {
    await connR1.end();
    await connR2.end();
  }

  // Cancelar esa reserva y verificar que un canje ya cancelado nunca puede confirmarse
  const c4 = await asUser(adminClient, cliId, async () => (await adminClient.query(`SELECT public.cliente_cancelar_canje($1) AS r`, [reservaConcurrenteId])).rows[0].r);
  assert.equal(c4.ok, true);
  const confTrasCancel = await asUser(adminClient, caja1UserId, async () => (await adminClient.query(`SELECT public.caja_confirmar_canje($1) AS r`, [reservaConcurrenteId])).rows[0].r);
  assert.equal(confTrasCancel.ok, false);
  assert.equal(confTrasCancel.motivo, 'canje_ya_procesado_o_invalido');
  console.log('OK 7 y 8: Carrera cancelar vs confirmar + 2 reservas concurrentes reales (solo 1 gana) + cancelado rechazado.');

  console.log('--- TODAS LAS PRUEBAS MIGRACIÓN 11 (8/8) PASARON OK ---');
} finally {
  try {
    if (testIds.length > 0) {
      await adminClient.query(`DELETE FROM public.canjes WHERE cliente_id = ANY($1::uuid[])`, [testIds]);
      await adminClient.query(`DELETE FROM public.consumos_lotes WHERE lote_id IN (SELECT id FROM public.lotes_puntos WHERE cliente_id = ANY($1::uuid[]))`, [testIds]);
      await adminClient.query(`DELETE FROM public.lotes_puntos WHERE cliente_id = ANY($1::uuid[])`, [testIds]);
      await adminClient.query(`UPDATE public.saldos SET puntos_disponibles = 0, puntos_reservados = 0 WHERE cliente_id = ANY($1::uuid[])`, [testIds]);
    }
    if (testCajaIds.length > 0) {
      await adminClient.query(`UPDATE public.cajas SET activa = false WHERE id = ANY($1::uuid[])`, [testCajaIds]);
      await adminClient.query(`DELETE FROM public.cajas WHERE id = ANY($1::uuid[])`, [testCajaIds]).catch(() => {});
    }
    if (testBenId) {
      await adminClient.query(`DELETE FROM public.beneficios WHERE id = $1`, [testBenId]).catch(() => {});
    }
  } catch (e) {
    console.warn('Limpieza parcial:', e.message);
  }
  await adminClient.end();
}
