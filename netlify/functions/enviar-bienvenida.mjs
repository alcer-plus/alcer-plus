import { createClient } from '@supabase/supabase-js';
import { enviarBrevo, escapeHtml, formatPuntosAr, getCorsHeaders, getServiceSupabase, jsonResponse } from './_email-utils.mjs';

export default async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: getCorsHeaders(req) });
  }
  if (req.method !== 'POST') {
    return jsonResponse(req, { ok: false }, 405);
  }

  const authHeader = req.headers.get('authorization');
  if (!authHeader?.startsWith('Bearer ')) {
    return jsonResponse(req, { ok: false, motivo: 'no_autenticado' }, 401);
  }

  try {
    const token = authHeader.slice(7);
    const anonSb = createClient(process.env.VITE_SUPABASE_URL, process.env.VITE_SUPABASE_ANON_KEY);
    const { data: userData, error: uErr } = await anonSb.auth.getUser(token);
    if (uErr || !userData?.user) {
      return new Response(JSON.stringify({ ok: false, motivo: 'token_invalido' }), { status: 401 });
    }

    const sb = getServiceSupabase();
    const uid = userData.user.id;

    const [{ data: perfil }, { data: saldo }, { data: cfg }] = await Promise.all([
      sb.from('perfiles').select('nombre, email, codigo_cliente, perfil_completo').eq('id', uid).single(),
      sb.from('saldos').select('puntos_disponibles').eq('cliente_id', uid).single(),
      sb.from('configuracion_puntos').select('modo_programa').is('vigente_hasta', null).maybeSingle(),
    ]);

    if (!perfil?.perfil_completo) {
      return new Response(JSON.stringify({ ok: true, ya_enviada: true }), { status: 200 });
    }

    // Reclamo atómico antes de llamar a Brevo para evitar duplicados ante llamadas concurrentes
    const { data: reclamado } = await sb
      .from('preferencias_marketing')
      .update({ bienvenida_enviada_en: new Date().toISOString() })
      .eq('cliente_id', uid)
      .is('bienvenida_enviada_en', null)
      .select('cliente_id');

    if (!reclamado || reclamado.length === 0) {
      return new Response(JSON.stringify({ ok: true, ya_enviada: true }), { status: 200 });
    }

    const siteUrl = process.env.URL || 'https://alcer-plus.netlify.app';
    const nombreSafe = escapeHtml(perfil.nombre || 'Cliente');
    const ptsBienvenida = Number(saldo?.puntos_disponibles || 0);
    const esPesos = cfg?.modo_programa === 'pesos_alcer';
    const txtBienvenida = esPesos
      ? `Ya tenés +$ ${formatPuntosAr(ptsBienvenida)} Alcer de bienvenida acreditados.`
      : `Ya tenés +${formatPuntosAr(ptsBienvenida)} puntos de bienvenida acreditados.`;
    const txtComoSumar = esPesos
      ? '¿Cómo sumar Pesos Alcer?'
      : '¿Cómo sumar puntos?';

    // Correo 100% transaccional (sin publicidad ni ofertas comerciales)
    const html = `
      <div style="font-family:Arial,sans-serif;max-width:540px;margin:0 auto;color:#111827;line-height:1.5;">
        <div style="background:#003893;color:#fff;padding:18px 20px;border-radius:12px 12px 0 0;">
          <h2 style="margin:0;">¡Bienvenido a Alcer+!</h2>
        </div>
        <div style="border:1px solid #E2E8F0;border-top:none;padding:22px 20px;border-radius:0 0 12px 12px;background:#fff;">
          <p>Hola <strong>${nombreSafe}</strong>,</p>
          <p>Tu cuenta en el programa de fidelización <strong>Alcer+</strong> de Supermercado Alcer ya está activa.</p>
          <div style="background:#F5F7FA;border:1.5px solid #E2E8F0;border-radius:10px;padding:14px;text-align:center;margin:16px 0;">
            <div style="font-size:12px;color:#5B6472;">Tu código de cliente</div>
            <div style="font-size:24px;font-weight:900;letter-spacing:4px;color:#003893;">${escapeHtml(perfil.codigo_cliente)}</div>
            ${ptsBienvenida > 0 ? `<div style="margin-top:8px;color:#15803D;font-weight:bold;">${txtBienvenida}</div>` : ''}
          </div>
          <p><strong>${txtComoSumar}</strong> Al finalizar tu compra en caja, abrí la app y escaneá el código QR que te muestra el cajero.</p>
          <p style="font-size:12px;color:#5B6472;margin-top:18px;">
            Supermercado Alcer · Av. Garré 626, Carlos Tejedor.<br/>
            Este es un correo transaccional de confirmación de registro.
          </p>
        </div>
      </div>
    `;

    const text = `Hola ${perfil.nombre || 'Cliente'},\n\nTu cuenta en Alcer+ de Supermercado Alcer ya está activa.\nTu código de cliente: ${perfil.codigo_cliente}\n${ptsBienvenida > 0 ? `${txtBienvenida}\n` : ''}\nEscaneá el QR de caja desde la app: ${siteUrl}`;

    const res = await enviarBrevo({
      toEmail: perfil.email,
      toName: perfil.nombre,
      subject: '¡Bienvenido a Alcer+ · Supermercado Alcer!',
      htmlContent: html,
      textContent: text,
    });

    if (!res.ok) {
      // Revertir marca si Brevo falló para permitir reintento limpio
      await sb
        .from('preferencias_marketing')
        .update({ bienvenida_enviada_en: null })
        .eq('cliente_id', uid);
    }

    return jsonResponse(req, { ok: res.ok }, 200);
  } catch (err) {
    console.error('enviar-bienvenida error:', err);
    return jsonResponse(req, { ok: false }, 500);
  }
};
