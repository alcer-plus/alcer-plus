import { useEffect, useState } from 'react';
import { AlertTriangle, Coins, Gift, LogOut, Mail, Save, Settings, Users, Wallet, X } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { calcularPesosAlcerPreview, formatPesosDesdeCentavos, formatPuntos, formatUnidad } from '../lib/format';
import OperadorLogin from '../components/OperadorLogin';
import AdminClientesTab from '../components/AdminClientesTab';
import AdminBeneficiosTab from '../components/AdminBeneficiosTab';
import AdminEmailsTab from '../components/AdminEmailsTab';

export default function AdminApp() {
  const [perfil, setPerfil] = useState(null);
  const [checking, setChecking] = useState(true);
  const [tab, setTab] = useState('clientes');
  const [configSubtab, setConfigSubtab] = useState('puntos');

  const [config, setConfig] = useState(null);
  const [formPuntos, setFormPuntos] = useState({
    pesos_base: '1000',
    puntos_por_base: '100',
    regla_redondeo: 'abajo',
    puntos_bienvenida: '0',
    minimo_puntos_canje: '1000',
    dias_vencimiento: '365',
    vigencia_qr_minutos: '5',
    vigencia_reserva_canje_minutos: '20',
    tope_monto_qr_pesos: '500000',
    motivo: '',
  });
  const [formPesos, setFormPesos] = useState({
    porcentaje_pesos_alcer: '2',
    redondeo_pesos_alcer: 'abajo',
    pesos_alcer_bienvenida: '0',
    minimo_pesos_alcer_canje: '100',
    vencimiento_pesos_alcer_dias: '90',
    tope_diario_pesos_alcer: '',
    vigencia_qr_minutos: '5',
    vigencia_reserva_canje_minutos: '20',
    tope_monto_qr_pesos: '500000',
    motivo: '',
  });
  const [permitirMenores, setPermitirMenores] = useState(false);

  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState({ type: '', text: '' });

  // Modal de cambio de modo con vista previa y conciliación
  const [cambioModal, setCambioModal] = useState(null); // { preview, cancelarEmails, motivo, loading, error }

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
      const topePesosStr = String(Math.round(Number(data.tope_monto_qr_centavos) / 100));
      setPermitirMenores(Boolean(data.permitir_menores_13_17));
      setFormPuntos({
        pesos_base: String(Math.round(Number(data.pesos_base_centavos) / 100)),
        puntos_por_base: String(data.puntos_por_base),
        regla_redondeo: data.regla_redondeo,
        puntos_bienvenida: String(data.puntos_bienvenida),
        minimo_puntos_canje: String(data.minimo_puntos_canje),
        dias_vencimiento: data.dias_vencimiento != null ? String(data.dias_vencimiento) : '',
        vigencia_qr_minutos: String(data.vigencia_qr_minutos),
        vigencia_reserva_canje_minutos: String(data.vigencia_reserva_canje_minutos),
        tope_monto_qr_pesos: topePesosStr,
        motivo: '',
      });
      setFormPesos({
        porcentaje_pesos_alcer: String(Number(data.porcentaje_pesos_alcer ?? 2)),
        redondeo_pesos_alcer: data.redondeo_pesos_alcer || 'abajo',
        pesos_alcer_bienvenida: String(data.pesos_alcer_bienvenida ?? 0),
        minimo_pesos_alcer_canje: String(data.minimo_pesos_alcer_canje ?? 100),
        vencimiento_pesos_alcer_dias:
          data.vencimiento_pesos_alcer_dias != null ? String(data.vencimiento_pesos_alcer_dias) : '',
        tope_diario_pesos_alcer:
          data.tope_diario_pesos_alcer != null ? String(data.tope_diario_pesos_alcer) : '',
        vigencia_qr_minutos: String(data.vigencia_qr_minutos),
        vigencia_reserva_canje_minutos: String(data.vigencia_reserva_canje_minutos),
        tope_monto_qr_pesos: topePesosStr,
        motivo: '',
      });
    }
  }

  async function handleGuardarPuntos(e) {
    e.preventDefault();
    setMsg({ type: '', text: '' });
    setSaving(true);
    try {
      const pesosBaseCentavos = Math.round(Number(formPuntos.pesos_base) * 100);
      const topeCentavos = Math.round(Number(formPuntos.tope_monto_qr_pesos) * 100);
      const diasVenc = formPuntos.dias_vencimiento.trim() === '' ? null : parseInt(formPuntos.dias_vencimiento, 10);

      const { data, error } = await supabase.rpc('admin_guardar_config_puntos', {
        p_version_esperada: config?.version ?? null,
        p_pesos_base_centavos: pesosBaseCentavos,
        p_puntos_por_base: parseInt(formPuntos.puntos_por_base, 10),
        p_regla_redondeo: formPuntos.regla_redondeo,
        p_puntos_bienvenida: parseInt(formPuntos.puntos_bienvenida || '0', 10),
        p_minimo_puntos_canje: parseInt(formPuntos.minimo_puntos_canje || '0', 10),
        p_dias_vencimiento: diasVenc,
        p_vigencia_qr_minutos: parseInt(formPuntos.vigencia_qr_minutos, 10),
        p_vigencia_reserva_canje_minutos: parseInt(formPuntos.vigencia_reserva_canje_minutos, 10),
        p_tope_monto_qr_centavos: topeCentavos,
        p_permitir_menores_13_17: permitirMenores,
        p_motivo: formPuntos.motivo || 'Actualización configuración de puntos',
      });

      if (error) throw error;
      if (!data?.ok) {
        if (data?.motivo === 'version_desactualizada') {
          await cargarConfig();
          setMsg({ type: 'error', text: 'La configuración cambió recién. Se recargó la última versión; volvé a guardar.' });
          return;
        }
        throw new Error(data?.motivo || 'No se pudo guardar.');
      }

      await cargarConfig();
      setMsg({ type: 'success', text: `Configuración de Puntos guardada (versión v${data.version}).` });
    } catch (err) {
      setMsg({ type: 'error', text: err.message || 'No se pudo guardar la configuración.' });
    } finally {
      setSaving(false);
    }
  }

  async function handleGuardarPesos(e) {
    e.preventDefault();
    setMsg({ type: '', text: '' });
    setSaving(true);
    try {
      const topeCentavos = Math.round(Number(formPesos.tope_monto_qr_pesos) * 100);
      const vencDias =
        formPesos.vencimiento_pesos_alcer_dias.trim() === ''
          ? null
          : parseInt(formPesos.vencimiento_pesos_alcer_dias, 10);
      const topeDiario =
        formPesos.tope_diario_pesos_alcer.trim() === ''
          ? null
          : parseInt(formPesos.tope_diario_pesos_alcer, 10);

      const { data, error } = await supabase.rpc('admin_guardar_config_pesos_alcer', {
        p_version_esperada: config?.version ?? null,
        p_porcentaje_pesos_alcer: Number(formPesos.porcentaje_pesos_alcer),
        p_redondeo_pesos_alcer: formPesos.redondeo_pesos_alcer,
        p_pesos_alcer_bienvenida: parseInt(formPesos.pesos_alcer_bienvenida || '0', 10),
        p_minimo_pesos_alcer_canje: parseInt(formPesos.minimo_pesos_alcer_canje || '0', 10),
        p_vencimiento_pesos_alcer_dias: vencDias,
        p_tope_diario_pesos_alcer: topeDiario,
        p_vigencia_qr_minutos: parseInt(formPesos.vigencia_qr_minutos, 10),
        p_vigencia_reserva_canje_minutos: parseInt(formPesos.vigencia_reserva_canje_minutos, 10),
        p_tope_monto_qr_centavos: topeCentavos,
        p_permitir_menores_13_17: permitirMenores,
        p_motivo: formPesos.motivo || 'Actualización configuración de Pesos Alcer',
      });

      if (error) throw error;
      if (!data?.ok) {
        if (data?.motivo === 'version_desactualizada') {
          await cargarConfig();
          setMsg({ type: 'error', text: 'La configuración cambió recién. Se recargó la última versión; volvé a guardar.' });
          return;
        }
        throw new Error(data?.motivo || 'No se pudo guardar.');
      }

      await cargarConfig();
      setMsg({ type: 'success', text: `Configuración de Pesos Alcer guardada (versión v${data.version}).` });
    } catch (err) {
      setMsg({ type: 'error', text: err.message || 'No se pudo guardar la configuración.' });
    } finally {
      setSaving(false);
    }
  }

  async function abrirCambioModo(nuevoModo) {
    if (!config || config.modo_programa === nuevoModo) return;
    setMsg({ type: '', text: '' });
    try {
      const { data, error } = await supabase.rpc('admin_previsualizar_cambio_modo', {
        p_nuevo_modo: nuevoModo,
      });
      if (error) throw error;
      setCambioModal({
        preview: data,
        cancelarEmails: false,
        motivo: '',
        loading: false,
        error: '',
      });
    } catch (err) {
      setMsg({ type: 'error', text: err.message || 'No se pudo previsualizar el cambio de modo.' });
    }
  }

  async function confirmarCambioModo() {
    if (!cambioModal?.preview) return;
    setCambioModal((prev) => ({ ...prev, loading: true, error: '' }));
    try {
      const { preview, cancelarEmails, motivo } = cambioModal;
      const { data, error } = await supabase.rpc('admin_cambiar_modo_programa', {
        p_nuevo_modo: preview.modo_destino,
        p_version_esperada: preview.version_actual,
        p_cancelar_emails_pendientes: cancelarEmails,
        p_motivo: motivo || `Cambio de modo a ${preview.modo_destino}`,
      });
      if (error) throw error;
      if (!data?.ok) {
        const mapa = {
          version_desactualizada: 'La configuración cambió mientras revisabas la vista previa. Cerrá y volvé a intentarlo.',
          canjes_pendientes_en_curso: `Hay ${data?.cantidad} canje(s) reservado(s) en caja. Esperá a que se confirmen o cancelen antes de cambiar de modo.`,
          emails_enviando_en_curso: `Hay ${data?.cantidad} email(s) enviándose en este segundo. Esperá unos segundos y volvé a intentar.`,
          emails_pendientes_en_cola: `Hay ${data?.cantidad} email(s) pendientes en cola. Tildá la opción para cancelarlos antes de cambiar.`,
        };
        setCambioModal((prev) => ({
          ...prev,
          loading: false,
          error: mapa[data?.motivo] || data?.motivo || 'No se pudo cambiar de modo.',
        }));
        return;
      }

      setCambioModal(null);
      await cargarConfig();
      setConfigSubtab(data.modo_programa === 'pesos_alcer' ? 'pesos' : 'puntos');
      setMsg({
        type: 'success',
        text: `Modo cambiado a ${data.modo_programa === 'pesos_alcer' ? 'Pesos Alcer ($ Alcer)' : 'Sistema de Puntos'} (v${data.version}). Clientes convertidos: ${data.clientes_convertidos}.`,
      });
    } catch (err) {
      setCambioModal((prev) => ({ ...prev, loading: false, error: err.message || 'Error al cambiar de modo.' }));
    }
  }

  async function handleLogout() {
    await supabase.auth.signOut();
    setPerfil(null);
  }

  if (checking) return <div className="spinner" />;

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

  const modoActual = config?.modo_programa || 'puntos';

  const ejemploPuntos = (() => {
    const base = Number(formPuntos.pesos_base) || 0;
    const pts = Number(formPuntos.puntos_por_base) || 0;
    if (base <= 0 || pts <= 0) return 0;
    const exacto = (15000 * pts) / base;
    if (formPuntos.regla_redondeo === 'arriba') return Math.ceil(exacto);
    if (formPuntos.regla_redondeo === 'cercano') return Math.round(exacto);
    return Math.floor(exacto);
  })();

  const ejemploPesos = calcularPesosAlcerPreview(
    15000,
    formPesos.porcentaje_pesos_alcer,
    formPesos.redondeo_pesos_alcer
  );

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
            <Settings size={18} /> Configuración
          </button>
        </div>

        {tab === 'config' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* Selector de modo activo + configuración compartida */}
            <div className="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
                <div>
                  <h2 style={{ margin: 0, color: 'var(--alcer-blue)' }}>Modalidad del programa</h2>
                  <small style={{ color: 'var(--text-muted)' }}>
                    Versión vigente: <strong>v{config?.version ?? '—'}</strong> · Elegí si el supermercado opera con Puntos o con Pesos Alcer ($ Alcer).
                  </small>
                </div>
                <span className="topbar-badge" style={{ fontSize: '0.8rem', padding: '5px 12px' }}>
                  Activo: {modoActual === 'pesos_alcer' ? 'Pesos Alcer ($)' : 'Sistema de Puntos'}
                </span>
              </div>

              {msg.text && (
                <div className={`alert ${msg.type === 'success' ? 'alert-success' : 'alert-error'}`}>
                  {msg.text}
                </div>
              )}

              <div className="form-grid-2" style={{ marginBottom: 14 }}>
                <button
                  type="button"
                  onClick={() => abrirCambioModo('puntos')}
                  style={{
                    textAlign: 'left',
                    padding: 14,
                    borderRadius: 12,
                    border: modoActual === 'puntos' ? '2px solid var(--alcer-blue)' : '1.5px solid var(--border)',
                    background: modoActual === 'puntos' ? '#eef2ff' : '#fff',
                  }}
                >
                  <div style={{ fontWeight: 800, color: 'var(--alcer-blue)', display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Coins size={18} /> Sistema de Puntos {modoActual === 'puntos' && '· ACTIVO'}
                  </div>
                  <small style={{ color: 'var(--text-muted)' }}>
                    Acumulación por equivalencia en puntos y canje por catálogo de descuentos y premios físicos.
                  </small>
                </button>

                <button
                  type="button"
                  onClick={() => abrirCambioModo('pesos_alcer')}
                  style={{
                    textAlign: 'left',
                    padding: 14,
                    borderRadius: 12,
                    border: modoActual === 'pesos_alcer' ? '2px solid var(--alcer-orange)' : '1.5px solid var(--border)',
                    background: modoActual === 'pesos_alcer' ? '#fff7ed' : '#fff',
                  }}
                >
                  <div style={{ fontWeight: 800, color: 'var(--alcer-orange)', display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Wallet size={18} /> Pesos Alcer ($ Alcer) {modoActual === 'pesos_alcer' && '· ACTIVO'}
                  </div>
                  <small style={{ color: 'var(--text-muted)' }}>
                    Reintegro de un % del gasto en $ Alcer utilizable como descuento directo en caja (oculta el catálogo de premios).
                  </small>
                </button>
              </div>

              <label className="checkbox-row" style={{ marginBottom: 0 }}>
                <input
                  type="checkbox"
                  checked={permitirMenores}
                  onChange={(e) => setPermitirMenores(e.target.checked)}
                />
                <span>
                  <strong>Permitir registro de menores de 13 a 17 años (aplica a ambos modos)</strong> con validación de adulto responsable.
                  *(Guardá en cualquiera de las dos subpestañas para aplicar el cambio).*
                </span>
              </label>
            </div>

            {/* Subpestañas de configuración */}
            <div className="tabs" style={{ marginBottom: 0 }}>
              <button
                type="button"
                className={`tab-btn ${configSubtab === 'puntos' ? 'active' : ''}`}
                onClick={() => setConfigSubtab('puntos')}
              >
                <Coins size={16} /> Configuración Puntos
              </button>
              <button
                type="button"
                className={`tab-btn ${configSubtab === 'pesos' ? 'active' : ''}`}
                onClick={() => setConfigSubtab('pesos')}
              >
                <Wallet size={16} /> Pesos Alcer ($ Alcer)
              </button>
            </div>

            {configSubtab === 'puntos' && (
              <div className="card">
                <h3 style={{ margin: '0 0 12px', color: 'var(--alcer-blue)' }}>Parámetros del Sistema de Puntos</h3>
                <div className="alert alert-warn" style={{ marginBottom: 16 }}>
                  Vista previa: una compra de <strong>$ 15.000</strong> sumaría{' '}
                  <strong>{formatPuntos(ejemploPuntos)} pts</strong>.
                </div>

                <form onSubmit={handleGuardarPuntos}>
                  <div className="form-grid-2">
                    <div className="field">
                      <label>Cada cuántos pesos ($)</label>
                      <input
                        type="number"
                        min="1"
                        step="1"
                        value={formPuntos.pesos_base}
                        onChange={(e) => setFormPuntos({ ...formPuntos, pesos_base: e.target.value })}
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
                        value={formPuntos.puntos_por_base}
                        onChange={(e) => setFormPuntos({ ...formPuntos, puntos_por_base: e.target.value })}
                        required
                      />
                      <small>Ej: 100 puntos por cada base</small>
                    </div>

                    <div className="field">
                      <label>Regla de redondeo</label>
                      <select
                        value={formPuntos.regla_redondeo}
                        onChange={(e) => setFormPuntos({ ...formPuntos, regla_redondeo: e.target.value })}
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
                        value={formPuntos.puntos_bienvenida}
                        onChange={(e) => setFormPuntos({ ...formPuntos, puntos_bienvenida: e.target.value })}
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
                        value={formPuntos.minimo_puntos_canje}
                        onChange={(e) => setFormPuntos({ ...formPuntos, minimo_puntos_canje: e.target.value })}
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
                        value={formPuntos.dias_vencimiento}
                        onChange={(e) => setFormPuntos({ ...formPuntos, dias_vencimiento: e.target.value })}
                      />
                      <small>Dejalo vacío si los puntos no vencen</small>
                    </div>

                    <div className="field">
                      <label>Vigencia del QR de caja (minutos)</label>
                      <input
                        type="number"
                        min="1"
                        max="60"
                        value={formPuntos.vigencia_qr_minutos}
                        onChange={(e) => setFormPuntos({ ...formPuntos, vigencia_qr_minutos: e.target.value })}
                        required
                      />
                    </div>

                    <div className="field">
                      <label>Tope máximo de importe por QR ($)</label>
                      <input
                        type="number"
                        min="100"
                        step="1"
                        value={formPuntos.tope_monto_qr_pesos}
                        onChange={(e) => setFormPuntos({ ...formPuntos, tope_monto_qr_pesos: e.target.value })}
                        required
                      />
                      <small>Control antifraude ({formatPesosDesdeCentavos((Number(formPuntos.tope_monto_qr_pesos) || 0) * 100)})</small>
                    </div>
                  </div>

                  <div className="field">
                    <label>Motivo del cambio (auditoría)</label>
                    <input
                      type="text"
                      placeholder="Ej: Ajuste de equivalencia mensual"
                      value={formPuntos.motivo}
                      onChange={(e) => setFormPuntos({ ...formPuntos, motivo: e.target.value })}
                    />
                  </div>

                  <button type="submit" className="btn btn-primary btn-lg" disabled={saving}>
                    <Save size={18} />
                    {saving ? 'Guardando...' : 'Guardar Configuración Puntos'}
                  </button>
                </form>
              </div>
            )}

            {configSubtab === 'pesos' && (
              <div className="card">
                <h3 style={{ margin: '0 0 12px', color: 'var(--alcer-blue)' }}>Parámetros de Pesos Alcer ($ Alcer)</h3>
                <div className="alert alert-warn" style={{ marginBottom: 16 }}>
                  Vista previa: una compra de <strong>$ 15.000</strong> al <strong>{formPesos.porcentaje_pesos_alcer || 0}%</strong> acreditaría{' '}
                  <strong>{formatUnidad(ejemploPesos, 'pesos_alcer', { sufijoAlcer: true })}</strong>.
                </div>

                <form onSubmit={handleGuardarPesos}>
                  <div className="form-grid-2">
                    <div className="field">
                      <label>Porcentaje de reintegro (%)</label>
                      <input
                        type="number"
                        min="0.01"
                        max="50"
                        step="0.01"
                        value={formPesos.porcentaje_pesos_alcer}
                        onChange={(e) => setFormPesos({ ...formPesos, porcentaje_pesos_alcer: e.target.value })}
                        required
                      />
                      <small>Ej: 1, 2 o 3 (% del importe neto pagado)</small>
                    </div>

                    <div className="field">
                      <label>Regla de redondeo</label>
                      <select
                        value={formPesos.redondeo_pesos_alcer}
                        onChange={(e) => setFormPesos({ ...formPesos, redondeo_pesos_alcer: e.target.value })}
                      >
                        <option value="abajo">Hacia abajo (estándar)</option>
                        <option value="cercano">Al peso más cercano</option>
                        <option value="arriba">Hacia arriba</option>
                      </select>
                    </div>

                    <div className="field">
                      <label>Pesos Alcer de bienvenida (primer registro)</label>
                      <input
                        type="number"
                        min="0"
                        step="1"
                        value={formPesos.pesos_alcer_bienvenida}
                        onChange={(e) => setFormPesos({ ...formPesos, pesos_alcer_bienvenida: e.target.value })}
                        required
                      />
                      <small>Poné 0 para desactivar</small>
                    </div>

                    <div className="field">
                      <label>Mínimo para canjear ($ Alcer)</label>
                      <input
                        type="number"
                        min="0"
                        step="1"
                        value={formPesos.minimo_pesos_alcer_canje}
                        onChange={(e) => setFormPesos({ ...formPesos, minimo_pesos_alcer_canje: e.target.value })}
                        required
                      />
                    </div>

                    <div className="field">
                      <label>Vencimiento de Pesos Alcer (días)</label>
                      <input
                        type="number"
                        min="1"
                        step="1"
                        placeholder="Sin vencimiento"
                        value={formPesos.vencimiento_pesos_alcer_dias}
                        onChange={(e) => setFormPesos({ ...formPesos, vencimiento_pesos_alcer_dias: e.target.value })}
                      />
                      <small>Recomendado: 90 días. Dejalo vacío para sin vencimiento.</small>
                    </div>

                    <div className="field">
                      <label>Tope diario por cliente ($ Alcer)</label>
                      <input
                        type="number"
                        min="1"
                        step="1"
                        placeholder="Sin tope diario"
                        value={formPesos.tope_diario_pesos_alcer}
                        onChange={(e) => setFormPesos({ ...formPesos, tope_diario_pesos_alcer: e.target.value })}
                      />
                      <small>Día calendario hora Argentina. Vacío = sin límite diario.</small>
                    </div>

                    <div className="field">
                      <label>Vigencia del QR de caja (minutos)</label>
                      <input
                        type="number"
                        min="1"
                        max="60"
                        value={formPesos.vigencia_qr_minutos}
                        onChange={(e) => setFormPesos({ ...formPesos, vigencia_qr_minutos: e.target.value })}
                        required
                      />
                    </div>

                    <div className="field">
                      <label>Tope máximo de importe por QR ($)</label>
                      <input
                        type="number"
                        min="100"
                        step="1"
                        value={formPesos.tope_monto_qr_pesos}
                        onChange={(e) => setFormPesos({ ...formPesos, tope_monto_qr_pesos: e.target.value })}
                        required
                      />
                      <small>Control antifraude ({formatPesosDesdeCentavos((Number(formPesos.tope_monto_qr_pesos) || 0) * 100)})</small>
                    </div>
                  </div>

                  <div className="field">
                    <label>Motivo del cambio (auditoría)</label>
                    <input
                      type="text"
                      placeholder="Ej: Ajuste de porcentaje de reintegro"
                      value={formPesos.motivo}
                      onChange={(e) => setFormPesos({ ...formPesos, motivo: e.target.value })}
                    />
                  </div>

                  <button type="submit" className="btn btn-primary btn-lg" disabled={saving}>
                    <Save size={18} />
                    {saving ? 'Guardando...' : 'Guardar Configuración Pesos Alcer'}
                  </button>
                </form>
              </div>
            )}
          </div>
        )}

        {tab === 'beneficios' && <AdminBeneficiosTab modoPrograma={modoActual} />}

        {tab === 'emails' && (
          <AdminEmailsTab
            modoPrograma={modoActual}
            resumenSemanalActivo={Boolean(config?.resumen_semanal_activo)}
            onToggleResumen={(nuevoValor) => setConfig((prev) => (prev ? { ...prev, resumen_semanal_activo: nuevoValor } : prev))}
          />
        )}

        {tab === 'clientes' && <AdminClientesTab />}
      </main>

      {/* Modal de confirmación y vista previa de cambio de modo */}
      {cambioModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.55)',
            zIndex: 60,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <div className="card" style={{ width: '100%', maxWidth: 520, maxHeight: '90dvh', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <h3 style={{ margin: 0, color: 'var(--alcer-blue)', display: 'flex', alignItems: 'center', gap: 8 }}>
                <AlertTriangle size={20} color="var(--alcer-orange)" />
                Confirmar cambio de modalidad
              </h3>
              <button
                type="button"
                className="btn btn-outline"
                style={{ padding: 6 }}
                onClick={() => setCambioModal(null)}
                disabled={cambioModal.loading}
              >
                <X size={18} />
              </button>
            </div>

            <p style={{ margin: '0 0 12px', fontSize: '0.94rem' }}>
              Vas a cambiar el programa de{' '}
              <strong>{cambioModal.preview.modo_actual === 'pesos_alcer' ? 'Pesos Alcer' : 'Sistema de Puntos'}</strong> a{' '}
              <strong>{cambioModal.preview.modo_destino === 'pesos_alcer' ? 'Pesos Alcer ($ Alcer)' : 'Sistema de Puntos'}</strong>.
              Los QR pendientes se anularán automáticamente.
            </p>

            <div style={{ background: 'var(--bg)', padding: 14, borderRadius: 12, marginBottom: 14, fontSize: '0.9rem' }}>
              <div><strong>Clientes con saldo a convertir:</strong> {cambioModal.preview.clientes_afectados}</div>
              <div>
                <strong>Total actual:</strong>{' '}
                {formatUnidad(cambioModal.preview.total_unidad_actual, cambioModal.preview.modo_actual)}
                {' → '}
                <strong>Total convertido:</strong>{' '}
                {formatUnidad(cambioModal.preview.total_unidad_nueva, cambioModal.preview.modo_destino)}
              </div>
              <div style={{ marginTop: 6, color: 'var(--text-muted)' }}>
                Ejemplo según reglas vigentes:{' '}
                <strong>{formatUnidad(cambioModal.preview.ejemplo_origen, cambioModal.preview.modo_actual)}</strong>
                {' → '}
                <strong>{formatUnidad(cambioModal.preview.ejemplo_destino, cambioModal.preview.modo_destino)}</strong>
              </div>
            </div>

            {cambioModal.preview.canjes_reservados > 0 && (
              <div className="alert alert-error">
                Hay <strong>{cambioModal.preview.canjes_reservados}</strong> canje(s) reservado(s) en caja. Deben aceptarse o cancelarse antes de cambiar.
              </div>
            )}

            {cambioModal.preview.inconsistencias > 0 && (
              <div className="alert alert-error">
                Se detectaron <strong>{cambioModal.preview.inconsistencias}</strong> cliente(s) con saldos desfasados; el cambio no puede ejecutarse hasta conciliarlos.
              </div>
            )}

            {cambioModal.preview.emails_enviando > 0 && (
              <div className="alert alert-warn">
                Hay <strong>{cambioModal.preview.emails_enviando}</strong> email(s) enviándose en este momento. Esperá unos segundos y reintentá.
              </div>
            )}

            {cambioModal.preview.emails_pendientes > 0 && (
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={cambioModal.cancelarEmails}
                  onChange={(e) => setCambioModal((prev) => ({ ...prev, cancelarEmails: e.target.checked }))}
                />
                <span>
                  Cancelar <strong>{cambioModal.preview.emails_pendientes}</strong> email(s) pendientes en cola del modo anterior.
                </span>
              </label>
            )}

            {cambioModal.error && <div className="alert alert-error">{cambioModal.error}</div>}

            <div className="field">
              <label>Motivo (auditoría)</label>
              <input
                type="text"
                placeholder="Ej: Inicio de operación en Pesos Alcer"
                value={cambioModal.motivo}
                onChange={(e) => setCambioModal((prev) => ({ ...prev, motivo: e.target.value }))}
              />
            </div>

            <div style={{ display: 'flex', gap: 10 }}>
              <button
                type="button"
                className="btn btn-primary"
                style={{ flex: 1 }}
                disabled={
                  cambioModal.loading ||
                  cambioModal.preview.canjes_reservados > 0 ||
                  cambioModal.preview.inconsistencias > 0 ||
                  cambioModal.preview.emails_enviando > 0
                }
                onClick={confirmarCambioModo}
              >
                {cambioModal.loading ? 'Aplicando cambio...' : 'Confirmar cambio de modo'}
              </button>
              <button
                type="button"
                className="btn btn-outline"
                disabled={cambioModal.loading}
                onClick={() => setCambioModal(null)}
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
