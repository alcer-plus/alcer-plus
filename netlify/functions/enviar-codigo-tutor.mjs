import crypto from 'node:crypto';

function sha256(str) {
  return crypto.createHash('sha256').update(str).digest('hex');
}

export default async (req) => {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ ok: false, motivo: 'method_not_allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const authHeader = req.headers.get('authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return new Response(JSON.stringify({ ok: false, motivo: 'no_autenticado' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const supabaseUrl = process.env.VITE_SUPABASE_URL;
  const supabaseAnonKey = process.env.VITE_SUPABASE_ANON_KEY;
  const brevoApiKey = process.env.BREVO_API_KEY;
  const senderEmail = process.env.BREVO_SENDER_EMAIL || 'no-reply@alcer.com.ar';
  const senderName = process.env.BREVO_SENDER_NAME || 'Supermercado Alcer (Alcer+)';
  const siteUrl = process.env.URL || 'https://alcer-plus.netlify.app';

  try {
    const body = await req.json();
    const tutorEmail = (body.tutor_email || '').trim().toLowerCase();
    const tutorTelefono = (body.tutor_telefono || '').trim();
    const nombreMenor = (body.nombre_menor || 'un menor a tu cargo').trim();

    if (!tutorEmail || !tutorEmail.includes('@')) {
      return new Response(JSON.stringify({ ok: false, motivo: 'email_tutor_invalido' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Generar código seguro de 6 dígitos y token de enlace de 1 clic
    const codigo = String(crypto.randomInt(100000, 1000000));
    const tokenEnlace = crypto.randomBytes(24).toString('hex');

    // Registrar en Supabase usando el JWT del cliente (RLS + rate limit en Postgres)
    const rpcResp = await fetch(`${supabaseUrl}/rest/v1/rpc/cliente_solicitar_codigo_tutor`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: supabaseAnonKey,
        Authorization: authHeader,
      },
      body: JSON.stringify({
        p_tutor_email: tutorEmail,
        p_tutor_telefono: tutorTelefono || null,
        p_codigo_hash: sha256(codigo),
        p_token_enlace_hash: sha256(tokenEnlace),
        p_version_texto: '1.0',
      }),
    });

    const rpcData = await rpcResp.json();
    if (!rpcResp.ok || !rpcData?.ok) {
      return new Response(
        JSON.stringify({ ok: false, motivo: rpcData?.motivo || rpcData?.message || 'error_rpc' }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (rpcData.ya_aprobada) {
      return new Response(JSON.stringify({ ok: true, ya_aprobada: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (!brevoApiKey) {
      return new Response(
        JSON.stringify({
          ok: true,
          email_enviado: false,
          motivo: 'brevo_no_configurado',
          plazo_limite_en: rpcData.plazo_limite_en,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const linkAprobacion = `${siteUrl}/autorizar-tutor?token=${encodeURIComponent(tokenEnlace)}`;

    const html = `
      <div style="font-family:Arial,sans-serif;max-width:540px;margin:0 auto;color:#111827;line-height:1.5;">
        <div style="background:#003893;color:#fff;padding:18px 20px;border-radius:12px 12px 0 0;">
          <h2 style="margin:0;">Supermercado Alcer · Programa Alcer+</h2>
        </div>
        <div style="border:1px solid #E2E8F0;border-top:none;padding:22px 20px;border-radius:0 0 12px 12px;">
          <p>Hola,</p>
          <p><strong>${nombreMenor}</strong> se registró en el programa de fidelización <strong>Alcer+</strong> de Supermercado Alcer (Av. Garré 626, Carlos Tejedor) e indicó tu correo como adulto responsable.</p>
          <p>Al confirmar, declarás autorizar su participación en el programa de puntos y el tratamiento de sus datos básicos (nombre, fecha de nacimiento, localidad e historial de compras). Las promociones restringidas a mayores de 18 años permanecen bloqueadas.</p>
          <div style="background:#F5F7FA;border:2px dashed #003893;border-radius:10px;padding:16px;text-align:center;margin:18px 0;">
            <div style="font-size:13px;color:#5B6472;margin-bottom:6px;">Código de autorización (6 dígitos)</div>
            <div style="font-size:32px;font-weight:900;letter-spacing:6px;color:#003893;">${codigo}</div>
          </div>
          <p style="text-align:center;margin:20px 0;">
            <a href="${linkAprobacion}" style="display:inline-block;background:#F96302;color:#fff;text-decoration:none;font-weight:bold;padding:14px 24px;border-radius:10px;">
              Autorizar en 1 clic
            </a>
          </p>
          <p style="font-size:12px;color:#5B6472;">
            Podés aprobar tocando el botón o pasándole el código de 6 dígitos al menor para que lo ingrese en la app. Si no reconocés esta solicitud, simplemente ignorá este correo.
          </p>
        </div>
      </div>
    `;

    const brevoResp = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-key': brevoApiKey,
      },
      body: JSON.stringify({
        sender: { name: senderName, email: senderEmail },
        to: [{ email: tutorEmail }],
        subject: `Autorización Alcer+ para ${nombreMenor}`,
        htmlContent: html,
      }),
    });

    if (!brevoResp.ok) {
      const errText = await brevoResp.text();
      console.error('Brevo error:', errText);
      return new Response(
        JSON.stringify({ ok: false, motivo: 'error_envio_email' }),
        { status: 502, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response(
      JSON.stringify({ ok: true, email_enviado: true, plazo_limite_en: rpcData.plazo_limite_en }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    console.error('enviar-codigo-tutor error:', err);
    return new Response(JSON.stringify({ ok: false, motivo: 'error_interno' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};
