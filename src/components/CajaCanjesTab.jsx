import { useEffect, useState } from 'react';
import { Bell, CheckCircle2, Gift, KeyRound, RefreshCw, Tag } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { formatFechaHora, formatPuntos } from '../lib/format';

export default function CajaCanjesTab({ onPendientesChange }) {
  const [pendientes, setPendientes] = useState([]);
  const [codigo, setCodigo] = useState('');
  const [loading, setLoading] = useState(true);
  const [confirmandoId, setConfirmandoId] = useState(null);
  const [error, setError] = useState('');
  const [exito, setExito] = useState(null);

  useEffect(() => {
    cargarPendientes();

    const channel = supabase
      .channel('caja-canjes-bandeja')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'canjes' },
        () => {
          cargarPendientes();
        }
      )
      .subscribe();

    return () => supabase.removeChannel(channel);
  }, []);

  async function cargarPendientes() {
    const { data, error: qErr } = await supabase
      .from('canjes')
      .select('id, snapshot_titulo, snapshot_tipo, snapshot_porcentaje_descuento, puntos_usados, codigo_corto, expira_en, created_at, perfiles:cliente_id(nombre, codigo_cliente)')
      .eq('estado', 'reservado')
      .gt('expira_en', new Date().toISOString())
      .order('created_at', { ascending: true });

    if (!qErr && data) {
      setPendientes(data);
      if (onPendientesChange) onPendientesChange(data.length);
    }
    setLoading(false);
  }

  async function confirmarCanje(canjeId) {
    setError('');
    setConfirmandoId(canjeId);
    try {
      const { data, error: rpcErr } = await supabase.rpc('caja_confirmar_canje', {
        p_canje_id: canjeId,
      });
      if (rpcErr) throw rpcErr;
      if (!data?.ok) {
        const mapa = {
          canje_expirado: 'La reserva venció. Pedile al cliente que vuelva a tocar Canjear.',
          lotes_vencidos_durante_reserva: 'Parte de los puntos del cliente vencieron durante la reserva.',
          canje_ya_procesado_o_invalido: 'Este canje ya fue aceptado por otra caja o cancelado.',
        };
        setError(mapa[data?.motivo] || 'No se pudo confirmar el canje.');
        await cargarPendientes();
        return;
      }
      setExito(data);
      await cargarPendientes();
      setTimeout(() => setExito(null), 3200);
    } catch (err) {
      setError(err.message || 'Error al confirmar canje.');
    } finally {
      setConfirmandoId(null);
    }
  }

  async function buscarPorCodigo(e) {
    e.preventDefault();
    if (!codigo.trim()) return;
    setError('');
    const { data, error: rpcErr } = await supabase.rpc('caja_consultar_canje', {
      p_token: null,
      p_codigo_corto: codigo.trim(),
    });
    if (rpcErr || !data?.ok) {
      setError('No se encontró un canje activo con ese código.');
      return;
    }
    setCodigo('');
    await cargarPendientes();
  }

  return (
    <div>
      {exito && (
        <div className="feedback-overlay" onClick={() => setExito(null)}>
          <CheckCircle2 size={72} />
          <h1>Canje aceptado</h1>
          <p style={{ fontSize: '1.2rem', fontWeight: 700 }}>
            {exito.snapshot_titulo} (-{formatPuntos(exito.puntos_usados)} pts)
          </p>
        </div>
      )}

      <div className="card" style={{ maxWidth: 720, margin: '0 auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <div>
            <h2 style={{ margin: 0, color: 'var(--alcer-blue)', display: 'flex', alignItems: 'center', gap: 8 }}>
              <Bell size={22} color="var(--alcer-orange)" /> Solicitudes de Canje en vivo
            </h2>
            <small style={{ color: 'var(--text-muted)' }}>
              Cuando un cliente toca <strong>Canjear</strong> en su celular, aparece automáticamente acá.
            </small>
          </div>
          <button type="button" className="btn btn-outline" onClick={cargarPendientes}>
            <RefreshCw size={16} />
          </button>
        </div>

        {error && <div className="alert alert-error">{error}</div>}

        {loading ? (
          <div className="spinner" />
        ) : pendientes.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '36px 12px', color: 'var(--text-muted)' }}>
            <Gift size={48} style={{ opacity: 0.25, marginBottom: 8 }} />
            <div style={{ fontWeight: 700 }}>No hay solicitudes de canje pendientes</div>
            <div style={{ fontSize: '0.88rem', marginTop: 4 }}>
              Apenas un cliente solicite un canje desde su app, vas a verlo acá al instante.
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {pendientes.map((item) => {
              const cliNombre = item.perfiles?.nombre || 'Cliente';
              const cliCodigo = item.perfiles?.codigo_cliente || '';
              return (
                <div
                  key={item.id}
                  style={{
                    border: '2px solid var(--alcer-blue)',
                    borderRadius: 14,
                    padding: 16,
                    background: '#fff',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
                    <div>
                      <div style={{ fontWeight: 900, fontSize: '1.15rem', color: 'var(--alcer-blue)', display: 'flex', alignItems: 'center', gap: 6 }}>
                        {item.snapshot_tipo === 'oferta_descuento' ? (
                          <Tag size={18} color="var(--alcer-orange)" />
                        ) : (
                          <Gift size={18} color="var(--alcer-blue)" />
                        )}
                        {item.snapshot_titulo}
                      </div>
                      <div style={{ marginTop: 4, fontSize: '0.98rem' }}>
                        Cliente: <strong>{cliNombre}</strong>{' '}
                        {cliCodigo && <span style={{ color: 'var(--text-muted)' }}>({cliCodigo})</span>}
                      </div>
                      <small style={{ color: 'var(--text-muted)' }}>
                        Código verificación: <strong>{item.codigo_corto}</strong> · Solicitado {formatFechaHora(item.created_at)}
                      </small>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontWeight: 900, fontSize: '1.2rem', color: 'var(--alcer-orange)' }}>
                        -{formatPuntos(item.puntos_usados)} pts
                      </div>
                    </div>
                  </div>

                  {item.snapshot_tipo === 'oferta_descuento' && (
                    <div className="alert alert-warn" style={{ marginTop: 10, marginBottom: 10 }}>
                      Recordá aplicar el <strong>{item.snapshot_porcentaje_descuento}% de descuento</strong> manualmente en Ábaco.
                    </div>
                  )}

                  <button
                    type="button"
                    className="btn btn-primary btn-full btn-lg"
                    style={{ marginTop: 10 }}
                    disabled={confirmandoId === item.id}
                    onClick={() => confirmarCanje(item.id)}
                  >
                    <CheckCircle2 size={20} />
                    {confirmandoId === item.id ? 'Confirmando...' : 'Aceptar canje'}
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '20px 0 14px' }} />

        <form onSubmit={buscarPorCodigo} style={{ display: 'flex', gap: 8 }}>
          <input
            type="text"
            maxLength={10}
            placeholder="Buscar por código de verificación (opcional)..."
            value={codigo}
            onChange={(e) => setCodigo(e.target.value.toUpperCase())}
            style={{ flex: 1, padding: '10px 12px', border: '1.5px solid var(--border)', borderRadius: 10, textTransform: 'uppercase' }}
          />
          <button type="submit" className="btn btn-blue" disabled={codigo.trim().length < 6}>
            <KeyRound size={16} /> Buscar
          </button>
        </form>
      </div>
    </div>
  );
}
