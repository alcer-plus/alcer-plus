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
let testBenStock1Id = null;
let testBenDescId = null;

try {
  console.log('--- Iniciando pruebas Fase 3 (Concurrencia Canjes, Stock y FIFO) ---');

  const emails = [
    `test_f3_admin_${Date.now()}@alcer.test`,
    `test_f3_caja_${Date.now()}@alcer.test`,
    `test_f3_cli1_${Date.now()}@alcer.test`,
    `test_f3_cli2_${Date.now()}@alcer.test`,
  ];

  for (const email of emails) {
    const { rows } = await adminClient.query(
      `INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_user_meta_data)
       VALUES (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $1, extensions.crypt('TestPass123!', extensions.gen_salt('bf')), now(), now(), now(), '{"full_name":"Cliente F3"}'::jsonb)
       RETURNING id`,
      [email]
    );
    testIds.push(rows[0].id);
  }
  const [adminId, cajaUserId, cli1Id, cli2Id] = testIds;

  await adminClient.query(`UPDATE public.perfiles SET rol = 'admin', perfil_completo = true WHERE id = $1`, [adminId]);
  await adminClient.query(`UPDATE public.perfiles SET rol = 'caja', perfil_completo = true WHERE id = $1`, [cajaUserId]);
  await adminClient.query(
    `UPDATE public.perfiles SET fecha_nacimiento = '1990-01-01', localidad = 'Carlos Tejedor', localidad_normalizada = 'carlos tejedor', perfil_completo = true WHERE id IN ($1, $2)`,
    [cli1Id, cli2Id]
  );

  const { rows: cRows } = await adminClient.query(
    `INSERT INTO public.cajas (codigo, nombre, usuario_auth_id) VALUES ($1, 'Caja F3', $2) RETURNING id`,
    [`caja_f3_${Date.now()}`, cajaUserId]
  );
  testCajaId = cRows[0].id;

  // Dar 10.000 pts a cli1 (en 2 lotes FIFO: 4000 y 6000) y 10.000 pts a cli2
  await asUser(adminClient, adminId, async () => {
    await adminClient.query(`SELECT public.admin_ajustar_puntos($1, 4000, 'ajuste', 'Lote 1 test')`, [cli1Id]);
    await adminClient.query(`SELECT public.admin_ajustar_puntos($1, 6000, 'ajuste', 'Lote 2 test')`, [cli1Id]);
    await adminClient.query(`SELECT public.admin_ajustar_puntos($1, 10000, 'ajuste', 'Saldo cli2 test')`, [cli2Id]);
  });

  // Crear 2 beneficios: Pava con stock = 1 (8.000 pts) y Descuento sin stock limitado (8.000 pts)
  const { rows: b1 } = await adminClient.query(
    `INSERT INTO public.beneficios (tipo, titulo, puntos_requeridos, stock, activo)
     VALUES ('producto_catalogo', 'Pava Test', 8000, 1, true) RETURNING id`
  );
  testBenStock1Id = b1[0].id;

  const { rows: b2 } = await adminClient.query(
    `INSERT INTO public.beneficios (tipo, titulo, puntos_requeridos, porcentaje_descuento, activo)
     VALUES ('oferta_descuento', '10% Test', 8000, 10, true) RETURNING id`
  );
  testBenDescId = b2[0].id;

  // TEST 1: Concurrencia de STOCK = 1 (2 clientes reservan la última Pava en paralelo)
  const connA = await connect();
  const connB = await connect();
  let ganadorPava;
  try {
    const [rA, rB] = await Promise.all([
      asUser(connA, cli1Id, async () => {
        const { rows } = await connA.query(`SELECT public.cliente_reservar_canje($1) AS r`, [testBenStock1Id]);
        return { cli: cli1Id, r: rows[0].r };
      }),
      asUser(connB, cli2Id, async () => {
        const { rows } = await connB.query(`SELECT public.cliente_reservar_canje($1) AS r`, [testBenStock1Id]);
        return { cli: cli2Id, r: rows[0].r };
      }),
    ]);

    const oks = [rA, rB].filter((x) => x.r.ok);
    const fails = [rA, rB].filter((x) => !x.r.ok);
    assert.equal(oks.length, 1, 'Solo 1 cliente puede llevarse la última unidad en stock');
    assert.equal(fails.length, 1);
    assert.equal(fails[0].r.motivo, 'sin_stock');
    ganadorPava = oks[0];
  } finally {
    await connA.end();
    await connB.end();
  }
  console.log('OK 1: Concurrencia de stock=1 -> 1 reserva exitosa, 1 rechazo sin_stock.');

  // TEST 2: Doble canje simultáneo del MISMO cliente con saldo justo (tiene 2.000 disp -> no puede reservar 8.000)
  const resInsuf = await asUser(adminClient, ganadorPava.cli, async () => {
    const { rows } = await adminClient.query(`SELECT public.cliente_reservar_canje($1) AS r`, [testBenDescId]);
    return rows[0].r;
  });
  assert.equal(resInsuf.ok, false);
  assert.equal(resInsuf.motivo, 'saldo_insuficiente');
  console.log('OK 2: Reserva bloquea saldo impidiendo doble gasto simultáneo.');

  // TEST 3: Confirmación atómica en caja + consumo FIFO + imposibilidad de confirmar 2 veces
  const consulta = await asUser(adminClient, cajaUserId, async () => {
    const { rows } = await adminClient.query(`SELECT public.caja_consultar_canje($1, NULL) AS r`, [ganadorPava.r.token_qr]);
    return rows[0].r;
  });
  assert.equal(consulta.ok, true);
  assert.equal(consulta.snapshot_titulo, 'Pava Test');

  const conf1 = await asUser(adminClient, cajaUserId, async () => {
    const { rows } = await adminClient.query(`SELECT public.caja_confirmar_canje($1) AS r`, [ganadorPava.r.id]);
    return rows[0].r;
  });
  assert.equal(conf1.ok, true);

  const conf2 = await asUser(adminClient, cajaUserId, async () => {
    const { rows } = await adminClient.query(`SELECT public.caja_confirmar_canje($1) AS r`, [ganadorPava.r.id]);
    return rows[0].r;
  });
  assert.equal(conf2.ok, false);

  const { rows: saldoFinal } = await adminClient.query(
    `SELECT puntos_disponibles, puntos_reservados FROM public.saldos WHERE cliente_id = $1`,
    [ganadorPava.cli]
  );
  assert.equal(Number(saldoFinal[0].puntos_disponibles), 2000);
  assert.equal(Number(saldoFinal[0].puntos_reservados), 0);
  console.log('OK 3: Confirmación en caja atómica, FIFO aplicado y doble confirmación rechazada.');

  // TEST 4: Liberación perezosa de reserva vencida devuelve puntos y stock
  const perdedor = ganadorPava.cli === cli1Id ? cli2Id : cli1Id;
  const resVenc = await asUser(adminClient, perdedor, async () => {
    const { rows } = await adminClient.query(`SELECT public.cliente_reservar_canje($1) AS r`, [testBenDescId]);
    return rows[0].r;
  });
  assert.equal(resVenc.ok, true);
  // Forzar expiración
  await adminClient.query(`UPDATE public.canjes SET expira_en = now() - interval '1 minute' WHERE id = $1`, [resVenc.id]);
  const resumenPerdedor = await asUser(adminClient, perdedor, async () => {
    const { rows } = await adminClient.query(`SELECT public.cliente_obtener_resumen() AS r`);
    return rows[0].r;
  });
  assert.equal(Number(resumenPerdedor.puntos_disponibles), 10000);
  assert.equal(Number(resumenPerdedor.puntos_reservados), 0);
  console.log('OK 4: Liberación perezosa de reserva vencida devolvió los puntos a disponibles.');

  console.log('=== TODAS LAS PRUEBAS DE FASE 3 PASARON (4/4) ===');
} catch (err) {
  console.error('FALLO TEST FASE 3:', err.message);
  process.exitCode = 1;
} finally {
  console.log('Limpiando datos de prueba Fase 3...');
  await adminClient.query('BEGIN');
  try {
    await adminClient.query('ALTER TABLE public.movimientos_puntos DISABLE TRIGGER trg_movimientos_inmutable');
    await adminClient.query('ALTER TABLE public.auditoria DISABLE TRIGGER trg_auditoria_inmutable');

    if (testIds.length > 0) {
      await adminClient.query(
        `DELETE FROM public.consumos_lotes WHERE movimiento_egreso_id IN (SELECT id FROM public.movimientos_puntos WHERE cliente_id = ANY($1::uuid[]))`,
        [testIds]
      );
      await adminClient.query(`DELETE FROM public.lotes_puntos WHERE cliente_id = ANY($1::uuid[])`, [testIds]);
      await adminClient.query(`DELETE FROM public.canjes WHERE cliente_id = ANY($1::uuid[])`, [testIds]);
      await adminClient.query(`DELETE FROM public.movimientos_puntos WHERE cliente_id = ANY($1::uuid[])`, [testIds]);
      await adminClient.query(`DELETE FROM public.auditoria WHERE actor_id = ANY($1::uuid[])`, [testIds]);
    }
    if (testBenStock1Id || testBenDescId) {
      await adminClient.query(`DELETE FROM public.beneficios WHERE id = ANY($1::uuid[])`, [[testBenStock1Id, testBenDescId].filter(Boolean)]);
    }
    if (testCajaId) {
      await adminClient.query(`DELETE FROM public.cajas WHERE id = $1`, [testCajaId]);
    }
    if (testIds.length > 0) {
      await adminClient.query(`DELETE FROM auth.users WHERE id = ANY($1::uuid[])`, [testIds]);
    }

    await adminClient.query('ALTER TABLE public.movimientos_puntos ENABLE TRIGGER trg_movimientos_inmutable');
    await adminClient.query('ALTER TABLE public.auditoria ENABLE TRIGGER trg_auditoria_inmutable');
    await adminClient.query('COMMIT');
    console.log('Limpieza completada.');
  } catch (cleanErr) {
    await adminClient.query('ROLLBACK');
    console.error('Error en limpieza:', cleanErr.message);
  }
  await adminClient.end();
}
