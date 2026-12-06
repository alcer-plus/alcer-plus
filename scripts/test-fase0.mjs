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
let testConfigV2Id = null;

try {
  console.log('--- Iniciando suite de pruebas Fase 0 (Seguridad + Concurrencia) ---');

  // Crear 4 usuarios temporales en auth.users
  const emails = [
    `test_admin_${Date.now()}@alcer.test`,
    `test_caja_${Date.now()}@alcer.test`,
    `test_cli1_${Date.now()}@alcer.test`,
    `test_cli2_${Date.now()}@alcer.test`,
  ];

  for (const email of emails) {
    const { rows } = await adminClient.query(
      `INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_user_meta_data)
       VALUES (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $1, extensions.crypt('TestPass123!', extensions.gen_salt('bf')), now(), now(), now(), '{"full_name":"Usuario Test"}'::jsonb)
       RETURNING id`,
      [email]
    );
    testIds.push(rows[0].id);
  }
  const [adminId, cajaUserId, cli1Id, cli2Id] = testIds;

  // Verificar trigger on_auth_user_created
  const { rows: pRows } = await adminClient.query(
    `SELECT id FROM public.perfiles WHERE id = ANY($1::uuid[])`,
    [testIds]
  );
  assert.equal(pRows.length, 4, 'Deben crearse 4 perfiles automáticamente');
  console.log('OK 1: Trigger on_auth_user_created creó perfiles y saldos.');

  // Promover admin y caja (como owner postgres)
  await adminClient.query(`UPDATE public.perfiles SET rol = 'admin', perfil_completo = true WHERE id = $1`, [adminId]);
  await adminClient.query(`UPDATE public.perfiles SET rol = 'caja', perfil_completo = true WHERE id = $1`, [cajaUserId]);
  const { rows: cRows } = await adminClient.query(
    `INSERT INTO public.cajas (codigo, nombre, usuario_auth_id) VALUES ($1, 'Caja Test', $2) RETURNING id`,
    [`caja_test_${Date.now()}`, cajaUserId]
  );
  testCajaId = cRows[0].id;

  // TEST 2: Onboarding < 13 bloqueado sin guardar datos, < 18 bloqueado (flag off), 18+ OK + normalización localidad
  const resMenor13 = await asUser(adminClient, cli1Id, async () => {
    const { rows } = await adminClient.query(
      `SELECT public.completar_onboarding('Chico Test', (current_date - interval '10 years')::date, 'prefiero_no_responder', 'Carlos Tejedor', '1.0', '1.0', true, true) AS r`
    );
    return rows[0].r;
  });
  assert.equal(resMenor13.ok, false);
  assert.equal(resMenor13.motivo, 'menor_13');
  const { rows: p1Check } = await adminClient.query(`SELECT fecha_nacimiento, estado_cuenta FROM public.perfiles WHERE id = $1`, [cli1Id]);
  assert.equal(p1Check[0].fecha_nacimiento, null, 'No debe guardar fecha_nacimiento de menor de 13');
  assert.equal(p1Check[0].estado_cuenta, 'bloqueada_menor_13');

  // Reactivar para probar <18 con flag off y luego 18+
  await adminClient.query(`UPDATE public.perfiles SET estado_cuenta = 'activa' WHERE id = $1`, [cli1Id]);
  const resMenor18 = await asUser(adminClient, cli1Id, async () => {
    const { rows } = await adminClient.query(
      `SELECT public.completar_onboarding('Joven Test', (current_date - interval '16 years')::date, 'prefiero_no_responder', 'Carlos Tejedor', '1.0', '1.0', true, true) AS r`
    );
    return rows[0].r;
  });
  assert.equal(resMenor18.ok, false);
  assert.equal(resMenor18.motivo, 'requiere_18_mas');

  const resAdulto1 = await asUser(adminClient, cli1Id, async () => {
    const { rows } = await adminClient.query(
      `SELECT public.completar_onboarding('Juan Pérez', '1995-05-10', 'masculino', '  CARLOS   TEJEDOR  ', '1.0', '1.0', true, true) AS r`
    );
    return rows[0].r;
  });
  assert.equal(resAdulto1.ok, true);

  const { rows: p1After } = await adminClient.query(
    `SELECT localidad, localidad_normalizada, perfil_completo FROM public.perfiles WHERE id = $1`,
    [cli1Id]
  );
  assert.equal(p1After[0].localidad, 'Carlos Tejedor');
  assert.equal(p1After[0].localidad_normalizada, 'carlos tejedor');
  assert.equal(p1After[0].perfil_completo, true);

  // Completar cli2 también
  await asUser(adminClient, cli2Id, async () => {
    await adminClient.query(
      `SELECT public.completar_onboarding('María Gómez', '1990-03-15', 'femenino', 'carlos tejedor', '1.0', '1.0', true, true)`
    );
  });
  console.log('OK 2: Onboarding, bloqueos por edad (<13 y <18), TyC/Privacidad y normalización de localidad.');

  // TEST 3: Seguridad (escalamiento de rol, edición de fecha_nacimiento, acceso cruzado admin, anon)
  let errRol = false;
  try {
    await asUser(adminClient, cli1Id, async () => {
      await adminClient.query(`UPDATE public.perfiles SET rol = 'admin' WHERE id = $1`, [cli1Id]);
    });
  } catch { errRol = true; }
  assert.equal(errRol, true, 'Cliente NO debe poder cambiar su rol');

  let errFecha = false;
  try {
    await asUser(adminClient, cli1Id, async () => {
      await adminClient.query(`UPDATE public.perfiles SET fecha_nacimiento = '1980-01-01' WHERE id = $1`, [cli1Id]);
    });
  } catch { errFecha = true; }
  assert.equal(errFecha, true, 'Cliente NO debe poder cambiar su fecha_nacimiento');

  let errAdminRpc = false;
  try {
    await asUser(adminClient, cli1Id, async () => {
      await adminClient.query(
        `SELECT public.admin_actualizar_configuracion(100000, 100, 'abajo', 50, 1000, 365, 5, 20, 50000000, false, 'hack')`
      );
    });
  } catch { errAdminRpc = true; }
  assert.equal(errAdminRpc, true, 'Cliente NO debe poder llamar RPC de admin');

  let errAnon = false;
  await adminClient.query('BEGIN');
  try {
    await adminClient.query('SET LOCAL ROLE anon');
    await adminClient.query(`SELECT public.cliente_acreditar_qr('fake', NULL)`);
  } catch { errAnon = true; }
  await adminClient.query('ROLLBACK');
  assert.equal(errAnon, true, 'Anon NO debe poder ejecutar RPC cliente_acreditar_qr');
  console.log('OK 3: Seguridad RLS, triggers de protección y permisos anon/cliente verificados.');

  // TEST 4: Admin actualiza configuración (versionada + auditoría)
  const resCfg = await asUser(adminClient, adminId, async () => {
    const { rows } = await adminClient.query(
      `SELECT public.admin_actualizar_configuracion(100000, 100, 'abajo', 0, 1000, 365, 5, 20, 50000000, false, 'Test v2') AS r`
    );
    return rows[0].r;
  });
  assert.equal(resCfg.ok, true);
  assert.equal(resCfg.version, 2);
  testConfigV2Id = resCfg.id;

  // Verificar inmutabilidad de auditoria
  let errAuditDel = false;
  try {
    await adminClient.query(`DELETE FROM public.auditoria WHERE entidad_id = $1`, [testConfigV2Id]);
  } catch { errAuditDel = true; }
  assert.equal(errAuditDel, true, 'auditoria debe rechazar DELETE');
  console.log('OK 4: Configuración versionada + inmutabilidad de auditoría verificadas.');

  // TEST 5: Caja emite 2 QRs seguidos -> el primero se anula automáticamente
  const qr1 = await asUser(adminClient, cajaUserId, async () => {
    const { rows } = await adminClient.query(`SELECT public.caja_emitir_qr(1000000) AS r`);
    return rows[0].r;
  });
  assert.equal(qr1.ok, true);
  assert.equal(qr1.puntos_calculados, 1000);
  assert.equal(qr1.codigo_corto.length, 8);

  const qr2 = await asUser(adminClient, cajaUserId, async () => {
    const { rows } = await adminClient.query(`SELECT public.caja_emitir_qr(2500000) AS r`);
    return rows[0].r;
  });
  assert.equal(qr2.ok, true);
  assert.equal(qr2.puntos_calculados, 2500);

  const { rows: qr1State } = await adminClient.query(`SELECT estado FROM public.qr_emisiones WHERE id = $1`, [qr1.id]);
  assert.equal(qr1State[0].estado, 'anulado', 'QR anterior de la misma caja debe anularse');
  console.log('OK 5: Regla de 1 solo QR activo por caja verificada.');

  // TEST 6: CONCURRENCIA REAL — 2 clientes escanean el MISMO QR en paralelo
  const cA = await connect();
  const cB = await connect();
  try {
    const [rA, rB] = await Promise.all([
      asUser(cA, cli1Id, async () => {
        const { rows } = await cA.query(`SELECT public.cliente_acreditar_qr($1, NULL) AS r`, [qr2.token]);
        return rows[0].r;
      }),
      asUser(cB, cli2Id, async () => {
        const { rows } = await cB.query(`SELECT public.cliente_acreditar_qr($1, NULL) AS r`, [qr2.token]);
        return rows[0].r;
      }),
    ]);

    const exitosos = [rA, rB].filter((x) => x.ok === true);
    const fallidos = [rA, rB].filter((x) => x.ok === false);
    assert.equal(exitosos.length, 1, 'Exactamente 1 cliente debe ganar el QR');
    assert.equal(fallidos.length, 1, 'El otro cliente debe ser rechazado');
    assert.equal(exitosos[0].puntos_acreditados, 2500);
    assert.equal(fallidos[0].motivo, 'qr_invalido_o_expirado');
  } finally {
    await cA.end();
    await cB.end();
  }
  console.log('OK 6: Concurrencia real de doble escaneo simultáneo -> 1 éxito, 1 rechazo, 0 duplicados.');

  // TEST 7: Brute-force de código corto (5 intentos fallidos -> bloqueo temporal)
  let lastRes;
  for (let i = 1; i <= 5; i++) {
    lastRes = await asUser(adminClient, cli2Id, async () => {
      const { rows } = await adminClient.query(`SELECT public.cliente_acreditar_qr(NULL, 'ZZZZ9999') AS r`);
      return rows[0].r;
    });
  }
  assert.equal(lastRes.ok, false);
  assert.equal(lastRes.motivo, 'bloqueado_temporalmente');
  console.log('OK 7: Bloqueo temporal tras 5 intentos fallidos de código corto verificado.');

  console.log('=== TODAS LAS PRUEBAS DE FASE 0 PASARON (7/7) ===');
} catch (err) {
  console.error('FALLO TEST:', err.message);
  if (err.detail) console.error('Detail:', err.detail);
  process.exitCode = 1;
} finally {
  // Limpieza total de datos de prueba para dejar la BD limpia
  console.log('Limpiando datos de prueba...');
  await adminClient.query('BEGIN');
  try {
    await adminClient.query('ALTER TABLE public.movimientos_puntos DISABLE TRIGGER trg_movimientos_inmutable');
    await adminClient.query('ALTER TABLE public.auditoria DISABLE TRIGGER trg_auditoria_inmutable');

    if (testCajaId) {
      await adminClient.query(`DELETE FROM public.qr_emisiones WHERE caja_id = $1`, [testCajaId]);
    }
    if (testIds.length > 0) {
      await adminClient.query(`DELETE FROM public.lotes_puntos WHERE cliente_id = ANY($1::uuid[])`, [testIds]);
      await adminClient.query(`DELETE FROM public.movimientos_puntos WHERE cliente_id = ANY($1::uuid[])`, [testIds]);
      await adminClient.query(`DELETE FROM public.auditoria WHERE actor_id = ANY($1::uuid[])`, [testIds]);
    }
    if (testConfigV2Id) {
      await adminClient.query(`DELETE FROM public.configuracion_puntos WHERE id = $1`, [testConfigV2Id]);
      await adminClient.query(`UPDATE public.configuracion_puntos SET vigente_hasta = NULL WHERE version = 1`);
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
    console.log('Limpieza completada: BD en estado limpio.');
  } catch (cleanErr) {
    await adminClient.query('ROLLBACK');
    console.error('Error durante limpieza:', cleanErr.message);
  }
  await adminClient.end();
}
