import { useEffect, useRef, useState } from 'react';
import QrScanner from 'qr-scanner';
import {
  Camera,
  CheckCircle2,
  Gift,
  History,
  KeyRound,
  LogOut,
  ScanLine,
  User,
  X,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import {
  formatFechaCorta,
  formatFechaHora,
  formatPesosDesdeCentavos,
  formatPuntos,
  LOCALIDADES_ZONA,
  TIPO_MOVIMIENTO_LABEL,
} from '../lib/format';

export default function ClienteApp() {
  const [session, setSession] = useState(null);
  const [perfil, setPerfil] = useState(null);
  const [resumen, setResumen] = useState({ puntos_disponibles: 0, puntos_reservados: 0 });
  const [movimientos, setMovimientos] = useState([]);
  const [checking, setChecking] = useState(true);

  const [tab, setTab] = useState('escanear');
  const [showPerfil, setShowPerfil] = useState(false);

  // Onboarding
  const [obForm, setObForm] = useState({
    nombre: '',
    fecha_nacimiento: '',
    genero: 'prefiero_no_responder',
    localidad: '',
    acepta_tyc: false,
    acepta_privacidad: false,
  });
  const [obError, setObError] = useState('');
  const [obLoading, setObLoading] = useState(false);

  // Escáner + código corto
  const [camaraActiva, setCamaraActiva] = useState(false);
  const [codigoManual, setCodigoManual] = useState('');
  const [scanMsg, setScanMsg] = useState({ type: '', text: '' });
  const [scanLoading, setScanLoading] = useState(false);
  const [exitoOverlay, setExitoOverlay] = useState(null);
  const videoRef = useRef(null);
  const scannerRef = useRef(null);
  const procesandoRef = useRef(false);

  // Editar perfil (nombre / localidad)
  const [editNombre, setEditNombre] = useState('');
  const [editLocalidad, setEditLocalidad] = useState('');
  const [editMsg, setEditMsg] = useState('');

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      if (data.session?.user) {
        cargarTodo(data.session.user);
      } else {
        setChecking(false);
      }
    });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, newSession) => {
      setSession(newSession);
      if (newSession?.user) {
        cargarTodo(newSession.user);
      } else {
        setPerfil(null);
        setChecking(false);
      }
    });

    return () => listener.subscription.unsubscribe();
  }, []);

  async function cargarTodo(user) {
    setChecking(true);
    const { data: p } = await supabase
      .from('perfiles')
      .select('*')
      .eq('id', user.id)
      .single();

    if (p) {
      setPerfil(p);
      setObForm((prev) => ({ ...prev, nombre: p.nombre || '' }));
      setEditNombre(p.nombre || '');
      setEditLocalidad(p.localidad || '');

      if (p.perfil_completo && p.estado_cuenta === 'activa') {
        await refrescarPuntos(user.id);
      }
    }
    setChecking(false);
  }

  async function refrescarPuntos(userId) {
    const [{ data: res }, { data: movs }] = await Promise.all([
      supabase.rpc('cliente_obtener_resumen'),
      supabase
        .from('movimientos_puntos')
        .select('id, tipo, puntos, monto_centavos, motivo, created_at')
        .eq('cliente_id', userId)
        .order('created_at', { ascending: false })
        .limit(50),
    ]);
    if (res) setResumen(res);
    if (movs) setMovimientos(movs);
  }

  // Cámara QR (qr-scanner: compatible con iOS Safari y Android gama baja)
  useEffect(() => {
    if (!camaraActiva || !videoRef.current) return;

    const scanner = new QrScanner(
      videoRef.current,
      (result) => {
        const valor = typeof result === 'string' ? result : result?.data;
        if (valor && !procesandoRef.current) {
          procesandoRef.current = true;
          detenerCamara();
          acreditar({ p_token: valor, p_codigo_corto: null });
        }
      },
      {
        preferredCamera: 'environment',
        highlightScanRegion: true,
        highlightCodeOutline: true,
      }
    );

    scannerRef.current = scanner;
    scanner.start().catch(() => {
      setScanMsg({
        type: 'error',
        text: 'No pudimos abrir la cámara. Revisá los permisos o ingresá el código de 8 letras debajo del QR.',
      });
      setCamaraActiva(false);
    });

    return () => {
      scanner.stop();
      scanner.destroy();
      scannerRef.current = null;
    };
  }, [camaraActiva]);

  function detenerCamara() {
    if (scannerRef.current) {
      scannerRef.current.stop();
    }
    setCamaraActiva(false);
  }

  async function acreditar(params) {
    setScanLoading(true);
    setScanMsg({ type: '', text: '' });
    try {
      const { data, error } = await supabase.rpc('cliente_acreditar_qr', params);
      if (error) throw error;

      if (!data?.ok) {
        const mapa = {
          qr_invalido_o_expirado: 'El QR ya fue usado, venció o el código es incorrecto.',
          bloqueado_temporalmente: 'Demasiados intentos fallidos. Esperá 15 minutos antes de volver a intentar.',
          perfil_incompleto: 'Completá tu perfil antes de sumar puntos.',
          cuenta_no_activa: 'Tu cuenta no está activa para acreditar puntos.',
        };
        setScanMsg({ type: 'error', text: mapa[data?.motivo] || 'No se pudo acreditar el QR.' });
        return;
      }

      if (navigator.vibrate) navigator.vibrate([80, 40, 80]);
      setCodigoManual('');
      setExitoOverlay({
        puntos: data.puntos_acreditados,
        saldo: data.saldo_disponible,
      });
      if (session?.user) await refrescarPuntos(session.user.id);
      setTimeout(() => setExitoOverlay(null), 2600);
    } catch (err) {
      setScanMsg({ type: 'error', text: err.message || 'Error al acreditar puntos.' });
    } finally {
      setScanLoading(false);
      procesandoRef.current = false;
    }
  }

  async function handleGoogleLogin() {
    await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: window.location.origin },
    });
  }

  async function handleOnboarding(e) {
    e.preventDefault();
    setObError('');
    setObLoading(true);
    try {
      const { data, error } = await supabase.rpc('completar_onboarding', {
        p_nombre: obForm.nombre,
        p_fecha_nacimiento: obForm.fecha_nacimiento,
        p_genero: obForm.genero,
        p_localidad: obForm.localidad,
        p_version_tyc: '1.0',
        p_version_privacidad: '1.0',
        p_acepta_tyc: obForm.acepta_tyc,
        p_acepta_privacidad: obForm.acepta_privacidad,
      });
      if (error) throw error;

      if (!data?.ok) {
        const mensajes = {
          menor_13: 'El programa Alcer+ no está disponible para menores de 13 años.',
          requiere_18_mas: 'Por el momento el programa está habilitado únicamente para mayores de 18 años.',
          faltan_aceptaciones_legales: 'Debés aceptar los Términos y Condiciones y la Política de Privacidad.',
          campos_obligatorios_faltantes: 'Completá tu nombre y localidad.',
          fecha_nacimiento_invalida: 'Ingresá una fecha de nacimiento válida.',
        };
        setObError(mensajes[data?.motivo] || 'No se pudo completar el registro.');
        if (data?.motivo === 'menor_13' && session?.user) {
          await cargarTodo(session.user);
        }
        return;
      }

      if (session?.user) {
        await cargarTodo(session.user);
      }
    } catch (err) {
      setObError(err.message || 'Error al guardar tus datos.');
    } finally {
      setObLoading(false);
    }
  }

  async function handleGuardarPerfil(e) {
    e.preventDefault();
    setEditMsg('');
    const { error } = await supabase
      .from('perfiles')
      .update({ nombre: editNombre.trim(), localidad: editLocalidad.trim() })
      .eq('id', perfil.id);
    if (error) {
      setEditMsg(error.message);
    } else {
      setEditMsg('Datos actualizados.');
      if (session?.user) await cargarTodo(session.user);
    }
  }

  async function handleLogout() {
    detenerCamara();
    await supabase.auth.signOut();
  }

  if (checking) return <div className="spinner" />;

  // 1) Sin sesión -> Ingreso con Google
  if (!session) {
    return (
      <div className="page-center">
        <div className="card login-card">
          <img src="/alcer-logo.jpg" alt="Supermercado Alcer" className="brand-logo" />
          <h1 style={{ margin: '14px 0 6px', color: 'var(--alcer-blue)', fontSize: '1.65rem' }}>
            ¡Bienvenido a Alcer+!
          </h1>
          <p style={{ margin: '0 0 24px', color: 'var(--text-muted)' }}>
            Sumá puntos en cada compra en Supermercado Alcer y canjealos por descuentos y premios.
          </p>
          <button type="button" className="btn btn-primary btn-full btn-lg" onClick={handleGoogleLogin}>
            Ingresar con Google
          </button>
          <p style={{ marginTop: 16, fontSize: '0.8rem', color: 'var(--text-muted)' }}>
            Av. Garré 626 · Carlos Tejedor
          </p>
        </div>
      </div>
    );
  }

  // 2) Cuenta bloqueada por menor de 13 años
  if (perfil?.estado_cuenta === 'bloqueada_menor_13') {
    return (
      <div className="page-center">
        <div className="card login-card">
          <img src="/alcer-logo.jpg" alt="Alcer" className="brand-logo" />
          <h2 style={{ color: 'var(--alcer-blue)', marginTop: 14 }}>Acceso no disponible</h2>
          <p style={{ color: 'var(--text-muted)' }}>
            El programa de fidelización Alcer+ no está habilitado para menores de 13 años.
          </p>
          <button className="btn btn-outline btn-full" onClick={handleLogout}>
            Cerrar sesión
          </button>
        </div>
      </div>
    );
  }

  // 3) Onboarding obligatorio antes de usar la app
  if (perfil && !perfil.perfil_completo) {
    return (
      <div className="page-center" style={{ alignItems: 'flex-start', paddingTop: 28 }}>
        <div className="card login-card" style={{ maxWidth: 460 }}>
          <img src="/alcer-logo.jpg" alt="Alcer" className="brand-logo" />
          <h2 style={{ margin: '12px 0 4px', color: 'var(--alcer-blue)' }}>Completá tu registro</h2>
          <p style={{ margin: '0 0 18px', color: 'var(--text-muted)', fontSize: '0.9rem' }}>
            Solo te llevará 30 segundos para empezar a sumar puntos.
          </p>

          {obError && <div className="alert alert-error">{obError}</div>}

          <form onSubmit={handleOnboarding}>
            <div className="field">
              <label>Nombre y apellido</label>
              <input
                type="text"
                value={obForm.nombre}
                onChange={(e) => setObForm({ ...obForm, nombre: e.target.value })}
                required
              />
            </div>

            <div className="field">
              <label>Fecha de nacimiento</label>
              <input
                type="date"
                value={obForm.fecha_nacimiento}
                onChange={(e) => setObForm({ ...obForm, fecha_nacimiento: e.target.value })}
                required
              />
              <small>No podrá modificarse luego del registro.</small>
            </div>

            <div className="field">
              <label>Género (opcional)</label>
              <select
                value={obForm.genero}
                onChange={(e) => setObForm({ ...obForm, genero: e.target.value })}
              >
                <option value="prefiero_no_responder">Prefiero no responder</option>
                <option value="femenino">Femenino</option>
                <option value="masculino">Masculino</option>
                <option value="no_binario">No binario</option>
                <option value="otro">Otro</option>
              </select>
            </div>

            <div className="field">
              <label>Localidad</label>
              <input
                type="text"
                list="localidades-zona"
                placeholder="Ej: Carlos Tejedor"
                value={obForm.localidad}
                onChange={(e) => setObForm({ ...obForm, localidad: e.target.value })}
                required
              />
              <datalist id="localidades-zona">
                {LOCALIDADES_ZONA.map((loc) => (
                  <option key={loc} value={loc} />
                ))}
              </datalist>
            </div>

            <label className="checkbox-row" style={{ marginTop: 14 }}>
              <input
                type="checkbox"
                checked={obForm.acepta_tyc}
                onChange={(e) => setObForm({ ...obForm, acepta_tyc: e.target.checked })}
                required
              />
              <span>
                Acepto los <strong>Términos y Condiciones</strong> del programa de fidelización Alcer+ (v1.0).
              </span>
            </label>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={obForm.acepta_privacidad}
                onChange={(e) => setObForm({ ...obForm, acepta_privacidad: e.target.checked })}
                required
              />
              <span>
                Acepto la <strong>Política de Privacidad</strong> y el tratamiento de mis datos personales (v1.0).
              </span>
            </label>

            <button type="submit" className="btn btn-primary btn-full btn-lg" disabled={obLoading}>
              {obLoading ? 'Guardando...' : 'Empezar a sumar puntos'}
            </button>
          </form>

          <button
            type="button"
            className="btn btn-outline btn-full"
            style={{ marginTop: 10 }}
            onClick={handleLogout}
          >
            Salir
          </button>
        </div>
      </div>
    );
  }

  // 4) App principal del cliente
  return (
    <div>
      {exitoOverlay && (
        <div className="feedback-overlay" onClick={() => setExitoOverlay(null)}>
          <CheckCircle2 size={76} />
          <h1>+{formatPuntos(exitoOverlay.puntos)} pts</h1>
          <p style={{ fontSize: '1.15rem', fontWeight: 700 }}>
            ¡Puntos sumados! Tu saldo actual es {formatPuntos(exitoOverlay.saldo)} pts
          </p>
        </div>
      )}

      <header className="topbar">
        <div className="topbar-brand">
          <img src="/alcer-logo.jpg" alt="Alcer" className="brand-logo-sm" />
          <span>Alcer+</span>
        </div>
        <button className="icon-btn" onClick={() => setShowPerfil(true)} title="Mi perfil">
          <User size={20} />
        </button>
      </header>

      <main className="container-mobile">
        <div className="saldo-card">
          <div className="saldo-label">Tus puntos disponibles</div>
          <div className="saldo-valor">{formatPuntos(resumen.puntos_disponibles)} pts</div>
          {resumen.proximo_vencimiento_puntos > 0 && (
            <div className="saldo-sub">
              Próximo vencimiento: {formatPuntos(resumen.proximo_vencimiento_puntos)} pts el{' '}
              {formatFechaCorta(resumen.proximo_vencimiento_fecha)}
            </div>
          )}
        </div>

        {tab === 'escanear' && (
          <div className="card">
            <h2 style={{ margin: '0 0 8px', color: 'var(--alcer-blue)', fontSize: '1.2rem' }}>
              Sumar puntos
            </h2>
            <p style={{ margin: '0 0 14px', color: 'var(--text-muted)', fontSize: '0.9rem' }}>
              Escaneá el código QR que te muestra el cajero al finalizar tu compra.
            </p>

            {scanMsg.text && (
              <div className={`alert ${scanMsg.type === 'error' ? 'alert-error' : 'alert-success'}`}>
                {scanMsg.text}
              </div>
            )}

            {camaraActiva ? (
              <>
                <div className="scanner-box">
                  <video ref={videoRef} playsInline muted />
                </div>
                <button type="button" className="btn btn-outline btn-full" onClick={detenerCamara}>
                  Cerrar cámara
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn btn-primary btn-full btn-lg"
                onClick={() => {
                  setScanMsg({ type: '', text: '' });
                  setCamaraActiva(true);
                }}
                disabled={scanLoading}
              >
                <Camera size={22} />
                Escanear código QR
              </button>
            )}

            <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '20px 0 16px' }} />

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (codigoManual.trim()) {
                  acreditar({ p_token: null, p_codigo_corto: codigoManual.trim() });
                }
              }}
            >
              <div className="field" style={{ marginBottom: 10 }}>
                <label>¿Problemas con la cámara? Ingresá el código de 8 letras</label>
                <input
                  type="text"
                  maxLength={10}
                  placeholder="Ej: AB3K9P2M"
                  value={codigoManual}
                  onChange={(e) => setCodigoManual(e.target.value.toUpperCase())}
                  style={{ textTransform: 'uppercase', letterSpacing: '0.1em', fontWeight: 700 }}
                />
              </div>
              <button
                type="submit"
                className="btn btn-blue btn-full"
                disabled={scanLoading || codigoManual.trim().length < 6}
              >
                <KeyRound size={18} />
                {scanLoading ? 'Validando...' : 'Sumar con código'}
              </button>
            </form>
          </div>
        )}

        {tab === 'movimientos' && (
          <div className="card">
            <h2 style={{ margin: '0 0 12px', color: 'var(--alcer-blue)', fontSize: '1.2rem' }}>
              Mis movimientos
            </h2>
            {movimientos.length === 0 ? (
              <p style={{ color: 'var(--text-muted)', margin: 0 }}>
                Todavía no tenés movimientos. ¡Escaneá tu primera compra en caja!
              </p>
            ) : (
              movimientos.map((m) => (
                <div key={m.id} className="mov-item">
                  <div>
                    <div style={{ fontWeight: 700 }}>
                      {TIPO_MOVIMIENTO_LABEL[m.tipo] || m.tipo}
                    </div>
                    <small style={{ color: 'var(--text-muted)' }}>
                      {formatFechaHora(m.created_at)}
                      {m.monto_centavos ? ` · ${formatPesosDesdeCentavos(m.monto_centavos)}` : ''}
                    </small>
                  </div>
                  <div className={m.puntos >= 0 ? 'mov-pts-pos' : 'mov-pts-neg'}>
                    {m.puntos > 0 ? `+${formatPuntos(m.puntos)}` : formatPuntos(m.puntos)} pts
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'beneficios' && (
          <div className="card">
            <h2 style={{ margin: '0 0 8px', color: 'var(--alcer-blue)', fontSize: '1.2rem' }}>
              Ofertas y Catálogo
            </h2>
            <p style={{ color: 'var(--text-muted)', margin: 0 }}>
              Muy pronto vas a poder canjear tus puntos por descuentos y premios desde acá. ¡Seguí sumando!
            </p>
          </div>
        )}
      </main>

      {/* Modal de Perfil (arriba a la derecha) */}
      {showPerfil && perfil && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.5)',
            zIndex: 40,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <div className="card" style={{ width: '100%', maxWidth: 420 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <h3 style={{ margin: 0, color: 'var(--alcer-blue)' }}>Mi Perfil</h3>
              <button className="btn btn-outline" style={{ padding: 6 }} onClick={() => setShowPerfil(false)}>
                <X size={18} />
              </button>
            </div>

            <div className="alert alert-warn" style={{ textAlign: 'center' }}>
              Tu código de cliente: <strong style={{ letterSpacing: '0.12em' }}>{perfil.codigo_cliente}</strong>
            </div>

            {editMsg && <div className="alert alert-success">{editMsg}</div>}

            <form onSubmit={handleGuardarPerfil}>
              <div className="field">
                <label>Nombre</label>
                <input type="text" value={editNombre} onChange={(e) => setEditNombre(e.target.value)} required />
              </div>

              <div className="field">
                <label>Localidad</label>
                <input
                  type="text"
                  list="localidades-zona-edit"
                  value={editLocalidad}
                  onChange={(e) => setEditLocalidad(e.target.value)}
                  required
                />
                <datalist id="localidades-zona-edit">
                  {LOCALIDADES_ZONA.map((loc) => (
                    <option key={loc} value={loc} />
                  ))}
                </datalist>
              </div>

              <div className="field">
                <label>Fecha de nacimiento (solo lectura)</label>
                <input type="text" value={formatFechaCorta(perfil.fecha_nacimiento)} disabled />
              </div>

              <button type="submit" className="btn btn-blue btn-full" style={{ marginBottom: 10 }}>
                Guardar cambios
              </button>
            </form>

            <button type="button" className="btn btn-outline btn-full" onClick={handleLogout}>
              <LogOut size={16} /> Cerrar sesión
            </button>
          </div>
        </div>
      )}

      {/* Barra inferior fija */}
      <nav className="bottom-nav">
        <button
          className={`bottom-nav-btn ${tab === 'escanear' ? 'active' : ''}`}
          onClick={() => setTab('escanear')}
        >
          <ScanLine size={22} />
          Escanear
        </button>
        <button
          className={`bottom-nav-btn ${tab === 'movimientos' ? 'active' : ''}`}
          onClick={() => {
            detenerCamara();
            setTab('movimientos');
          }}
        >
          <History size={22} />
          Movimientos
        </button>
        <button
          className={`bottom-nav-btn ${tab === 'beneficios' ? 'active' : ''}`}
          onClick={() => {
            detenerCamara();
            setTab('beneficios');
          }}
        >
          <Gift size={22} />
          Beneficios
        </button>
      </nav>
    </div>
  );
}
