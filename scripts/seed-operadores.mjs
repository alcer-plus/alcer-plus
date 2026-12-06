import fs from 'node:fs';
import path from 'node:path';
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

const OPERADORES = [
  { usuario: 'admin', email: 'admin@alcer.local', nombre: 'Administrador Alcer+', rol: 'admin', pass: '1234' },
  { usuario: 'caja1', email: 'caja1@alcer.local', nombre: 'Caja 1', rol: 'caja', pass: '1234' },
  { usuario: 'caja2', email: 'caja2@alcer.local', nombre: 'Caja 2', rol: 'caja', pass: '1234' },
  { usuario: 'caja3', email: 'caja3@alcer.local', nombre: 'Caja 3', rol: 'caja', pass: '1234' },
];

const client = new pg.Client({
  connectionString: process.env.SUPABASE_DB_URL,
  ssl: { rejectUnauthorized: false },
});

await client.connect();

try {
  for (const op of OPERADORES) {
    // Verificar si ya existe
    const { rows: existing } = await client.query(
      `SELECT id FROM auth.users WHERE email = $1`,
      [op.email]
    );

    let userId;
    if (existing.length > 0) {
      userId = existing[0].id;
      await client.query(
        `UPDATE auth.users
         SET encrypted_password = extensions.crypt($1, extensions.gen_salt('bf')),
             email_confirmed_at = COALESCE(email_confirmed_at, now()),
             updated_at = now()
         WHERE id = $2`,
        [op.pass, userId]
      );
      console.log(`Actualizado: ${op.usuario} (${op.email})`);
    } else {
      const { rows: inserted } = await client.query(
        `INSERT INTO auth.users (
           id, instance_id, aud, role, email, encrypted_password,
           email_confirmed_at, confirmation_token, recovery_token,
           email_change_token_new, email_change,
           raw_app_meta_data, raw_user_meta_data, created_at, updated_at
         )
         VALUES (
           gen_random_uuid(),
           '00000000-0000-0000-0000-000000000000',
           'authenticated',
           'authenticated',
           $1,
           extensions.crypt($2, extensions.gen_salt('bf')),
           now(), '', '', '', '',
           '{"provider":"email","providers":["email"]}'::jsonb,
           jsonb_build_object('full_name', $3::text),
           now(), now()
         )
         RETURNING id`,
        [op.email, op.pass, op.nombre]
      );
      userId = inserted[0].id;
      console.log(`Creado: ${op.usuario} (${op.email})`);
    }

    // Asegurar identidad de email en auth.identities
    await client.query(
      `INSERT INTO auth.identities (
         id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at
       )
       SELECT gen_random_uuid(), $1::uuid, $2::text,
              jsonb_build_object('sub', $2::text, 'email', $3::text),
              'email', now(), now(), now()
       WHERE NOT EXISTS (
         SELECT 1 FROM auth.identities WHERE user_id = $1::uuid AND provider = 'email'
       )`,
      [userId, userId, op.email]
    );

    // Asignar rol y nombre en perfiles
    await client.query(
      `UPDATE public.perfiles
       SET rol = $1, nombre = $2, perfil_completo = true, estado_cuenta = 'activa', updated_at = now()
       WHERE id = $3`,
      [op.rol, op.nombre, userId]
    );

    // Si es caja, vincular en tabla public.cajas
    if (op.rol === 'caja') {
      await client.query(
        `INSERT INTO public.cajas (codigo, nombre, usuario_auth_id, activa)
         VALUES ($1, $2, $3, true)
         ON CONFLICT (codigo) DO UPDATE
         SET nombre = EXCLUDED.nombre, usuario_auth_id = EXCLUDED.usuario_auth_id, activa = true`,
        [op.usuario, op.nombre, userId]
      );
    }
  }

  // Verificar login real contra Supabase Auth API para admin y caja1
  const url = `${process.env.VITE_SUPABASE_URL}/auth/v1/token?grant_type=password`;
  const key = process.env.VITE_SUPABASE_ANON_KEY;
  for (const testEmail of ['admin@alcer.local', 'caja1@alcer.local']) {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: key },
      body: JSON.stringify({ email: testEmail, password: '1234' }),
    });
    const data = await resp.json();
    if (!resp.ok || !data.access_token) {
      throw new Error(`Login falló para ${testEmail}: ${JSON.stringify(data)}`);
    }
    console.log(`Login verificado OK: ${testEmail}`);
  }

  console.log('=== Operadores creados y login verificado correctamente ===');
} finally {
  await client.end();
}
