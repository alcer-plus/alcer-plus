import { createClient } from '@supabase/supabase-js';

export function getServiceSupabase() {
  const url = process.env.VITE_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    throw new Error('Faltan VITE_SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY en Netlify.');
  }
  return createClient(url, serviceKey, { auth: { persistSession: false } });
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function calcularEdad(fechaStr) {
  if (!fechaStr) return null;
  const hoy = new Date();
  const nac = new Date(`${fechaStr}T00:00:00Z`);
  if (Number.isNaN(nac.getTime())) return null;
  let edad = hoy.getUTCFullYear() - nac.getUTCFullYear();
  const m = hoy.getUTCMonth() - nac.getUTCMonth();
  if (m < 0 || (m === 0 && hoy.getUTCDate() < nac.getUTCDate())) edad--;
  return edad;
}

export function formatPuntosAr(n) {
  return new Intl.NumberFormat('es-AR').format(Number(n || 0));
}

export function construirHtmlPromocional({
  nombreCliente,
  cuerpoTexto,
  beneficios,
  tokenBaja,
  siteUrl,
}) {
  const nombreSafe = escapeHtml(nombreCliente || 'Cliente');
  const cuerpoHtml = escapeHtml(cuerpoTexto || '').replace(/\n/g, '<br/>');
  const linkBajaWeb = `${siteUrl}/baja-emails?token=${encodeURIComponent(tokenBaja)}`;

  let bloqueBeneficiosHtml = '';
  let bloqueBeneficiosTxt = '';

  if (Array.isArray(beneficios) && beneficios.length > 0) {
    const itemsHtml = beneficios
      .map((b) => {
        const detalle = b.tipo === 'oferta_descuento' && b.porcentaje_descuento
          ? `${b.porcentaje_descuento}% de descuento`
          : b.stock != null
          ? `Stock limitado (${b.stock} disp.)`
          : 'Sujeto a disponibilidad';
        return `
          <tr>
            <td style="padding:10px 12px;border-bottom:1px solid #E2E8F0;">
              <strong style="color:#003893;">${escapeHtml(b.titulo)}</strong>
              ${b.descripcion ? `<div style="font-size:12px;color:#5B6472;margin-top:2px;">${escapeHtml(b.descripcion)}</div>` : ''}
              <div style="font-size:12px;color:#5B6472;margin-top:2px;">${escapeHtml(detalle)}</div>
            </td>
            <td style="padding:10px 12px;border-bottom:1px solid #E2E8F0;text-align:right;white-space:nowrap;font-weight:bold;color:#F96302;">
              ${formatPuntosAr(b.puntos_requeridos)} pts
            </td>
          </tr>
        `;
      })
      .join('');

    bloqueBeneficiosHtml = `
      <div style="margin:20px 0;">
        <h3 style="margin:0 0 10px;color:#003893;font-size:16px;">Beneficios vigentes en Alcer+</h3>
        <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E2E8F0;border-radius:10px;border-collapse:collapse;">
          ${itemsHtml}
        </table>
      </div>
    `;

    bloqueBeneficiosTxt =
      '\n\nBeneficios vigentes en Alcer+:\n' +
      beneficios
        .map((b) => `- ${b.titulo}: ${formatPuntosAr(b.puntos_requeridos)} pts`)
        .join('\n');
  }

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#111827;line-height:1.5;">
      <div style="background:#003893;color:#fff;padding:18px 20px;border-radius:12px 12px 0 0;">
        <h2 style="margin:0;font-size:20px;">Supermercado Alcer · Alcer+</h2>
      </div>
      <div style="border:1px solid #E2E8F0;border-top:none;padding:22px 20px;border-radius:0 0 12px 12px;background:#fff;">
        <p style="margin-top:0;">Hola <strong>${nombreSafe}</strong>,</p>
        <p>${cuerpoHtml}</p>
        ${bloqueBeneficiosHtml}
        <p style="text-align:center;margin:22px 0;">
          <a href="${siteUrl}" style="display:inline-block;background:#F96302;color:#fff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:10px;">
            Abrir Alcer+
          </a>
        </p>
        <hr style="border:none;border-top:1px solid #E2E8F0;margin:20px 0 14px;" />
        <p style="font-size:11px;color:#5B6472;margin:0;">
          Recibís este correo porque aceptaste recibir novedades de <strong>Supermercado Alcer</strong> (Av. Garré 626, Carlos Tejedor).
          Beneficios sujetos a disponibilidad, stock y Términos y Condiciones del programa.<br/>
          Si no querés recibir más correos promocionales, podés darte de baja en cualquier momento haciendo clic acá:
          <a href="${linkBajaWeb}" style="color:#003893;">Dejar de recibir correos</a>.
        </p>
      </div>
    </div>
  `;

  const text = `Hola ${nombreCliente || 'Cliente'},\n\n${cuerpoTexto || ''}${bloqueBeneficiosTxt}\n\nAbrí Alcer+: ${siteUrl}\n\n---\nSupermercado Alcer · Av. Garré 626, Carlos Tejedor.\nPara dejar de recibir correos promocionales: ${linkBajaWeb}`;

  return { html, text };
}

export async function enviarBrevo({ toEmail, toName, subject, htmlContent, textContent, tokenBaja, siteUrl }) {
  const apiKey = process.env.BREVO_API_KEY;
  const senderEmail = process.env.BREVO_SENDER_EMAIL;
  const senderName = process.env.BREVO_SENDER_NAME || 'Supermercado Alcer (Alcer+)';

  if (!apiKey || !senderEmail) {
    return { ok: false, error: 'Faltan BREVO_API_KEY o BREVO_SENDER_EMAIL en Netlify.' };
  }

  const payload = {
    sender: { name: senderName, email: senderEmail },
    to: [{ email: toEmail, name: toName || undefined }],
    subject,
    htmlContent,
    textContent,
  };

  // Encabezados RFC 8058 One-Click Unsubscribe solo para correos promocionales
  if (tokenBaja && siteUrl) {
    const postUrl = `${siteUrl}/.netlify/functions/baja-marketing?token=${encodeURIComponent(tokenBaja)}`;
    payload.headers = {
      'List-Unsubscribe': `<${postUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    };
  }

  const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'api-key': apiKey,
    },
    body: JSON.stringify(payload),
  });

  if (!resp.ok) {
    const errTxt = await resp.text();
    return { ok: false, error: `Brevo ${resp.status}: ${errTxt.slice(0, 200)}` };
  }

  return { ok: true };
}

