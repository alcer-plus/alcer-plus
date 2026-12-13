import { useEffect, useState } from 'react';
import { CheckCircle2, Clock, Store, Wallet, X, XCircle } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { formatUnidad } from '../lib/format';

export default function ClienteUsarPesosTab({ perfil, resumen, configActiva, tutorEstado, onActualizado }) {
  const [monto, setMonto] = useState('');
  const [cajas, setCajas] = useState([]);
  const [montoParaCaja, setMontoParaCaja] = useState(null);
  const [reservaActiva, setReservaActiva] = useState(null);
  const [loading, setLoading] = useState(true);
  const [procesando, setProcesando] = useState(false);
  const [msg, setMsg] = useState({ type: '', text: '' });
  const [canjeConfirmado, setCanjeConfirmado] = useState(null);

  const disponible = Number(resumen?.puntos_disponibles || 0);
  const minimo = Number(configActiva?.minimo_pesos_alcer_canje || 0);

  useEffect(() => {
    cargarReservaActiva();
  }, [perfil?.id]);

  // Suscripción en vivo para detectar cuando el cajero acepta o expira el canje
  useEffect(() => {
    if (!perfil?.id) return;
    const channel = supabase
      .channel(`cliente-canje-pa-${perfil.id}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'canjes',
          filter: `cliente_id=eq.${perfil.id}`,
        },
        (payload) => {
          const row = payload.new;
          if (row.estado === 'validado') {
            setCanjeConfirmado({ titulo: row.snapshot_titulo, monto: row.puntos_usados });
            setReservaActiva(null);
            if (onActualizado) onActualizado();
            setTimeout(() => setCanjeConfirmado(null), 3500);
          } else if (row.estado === 'cancelado' || row.estado === 'expirado') {
            setReservaActiva(null);
            if (onActualizado) onActualizado();
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [perfil?.id]);

  async function cargarReservaActiva() {
    setLoading(true);
    const [{ data }, { data: cajasData }] = await Promise.all([
      supabase
        .from('canjes')
        .select('id, caja_destino_id, snapshot_titulo, snapshot_tipo, puntos_usados, codigo_corto, expira_en, estado')
        .eq('cliente_id', perfil.id)
        .eq('estado', 'reservado')
        .gt('expira_en', new Date().toISOString())
        .order('created_at', { ascending: false })
        .limit(1),
      supabase.rpc('listar_cajas_activas'),
    ]);

    const listaCajas = cajasData || [];
    setCajas(listaCajas);

    const row = data?.[0] || null;
    if (row) {
      const cajaEncontrada = listaCajas.find((c) => c.id === row.caja_destino_id);
      setReservaActiva({
        ...row,
        caja_destino_nombre: cajaEncontrada?.nombre || null,
      });
    } else {
      setReservaActiva(null);
    }
    setLoading(false);
  }

  function abrirSelectorCaja(e) {
    e.preventDefault();
    setMsg({ type: '', text: '' });
    const valor = parseInt(monto, 10);
    if (!valor || valor <= 0) {
      setMsg({ type: 'error', text: 'Ingresá un monto válido en pesos.' });
      return;
    }
    setMontoParaCaja(valor);
  }

  async function confirmarSolicitudEnCaja(valor, cajaElegida) {
    setMontoParaCaja(null);
    setProcesando(true);
    setMsg({ type: '', text: '' });
    try {
      const { data, error } = await supabase.rpc('cliente_reservar_pesos_alcer', {
        p_monto_pesos: valor,
        p_caja_destino_id: cajaElegida?.id || null,
      });
      if (error) throw error;
      if (!data?.ok) {
        const mapa = {
          ya_tenes_canje_pendiente: 'Ya tenés una solicitud de canje pendiente en caja. Cancelala o esperá a que se confirme.',
          caja_invalida: 'La caja seleccionada no está activa. Elegí otra caja.',
          menor_13: 'Tu cuenta no está habilitada para realizar canjes.',
          requiere_18_mas: 'Por el momento los canjes están habilitados solo para mayores de 18 años.',
          no_alcanza_minimo_canje: `El monto mínimo para canjear es ${formatUnidad(data?.minimo_requerido || minimo, 'pesos_alcer')}.`,
          saldo_insuficiente: 'No tenés suficiente saldo disponible para ese monto.',
          requiere_validacion_tutor: 'Necesitás que tu adulto responsable apruebe tu cuenta antes de canjear.',
          modo_no_habilitado: 'Esta modalidad no está activa en este momento.',
          cuenta_no_habilitada: 'Tu cuenta no está habilitada para realizar canjes.',
        };
        setMsg({ type: 'error', text: mapa[data?.motivo] || 'No se pudo solicitar el canje.' });
        if (data?.motivo === 'ya_tenes_canje_pendiente') await cargarReservaActiva();
        return;
      }

      setMonto('');
      setReservaActiva({
        id: data.id,
        caja_destino_id: data.caja_destino_id,
        caja_destino_nombre: data.caja_destino_nombre || cajaElegida?.nombre || null,
        snapshot_titulo: data.snapshot_titulo,
        puntos_usados: data.monto_pesos,
        codigo_corto: data.codigo_corto,
        expira_en: data.expira_en,
      });
      if (onActualizado) onActualizado();
    } catch (err) {
      setMsg({ type: 'error', text: err.message || 'Error al solicitar el canje.' });
    } finally {
      setProcesando(false);
    }
  }

  async function handleCancelar() {
    if (!reservaActiva) return;
    setProcesando(true);
    setMsg({ type: '', text: '' });
    try {
      const { data, error } = await supabase.rpc('cliente_cancelar_canje', {
        p_canje_id: reservaActiva.id,
      });
      if (error) throw error;
      if (!data?.ok) {
        setMsg({
          type: 'error',
          text: data?.motivo === 'canje_no_encontrado'
            ? 'Esta solicitud ya fue procesada o expiró.'
            : 'No se pudo cancelar la solicitud. Intentá nuevamente.',
        });
        await cargarReservaActiva();
        if (onActualizado) onActualizado();
        return;
      }
      setReservaActiva(null);
      setMsg({ type: 'success', text: 'Canje cancelado. Tus Pesos Alcer volvieron a estar disponibles.' });
      if (onActualizado) onActualizado();
    } catch (err) {
      setMsg({ type: 'error', text: err.message || 'Error al cancelar. Verificá tu conexión.' });
    } finally {
      setProcesando(false);
    }
  }

  if (loading) return <div className="spinner" />;

  const tutorPendiente = tutorEstado?.requiere_tutor && tutorEstado?.estado !== 'aprobada';

  return (
    <div>
      {canjeConfirmado && (
        <div className="feedback-overlay" onClick={() => setCanjeConfirmado(null)}>
          <CheckCircle2 size={72} />
          <h1>¡Canje aceptado!</h1>
          <p style={{ fontSize: '1.15rem', fontWeight: 700 }}>
            Usaste {formatUnidad(canjeConfirmado.monto, 'pesos_alcer', { sufijoAlcer: true })} en tu compra.
          </p>
        </div>
      )}

      {/* Mini modal selector de caja antes de enviar la solicitud */}
      {montoParaCaja !== null && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.55)',
            zIndex: 55,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
          onClick={() => setMontoParaCaja(null)}
        >
          <div className="card" style={{ width: '100%', maxWidth: 380 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <h3 style={{ margin: 0, color: 'var(--alcer-blue)', display: 'flex', alignItems: 'center', gap: 8 }}>
                <Store size={20} color="var(--alcer-orange)" /> ¿En qué caja estás?
              </h3>
              <button type="button" className="btn btn-outline" style={{ padding: 6 }} onClick={() => setMontoParaCaja(null)}>
                <X size={18} />
              </button>
            </div>
            <p style={{ margin: '0 0 14px', fontSize: '0.9rem', color: 'var(--text-muted)' }}>
              Elegí tu caja para enviar el descuento de{' '}
              <strong>{formatUnidad(montoParaCaja, 'pesos_alcer', { sufijoAlcer: true })}</strong> directamente al cajero.
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {cajas.length === 0 ? (
                <div style={{ textAlign: 'center' }}>
                  <div className="alert alert-error" style={{ marginBottom: 10 }}>
                    No se pudieron cargar las cajas activas. Reintentá antes de enviar tu solicitud.
                  </div>
                  <button
                    type="button"
                    className="btn btn-outline btn-full"
                    disabled={loading}
                    onClick={() => cargarReservaActiva()}
                  >
                    Reintentar cargar cajas
                  </button>
                </div>
              ) : (
                cajas.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className="btn btn-primary btn-full btn-lg"
                    disabled={procesando}
                    onClick={() => confirmarSolicitudEnCaja(montoParaCaja, c)}
                  >
                    {c.nombre}
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {msg.text && (
        <div className={`alert ${msg.type === 'success' ? 'alert-success' : 'alert-error'}`}>
          {msg.text}
        </div>
      )}

      {reservaActiva ? (
        <div className="card" style={{ textAlign: 'center', border: '2px solid var(--alcer-orange)' }}>
          <div className="topbar-badge" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, marginBottom: 8 }}>
            <Clock size={13} />{' '}
            {reservaActiva.caja_destino_nombre
              ? `Enviado a ${reservaActiva.caja_destino_nombre}`
              : 'Esperando confirmación en caja'}
          </div>
          <h3 style={{ margin: '4px 0', color: 'var(--alcer-blue)' }}>{reservaActiva.snapshot_titulo}</h3>
          <div style={{ fontSize: '2rem', fontWeight: 900, color: 'var(--alcer-orange)', margin: '8px 0' }}>
            {formatUnidad(reservaActiva.puntos_usados, 'pesos_alcer', { sufijoAlcer: true })}
          </div>
          <p style={{ margin: '0 0 10px', color: 'var(--text-muted)', fontSize: '0.9rem' }}>
            Avisale al cajero para que acepte tu solicitud en pantalla y te aplique el descuento.
            {reservaActiva.caja_destino_nombre && (
              <> Si te pasás a otra caja, avisale al cajero para que busque tu solicitud.</>
            )}
          </p>
          <div className="codigo-corto">{reservaActiva.codigo_corto}</div>
          <button
            type="button"
            className="btn btn-outline btn-full"
            style={{ marginTop: 16 }}
            disabled={procesando}
            onClick={handleCancelar}
          >
            <XCircle size={17} /> {procesando ? 'Cancelando...' : 'Cancelar solicitud'}
          </button>
        </div>
      ) : (
        <div className="card">
          <h2 style={{ margin: '0 0 6px', color: 'var(--alcer-blue)', display: 'flex', alignItems: 'center', gap: 8, fontSize: '1.18rem' }}>
            <Wallet size={21} color="var(--alcer-orange)" /> Usar Pesos Alcer en caja
          </h2>
          <p style={{ margin: '0 0 14px', color: 'var(--text-muted)', fontSize: '0.9rem' }}>
            Elegí cuántos Pesos Alcer querés descontar de tu compra actual. El cajero recibirá tu solicitud al instante.
          </p>

          {tutorPendiente && (
            <div className="alert alert-warn">
              Necesitás la aprobación de tu adulto responsable para poder usar tus Pesos Alcer.
            </div>
          )}

          <form onSubmit={abrirSelectorCaja}>
            <div className="field">
              <label>Monto a descontar ($ Alcer)</label>
              <input
                type="number"
                inputMode="numeric"
                min={Math.max(1, minimo)}
                max={Math.max(1, disponible)}
                step="1"
                placeholder={minimo > 0 ? `Mínimo $ ${minimo}` : 'Ej: 500'}
                value={monto}
                onChange={(e) => setMonto(e.target.value.replace(/[^\d]/g, ''))}
                disabled={disponible < minimo || disponible <= 0 || tutorPendiente}
                required
              />
              <small>
                Disponible: <strong>{formatUnidad(disponible, 'pesos_alcer')}</strong>
                {minimo > 0 ? ` · Mínimo por canje: ${formatUnidad(minimo, 'pesos_alcer')}` : ''}
              </small>
            </div>

            {disponible >= minimo && disponible > 0 && !tutorPendiente && (
              <button
                type="button"
                className="btn btn-outline btn-full"
                style={{ marginBottom: 10 }}
                onClick={() => setMonto(String(disponible))}
              >
                Usar todo mi saldo ({formatUnidad(disponible, 'pesos_alcer')})
              </button>
            )}

            <button
              type="submit"
              className="btn btn-primary btn-full btn-lg"
              disabled={procesando || disponible <= 0 || disponible < minimo || tutorPendiente}
            >
              {procesando ? 'Enviando solicitud...' : 'Solicitar canje en caja'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
