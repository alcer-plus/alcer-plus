import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { CheckCircle2, Delete, Gift, LogOut, QrCode, Users, XCircle } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { calcularPesosAlcerPreview, formatFechaHora, formatPesosDesdeCentavos, formatPuntos, formatUnidad } from '../lib/format';
import OperadorLogin from '../components/OperadorLogin';
import CajaClientesTab from '../components/CajaClientesTab';
import CajaCanjesTab from '../components/CajaCanjesTab';

export default function CajaApp() {
  const [perfil, setPerfil] = useState(null);
  const [caja, setCaja] = useState(null);
  const [config, setConfig] = useState(null);
  const [checking, setChecking] = useState(true);
  const [tab, setTab] = useState('qr');

  // Estado teclado y QR
  const [montoStr, setMontoStr] = useState('');
  const [qrActivo, setQrActivo] = useState(null);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [segundosRestantes, setSegundosRestantes] = useState(0);
  const [confirmacionViva, setConfirmacionViva] = useState(null);
  const [ultimosQr, setUltimosQr] = useState([]);
  const [canjesPendientes, setCanjesPendientes] = useState([]);
  const [loadingCanjes, setLoadingCanjes] = useState(true);
  const [incluirOtrasCajas, setIncluirOtrasCajas] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const qrActivoRef = useRef(null);
  qrActivoRef.current = qrActivo;

  useEffect(() => {
    checkSession();
  }, []);

  async function checkSession() {
    setChecking(true);
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.user) {
      const { data: p } = await supabase
        .from('perfiles')
        .select('id, rol, nombre, email')
        .eq('id', session.user.id)
        .single();
      if (p?.rol === 'caja') {
        await inicializarCaja(p);
      }
    }
    setChecking(false);
  }

  async function inicializarCaja(p) {
    setPerfil(p);
    const [{ data: c }, { data: cfg }] = await Promise.all([
      supabase.from('cajas').select('*').eq('usuario_auth_id', p.id).single(),
      supabase.from('configuracion_puntos').select('*').is('vigente_hasta', null).single(),
    ]);
    setCaja(c);
    setConfig(cfg);
    if (c) {
      await cargarUltimosQr(c.id);
    }
  }

  async function cargarUltimosQr(cajaId) {
    const { data } = await supabase
      .from('qr_emisiones')
      .select('id, codigo_corto, monto_centavos, puntos_calculados, modo_programa_emision, estado, created_at, usado_en')
      .eq('caja_id', cajaId)
      .order('created_at', { ascending: false })
      .limit(50);
    if (data) setUltimosQr(data);
  }

  // Suscripción Supabase Realtime para confirmación en vivo cuando el cliente escanea
  useEffect(() => {
    if (!caja?.id) return;

    const channel = supabase
      .channel(`caja-qr-${caja.id}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'qr_emisiones',
          filter: `caja_id=eq.${caja.id}`,
        },
        (payload) => {
          const row = payload.new;
          cargarUltimosQr(caja.id);
          if (qrActivoRef.current && row.id === qrActivoRef.current.id && row.estado === 'usado') {
            setConfirmacionViva({
              puntos: row.puntos_calculados,
              monto_centavos: row.monto_centavos,
            });
            setQrActivo(null);
            setQrDataUrl('');
            setMontoStr('');
            setTimeout(() => setConfirmacionViva(null), 3500);
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [caja?.id]);

  async function cargarCanjesPendientes(incluirOtras = incluirOtrasCajas) {
    const { data, error: qErr } = await supabase.rpc('caja_listar_canjes_pendientes', {
      p_incluir_otras_cajas: incluirOtras,
    });
    if (!qErr && Array.isArray(data)) {
      setCanjesPendientes(data);
    }
    setLoadingCanjes(false);
  }

  // Sondeo único cada 3s compartido entre contador y bandeja (pausado en segundo plano + refresco inmediato al volver)
  useEffect(() => {
    if (!caja?.id) return;

    cargarCanjesPendientes(incluirOtrasCajas);

    const id = setInterval(() => {
      if (document.visibilityState === 'visible') {
        cargarCanjesPendientes(incluirOtrasCajas);
      }
    }, 3000);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        cargarCanjesPendientes(incluirOtrasCajas);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [caja?.id, incluirOtrasCajas]);

  // Cuenta regresiva del QR activo
  useEffect(() => {
    if (!qrActivo?.expira_en) {
      setSegundosRestantes(0);
      return;
    }
    const tick = () => {
      const diff = Math.max(0, Math.floor((new Date(qrActivo.expira_en).getTime() - Date.now()) / 1000));
      setSegundosRestantes(diff);
      if (diff === 0) {
        setQrActivo(null);
        setQrDataUrl('');
        if (caja?.id) cargarUltimosQr(caja.id);
      }
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [qrActivo, caja?.id]);

  // Soporte de teclado físico (0-9, Backspace, Enter)
  useEffect(() => {
    if (!perfil || tab !== 'qr') return;
    function onKeyDown(e) {
      if (e.target.tagName === 'INPUT') return;
      if (/^[0-9]$/.test(e.key)) {
        agregarDigito(e.key);
      } else if (e.key === 'Backspace') {
        borrarDigito();
      } else if (e.key === 'Enter' && montoStr) {
        handleEmitirQr();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  function agregarDigito(d) {
    setError('');
    setMontoStr((prev) => {
      const next = (prev + d).replace(/^0+/, '');
      return next.slice(0, 8);
    });
  }

  function borrarDigito() {
    setMontoStr((prev) => prev.slice(0, -1));
  }

  const modoPrograma = config?.modo_programa || 'puntos';
  const montoPesos = Number(montoStr || 0);
  const puntosPreview = (() => {
    if (!config || montoPesos <= 0) return 0;
    if (modoPrograma === 'pesos_alcer') {
      return calcularPesosAlcerPreview(montoPesos, config.porcentaje_pesos_alcer, config.redondeo_pesos_alcer);
    }
    const exacto = (montoPesos * 100 * Number(config.puntos_por_base)) / Number(config.pesos_base_centavos);
    if (config.regla_redondeo === 'arriba') return Math.ceil(exacto);
    if (config.regla_redondeo === 'cercano') return Math.round(exacto);
    return Math.floor(exacto);
  })();

  async function handleEmitirQr() {
    if (montoPesos <= 0 || loading) return;
    setError('');
    setLoading(true);
    try {
      const { data, error: rpcErr } = await supabase.rpc('caja_emitir_qr', {
        p_monto_centavos: Math.round(montoPesos * 100),
      });
      if (rpcErr) throw rpcErr;
      if (!data?.ok) {
        setError(
          data?.modo_programa === 'pesos_alcer'
            ? 'El importe ingresado es demasiado bajo para acreditar Pesos Alcer.'
            : 'El importe ingresado es demasiado bajo para sumar puntos.'
        );
        return;
      }

      const url = await QRCode.toDataURL(data.token, {
        width: 320,
        margin: 2,
        errorCorrectionLevel: 'M',
        color: { dark: '#003893', light: '#FFFFFF' },
      });

      setQrActivo(data);
      setQrDataUrl(url);
      if (caja?.id) cargarUltimosQr(caja.id);
    } catch (err) {
      setError(err.message || 'No se pudo generar el QR.');
    } finally {
      setLoading(false);
    }
  }

  async function handleAnularQr() {
    if (!qrActivo) return;
    await supabase.rpc('caja_anular_qr', { p_qr_id: qrActivo.id });
    setQrActivo(null);
    setQrDataUrl('');
    if (caja?.id) cargarUltimosQr(caja.id);
  }

  async function handleLogout() {
    await supabase.auth.signOut();
    setPerfil(null);
    setCaja(null);
  }

  if (checking) return <div className="spinner" />;

  if (!perfil) {
    return (
      <OperadorLogin
        titulo="Acceso de Caja"
        subtitulo="Ingresá con caja1, caja2 o caja3"
        placeholderUsuario="caja1"
        rolEsperado="caja"
        onSuccess={inicializarCaja}
      />
    );
  }

  const mm = String(Math.floor(segundosRestantes / 60)).padStart(2, '0');
  const ss = String(segundosRestantes % 60).padStart(2, '0');

  return (
    <div>
      {confirmacionViva && (
        <div className="feedback-overlay" onClick={() => setConfirmacionViva(null)}>
          <CheckCircle2 size={72} />
          <h1>{formatUnidad(confirmacionViva.puntos, modoPrograma, { conSigno: true, sufijoAlcer: true })}</h1>
          <p style={{ fontSize: '1.2rem', fontWeight: 700 }}>
            QR escaneado correctamente ({formatPesosDesdeCentavos(confirmacionViva.monto_centavos)})
          </p>
        </div>
      )}

      <header className="topbar">
        <div className="topbar-brand">
          <img src="/alcer-logo.jpg" alt="Alcer" className="brand-logo-sm" />
          <span>Alcer+</span>
          <span className="topbar-badge">{caja?.nombre || perfil.nombre}</span>
        </div>
        <button className="icon-btn" onClick={handleLogout} title="Cerrar sesión">
          <LogOut size={18} />
        </button>
      </header>

      <main className="container">
        <div className="tabs">
          <button className={`tab-btn ${tab === 'qr' ? 'active' : ''}`} onClick={() => setTab('qr')}>
            <QrCode size={18} /> Generar QR
          </button>
          <button className={`tab-btn ${tab === 'canjes' ? 'active' : ''}`} onClick={() => setTab('canjes')}>
            <Gift size={18} /> Aceptar Canjes
            {canjesPendientes.length > 0 && (
              <span
                style={{
                  background: 'var(--alcer-orange)',
                  color: '#fff',
                  borderRadius: 999,
                  padding: '2px 8px',
                  fontSize: '0.78rem',
                  fontWeight: 900,
                }}
              >
                {canjesPendientes.length}
              </span>
            )}
          </button>
          <button className={`tab-btn ${tab === 'clientes' ? 'active' : ''}`} onClick={() => setTab('clientes')}>
            <Users size={18} /> Clientes
          </button>
        </div>

        {tab === 'qr' && (
          <div className="caja-grid">
            {/* Columna izquierda: Teclado numérico */}
            <div className="card">
              <div className="monto-display">
                <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-muted)' }}>
                  IMPORTE DE LA VENTA
                </div>
                <div className="valor">$ {formatPuntos(montoPesos)}</div>
                <div className="pts-preview">
                  {puntosPreview > 0
                    ? formatUnidad(puntosPreview, modoPrograma, { conSigno: true, sufijoAlcer: true })
                    : 'Ingresá el importe'}
                </div>
              </div>

              {modoPrograma === 'pesos_alcer' && (
                <div className="alert alert-warn" style={{ fontSize: '0.84rem', marginBottom: 12 }}>
                  <strong>Modo Pesos Alcer:</strong> si el cliente usa saldo en esta compra, primero aceptá el canje y después emití el QR solo por el <strong>importe neto pagado</strong>.
                </div>
              )}

              {error && <div className="alert alert-error">{error}</div>}

              <div className="numpad">
                {['1', '2', '3', '4', '5', '6', '7', '8', '9', '00', '0'].map((k) => (
                  <button key={k} type="button" onClick={() => agregarDigito(k)}>
                    {k}
                  </button>
                ))}
                <button type="button" onClick={borrarDigito} title="Borrar">
                  <Delete size={24} style={{ verticalAlign: 'middle' }} />
                </button>
              </div>

              <div style={{ display: 'flex', gap: 10 }}>
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={() => setMontoStr('')}
                  style={{ minWidth: 90 }}
                >
                  Limpiar
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-full btn-lg"
                  disabled={montoPesos <= 0 || loading}
                  onClick={handleEmitirQr}
                >
                  <QrCode size={20} />
                  {loading ? 'Generando...' : 'Generar QR'}
                </button>
              </div>
            </div>

            {/* Columna derecha: QR activo + últimas operaciones */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div className="card qr-panel">
                {qrActivo && qrDataUrl ? (
                  <>
                    <div style={{ fontWeight: 800, color: 'var(--alcer-blue)', fontSize: '1.15rem' }}>
                      {modoPrograma === 'pesos_alcer' ? 'Escaneá para sumar Pesos Alcer' : 'Escaneá para sumar puntos'}
                    </div>
                    <div style={{ color: 'var(--alcer-orange)', fontWeight: 900, fontSize: '1.5rem', margin: '4px 0 10px' }}>
                      {formatUnidad(qrActivo.puntos_calculados, qrActivo.modo_programa || modoPrograma, { conSigno: true, sufijoAlcer: true })}
                    </div>
                    <img src={qrDataUrl} alt="QR de puntos" />
                    <div>
                      <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: 10 }}>
                        Código de respaldo (si falla la cámara)
                      </div>
                      <div className="codigo-corto">{qrActivo.codigo_corto}</div>
                    </div>
                    <div style={{ marginTop: 12, fontWeight: 700, color: segundosRestantes <= 30 ? 'var(--danger)' : 'var(--text-muted)' }}>
                      Vence en {mm}:{ss} · Esperando escaneo...
                    </div>
                    <button
                      type="button"
                      className="btn btn-outline"
                      style={{ marginTop: 12 }}
                      onClick={handleAnularQr}
                    >
                      <XCircle size={16} /> Anular QR
                    </button>
                  </>
                ) : (
                  <div style={{ padding: '44px 12px', color: 'var(--text-muted)' }}>
                    <QrCode size={52} style={{ opacity: 0.25, marginBottom: 8 }} />
                    <div style={{ fontWeight: 700 }}>Sin QR activo</div>
                    <div style={{ fontSize: '0.88rem', marginTop: 4 }}>
                      Ingresá el importe de la compra y tocá <strong>Generar QR</strong>.
                    </div>
                  </div>
                )}
              </div>

              <div className="card">
                <h3 style={{ margin: '0 0 10px', fontSize: '1rem', color: 'var(--alcer-blue)' }}>
                  Últimos QR emitidos
                </h3>
                {ultimosQr.length === 0 ? (
                  <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: '0.9rem' }}>
                    Todavía no emitiste ningún QR.
                  </p>
                ) : (
                  <div className="scroll-list-10">
                    {ultimosQr.map((item) => (
                      <div key={item.id} className="mov-item">
                        <div>
                          <div style={{ fontWeight: 700 }}>
                            {formatPesosDesdeCentavos(item.monto_centavos)} ·{' '}
                            <span style={{ color: 'var(--alcer-orange)' }}>
                              {formatUnidad(item.puntos_calculados, item.modo_programa_emision || modoPrograma, { conSigno: true, sufijoAlcer: true })}
                            </span>
                          </div>
                          <small style={{ color: 'var(--text-muted)' }}>
                            {item.codigo_corto} · {formatFechaHora(item.created_at)}
                          </small>
                        </div>
                        <span
                          style={{
                            fontSize: '0.78rem',
                            fontWeight: 800,
                            padding: '4px 8px',
                            borderRadius: 999,
                            textTransform: 'uppercase',
                            background:
                              item.estado === 'usado'
                                ? 'var(--success-bg)'
                                : item.estado === 'pendiente'
                                ? 'var(--warn-bg)'
                                : '#E2E8F0',
                            color:
                              item.estado === 'usado'
                                ? 'var(--success)'
                                : item.estado === 'pendiente'
                                ? 'var(--warn)'
                                : 'var(--text-muted)',
                          }}
                        >
                          {item.estado}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {tab === 'canjes' && (
          <CajaCanjesTab
            modoPrograma={modoPrograma}
            pendientes={canjesPendientes}
            loading={loadingCanjes}
            incluirOtrasCajas={incluirOtrasCajas}
            onToggleOtrasCajas={() => setIncluirOtrasCajas((prev) => !prev)}
            onRefresh={() => cargarCanjesPendientes(incluirOtrasCajas)}
          />
        )}

        {tab === 'clientes' && <CajaClientesTab modoPrograma={modoPrograma} />}
      </main>
    </div>
  );
}
