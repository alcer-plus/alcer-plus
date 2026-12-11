import { calcularEdad, getServiceSupabase, obtenerDestinatariosPaginados, procesarLoteCola } from './_email-utils.mjs';

function obtenerClaveSemanaIso(fecha = new Date()) {
  const d = new Date(Date.UTC(fecha.getUTCFullYear(), fecha.getUTCMonth(), fecha.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

// Lunes 09:00 hs Argentina = 12:00 UTC
export default async () => {
  try {
    const sb = getServiceSupabase();

    const { data: cfg } = await sb
      .from('configuracion_puntos')
      .select('resumen_semanal_activo, modo_programa')
      .is('vigente_hasta', null)
      .single();

    if (!cfg?.resumen_semanal_activo || cfg?.modo_programa === 'pesos_alcer') {
      console.log('resumen-semanal-lunes: omitido (desactivado o modo Pesos Alcer activo).');
      return;
    }

    const { count: cantBens } = await sb
      .from('beneficios')
      .select('id', { count: 'exact', head: true })
      .eq('activo', true);

    if (!cantBens || cantBens === 0) {
      console.log('resumen-semanal-lunes: sin beneficios activos.');
      return;
    }

    const claveSemana = obtenerClaveSemanaIso();

    // Idempotencia por semana ISO
    const { data: yaExiste } = await sb
      .from('campanas_email')
      .select('id')
      .eq('clave_semana', claveSemana)
      .maybeSingle();

    if (yaExiste) {
      console.log(`resumen-semanal-lunes: semana ${claveSemana} ya encolada.`);
      return;
    }

    const prefs = await obtenerDestinatariosPaginados(sb);

    const destinatarios = (prefs || [])
      .map((r) => ({ ...r.perfiles, token_baja: r.token_baja }))
      .filter((c) => {
        if (!c || c.rol !== 'cliente' || !c.perfil_completo || c.estado_cuenta !== 'activa') return false;
        const edad = calcularEdad(c.fecha_nacimiento);
        return edad !== null && edad >= 18;
      });

    if (destinatarios.length === 0) {
      console.log('resumen-semanal-lunes: 0 destinatarios suscriptos.');
      return;
    }

    const { data: campana, error: cErr } = await sb
      .from('campanas_email')
      .insert({
        tipo: 'resumen_lunes',
        clave_semana: claveSemana,
        asunto: 'Tus beneficios de esta semana en Supermercado Alcer',
        cuerpo_texto: '¡Arrancá la semana aprovechando tus puntos de Alcer+! Te compartimos las ofertas y premios vigentes que ya podés canjear en el supermercado:',
        incluye_beneficios: true,
        destinatarios_total: destinatarios.length,
        estado: 'en_cola',
      })
      .select('*')
      .single();

    if (cErr) throw cErr;

    const { error: envErr } = await sb.from('envios_email').insert(
      destinatarios.map((d) => ({
        campana_id: campana.id,
        cliente_id: d.id,
        email_destino: d.email,
        nombre_destino: d.nombre,
        token_baja: d.token_baja,
        estado: 'pendiente',
      }))
    );

    if (envErr) {
      // Evitar campaña huérfana que bloquee clave_semana
      await sb.from('campanas_email').delete().eq('id', campana.id);
      throw envErr;
    }

    const lote = await procesarLoteCola(sb, 10);
    console.log(`resumen-semanal-lunes ${claveSemana}:`, JSON.stringify(lote));
  } catch (err) {
    console.error('resumen-semanal-lunes error:', err.message);
  }
};

export const config = {
  schedule: '0 12 * * 1',
};
