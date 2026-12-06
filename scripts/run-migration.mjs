import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

function loadEnvLocal() {
  const envPath = path.resolve(process.cwd(), '.env.local');
  if (!fs.existsSync(envPath)) {
    throw new Error('No se encontró .env.local');
  }
  const content = fs.readFileSync(envPath, 'utf8');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadEnvLocal();

const sqlFile = process.argv[2];
if (!sqlFile) {
  console.error('Uso: node scripts/run-migration.mjs <archivo.sql>');
  process.exit(1);
}

const dbUrl = process.env.SUPABASE_DB_URL;
if (!dbUrl) {
  console.error('Falta SUPABASE_DB_URL en .env.local');
  process.exit(1);
}

const sqlPath = path.resolve(process.cwd(), sqlFile);
const sql = fs.readFileSync(sqlPath, 'utf8');

const client = new pg.Client({
  connectionString: dbUrl,
  ssl: { rejectUnauthorized: false },
});

try {
  await client.connect();
  console.log(`Ejecutando ${sqlFile}...`);
  await client.query(sql);
  console.log(`OK: ${sqlFile} ejecutado correctamente.`);
} catch (err) {
  console.error(`ERROR ejecutando ${sqlFile}:`, err.message);
  if (err.detail) console.error('Detail:', err.detail);
  if (err.hint) console.error('Hint:', err.hint);
  process.exitCode = 1;
} finally {
  await client.end();
}
