import { useEffect, useState } from 'react';
import { Gift, LogOut, Mail, Save, Settings, Users } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { formatPesosDesdeCentavos, formatPuntos } from '../lib/format';
import OperadorLogin from '../components/OperadorLogin';
import AdminClientesTab from '../components/AdminClientesTab';
import AdminBeneficiosTab from '../components/AdminBeneficiosTab';
import AdminEmailsTab from '../components/AdminEmailsTab';

export default function AdminApp() {
  const [perfil, setPerfil] = useState(null);
  const [checking, setChecking] = useState(true);
  const [tab, setTab] = useState('clientes');

  const [config, setConfig] = useState(null);
  const [form, setForm] = useState({
    pesos_base: '1000',
    puntos_por_base: '100',
    regla_redondeo: 'abajo',
    puntos_bienvenida: '0',
    minimo_puntos_canje: '1000',
    dias_vencimiento: '365',
    vigencia_qr_minutos: '5',
    vigencia_reserva_canje_minutos: '20',
    tope_monto_qr_pesos: '500000',
    permitir_menores_13_17: false,
    motivo: '',
  });
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState({ type: '', text: '' });

  useEffect(() => {
    checkSession();
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!session) setPerfil(null);
    });
    return () => listener.subscription.unsubscribe();
  }, []);

  async function checkSession() {
    setChecking(true);
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.user) {
      const { data } = await supabase
        .from('perfiles')
        .select('id, rol, nombre, email')
        .eq('id', session.user.id)
        .single();
      if (data?.rol === 'admin') {
        setPerfil(data);
        await cargarConfig();
      }
    }
    setChecking(false);
  }

  async function cargarConfig() {
    const { data, error } = await supabase
      .from('configuracion_puntos')
      .select('*')
      .is('vigente_hasta', null)
      .single();

    if (!error && data) {
      setConfig(data);
      setForm({
        pesos_base: String(Math.round(Number(data.pesos_base_centavos) / 100)),
        puntos_por_base: String(data.puntos_por_base),
        regla_redondeo: data.regla_redondeo,
        puntos_bienvenida: String(data.puntos_bienvenida),
        minimo_puntos_canje: String(data.minimo_puntos_canje),
        dias_vencimiento: data.dias_vencimiento ? String(data.dias_vencimiento) : '',
        vigencia_qr_minutos: String(data.vigencia_qr_minutos),
        vigencia_reserva_canje_minutos: String(data.vigencia_reserva_canje_minutos),
        tope_monto_qr_pesos: String(Math.round(Number(data.tope_monto_qr_centavos) / 100)),
        permitir_menores_13_17: Boolean(data.permitir_menores_13_17),
        motivo: '',
      });
    }
  }

  async function handleGuardarConfig(e) {
    e.preventDefault();
    setMsg({ type: '', text: '' });
    setSaving(true);

    try {
      const pesosBaseCentavos = Math.round(Number(form.pesos_base) * 100);
      const topeCentavos = Math.round(Number(form.tope_monto_qr_pesos) * 100);
      const diasVenc = form.dias_vencimiento.trim() === '' ? null : parseInt(form.dias_vencimiento, 10);

      const { data, error } = await supabase.rpc('admin_actualizar_configuracion', {
        p_pesos_base_centavos: pesosBaseCentavos,
        p_puntos_por_base: parseInt(form.puntos_por_base, 10),
        p_regla_redondeo: form.regla_redondeo,
        p_puntos_bienvenida: parseInt(form.puntos_bienvenida || '0', 10),
        p_minimo_puntos_canje: parseInt(form.minimo_puntos_canje || '0', 10),
        p_dias_vencimiento: diasVenc,
        p_vigencia_qr_minutos: parseInt(form.vigencia_qr_minutos, 10),
        p_vigencia_reserva_canje_minutos: parseInt(form.vigencia_reserva_canje_minutos, 10),
        p_tope_monto_qr_centavos: topeCentavos,
        p_permitir_menores_13_17: form.permitir_menores_13_17,
        p_motivo: form.motivo || 'Actualización desde panel admin',
      });

      if (error) throw error;
      await cargarConfig();
      setMsg({
        type: 'success',
        text: `Configuración guardada correctamente (versión v${data.version}).`,
      });
    } catch (err) {
      setMsg({ type: 'error', text: err.message || 'No se pudo guardar la configuración.' });
    } finally {
      setSaving(false);
    }
  }

  async function handleLogout() {
    await supabase.auth.signOut();
    setPerfil(null);
  }

  if (checking) {
    return <div className="spinner" />;
  }

  if (!perfil) {
    return (
      <OperadorLogin
        titulo="Panel Administrador"
        subtitulo="Supermercado Alcer · Fidelización Alcer+"
        placeholderUsuario="admin"
        rolEsperado="admin"
        onSuccess={async (p) => {
          setPerfil(p);
          await cargarConfig();
        }}
      />
    );
  }

  const ejemploPuntos = (() => {
    const base = Number(form.pesos_base) || 0;
    const pts = Number(form.puntos_por_base) || 0;
    if (base <= 0 || pts <= 0) return 0;
    const exacto = (15000 * pts) / base;
    if (form.regla_redondeo === 'arriba') return Math.ceil(exacto);
    if (form.regla_redondeo === 'cercano') return Math.round(exacto);
    return Math.floor(exacto);
  })();

  return (
    <div>
      <header className="topbar">
        <div className="topbar-brand">
          <img src="/alcer-logo.jpg" alt="Alcer" className="brand-logo-sm" />
          <span>Alcer+</span>
          <span className="topbar-badge">Admin</span>
        </div>
        <button className="icon-btn" onClick={handleLogout} title="Cerrar sesión">
          <LogOut size={18} />
        </button>
      </header>

      <main className="container">
        <div className="tabs">
          <button className={`tab-btn ${tab === 'clientes' ? 'active' : ''}`} onClick={() => setTab('clientes')}>
            <Users size={18} /> Clientes
          </button>
          <button className={`tab-btn ${tab === 'beneficios' ? 'active' : ''}`} onClick={() => setTab('beneficios')}>
            <Gift size={18} /> Ofertas y Catálogo
          </button>
          <button className={`tab-btn ${tab === 'emails' ? 'active' : ''}`} onClick={() => setTab('emails')}>
            <Mail size={18} /> Emails
          </button>
          <button className={`tab-btn ${tab === 'config' ? 'active' : ''}`} onClick={() => setTab('config')}>
            <Settings size={18} /> Puntos
          </button>
        </div>

        {tab === 'config' && (
          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <div>
                <h2 style={{ margin: 0, color: 'var(--alcer-blue)' }}>Configuración de Puntos</h2>
                <small style={{ color: 'var(--text-muted)' }}>
                  Versión vigente: <strong>v{config?.version ?? '—'}</strong> · Cada cambio crea una nueva versión auditada.
                </small>
              </div>
            </div>

            {msg.text && (
              <div className={`alert ${msg.type === 'success' ? 'alert-success' : 'alert-error'}`}>
                {msg.text}
              </div>
            )}

            <div className="alert alert-warn" style={{ marginBottom: 18 }}>
              Vista previa: una compra de <strong>$ 15.000</strong> sumaría{' '}
              <strong>{formatPuntos(ejemploPuntos)} pts</strong>.
            </div>

            <form onSubmit={handleGuardarConfig}>
              <div className="form-grid-2">
                <div className="field">
                  <label>Cada cuántos pesos ($)</label>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={form.pesos_base}
                    onChange={(e) => setForm({ ...form, pesos_base: e.target.value })}
                    required
                  />
                  <small>Ej: 1000 equivale a $1.000 de compra</small>
                </div>

                <div className="field">
                  <label>Equivalen a cuántos puntos</label>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={form.puntos_por_base}
                    onChange={(e) => setForm({ ...form, puntos_por_base: e.target.value })}
                    required
                  />
                  <small>Ej: 100 puntos por cada base</small>
                </div>

                <div className="field">
                  <label>Regla de redondeo</label>
                  <select
                    value={form.regla_redondeo}
                    onChange={(e) => setForm({ ...form, regla_redondeo: e.target.value })}
                  >
                    <option value="abajo">Hacia abajo (estándar)</option>
                    <option value="cercano">Al entero más cercano</option>
                    <option value="arriba">Hacia arriba</option>
                  </select>
                </div>

                <div className="field">
                  <label>Puntos de bienvenida (primer registro)</label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={form.puntos_bienvenida}
                    onChange={(e) => setForm({ ...form, puntos_bienvenida: e.target.value })}
                    required
                  />
                  <small>Poné 0 para desactivar</small>
                </div>

                <div className="field">
                  <label>Mínimo de puntos para canjear</label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={form.minimo_puntos_canje}
                    onChange={(e) => setForm({ ...form, minimo_puntos_canje: e.target.value })}
                    required
                  />
                </div>

                <div className="field">
                  <label>Vencimiento de puntos (días)</label>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    placeholder="Sin vencimiento"
                    value={form.dias_vencimiento}
                    onChange={(e) => setForm({ ...form, dias_vencimiento: e.target.value })}
                  />
                  <small>Dejalo vacío si los puntos no vencen</small>
                </div>

                <div className="field">
                  <label>Vigencia del QR de caja (minutos)</label>
                  <input
                    type="number"
                    min="1"
                    max="60"
                    value={form.vigencia_qr_minutos}
                    onChange={(e) => setForm({ ...form, vigencia_qr_minutos: e.target.value })}
                    required
                  />
                </div>

                <div className="field">
                  <label>Tope máximo de importe por QR ($)</label>
                  <input
                    type="number"
                    min="100"
                    step="1"
                    value={form.tope_monto_qr_pesos}
                    onChange={(e) => setForm({ ...form, tope_monto_qr_pesos: e.target.value })}
                    required
                  />
                  <small>Control antifraude para caja ({formatPesosDesdeCentavos((Number(form.tope_monto_qr_pesos) || 0) * 100)})</small>
                </div>
              </div>

              <label className="checkbox-row" style={{ marginTop: 8 }}>
                <input
                  type="checkbox"
                  checked={form.permitir_menores_13_17}
                  onChange={(e) => setForm({ ...form, permitir_menores_13_17: e.target.checked })}
                />
                <span>
                  <strong>Permitir registro de menores de 13 a 17 años</strong> (con validación de tutor).
                  Si está desactivado, solo pueden registrarse mayores de 18 años.
                </span>
              </label>

              <div className="field" style={{ marginTop: 12 }}>
                <label>Motivo del cambio (auditoría)</label>
                <input
                  type="text"
                  placeholder="Ej: Ajuste de equivalencia mensual"
                  value={form.motivo}
                  onChange={(e) => setForm({ ...form, motivo: e.target.value })}
                />
              </div>

              <button type="submit" className="btn btn-primary btn-lg" disabled={saving}>
                <Save size={18} />
                {saving ? 'Guardando...' : 'Guardar nueva versión'}
              </button>
            </form>
          </div>
        )}

        {tab === 'beneficios' && <AdminBeneficiosTab />}

        {tab === 'emails' && (
          <AdminEmailsTab
            resumenSemanalActivo={Boolean(config?.resumen_semanal_activo)}
            onToggleResumen={(nuevoValor) => setConfig((prev) => (prev ? { ...prev, resumen_semanal_activo: nuevoValor } : prev))}
          />
        )}

        {tab === 'clientes' && <AdminClientesTab />}
      </main>
    </div>
  );
}
