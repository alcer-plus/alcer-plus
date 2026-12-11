import { useEffect, useRef, useState } from 'react';
import QrScanner from 'qr-scanner';
import {
  Camera,
  CheckCircle2,
  Gift,
  History,
  KeyRound,
  LogOut,
  QrCode,
  User,
  Wallet,
  X,
} from 'lucide-react';
import { App as CapacitorApp } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { supabase } from '../lib/supabase';
import { API_BASE, IS_NATIVE_APP, NATIVE_REDIRECT_URL } from '../lib/api';
import ClienteBeneficiosTab from '../components/ClienteBeneficiosTab';
import ClienteUsarPesosTab from '../components/ClienteUsarPesosTab';
import LegalModal from '../components/LegalModal';
import IosInstallBanner from '../components/IosInstallBanner';
import PromosPortadaCard from '../components/PromosPortadaCard';
import {
  formatFechaCorta,
  formatFechaHora,
  formatPesosDesdeCentavos,
  formatPuntos,
  formatUnidad,
  LOCALIDADES_ZONA,
  TIPO_MOVIMIENTO_LABEL,
} from '../lib/format';

export default function ClienteApp() {
  const [session, setSession] = useState(null);
  const [perfil, setPerfil] = useState(null);
  const [resumen, setResumen] = useState({ puntos_disponibles: 0, puntos_reservados: 0 });
  const [movimientos, setMovimientos] = useState([]);
  const [tutorEstado, setTutorEstado] = useState(null);
  const [configActiva, setConfigActiva] = useState(null);
  const [checking, setChecking] = useState(true);

  const [tab, setTab] = useState('movimientos');
  const [showPerfil, setShowPerfil] = useState(false);
  const [showScanModal, setShowScanModal] = useState(false);
  const [showTutorModal, setShowTutorModal] = useState(false);
  const [legalModalTipo, setLegalModalTipo] = useState(null);
  const [requiereReaceptarTyc, setRequiereReaceptarTyc] = useState(false);
  const [reaceptandoTyc, setReaceptandoTyc] = useState(false);

  // Onboarding
  const [obForm, setObForm] = useState({
    nombre: '',
    fecha_nacimiento: '',
    genero: 'prefiero_no_responder',
    localidad: '',
    tutor_email: '',
    tutor_telefono: '',
    acepta_tyc: false,
    acepta_privacidad: false,
    acepta_marketing: false,
  });
  const [aceptaMarketingPerfil, setAceptaMarketingPerfil] = useState(false);
  const [obError, setObError] = useState('');
  const [obLoading, setObLoading] = useState(false);

  // Validación código tutor (72 hs)
  const [tutorCodigo, setTutorCodigo] = useState('');
  const [tutorNuevoEmail, setTutorNuevoEmail] = useState('');
  const [tutorMsg, setTutorMsg] = useState({ type: '', text: '' });
  const [tutorLoading, setTutorLoading] = useState(false);

  // Escáner + código corto + pantalla de confirmación previa
  const [camaraActiva, setCamaraActiva] = useState(false);
  const [codigoManual, setCodigoManual] = useState('');
  const [qrPreview, setQrPreview] = useState(null);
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

    // Retorno de Google OAuth en APK Android (en caliente via appUrlOpen y en frío via getLaunchUrl)
    let appUrlHandle = null;
    const codigosProcesados = new Set();

    async function procesarDeepLinkOAuth(url) {
      if (!url) return;
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'com.alcer.plus:' || parsed.host !== 'auth-callback') return;
        const code = parsed.searchParams.get('code');
        if (!code || codigosProcesados.has(code)) return;
        codigosProcesados.add(code);

        await Browser.close().catch(() => {});
        const { error } = await supabase.auth.exchangeCodeForSession(code);
        if (error) {
          console.error('exchangeCodeForSession error:', error.message);
        }
      } catch (err) {
        console.error('Error al procesar retorno OAuth nativo:', err);
      }
    }

    if (IS_NATIVE_APP) {
      CapacitorApp.getLaunchUrl()
        .then((launch) => {
          if (launch?.url) procesarDeepLinkOAuth(launch.url);
        })
        .catch(() => {});

      CapacitorApp.addListener('appUrlOpen', ({ url }) => {
        procesarDeepLinkOAuth(url);
      }).then((h) => {
        appUrlHandle = h;
      });
    }

    return () => {
      listener.subscription.unsubscribe();
      if (appUrlHandle) appUrlHandle.remove();
    };
  }, []);

  async function cargarTodo(user) {
    setChecking(true);
    const [{ data: p }, { data: cfg }, { data: prefMkt }, { data: tycV11 }] = await Promise.all([
      supabase.from('perfiles').select('*').eq('id', user.id).single(),
      supabase
        .from('configuracion_puntos')
        .select('modo_programa, permitir_menores_13_17, minimo_puntos_canje, minimo_pesos_alcer_canje')
        .is('vigente_hasta', null)
        .single(),
      supabase.from('preferencias_marketing').select('acepta_marketing').eq('cliente_id', user.id).maybeSingle(),
      supabase
        .from('aceptaciones_legales')
        .select('id')
        .eq('cliente_id', user.id)
        .eq('tipo', 'tyc')
        .eq('version', '1.1')
        .maybeSingle(),
    ]);

    if (cfg) setConfigActiva(cfg);
    if (prefMkt) setAceptaMarketingPerfil(Boolean(prefMkt.acepta_marketing));

    if (p) {
      setPerfil(p);
      setObForm((prev) => ({ ...prev, nombre: p.nombre || '' }));
      setEditNombre(p.nombre || '');
      setEditLocalidad(p.localidad || '');
      setRequiereReaceptarTyc(Boolean(p.perfil_completo && p.estado_cuenta === 'activa' && !tycV11));

      if (p.perfil_completo && p.estado_cuenta === 'activa') {
        await Promise.all([refrescarPuntos(user.id), refrescarEstadoTutor()]);
      }
    }
    setChecking(false);
  }

  async function refrescarEstadoTutor() {
    const { data } = await supabase.rpc('cliente_estado_tutor');
    if (data) {
      setTutorEstado(data);
      if (data.tutor_email) setTutorNuevoEmail(data.tutor_email);
    }
  }

  function calcularEdadDesdeInput(fechaStr) {
    if (!fechaStr) return null;
    const hoy = new Date();
    const nac = new Date(`${fechaStr}T00:00:00`);
    if (Number.isNaN(nac.getTime())) return null;
    let edad = hoy.getFullYear() - nac.getFullYear();
    const m = hoy.getMonth() - nac.getMonth();
    if (m < 0 || (m === 0 && hoy.getDate() < nac.getDate())) edad--;
    return edad;
  }

  async function enviarEmailTutor(tutorEmail, tutorTelefono, nombreMenor) {
    const { data: { session: s } } = await supabase.auth.getSession();
    const resp = await fetch(`${API_BASE}/.netlify/functions/enviar-codigo-tutor`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${s?.access_token || ''}`,
      },
      body: JSON.stringify({
        tutor_email: tutorEmail,
        tutor_telefono: tutorTelefono || '',
        nombre_menor: nombreMenor,
      }),
    });
    return resp.json();
  }

  async function handleValidarCodigoTutor(e) {
    e.preventDefault();
    setTutorMsg({ type: '', text: '' });
    setTutorLoading(true);
    try {
      const { data, error } = await supabase.rpc('cliente_validar_codigo_tutor', {
        p_codigo: tutorCodigo.trim(),
      });
      if (error) throw error;
      if (!data?.ok) {
        const mapa = {
          codigo_incorrecto: `Código incorrecto. Te quedan ${data?.intentos_restantes ?? 0} intentos.`,
          codigo_expirado: 'El código venció. Pedí un reenvío al correo de tu tutor.',
          bloqueado_temporalmente: 'Demasiados intentos fallidos. Esperá 15 minutos.',
          sin_codigo_pendiente: 'No hay un código pendiente de validación.',
        };
        setTutorMsg({ type: 'error', text: mapa[data?.motivo] || 'No se pudo validar el código.' });
        return;
      }
      setTutorCodigo('');
      setTutorMsg({ type: 'success', text: '¡Autorización confirmada! Ya podés usar Alcer+ completo.' });
      await refrescarEstadoTutor();
      setTimeout(() => setShowTutorModal(false), 1500);
    } catch (err) {
      setTutorMsg({ type: 'error', text: err.message || 'Error al validar código.' });
    } finally {
      setTutorLoading(false);
    }
  }

  async function handleReenviarTutor() {
    setTutorMsg({ type: '', text: '' });
    setTutorLoading(true);
    try {
      const emailDestino = (tutorNuevoEmail || tutorEstado?.tutor_email || '').trim();
      const res = await enviarEmailTutor(emailDestino, '', perfil?.nombre || '');
      if (!res?.ok) {
        const mapa = {
          esperar_un_minuto: 'Esperá 1 minuto antes de reenviar otro correo.',
          limite_diario_alcanzado: 'Alcanzaste el límite de 5 envíos diarios.',
          email_tutor_igual_al_menor: 'El correo del tutor no puede ser igual al tuyo.',
          email_tutor_invalido: 'Ingresá un correo válido para el tutor.',
        };
        setTutorMsg({ type: 'error', text: mapa[res?.motivo] || 'No se pudo reenviar el código.' });
        return;
      }
      setTutorMsg({
        type: 'success',
        text: res.email_enviado
          ? `Enviamos un nuevo código de 6 dígitos a ${emailDestino}.`
          : 'Código generado (pendiente configurar Brevo para el envío real de email).',
      });
      await refrescarEstadoTutor();
    } catch (err) {
      setTutorMsg({ type: 'error', text: err.message || 'Error al reenviar correo.' });
    } finally {
      setTutorLoading(false);
    }
  }

  async function refrescarPuntos(userId) {
    const [{ data: res }, { data: movs }] = await Promise.all([
      supabase.rpc('cliente_obtener_resumen'),
      supabase
        .from('movimientos_puntos')
        .select('id, tipo, puntos, monto_centavos, motivo, unidad, created_at')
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
          previsualizarQr({ p_token: valor, p_codigo_corto: null });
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

  async function previsualizarQr(params) {
    setScanLoading(true);
    setScanMsg({ type: '', text: '' });
    try {
      const { data, error } = await supabase.rpc('cliente_consultar_qr', params);
      if (error) throw error;

      if (!data?.ok) {
        const mapa = {
          qr_invalido_o_expirado: 'El QR ya fue usado, venció o el código es incorrecto.',
          qr_modo_distinto: 'Este QR fue emitido en otra modalidad del programa. Pedile uno nuevo al cajero.',
          bloqueado_temporalmente: 'Demasiados intentos fallidos. Esperá 15 minutos antes de volver a intentar.',
          perfil_incompleto: 'Completá tu perfil antes de sumar.',
          cuenta_no_activa: 'Tu cuenta no está activa para acreditar.',
          tutor_plazo_vencido: 'Venció el plazo de 72 horas para validar a tu adulto responsable.',
        };
        setScanMsg({ type: 'error', text: mapa[data?.motivo] || 'QR inválido o vencido.' });
        return;
      }

      setQrPreview({
        ...data,
        params,
      });
    } catch (err) {
      setScanMsg({ type: 'error', text: err.message || 'Error al consultar el QR.' });
    } finally {
      setScanLoading(false);
      procesandoRef.current = false;
    }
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
          qr_modo_distinto: 'Este QR fue emitido en otra modalidad del programa. Pedile uno nuevo al cajero.',
          tope_diario_alcanzado: `Ya alcanzaste el tope diario de ${formatUnidad(data?.tope_diario || 0, 'pesos_alcer', { sufijoAlcer: true })} por hoy.`,
          bloqueado_temporalmente: 'Demasiados intentos fallidos. Esperá 15 minutos antes de volver a intentar.',
          perfil_incompleto: 'Completá tu perfil antes de sumar.',
          cuenta_no_activa: 'Tu cuenta no está activa para acreditar.',
          tutor_plazo_vencido: 'Venció el plazo de 72 horas para validar a tu adulto responsable.',
        };
        setScanMsg({ type: 'error', text: mapa[data?.motivo] || 'No se pudo acreditar el QR.' });
        setQrPreview(null);
        return;
      }

      if (navigator.vibrate) navigator.vibrate([80, 40, 80]);
      setCodigoManual('');
      setQrPreview(null);
      setShowScanModal(false);
      setExitoOverlay({
        puntos: data.puntos_acreditados,
        saldo: data.saldo_disponible,
        modo: data.modo_programa || configActiva?.modo_programa || 'puntos',
        topeParcial: Boolean(data.tope_parcial),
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
    if (IS_NATIVE_APP) {
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: NATIVE_REDIRECT_URL,
          skipBrowserRedirect: true,
        },
      });
      if (!error && data?.url) {
        await Browser.open({ url: data.url });
      }
      return;
    }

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
      const edadInput = calcularEdadDesdeInput(obForm.fecha_nacimiento);
      const pideTutor = configActiva?.permitir_menores_13_17 && edadInput != null && edadInput >= 13 && edadInput <= 17;

      if (pideTutor && (!obForm.tutor_email.trim() || !obForm.tutor_email.includes('@'))) {
        setObError('Ingresá un correo electrónico válido de tu madre, padre o adulto responsable.');
        setObLoading(false);
        return;
      }

      const { data, error } = await supabase.rpc('completar_onboarding', {
        p_nombre: obForm.nombre,
        p_fecha_nacimiento: obForm.fecha_nacimiento,
        p_genero: obForm.genero,
        p_localidad: obForm.localidad,
        p_version_tyc: '1.1',
        p_version_privacidad: '1.0',
        p_acepta_tyc: obForm.acepta_tyc,
        p_acepta_privacidad: obForm.acepta_privacidad,
      });
      if (error) throw error;

      if (!data?.ok) {
        const mensajes = {
          menor_13: 'El programa Alcer+ no está disponible para menores de 13 años.',
          cuenta_no_activa: 'Esta cuenta no está habilitada para operar en Alcer+.',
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

      if (data.requiere_tutor && obForm.tutor_email.trim()) {
        await enviarEmailTutor(obForm.tutor_email.trim(), obForm.tutor_telefono.trim(), obForm.nombre.trim());
      }

      if (obForm.acepta_marketing) {
        await supabase.rpc('cliente_actualizar_marketing', {
          p_acepta: true,
          p_origen: 'onboarding',
        });
      }

      // Disparar mail de bienvenida transaccional en segundo plano (no bloquea el alta)
      const { data: { session: curSess } } = await supabase.auth.getSession();
      if (curSess?.access_token) {
        fetch(`${API_BASE}/.netlify/functions/enviar-bienvenida`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${curSess.access_token}` },
        }).catch(() => {});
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
      await supabase.rpc('cliente_actualizar_marketing', {
        p_acepta: aceptaMarketingPerfil,
        p_origen: 'perfil',
      });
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

            {(() => {
              const edadActual = calcularEdadDesdeInput(obForm.fecha_nacimiento);
              if (configActiva?.permitir_menores_13_17 && edadActual != null && edadActual >= 13 && edadActual <= 17) {
                return (
                  <div style={{ background: 'var(--warn-bg)', padding: 14, borderRadius: 12, marginBottom: 14, textAlign: 'left' }}>
                    <div style={{ fontWeight: 800, color: 'var(--warn)', marginBottom: 6 }}>
                      Autorización de adulto responsable (13 a 17 años)
                    </div>
                    <p style={{ margin: '0 0 10px', fontSize: '0.84rem', color: 'var(--text)' }}>
                      Enviaremos un código de 6 dígitos al correo de tu madre, padre o tutor. Tenés 72 horas para ingresarlo.
                    </p>
                    <div className="field" style={{ marginBottom: 10 }}>
                      <label>Email del adulto responsable</label>
                      <input
                        type="email"
                        placeholder="madre.padre@gmail.com"
                        value={obForm.tutor_email}
                        onChange={(e) => setObForm({ ...obForm, tutor_email: e.target.value })}
                        required
                      />
                    </div>
                    <div className="field" style={{ marginBottom: 0 }}>
                      <label>Teléfono del adulto responsable (opcional)</label>
                      <input
                        type="tel"
                        placeholder="Ej: 2355 123456"
                        value={obForm.tutor_telefono}
                        onChange={(e) => setObForm({ ...obForm, tutor_telefono: e.target.value })}
                      />
                    </div>
                  </div>
                );
              }
              return null;
            })()}

            <label className="checkbox-row" style={{ marginTop: 14 }}>
              <input
                type="checkbox"
                checked={obForm.acepta_tyc}
                onChange={(e) => setObForm({ ...obForm, acepta_tyc: e.target.checked })}
                required
              />
              <span>
                Acepto los{' '}
                <button
                  type="button"
                  onClick={() => setLegalModalTipo('tyc')}
                  style={{ background: 'none', border: 'none', padding: 0, color: 'var(--alcer-blue)', textDecoration: 'underline', fontWeight: 700 }}
                >
                  Términos y Condiciones
                </button>{' '}
                del programa de fidelización Alcer+ (v1.1).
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
                Acepto la{' '}
                <button
                  type="button"
                  onClick={() => setLegalModalTipo('privacidad')}
                  style={{ background: 'none', border: 'none', padding: 0, color: 'var(--alcer-blue)', textDecoration: 'underline', fontWeight: 700 }}
                >
                  Política de Privacidad
                </button>{' '}
                y el tratamiento de mis datos personales (v1.0).
              </span>
            </label>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={obForm.acepta_marketing}
                onChange={(e) => setObForm({ ...obForm, acepta_marketing: e.target.checked })}
              />
              <span>
                Quiero recibir ofertas, beneficios y novedades de Supermercado Alcer por email <em>(opcional)</em>.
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
        <LegalModal tipo={legalModalTipo} onClose={() => setLegalModalTipo(null)} />

      {/* Reaceptación de Términos y Condiciones v1.1 para clientes ya registrados */}
      {requiereReaceptarTyc && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.6)',
            zIndex: 55,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <div className="card" style={{ width: '100%', maxWidth: 420 }}>
            <h3 style={{ margin: '0 0 8px', color: 'var(--alcer-blue)' }}>Actualización de Términos (v1.1)</h3>
            <p style={{ margin: '0 0 12px', fontSize: '0.9rem', color: 'var(--text-muted)' }}>
              Actualizamos los Términos y Condiciones de Alcer+ para incluir la modalidad de Pesos Alcer ($ Alcer) además del Sistema de Puntos.
            </p>
            <button
              type="button"
              className="btn btn-outline btn-full"
              style={{ marginBottom: 10 }}
              onClick={() => setLegalModalTipo('tyc')}
            >
              Leer Términos y Condiciones (v1.1)
            </button>
            <button
              type="button"
              className="btn btn-primary btn-full btn-lg"
              disabled={reaceptandoTyc}
              onClick={async () => {
                setReaceptandoTyc(true);
                const { error } = await supabase.rpc('cliente_aceptar_tyc', { p_version: '1.1' });
                setReaceptandoTyc(false);
                if (!error) setRequiereReaceptarTyc(false);
              }}
            >
              {reaceptandoTyc ? 'Guardando...' : 'Aceptar y continuar'}
            </button>
          </div>
        </div>
      )}
      </div>
    );
  }

  // 3.5) Cuenta bloqueada tras vencer las 72 hs sin validar tutor (no pierde puntos)
  if (tutorEstado?.requiere_tutor && tutorEstado?.bloqueado_por_plazo) {
    return (
      <div className="page-center">
        <div className="card login-card" style={{ maxWidth: 450 }}>
          <img src="/alcer-logo.jpg" alt="Alcer" className="brand-logo" />
          <h2 style={{ color: 'var(--alcer-blue)', margin: '14px 0 6px' }}>Validación de tutor pendiente</h2>
          <p style={{ color: 'var(--text-muted)', fontSize: '0.92rem' }}>
            Pasaron las 72 horas sin confirmar la autorización de tu adulto responsable. Tus{' '}
            <strong>{formatPuntos(resumen.puntos_disponibles)} pts</strong> siguen guardados: ingresá el código enviado a{' '}
            <strong>{tutorEstado.tutor_email}</strong> para desbloquear la app.
          </p>
          {tutorMsg.text && (
            <div className={`alert ${tutorMsg.type === 'success' ? 'alert-success' : 'alert-error'}`}>
              {tutorMsg.text}
            </div>
          )}
          <form onSubmit={handleValidarCodigoTutor}>
            <div className="field">
              <label>Código de 6 dígitos</label>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                placeholder="123456"
                value={tutorCodigo}
                onChange={(e) => setTutorCodigo(e.target.value.replace(/\D/g, ''))}
                style={{ textAlign: 'center', fontSize: '1.4rem', letterSpacing: '0.2em', fontWeight: 800 }}
                required
              />
            </div>
            <button type="submit" className="btn btn-primary btn-full btn-lg" disabled={tutorLoading}>
              {tutorLoading ? 'Validando...' : 'Desbloquear cuenta'}
            </button>
          </form>
          <div className="field" style={{ marginTop: 16 }}>
            <label>¿No llegó o querés corregir el correo del tutor?</label>
            <input
              type="email"
              value={tutorNuevoEmail}
              onChange={(e) => setTutorNuevoEmail(e.target.value)}
            />
          </div>
          <button type="button" className="btn btn-outline btn-full" disabled={tutorLoading} onClick={handleReenviarTutor}>
            Reenviar nuevo código
          </button>
          <button type="button" className="btn btn-outline btn-full" style={{ marginTop: 8 }} onClick={handleLogout}>
            Cerrar sesión
          </button>
        </div>
      </div>
    );
  }

  const modoPrograma = configActiva?.modo_programa || 'puntos';
  const esPesosAlcer = modoPrograma === 'pesos_alcer';

  // 4) App principal del cliente
  return (
    <div className={tab === 'movimientos' ? 'cliente-shell-locked' : undefined}>
      {exitoOverlay && (
        <div className="feedback-overlay" onClick={() => setExitoOverlay(null)}>
          <CheckCircle2 size={76} />
          <h1>{formatUnidad(exitoOverlay.puntos, exitoOverlay.modo || modoPrograma, { conSigno: true, sufijoAlcer: true })}</h1>
          <p style={{ fontSize: '1.15rem', fontWeight: 700 }}>
            {exitoOverlay.modo === 'pesos_alcer'
              ? `¡Pesos Alcer sumados! Tu saldo actual es ${formatUnidad(exitoOverlay.saldo, 'pesos_alcer')}`
              : `¡Puntos sumados! Tu saldo actual es ${formatPuntos(exitoOverlay.saldo)} pts`}
          </p>
          {exitoOverlay.topeParcial && (
            <p style={{ fontSize: '0.92rem', opacity: 0.92, marginTop: 4 }}>
              Se acreditó hasta completar el tope diario vigente.
            </p>
          )}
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

      <main className={tab === 'movimientos' ? 'container-mobile container-mobile-locked' : 'container-mobile'}>
        <IosInstallBanner />
        {tutorEstado?.requiere_tutor && tutorEstado?.estado === 'pendiente' && !tutorEstado?.bloqueado_por_plazo && (
          <div className="alert alert-warn" style={{ display: 'flex', flexDirection: 'column', gap: 8, flexShrink: 0 }}>
            <div>
              <strong>Validación de tutor pendiente:</strong> te quedan{' '}
              <strong>{tutorEstado.horas_restantes ?? 0} hs</strong> para ingresar el código enviado a{' '}
              <strong>{tutorEstado.tutor_email}</strong>. Podés sumar puntos, pero los canjes se habilitan al validar.
            </div>
            <button type="button" className="btn btn-blue" style={{ padding: '8px 12px', fontSize: '0.88rem' }} onClick={() => setShowTutorModal(true)}>
              Ingresar código o reenviar mail
            </button>
          </div>
        )}

        <div className="saldo-card">
          <div className="saldo-label">{esPesosAlcer ? 'Tus pesos disponibles' : 'Tus puntos disponibles'}</div>
          <div className="saldo-valor">{formatUnidad(resumen.puntos_disponibles, modoPrograma)}</div>
          {resumen.proximo_vencimiento_puntos > 0 && (
            <div className="saldo-sub">
              Próximo vencimiento: {formatUnidad(resumen.proximo_vencimiento_puntos, modoPrograma)} el{' '}
              {formatFechaCorta(resumen.proximo_vencimiento_fecha)}
            </div>
          )}
        </div>

        {tab === 'movimientos' && (
          <>
            <PromosPortadaCard />
            <div className="card movimientos-card">
              <h2 style={{ margin: '0 0 8px', color: 'var(--alcer-blue)', fontSize: '1.1rem', flexShrink: 0 }}>
                Mis movimientos
              </h2>
              <div className="movimientos-scroll">
                {movimientos.length === 0 ? (
                  <p style={{ color: 'var(--text-muted)', margin: 0 }}>
                    Todavía no tenés movimientos. Tocá el botón naranja <strong>Escanear</strong> abajo para sumar tu primera compra.
                  </p>
                ) : (
                  movimientos.map((m) => (
                    <div key={m.id} className="mov-item">
                      <div>
                        <div style={{ fontWeight: 700, fontSize: '0.95rem' }}>
                          {TIPO_MOVIMIENTO_LABEL[m.tipo] || m.tipo}
                        </div>
                        <small style={{ color: 'var(--text-muted)' }}>
                          {formatFechaHora(m.created_at)}
                          {m.monto_centavos ? ` · ${formatPesosDesdeCentavos(m.monto_centavos)}` : ''}
                          {m.motivo && m.tipo === 'compra_caja' ? ` · ${m.motivo}` : ''}
                        </small>
                      </div>
                      <div className={m.puntos >= 0 ? 'mov-pts-pos' : 'mov-pts-neg'}>
                        {formatUnidad(m.puntos, m.unidad || modoPrograma, { conSigno: true })}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </>
        )}

        {tab === 'beneficios' && perfil && (
          esPesosAlcer ? (
            <ClienteUsarPesosTab
              perfil={perfil}
              resumen={resumen}
              configActiva={configActiva}
              tutorEstado={tutorEstado}
              onActualizado={() => session?.user && refrescarPuntos(session.user.id)}
            />
          ) : (
            <ClienteBeneficiosTab
              perfil={perfil}
              resumen={resumen}
              configActiva={configActiva}
              tutorEstado={tutorEstado}
              onActualizado={() => session?.user && refrescarPuntos(session.user.id)}
            />
          )
        )}
      </main>

      {/* Modal de validación de tutor dentro de las 72 hs */}
      {showTutorModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.5)',
            zIndex: 45,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <div className="card" style={{ width: '100%', maxWidth: 420 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <h3 style={{ margin: 0, color: 'var(--alcer-blue)' }}>Validar adulto responsable</h3>
              <button className="btn btn-outline" style={{ padding: 6 }} onClick={() => setShowTutorModal(false)}>
                <X size={18} />
              </button>
            </div>
            {tutorMsg.text && (
              <div className={`alert ${tutorMsg.type === 'success' ? 'alert-success' : 'alert-error'}`}>
                {tutorMsg.text}
              </div>
            )}
            <form onSubmit={handleValidarCodigoTutor}>
              <div className="field">
                <label>Código de 6 dígitos enviado al tutor</label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="123456"
                  value={tutorCodigo}
                  onChange={(e) => setTutorCodigo(e.target.value.replace(/\D/g, ''))}
                  style={{ textAlign: 'center', fontSize: '1.35rem', letterSpacing: '0.2em', fontWeight: 800 }}
                  required
                />
              </div>
              <button type="submit" className="btn btn-primary btn-full" disabled={tutorLoading}>
                {tutorLoading ? 'Validando...' : 'Confirmar código'}
              </button>
            </form>
            <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '16px 0' }} />
            <div className="field">
              <label>Correo del tutor (podés corregirlo si hubo error)</label>
              <input type="email" value={tutorNuevoEmail} onChange={(e) => setTutorNuevoEmail(e.target.value)} />
            </div>
            <button type="button" className="btn btn-outline btn-full" disabled={tutorLoading} onClick={handleReenviarTutor}>
              Reenviar correo con código
            </button>
          </div>
        </div>
      )}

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

              <label className="checkbox-row" style={{ marginBottom: 14 }}>
                <input
                  type="checkbox"
                  checked={aceptaMarketingPerfil}
                  onChange={(e) => setAceptaMarketingPerfil(e.target.checked)}
                />
                <span>Recibir novedades y beneficios por email</span>
              </label>

              <button type="submit" className="btn btn-blue btn-full" style={{ marginBottom: 10 }}>
                Guardar cambios
              </button>
            </form>

            <div style={{ display: 'flex', justifyContent: 'center', gap: 14, margin: '8px 0 12px', fontSize: '0.84rem' }}>
              <button
                type="button"
                onClick={() => setLegalModalTipo('tyc')}
                style={{ background: 'none', border: 'none', color: 'var(--alcer-blue)', textDecoration: 'underline', padding: 0 }}
              >
                Términos y Condiciones
              </button>
              <button
                type="button"
                onClick={() => setLegalModalTipo('privacidad')}
                style={{ background: 'none', border: 'none', color: 'var(--alcer-blue)', textDecoration: 'underline', padding: 0 }}
              >
                Política de Privacidad
              </button>
            </div>

            <button type="button" className="btn btn-outline btn-full" onClick={handleLogout}>
              <LogOut size={16} /> Cerrar sesión
            </button>
          </div>
        </div>
      )}

      <LegalModal tipo={legalModalTipo} onClose={() => setLegalModalTipo(null)} />

      {/* Reaceptación de Términos y Condiciones v1.1 para clientes ya registrados */}
      {requiereReaceptarTyc && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.6)',
            zIndex: 55,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <div className="card" style={{ width: '100%', maxWidth: 420 }}>
            <h3 style={{ margin: '0 0 8px', color: 'var(--alcer-blue)' }}>Actualización de Términos (v1.1)</h3>
            <p style={{ margin: '0 0 12px', fontSize: '0.9rem', color: 'var(--text-muted)' }}>
              Actualizamos los Términos y Condiciones de Alcer+ para incluir la modalidad de Pesos Alcer ($ Alcer) además del Sistema de Puntos.
            </p>
            <button
              type="button"
              className="btn btn-outline btn-full"
              style={{ marginBottom: 10 }}
              onClick={() => setLegalModalTipo('tyc')}
            >
              Leer Términos y Condiciones (v1.1)
            </button>
            <button
              type="button"
              className="btn btn-primary btn-full btn-lg"
              disabled={reaceptandoTyc}
              onClick={async () => {
                setReaceptandoTyc(true);
                const { error } = await supabase.rpc('cliente_aceptar_tyc', { p_version: '1.1' });
                setReaceptandoTyc(false);
                if (!error) setRequiereReaceptarTyc(false);
              }}
            >
              {reaceptandoTyc ? 'Guardando...' : 'Aceptar y continuar'}
            </button>
          </div>
        </div>
      )}

      {/* Modal de Sumar puntos (escáner QR + código corto de 8 letras) */}
      {showScanModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.58)',
            zIndex: 48,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <div className="card" style={{ width: '100%', maxWidth: 420, maxHeight: '90dvh', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <h3 style={{ margin: 0, color: 'var(--alcer-blue)', display: 'flex', alignItems: 'center', gap: 8 }}>
                <QrCode size={20} color="var(--alcer-orange)" /> Sumar puntos
              </h3>
              <button
                type="button"
                className="btn btn-outline"
                style={{ padding: 6 }}
                onClick={() => {
                  detenerCamara();
                  setQrPreview(null);
                  setShowScanModal(false);
                }}
              >
                <X size={18} />
              </button>
            </div>

            {scanMsg.text && (
              <div className={`alert ${scanMsg.type === 'error' ? 'alert-error' : 'alert-success'}`}>
                {scanMsg.text}
              </div>
            )}

            {qrPreview ? (
              <div style={{ border: '2px solid var(--alcer-blue)', borderRadius: 16, padding: 16, textAlign: 'center' }}>
                <div className="topbar-badge" style={{ display: 'inline-block', marginBottom: 6 }}>
                  Resumen de compra · {qrPreview.caja_nombre}
                </div>
                <p style={{ margin: '4px 0', color: 'var(--text-muted)', fontSize: '0.95rem' }}>
                  Compra por <strong style={{ color: 'var(--text)', fontSize: '1.15rem' }}>{formatPesosDesdeCentavos(qrPreview.monto_centavos)}</strong>
                </p>
                <div style={{ fontSize: '1.8rem', fontWeight: 900, color: 'var(--alcer-orange)', margin: '6px 0 14px' }}>
                  {formatUnidad(qrPreview.puntos_calculados, qrPreview.modo_programa || modoPrograma, { conSigno: true, sufijoAlcer: true })}
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-full btn-lg"
                  disabled={scanLoading}
                  onClick={() => acreditar(qrPreview.params)}
                >
                  <CheckCircle2 size={20} />
                  {scanLoading ? 'Acreditando...' : esPesosAlcer ? 'Confirmar y sumar pesos' : 'Confirmar y sumar puntos'}
                </button>
                <button
                  type="button"
                  className="btn btn-outline btn-full"
                  style={{ marginTop: 8 }}
                  disabled={scanLoading}
                  onClick={() => setQrPreview(null)}
                >
                  Cancelar
                </button>
              </div>
            ) : (
              <>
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
                    <Camera size={20} />
                    Abrir cámara para escanear QR
                  </button>
                )}

                <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '16px 0 12px' }} />

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (codigoManual.trim()) {
                      previsualizarQr({ p_token: null, p_codigo_corto: codigoManual.trim() });
                    }
                  }}
                >
                  <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-muted)', marginBottom: 6 }}>
                    ¿Sin cámara? Ingresá el código de 8 letras
                  </label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      type="text"
                      maxLength={10}
                      placeholder="AB3K9P2M"
                      value={codigoManual}
                      onChange={(e) => setCodigoManual(e.target.value.toUpperCase())}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        padding: '10px 12px',
                        border: '1.5px solid var(--border)',
                        borderRadius: 10,
                        textTransform: 'uppercase',
                        letterSpacing: '0.1em',
                        fontWeight: 700,
                      }}
                    />
                    <button
                      type="submit"
                      className="btn btn-blue"
                      style={{ padding: '10px 14px', whiteSpace: 'nowrap' }}
                      disabled={scanLoading || codigoManual.trim().length < 6}
                    >
                      <KeyRound size={16} />
                      {scanLoading ? '...' : 'Sumar'}
                    </button>
                  </div>
                </form>
              </>
            )}
          </div>
        </div>
      )}

      {/* Barra inferior flotante estilo cápsula con botón QR destacado */}
      <nav className="bottom-nav">
        <button
          className={`bottom-nav-btn ${tab === 'movimientos' ? 'active' : ''}`}
          onClick={() => setTab('movimientos')}
        >
          <History size={21} />
          Movimientos
        </button>
        <button
          type="button"
          className="bottom-nav-qr"
          onClick={() => {
            setScanMsg({ type: '', text: '' });
            setQrPreview(null);
            setShowScanModal(true);
            setCamaraActiva(true);
          }}
        >
          <QrCode size={23} />
          Escanear
        </button>
        <button
          className={`bottom-nav-btn ${tab === 'beneficios' ? 'active' : ''}`}
          onClick={() => setTab('beneficios')}
        >
          {esPesosAlcer ? <Wallet size={21} /> : <Gift size={21} />}
          {esPesosAlcer ? 'Usar pesos' : 'Beneficios'}
        </button>
      </nav>
    </div>
  );
}
