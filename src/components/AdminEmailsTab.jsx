import { useEffect, useState } from 'react';
import { CalendarClock, Mail, RefreshCw, Send, TestTube2 } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { formatFechaHora, LOCALIDADES_ZONA } from '../lib/format';

export default function AdminEmailsTab({ resumenSemanalActivo, onToggleResumen }) {
  const [asunto, setAsunto] = useState('');
  const [cuerpo, setCuerpo] = useState('');
  const [incluyeBeneficios, setIncluyeBeneficios] = useState(true);
  const [localidad, setLocalidad] = useState('');
  const [genero, setGenero] = useState('');
  const [emailPrueba, setEmailPrueba] = useState('');

  const [destinatariosCount, setDestinatariosCount] = useState(null);
  const [campanas, setCampanas] = useState([]);
  const [loading, setLoading] = useState(false);
  const [toggleLoading, setToggleLoading] = useState(false);
  const [msg, setMsg] = useState({ type: '', text: '' });

  useEffect(() => {
    cargarCampanas();
    consultarDestinatarios('', '');
  }, []);

  async function callAdminEmailFn(payload) {
    const { data: { session } } = await supabase.auth.getSession();
    const resp = await fetch('/.netlify/functions/admin-campana-email', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session?.access_token || ''}`,
      },
      body: JSON.stringify(payload),
    });
    return resp.json();
  }

  async function consultarDestinatarios(loc = localidad, gen = genero) {
    try {
      const res = await callAdminEmailFn({
        accion: 'preview_destinatarios',
        localidad: loc,
        genero: gen,
      });
      if (res?.ok) setDestinatariosCount(res.total);
    } catch {
      setDestinatariosCount(null);
    }
  }

  async function cargarCampanas() {
    const { data } = await supabase
      .from('campanas_email')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(15);
    setCampanas(data || []);
  }

  async function handleToggleResumen() {
    setToggleLoading(true);
    setMsg({ type: '', text: '' });
    try {
      const { data, error } = await supabase.rpc('admin_toggle_resumen_semanal', {
        p_activo: !resumenSemanalActivo,
      });
      if (error) throw error;
      if (onToggleResumen) onToggleResumen(Boolean(data?.resumen_semanal_activo));
      setMsg({
        type: 'success',
        text: data?.resumen_semanal_activo
          ? 'Resumen semanal de los lunes (09:00 hs) ACTIVADO.'
          : 'Resumen semanal de los lunes DESACTIVADO.',
      });
    } catch (err) {
      setMsg({ type: 'error', text: err.message || 'No se pudo cambiar el estado.' });
    } finally {
      setToggleLoading(false);
    }
  }

  async function handleEnviarPrueba() {
    setMsg({ type: '', text: '' });
    if (!emailPrueba.trim() || !asunto.trim() || !cuerpo.trim()) {
      setMsg({ type: 'error', text: 'Completá asunto, mensaje y un correo de prueba.' });
      return;
    }
    setLoading(true);
    try {
      const res = await callAdminEmailFn({
        accion: 'enviar_prueba',
        asunto,
        cuerpo_texto: cuerpo,
        incluye_beneficios: incluyeBeneficios,
        email_prueba: emailPrueba.trim(),
      });
      if (!res?.ok) {
        setMsg({ type: 'error', text: res?.detalle || res?.error || res?.motivo || 'No se pudo enviar la prueba.' });
        return;
      }
      setMsg({ type: 'success', text: `Correo de prueba enviado a ${emailPrueba.trim()}.` });
    } catch (err) {
      setMsg({ type: 'error', text: err.message || 'Error al enviar prueba.' });
    } finally {
      setLoading(false);
    }
  }

  async function handleEnviarCampana(e) {
    e.preventDefault();
    setMsg({ type: '', text: '' });
    if (!asunto.trim() || !cuerpo.trim()) {
      setMsg({ type: 'error', text: 'Completá el asunto y el mensaje.' });
      return;
    }
    if (!window.confirm(`¿Confirmás enviar esta campaña a ${destinatariosCount ?? 'los'} clientes suscriptos (+18)?`)) {
      return;
    }
    setLoading(true);
    try {
      const res = await callAdminEmailFn({
        accion: 'encolar_y_enviar',
        asunto,
        cuerpo_texto: cuerpo,
        incluye_beneficios: incluyeBeneficios,
        localidad,
        genero,
      });
      if (!res?.ok) {
        const mapa = {
          sin_destinatarios: 'No hay clientes mayores de 18 suscriptos con esos filtros.',
          esperar_cooldown: 'Esperá 2 minutos antes de lanzar otra campaña manual.',
        };
        setMsg({ type: 'error', text: res?.detalle || mapa[res?.motivo] || res?.motivo || 'No se pudo crear la campaña.' });
        return;
      }
      setMsg({
        type: 'success',
        text: `Campaña encolada para ${res.destinatarios_total} clientes (primer lote enviado: ${res.lote_inicial?.ok ?? 0}). El resto se procesa automáticamente en lotes.`,
      });
      setAsunto('');
      setCuerpo('');
      await cargarCampanas();
    } catch (err) {
      setMsg({ type: 'error', text: err.message || 'Error al enviar campaña.' });
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Bloque resumen semanal automático los lunes */}
      <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h3 style={{ margin: '0 0 4px', color: 'var(--alcer-blue)', display: 'flex', alignItems: 'center', gap: 8 }}>
            <CalendarClock size={20} color="var(--alcer-orange)" /> Resumen semanal automático (Lunes 09:00 hs)
          </h3>
          <small style={{ color: 'var(--text-muted)' }}>
            Envía cada lunes los beneficios activos del catálogo a los clientes mayores de 18 suscriptos.
          </small>
        </div>
        <button
          type="button"
          className={`btn ${resumenSemanalActivo ? 'btn-primary' : 'btn-outline'}`}
          disabled={toggleLoading}
          onClick={handleToggleResumen}
        >
          {resumenSemanalActivo ? 'Activado (clic para pausar)' : 'Desactivado (clic para activar)'}
        </button>
      </div>

      {/* Redactor de campaña manual */}
      <div className="card">
        <h2 style={{ margin: '0 0 12px', color: 'var(--alcer-blue)', display: 'flex', alignItems: 'center', gap: 8 }}>
          <Mail size={22} /> Enviar campaña de novedades
        </h2>

        {msg.text && (
          <div className={`alert ${msg.type === 'success' ? 'alert-success' : 'alert-error'}`}>
            {msg.text}
          </div>
        )}

        <form onSubmit={handleEnviarCampana}>
          <div className="field">
            <label>Asunto del correo</label>
            <input
              type="text"
              placeholder="Ej: ¡Nuevos premios disponibles en Alcer+!"
              value={asunto}
              onChange={(e) => setAsunto(e.target.value)}
              required
            />
          </div>

          <div className="field">
            <label>Mensaje</label>
            <textarea
              rows={5}
              placeholder="Escribí el texto que querés enviar a tus clientes..."
              value={cuerpo}
              onChange={(e) => setCuerpo(e.target.value)}
              style={{
                width: '100%',
                padding: '12px 14px',
                border: '1.5px solid var(--border)',
                borderRadius: 10,
                font: 'inherit',
                resize: 'vertical',
              }}
              required
            />
          </div>

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={incluyeBeneficios}
              onChange={(e) => setIncluyeBeneficios(e.target.checked)}
            />
            <span>
              <strong>Incluir bloque automático con las ofertas y premios activos</strong> (con puntos y condiciones).
            </span>
          </label>

          <div className="form-grid-2" style={{ marginTop: 12 }}>
            <div className="field">
              <label>Filtrar por localidad (opcional)</label>
              <input
                type="text"
                list="email-localidades"
                placeholder="Todas las localidades"
                value={localidad}
                onChange={(e) => {
                  setLocalidad(e.target.value);
                  consultarDestinatarios(e.target.value, genero);
                }}
              />
              <datalist id="email-localidades">
                {LOCALIDADES_ZONA.map((l) => (
                  <option key={l} value={l} />
                ))}
              </datalist>
            </div>

            <div className="field">
              <label>Filtrar por género (opcional)</label>
              <select
                value={genero}
                onChange={(e) => {
                  setGenero(e.target.value);
                  consultarDestinatarios(localidad, e.target.value);
                }}
              >
                <option value="">Todos</option>
                <option value="femenino">Femenino</option>
                <option value="masculino">Masculino</option>
                <option value="no_binario">No binario</option>
                <option value="otro">Otro</option>
              </select>
            </div>
          </div>

          <div className="alert alert-warn">
            Destinatarios alcanzados (suscriptos mayores de 18):{' '}
            <strong>{destinatariosCount != null ? destinatariosCount : 'calculando...'}</strong>
          </div>

          {/* Envío de prueba */}
          <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
            <input
              type="email"
              placeholder="Tu email para enviar una prueba antes..."
              value={emailPrueba}
              onChange={(e) => setEmailPrueba(e.target.value)}
              style={{ flex: 1, minWidth: 220, padding: '10px 12px', border: '1.5px solid var(--border)', borderRadius: 10 }}
            />
            <button type="button" className="btn btn-outline" disabled={loading} onClick={handleEnviarPrueba}>
              <TestTube2 size={16} /> Enviar prueba
            </button>
          </div>

          <button type="submit" className="btn btn-primary btn-lg" disabled={loading || destinatariosCount === 0}>
            <Send size={18} />
            {loading ? 'Procesando...' : `Enviar campaña (${destinatariosCount ?? 0} clientes)`}
          </button>
        </form>
      </div>

      {/* Historial de campañas */}
      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <h3 style={{ margin: 0, color: 'var(--alcer-blue)' }}>Historial de campañas</h3>
          <button type="button" className="btn btn-outline" onClick={cargarCampanas}>
            <RefreshCw size={15} />
          </button>
        </div>
        {campanas.length === 0 ? (
          <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: '0.9rem' }}>Todavía no se envió ninguna campaña.</p>
        ) : (
          campanas.map((c) => (
            <div key={c.id} className="mov-item">
              <div>
                <div style={{ fontWeight: 700 }}>
                  {c.tipo === 'resumen_lunes' ? '📅 ' : '✉️ '}
                  {c.asunto}
                </div>
                <small style={{ color: 'var(--text-muted)' }}>
                  {formatFechaHora(c.created_at)} · Enviados: <strong>{c.enviados_ok}/{c.destinatarios_total}</strong>
                  {c.enviados_error > 0 ? ` · Errores: ${c.enviados_error}` : ''}
                </small>
              </div>
              <span className="topbar-badge" style={{ background: c.estado === 'completada' ? 'var(--success)' : 'var(--alcer-blue)' }}>
                {c.estado}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
