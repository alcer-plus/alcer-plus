import { getServiceSupabase, procesarLoteCola } from './_email-utils.mjs';

// Corre cada 10 minutos:
// 1) Libera reservas de canje vencidas (devuelve puntos y stock aunque el cliente no vuelva a abrir la app)
// 2) Procesa un lote atómico (SKIP LOCKED) de la cola de emails respetando el tope diario de Brevo
export default async () => {
  try {
    const sb = getServiceSupabase();
    const { data: liberados } = await sb.rpc('cron_liberar_reservas_vencidas');
    const res = await procesarLoteCola(sb, 10);
    console.log('procesar-cola-emails:', JSON.stringify({ reservas_liberadas: liberados || 0, ...res }));
  } catch (err) {
    console.error('procesar-cola-emails error:', err.message);
  }
};

export const config = {
  schedule: '*/10 * * * *',
};
