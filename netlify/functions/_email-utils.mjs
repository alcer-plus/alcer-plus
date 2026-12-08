import { createClient } from '@supabase/supabase-js';

const ALLOWED_ORIGINS = new Set([
  'https://alcer-plus.netlify.app',
  'https://localhost',
  'capacitor://localhost',
  'http://localhost',
  'http://localhost:5173',
]);

export function getCorsHeaders(req) {
  const origin = req?.headers?.get('origin') || '';
  const allowed = ALLOWED_ORIGINS.has(origin) ? origin : 'https://alcer-plus.netlify.app';
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    Vary: 'Origin',
  };
}

export function jsonResponse(req, body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...getCorsHeaders(req) },
  });
}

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

// Pagina preferencias_marketing + perfiles para no truncar a 1000 filas
export async function obtenerDestinatariosPaginados(sb) {
  const todos = [];
  const pageSize = 1000;
  let from = 0;

  while (true) {
    const { data, error } = await sb
      .from('preferencias_marketing')
      .select('cliente_id, token_baja, perfiles:cliente_id(id, nombre, email, fecha_nacimiento, genero, localidad_normalizada, perfil_completo, estado_cuenta, rol)')
      .eq('acepta_marketing', true)
      .range(from, from + pageSize - 1);

    if (error) throw error;
    if (!data || data.length === 0) break;
    todos.push(...data);
    if (data.length < pageSize) break;
    from += pageSize;
  }

  return todos;
}

// Procesa un lote atómico (FOR UPDATE SKIP LOCKED vía RPC) respetando tope diario
export async function procesarLoteCola(sb, maxLote = 10) {
  const siteUrl = process.env.URL || 'https://alcer-plus.netlify.app';
  const limiteDiario = Number(process.env.BREVO_DAILY_PROMO_CAP || 250);

  const { data: pendientes, error: claimErr } = await sb.rpc('srv_reclamar_lote_emails', {
    p_limite: maxLote,
    p_limite_diario: limiteDiario,
  });

  if (claimErr) throw claimErr;
  if (!pendientes || pendientes.length === 0) {
    return { procesados: 0, ok: 0, error: 0 };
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
          reclamado_en: null,
          enviado_en: new Date().toISOString(),
          ultimo_error: null,
        })
        .eq('id', item.id);
    } else {
      errCount++;
      await sb
        .from('envios_email')
        .update({
          estado: item.intentos >= 3 ? 'error' : 'pendiente',
          reclamado_en: null,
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
      sb.from('envios_email').select('id', { count: 'exact', head: true }).eq('campana_id', cid).in('estado', ['pendiente', 'enviando']),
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