// Procesa un lote de la cola envios_email respetando tope diario (250 promocionales/día)
export async function procesarLoteCola(sb, maxLote = 15) {
  const siteUrl = process.env.URL || 'https://alcer-plus.netlify.app';
  const limiteDiario = Number(process.env.BREVO_DAILY_PROMO_CAP || 250);

  // Contar cuántos promocionales ya se enviaron hoy (UTC)
  const inicioDia = new Date();
  inicioDia.setUTCHours(0, 0, 0, 0);

  const { count: enviadosHoy } = await sb
    .from('envios_email')
    .select('id', { count: 'exact', head: true })
    .eq('estado', 'enviado')
    .gte('enviado_en', inicioDia.toISOString());

  const cupoRestante = Math.max(0, limiteDiario - (enviadosHoy || 0));
  if (cupoRestante <= 0) {
    return { procesados: 0, ok: 0, error: 0, cupo_agotado: true };
  }

  const tomar = Math.min(maxLote, cupoRestante);

  const { data: pendientes } = await sb
    .from('envios_email')
    .select('id, campana_id, cliente_id, email_destino, nombre_destino, token_baja, intentos')
    .eq('estado', 'pendiente')
    .lt('intentos', 3)
    .order('created_at', { ascending: true })
    .limit(tomar);

  if (!pendientes || pendientes.length === 0) {
    return { procesados: 0, ok: 0, error: 0, cupo_agotado: false };
  }

  // Cargar campañas y beneficios activos una sola vez
  const campanaIds = [...new Set(pendientes.map((p) => p.campana_id))];
  const [{ data: campanas }, { data: beneficiosActivos }] = await Promise.all([
    sb.from('campanas_email').select('*').in('id', campanaIds),
    sb.from('beneficios').select('titulo, descripcion, tipo, puntos_requeridos, porcentaje_descuento, stock').eq('activo', true).order('puntos_requeridos', { ascending: true }),
  ]);

  const mapaCampanas = new Map((campanas || []).map((c) => [c.id, c]));
  let okCount = 0;
  let errCount = 0;

  for (const item of pendientes) {
    const camp = mapaCampanas.get(item.campana_id);
    if (!camp) continue;

    // Verificar que el cliente siga suscripto justo antes de enviar
    const { data: pref } = await sb
      .from('preferencias_marketing')
      .select('acepta_marketing')
      .eq('cliente_id', item.cliente_id)
      .single();

    if (!pref?.acepta_marketing) {
      await sb.from('envios_email').update({ estado: 'cancelado' }).eq('id', item.id);
      continue;
    }

    const { html, text } = construirHtmlPromocional({
      nombreCliente: item.nombre_destino,
      cuerpoTexto: camp.cuerpo_texto,
      beneficios: camp.incluye_beneficios ? beneficiosActivos : [],
      tokenBaja: item.token_baja,
      siteUrl,
    });

    const res = await enviarBrevo({
      toEmail: item.email_destino,
      toName: item.nombre_destino,
      subject: camp.asunto,
      htmlContent: html,
      textContent: text,
      tokenBaja: item.token_baja,
      siteUrl,
    });

    if (res.ok) {
      okCount++;
      await sb
        .from('envios_email')
        .update({
          estado: 'enviado',
          intentos: item.intentos + 1,
          enviado_en: new Date().toISOString(),
          ultimo_error: null,
        })
        .eq('id', item.id);
    } else {
      errCount++;
      const nuevosIntentos = item.intentos + 1;
      await sb
        .from('envios_email')
        .update({
          estado: nuevosIntentos >= 3 ? 'error' : 'pendiente',
          intentos: nuevosIntentos,
          ultimo_error: res.error,
        })
        .eq('id', item.id);
    }
  }

  // Recalcular estado de cada campaña tocada
  for (const cid of campanaIds) {
    const [{ count: cOk }, { count: cErr }, { count: cPend }] = await Promise.all([
      sb.from('envios_email').select('id', { count: 'exact', head: true }).eq('campana_id', cid).eq('estado', 'enviado'),
      sb.from('envios_email').select('id', { count: 'exact', head: true }).eq('campana_id', cid).eq('estado', 'error'),
      sb.from('envios_email').select('id', { count: 'exact', head: true }).eq('campana_id', cid).eq('estado', 'pendiente'),
    ]);

    const nuevoEstado = (cPend || 0) > 0
      ? 'enviando'
      : (cErr || 0) > 0 && (cOk || 0) === 0
      ? 'error'
      : (cErr || 0) > 0
      ? 'parcial'
      : 'completada';

    await sb
      .from('campanas_email')
      .update({
        enviados_ok: cOk || 0,
        enviados_error: cErr || 0,
        estado: nuevoEstado,
        updated_at: new Date().toISOString(),
      })
      .eq('id', cid);
  }

  return { procesados: pendientes.length, ok: okCount, error: errCount, cupo_agotado: false };
}
