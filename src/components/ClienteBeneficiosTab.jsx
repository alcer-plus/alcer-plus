import { useEffect, useState } from 'react';
import { CheckCircle2, Gift, Tag, XCircle } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { formatPuntos } from '../lib/format';

export default function ClienteBeneficiosTab({
  perfil,
  resumen,
  configActiva,
  tutorEstado,
  onActualizado,
}) {
  const [beneficios, setBeneficios] = useState([]);
  const [canjeActivo, setCanjeActivo] = useState(null);
  const [segundos, setSegundos] = useState(0);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [msg, setMsg] = useState({ type: '', text: '' });
  const [validadoOverlay, setValidadoOverlay] = useState(null);

  const edad = (() => {
    if (!perfil?.fecha_nacimiento) return 18;
    const hoy = new Date();
    const nac = new Date(`${perfil.fecha_nacimiento}T00:00:00`);
    let e = hoy.getFullYear() - nac.getFullYear();
    const m = hoy.getMonth() - nac.getMonth();
    if (m < 0 || (m === 0 && hoy.getDate() < nac.getDate())) e--;
    return e;
  })();

  useEffect(() => {
    cargar();
  }, [perfil?.id]);

  async function cargar() {
    setLoading(true);
    const [{ data: bens }, { data: reservado }] = await Promise.all([
      supabase
        .from('beneficios')
        .select('*')
        .eq('activo', true)
        .order('puntos_requeridos', { ascending: true }),
      supabase
        .from('canjes')
        .select('*')
        .eq('cliente_id', perfil.id)
        .eq('estado', 'reservado')
        .gt('expira_en', new Date().toISOString())
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    const filtrados = (bens || []).filter((b) => !(b.solo_mayores_18 && edad < 18));
    setBeneficios(filtrados);

    if (reservado) {
      setCanjeActivo(reservado);
    } else {
      setCanjeActivo(null);
    }
    setLoading(false);
  }

  // Realtime: detectar cuando el cajero valida el canje
  useEffect(() => {
    if (!canjeActivo?.id) return;
    const channel = supabase
      .channel(`cliente-canje-${canjeActivo.id}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'canjes',
          filter: `id=eq.${canjeActivo.id}`,
        },
        (payload) => {
          const row = payload.new;
          if (row.estado === 'validado') {
            if (navigator.vibrate) navigator.vibrate([100, 50, 100]);
            setValidadoOverlay({
              titulo: row.snapshot_titulo,
              puntos: row.puntos_usados,
            });
            setCanjeActivo(null);
            onActualizado();
            setTimeout(() => setValidadoOverlay(null), 3500);
          }
        }
      )
      .subscribe();
    return () => supabase.removeChannel(channel);
  }, [canjeActivo?.id]);

  // Cuenta regresiva de reserva
  useEffect(() => {
    if (!canjeActivo?.expira_en) {
      setSegundos(0);
      return;
    }
    const tick = () => {
      const diff = Math.max(0, Math.floor((new Date(canjeActivo.expira_en).getTime() - Date.now()) / 1000));
      setSegundos(diff);
      if (diff === 0) {
        setCanjeActivo(null);
        onActualizado();
      }
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [canjeActivo?.expira_en]);

  async function handleReservar(ben) {
    setMsg({ type: '', text: '' });
    setActionLoading(true);
    try {
      const { data, error } = await supabase.rpc('cliente_reservar_canje', {
        p_beneficio_id: ben.id,
      });
      if (error) throw error;
      if (!data?.ok) {
        const mapa = {
          requiere_validacion_tutor: 'Necesitás validar el código de tu adulto responsable para poder canjear.',
          no_alcanza_minimo_canje: `Necesitás al menos ${formatPuntos(data?.minimo_requerido)} pts para habilitar canjes.`,
          saldo_insuficiente: 'Todavía no te alcanzan los puntos para este beneficio.',
          sin_stock: 'Este premio se quedó sin stock por el momento.',
          solo_mayores_18: 'Este beneficio es exclusivo para mayores de 18 años.',
        };
        setMsg({ type: 'error', text: mapa[data?.motivo] || 'No se pudo iniciar el canje.' });
        return;
      }
      setCanjeActivo(data);
      await onActualizado();
    } catch (err) {
      setMsg({ type: 'error', text: err.message || 'Error al reservar canje.' });
    } finally {
      setActionLoading(false);
    }
  }

  async function handleCancelar() {
    if (!canjeActivo) return;
    setActionLoading(true);
    try {
      await supabase.rpc('cliente_cancelar_canje', { p_canje_id: canjeActivo.id });
      setCanjeActivo(null);
      await Promise.all([cargar(), onActualizado()]);
    } finally {
      setActionLoading(false);
    }
  }

  const mm = String(Math.floor(segundos / 60)).padStart(2, '0');
  const ss = String(segundos % 60).padStart(2, '0');
  const minimoCanje = Number(configActiva?.minimo_puntos_canje || 0);
  const tutorPendiente = tutorEstado?.requiere_tutor && tutorEstado?.estado !== 'aprobada';

  return (
    <div>
      {validadoOverlay && (
        <div className="feedback-overlay" onClick={() => setValidadoOverlay(null)}>
          <CheckCircle2 size={76} />
          <h1>¡Canje confirmado!</h1>
          <p style={{ fontSize: '1.15rem', fontWeight: 700 }}>
            {validadoOverlay.titulo} (-{formatPuntos(validadoOverlay.puntos)} pts)
          </p>
        </div>
      )}

      {canjeActivo ? (
        <div className="card qr-panel" style={{ marginBottom: 16 }}>
          <div className="topbar-badge" style={{ display: 'inline-block', marginBottom: 8 }}>
            Solicitud enviada a caja
          </div>
          <h2 style={{ margin: '6px 0', color: 'var(--alcer-blue)' }}>{canjeActivo.snapshot_titulo}</h2>
          <div style={{ color: 'var(--alcer-orange)', fontWeight: 900, fontSize: '1.15rem', marginBottom: 10 }}>
            {formatPuntos(canjeActivo.puntos_usados)} pts reservados
          </div>
          <p style={{ margin: '0 0 12px', color: 'var(--text-muted)', fontSize: '0.92rem' }}>
            Avisale al cajero tu nombre (<strong>{perfil?.nombre}</strong>) para que acepte tu canje en pantalla.
          </p>
          <div>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
              Código de verificación
            </div>
            <div className="codigo-corto">{canjeActivo.codigo_corto}</div>
          </div>
          <div style={{ marginTop: 14, fontWeight: 700, color: segundos <= 60 ? 'var(--danger)' : 'var(--text-muted)' }}>
            Esperando confirmación en caja · Vence en {mm}:{ss}
          </div>
          <button
            type="button"
            className="btn btn-outline"
            style={{ marginTop: 14 }}
            disabled={actionLoading}
            onClick={handleCancelar}
          >
            <XCircle size={16} /> Cancelar y devolver puntos
          </button>
        </div>
      ) : (
        <div className="card">
          <h2 style={{ margin: '0 0 8px', color: 'var(--alcer-blue)', fontSize: '1.2rem' }}>
            Ofertas y Catálogo
          </h2>

          {minimoCanje > 0 && Number(resumen.puntos_disponibles) < minimoCanje && (
            <div className="alert alert-warn">
              Los canjes se habilitan a partir de <strong>{formatPuntos(minimoCanje)} pts</strong> acumulados.
            </div>
          )}

          {tutorPendiente && (
            <div className="alert alert-warn">
              Validá el código de tu adulto responsable para habilitar canjes.
            </div>
          )}

          {msg.text && <div className="alert alert-error">{msg.text}</div>}

          {loading ? (
            <div className="spinner" />
          ) : beneficios.length === 0 ? (
            <p style={{ color: 'var(--text-muted)', margin: 0 }}>
              Todavía no hay ofertas ni premios publicados. ¡Seguí sumando puntos!
            </p>
          ) : (
            beneficios.map((b) => {
              const disp = Number(resumen.puntos_disponibles || 0);
              const req = Number(b.puntos_requeridos);
              const progreso = Math.min(100, Math.round((disp / req) * 100));
              const faltan = Math.max(0, req - disp);
              const sinStock = b.stock !== null && b.stock <= 0;
              const puede = !sinStock && !tutorPendiente && disp >= req && disp >= minimoCanje;

              return (
                <div
                  key={b.id}
                  style={{
                    border: '1.5px solid var(--border)',
                    borderRadius: 14,
                    padding: 14,
                    marginBottom: 12,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                      {b.imagen_url && (
                        <img
                          src={b.imagen_url}
                          alt={b.titulo}
                          style={{
                            width: 68,
                            height: 68,
                            objectFit: 'cover',
                            borderRadius: 12,
                            border: '1px solid var(--border)',
                            flexShrink: 0,
                          }}
                        />
                      )}
                      <div>
                        <div style={{ fontWeight: 800, color: 'var(--alcer-blue)', display: 'flex', alignItems: 'center', gap: 6 }}>
                          {b.tipo === 'oferta_descuento' ? <Tag size={16} color="var(--alcer-orange)" /> : <Gift size={16} color="var(--alcer-blue)" />}
                          {b.titulo}
                        </div>
                        {b.descripcion && (
                          <small style={{ color: 'var(--text-muted)', display: 'block', marginTop: 2 }}>
                            {b.descripcion}
                          </small>
                        )}
                      </div>
                    </div>
                    <span style={{ fontWeight: 900, color: 'var(--alcer-orange)', whiteSpace: 'nowrap' }}>
                      {formatPuntos(req)} pts
                    </span>
                  </div>

                  {/* Barra de progreso */}
                  <div style={{ height: 8, background: '#E2E8F0', borderRadius: 999, margin: '10px 0 6px', overflow: 'hidden' }}>
                    <div
                      style={{
                        width: `${progreso}%`,
                        height: '100%',
                        background: puede ? 'var(--success)' : 'var(--alcer-orange)',
                      }}
                    />
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <small style={{ color: 'var(--text-muted)' }}>
                      {sinStock
                        ? 'Sin stock'
                        : faltan > 0
                        ? `Te faltan ${formatPuntos(faltan)} pts`
                        : b.stock != null
                        ? `¡Disponible! (quedan ${b.stock})`
                        : '¡Ya podés canjearlo!'}
                    </small>
                    <button
                      type="button"
                      className="btn btn-primary"
                      style={{ padding: '8px 14px', fontSize: '0.88rem' }}
                      disabled={!puede || actionLoading}
                      onClick={() => handleReservar(b)}
                    >
                      Canjear
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
