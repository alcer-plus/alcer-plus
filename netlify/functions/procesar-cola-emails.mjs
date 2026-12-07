import { getServiceSupabase, procesarLoteCola } from './_email-utils.mjs';

// Procesa la cola de envios_email cada 10 minutos (retoma automáticamente al día siguiente si se llena el tope de Brevo)
export default async () => {
  try {
    const sb = getServiceSupabase();
    const res = await procesarLoteCola(sb, 25);
    console.log('procesar-cola-emails:', JSON.stringify(res));
  } catch (err) {
    console.error('procesar-cola-emails error:', err.message);
  }
};

export const config = {
  schedule: '*/10 * * * *',
};
