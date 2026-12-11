import { createClient } from '@supabase/supabase-js';
import {
  calcularEdad,
  construirHtmlPromocional,
  enviarBrevo,
  getServiceSupabase,
  obtenerDestinatariosPaginados,
  procesarLoteCola,
} from './_email-utils.mjs';

function normalizarTxt(t) {
  return (t || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

export default async (req) => {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ ok: false }), { status: 405 });
  }

  const authHeader = req.headers.get('authorization');
  if (!authHeader?.startsWith('Bearer ')) {
    return new Response(JSON.stringify({ ok: false, motivo: 'no_autenticado' }), { status: 401 });
  }

  try {
    const token = authHeader.slice(7);
    const anonSb = createClient(process.env.VITE_SUPABASE_URL, process.env.VITE_SUPABASE_ANON_KEY);
    const { data: userData, error: uErr } = await anonSb.auth.getUser(token);
    if (uErr || !userData?.user) {
      return new Response(JSON.stringify({ ok: false, motivo: 'token_invalido' }), { status: 401 });
    }

    const sb = getServiceSupabase();
    const adminId = userData.user.id;
    const { data: adminPerfil, error: perfErr } = await sb
      .from('perfiles')
      .select('rol, email, nombre')
      .eq('id', adminId)
      .maybeSingle();

    if (perfErr) {
      return new Response(
        JSON.stringify({ ok: false, motivo: 'error_service_role_key', detalle: perfErr.message }),
        { status: 500, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (!adminPerfil) {
      return new Response(
        JSON.stringify({
          ok: false,
          motivo: 'service_role_sin_permisos',
          detalle: 'Revisá que SUPABASE_SERVICE_ROLE_KEY en Netlify sea la Secret/service_role key y no la Publishable key.',
        }),
        { status: 500, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (adminPerfil.rol !== 'admin') {
      return new Response(
        JSON.stringify({
          ok: false,
          motivo: 'acceso_denegado',
          detalle: `Sesión actual tiene rol "${adminPerfil.rol}" (${adminPerfil.email}). Cerrá sesión y volvé a entrar como admin.`,
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const body = await req.json();
    const accion = body.accion || 'preview_destinatarios';
    const localidadFiltro = normalizarTxt(body.localidad || '');
    const generoFiltro = (body.genero || '').trim();
    const siteUrl = process.env.URL || 'https://alcer-plus.netlify.app';

    // Obtener destinatarios paginados (soporta >1000 clientes)
    const prefs = await obtenerDestinatariosPaginados(sb);

    const destinatarios = (prefs || [])
      .map((r) => ({ ...r.perfiles, token_baja: r.token_baja }))
      .filter((c) => {
        if (!c || c.rol !== 'cliente' || !c.perfil_completo || c.estado_cuenta !== 'activa') return false;
        const edad = calcularEdad(c.fecha_nacimiento);
        if (edad === null || edad < 18) return false; // Menores excluidos de marketing
        if (localidadFiltro && c.localidad_normalizada !== localidadFiltro) return false;
        if (generoFiltro && c.genero !== generoFiltro) return false;
        return true;
      });

    if (accion === 'preview_destinatarios') {
      return new Response(JSON.stringify({ ok: true, total: destinatarios.length }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const asunto = (body.asunto || '').trim();
    const cuerpoTexto = (body.cuerpo_texto || '').trim();
    const incluyeBeneficios = Boolean(body.incluye_beneficios);

    if (!asunto || !cuerpoTexto) {
      return new Response(JSON.stringify({ ok: false, motivo: 'faltan_asunto_o_mensaje' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (accion === 'enviar_prueba') {
      const emailPrueba = (body.email_prueba || '').trim();
      if (!emailPrueba || !emailPrueba.includes('@')) {
        return new Response(JSON.stringify({ ok: false, motivo: 'email_prueba_invalido' }), { status: 400 });
      }
      const { data: beneficiosActivos } = incluyeBeneficios
        ? await sb.from('beneficios').select('titulo, descripcion, tipo, puntos_requeridos, porcentaje_descuento, stock').eq('activo', true).order('puntos_requeridos', { ascending: true })
        : { data: [] };

      const { html, text } = construirHtmlPromocional({
        nombreCliente: 'Prueba Admin',
        cuerpoTexto,
        beneficios: beneficiosActivos || [],
        tokenBaja: 'prueba-sin-efecto',
        siteUrl,
      });

      const res = await enviarBrevo({
        toEmail: emailPrueba,
        toName: 'Prueba Alcer+',
        subject: `[PRUEBA] ${asunto}`,
        htmlContent: html,
        textContent: text,
      });

      return new Response(JSON.stringify(res), {
        status: res.ok ? 200 : 502,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (accion === 'encolar_y_enviar') {
      if (destinatarios.length === 0) {
        return new Response(JSON.stringify({ ok: false, motivo: 'sin_destinatarios' }), { status: 400 });
      }

      // Cooldown de 2 minutos entre campañas manuales para evitar doble clic accidental
      const { data: ultima } = await sb
        .from('campanas_email')
        .select('created_at')
        .eq('tipo', 'manual')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (ultima && Date.now() - new Date(ultima.created_at).getTime() < 120000) {
        return new Response(JSON.stringify({ ok: false, motivo: 'esperar_cooldown' }), { status: 429 });
      }

      const { data: cfgActual } = await sb
        .from('configuracion_puntos')
        .select('modo_programa')
        .is('vigente_hasta', null)
        .maybeSingle();

      const incluyeBeneficiosEfectivo =
        cfgActual?.modo_programa === 'pesos_alcer' ? false : incluyeBeneficios;

      const { data: campana, error: cErr } = await sb
        .from('campanas_email')
        .insert({
          tipo: 'manual',
          asunto,
          cuerpo_texto: cuerpoTexto,
          incluye_beneficios: incluyeBeneficiosEfectivo,
          filtros_json: { localidad: localidadFiltro || null, genero: generoFiltro || null },
          destinatarios_total: destinatarios.length,
          estado: 'en_cola',
          creado_por: adminId,
        })
        .select('*')
        .single();

      if (cErr) throw cErr;

      const filasCola = destinatarios.map((d) => ({
        campana_id: campana.id,
        cliente_id: d.id,
        email_destino: d.email,
        nombre_destino: d.nombre,
        token_baja: d.token_baja,
        estado: 'pendiente',
      }));

      // Insertar en lotes de 500 y revertir campaña si falla (sin campañas huérfanas)
      for (let i = 0; i < filasCola.length; i += 500) {
        const { error: envErr } = await sb.from('envios_email').insert(filasCola.slice(i, i + 500));
        if (envErr) {
          await sb.from('campanas_email').delete().eq('id', campana.id);
          throw envErr;
        }
      }

      await sb.from('auditoria').insert({
        actor_id: adminId,
        rol: 'admin',
        accion: 'crear_campana_email',
        entidad: 'campanas_email',
        entidad_id: campana.id,
        despues_json: { asunto, destinatarios_total: destinatarios.length },
        motivo: 'Campaña enviada desde panel admin',
      });

      // Procesar primer lote inmediato (máx 10 atómico con SKIP LOCKED)
      const lote = await procesarLoteCola(sb, 10);

      return new Response(
        JSON.stringify({
          ok: true,
          campana_id: campana.id,
          destinatarios_total: destinatarios.length,
          lote_inicial: lote,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({ ok: false, motivo: 'accion_invalida' }), { status: 400 });
  } catch (err) {
    console.error('admin-campana-email error:', err);
    return new Response(JSON.stringify({ ok: false, motivo: err.message || 'error_interno' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};
