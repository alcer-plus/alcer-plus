import { getServiceSupabase } from './_email-utils.mjs';

// Endpoint RFC 8058 One-Click Unsubscribe (acepta POST; GET no ejecuta baja para evitar clicks de antivirus)
export default async (req) => {
  const url = new URL(req.url);
  let token = url.searchParams.get('token') || '';

  if (req.method !== 'POST') {
    const siteUrl = process.env.URL || 'https://alcer-plus.netlify.app';
    return Response.redirect(`${siteUrl}/baja-emails?token=${encodeURIComponent(token)}`, 302);
  }

  try {
    if (!token) {
      const ct = req.headers.get('content-type') || '';
      if (ct.includes('application/json')) {
        const body = await req.json();
        token = body?.token || '';
      }
    }

    if (!token) {
      return new Response(JSON.stringify({ ok: false, motivo: 'token_invalido' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const sb = getServiceSupabase();
    const { data, error } = await sb.rpc('baja_marketing_por_token', { p_token: token });
    if (error) throw error;

    return new Response(JSON.stringify(data || { ok: false }), {
      status: data?.ok ? 200 : 400,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    console.error('baja-marketing error:', err);
    return new Response(JSON.stringify({ ok: false, motivo: 'error_interno' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};
