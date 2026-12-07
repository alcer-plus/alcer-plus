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

try {
  console.log('--- Iniciando pruebas Hardening (Migración 06) ---');

  const emails = [
    `test_h6_admin_${Date.now()}@alcer.test`,
    `test_h6_caja_${Date.now()}@alcer.test`,
    `test_h6_cli_${Date.now()}@alcer.test`,
  ];

  for (const email of emails) {
    const { rows } = await adminClient.query(
      `INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_user_meta_data)
       VALUES (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $1, extensions.crypt('TestPass123!', extensions.gen_salt('bf')), now(), now(), now(), '{"full_name":"Test H6"}'::jsonb)
       RETURNING id`,
      [email]
    );
    testIds.push(rows[0].id);
  }
  const [adminId, cajaUserId, cliId] = testIds;

  await adminClient.query(`UPDATE public.perfiles SET rol = 'admin', perfil_completo = true WHERE id = $1`, [adminId]);
  await adminClient.query(`UPDATE public.perfiles SET rol = 'caja', perfil_completo = true WHERE id = $1`, [cajaUserId]);
  const { rows: cRows } = await adminClient.query(
    `INSERT INTO public.cajas (codigo, nombre, usuario_auth_id) VALUES ($1, 'Caja H6', $2) RETURNING id`,
    [`caja_h6_${Date.now()}`, cajaUserId]
  );
  testCajaId = cRows[0].id;

  // TEST 1: Caja NO puede escalarse a admin
  let errCajaAdmin = false;
  try {
    await asUser(adminClient, cajaUserId, async () => {
      await adminClient.query(`UPDATE public.perfiles SET rol = 'admin' WHERE id = $1`, [cajaUserId]);
    });
  } catch { errCajaAdmin = true; }
  assert.equal(errCajaAdmin, true, 'Caja NO debe poder escalarse a admin');
  console.log('OK 1: Escalamiento caja -> admin bloqueado.');

  // TEST 2: Cliente NO puede saltarse onboarding marcando perfil_completo = true
  let errBypass = false;
  try {
    await asUser(adminClient, cliId, async () => {
      await adminClient.query(`UPDATE public.perfiles SET perfil_completo = true, fecha_nacimiento = '1990-01-01' WHERE id = $1`, [cliId]);
    });
  } catch { errBypass = true; }
  assert.equal(errBypass, true, 'Cliente NO debe poder saltear onboarding');
  console.log('OK 2: Bypass de onboarding (perfil_completo / fecha_nacimiento) bloqueado.');

  // TEST 3: Caja NO puede leer fila de perfiles de un cliente
  const rowsCajaPerfiles = await asUser(adminClient, cajaUserId, async () => {
    const { rows } = await adminClient.query(`SELECT * FROM public.perfiles WHERE id = $1`, [cliId]);
    return rows;
  });
  assert.equal(rowsCajaPerfiles.length, 0, 'Caja NO debe poder hacer SELECT directo sobre perfiles de clientes');
  console.log('OK 3: Caja no puede leer perfiles de clientes directamente.');

  // TEST 4: Cliente NO puede llamar cliente_solicitar_codigo_tutor ni _mantener_saldo_cliente
  let errTutorRpc = false;
  try {
    await asUser(adminClient, cliId, async () => {
      await adminClient.query(`SELECT public.cliente_solicitar_codigo_tutor('x@y.com', NULL, 'hash', 'tok', '1.0')`);
    });
  } catch { errTutorRpc = true; }
  assert.equal(errTutorRpc, true, 'Cliente NO debe poder invocar cliente_solicitar_codigo_tutor');

  let errInternal = false;
  try {
    await asUser(adminClient, cliId, async () => {
      await adminClient.query(`SELECT public._mantener_saldo_cliente($1)`, [cliId]);
    });
  } catch { errInternal = true; }
  assert.equal(errInternal, true, 'Cliente NO debe poder invocar _mantener_saldo_cliente');
  console.log('OK 4: RPCs internas y de tutor restringidas solo a service_role.');

  // TEST 5: Lote vencido con reserva abierta NO revive puntos al cancelar/mantener
  await adminClient.query(
    `UPDATE public.perfiles SET fecha_nacimiento = '1990-01-01', localidad = 'Carlos Tejedor', localidad_normalizada = 'carlos tejedor', perfil_completo = true WHERE id = $1`,
    [cliId]
  );
  await asUser(adminClient, adminId, async () => {
    await adminClient.query(`SELECT public.admin_ajustar_puntos($1, 5000, 'ajuste', 'Lote por vencer')`, [cliId]);
  });
  const { rows: bRows } = await adminClient.query(
    `INSERT INTO public.beneficios (tipo, titulo, puntos_requeridos, stock, activo)
     VALUES ('producto_catalogo', 'Premio H6', 4000, 1, true) RETURNING id`
  );
  testBenId = bRows[0].id;

  const resCanje = await asUser(adminClient, cliId, async () => {
    const { rows } = await adminClient.query(`SELECT public.cliente_reservar_canje($1) AS r`, [testBenId]);
    return rows[0].r;
  });
  assert.equal(resCanje.ok, true);

  // Hacer vencer el lote de 5000 pts mientras 4000 están reservados
  await adminClient.query(`UPDATE public.lotes_puntos SET vence_en = now() - interval '1 minute' WHERE cliente_id = $1`, [cliId]);

  // Cliente intenta cancelar la reserva después de vencido el lote
  await asUser(adminClient, cliId, async () => {
    await adminClient.query(`SELECT public.cliente_cancelar_canje($1)`, [resCanje.id]);
  });

  const { rows: saldoDespues } = await adminClient.query(
    `SELECT puntos_disponibles, puntos_reservados FROM public.saldos WHERE cliente_id = $1`,
    [cliId]
  );
  assert.equal(Number(saldoDespues[0].puntos_disponibles), 0, 'No deben revivir puntos vencidos');
  assert.equal(Number(saldoDespues[0].puntos_reservados), 0, 'No deben quedar puntos reservados huérfanos');
  console.log('OK 5: Lote vencido con reserva abierta -> saldo final 0 disp / 0 res (sin resurrección).');

  console.log('=== TODAS LAS PRUEBAS DE HARDENING PASARON (5/5) ===');
} catch (err) {
  console.error('FALLO TEST HARDENING:', err.message);
  process.exitCode = 1;
} finally {
  console.log('Limpiando datos de prueba Hardening...');
  await adminClient.query('BEGIN');
  try {
    await adminClient.query('ALTER TABLE public.movimientos_puntos DISABLE TRIGGER trg_movimientos_inmutable');
    await adminClient.query('ALTER TABLE public.auditoria DISABLE TRIGGER trg_auditoria_inmutable');

    if (testIds.length > 0) {
      await adminClient.query(`DELETE FROM public.lotes_puntos WHERE cliente_id = ANY($1::uuid[])`, [testIds]);
      await adminClient.query(`DELETE FROM public.canjes WHERE cliente_id = ANY($1::uuid[])`, [testIds]);
      await adminClient.query(`DELETE FROM public.movimientos_puntos WHERE cliente_id = ANY($1::uuid[])`, [testIds]);
      await adminClient.query(`DELETE FROM public.auditoria WHERE actor_id = ANY($1::uuid[])`, [testIds]);
    }
    if (testBenId) {
      await adminClient.query(`DELETE FROM public.beneficios WHERE id = $1`, [testBenId]);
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
