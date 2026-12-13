import { useState } from 'react';
import { Bell, CheckCircle2, Gift, KeyRound, RefreshCw, Store, Tag, Wallet } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { formatFechaHora, formatUnidad } from '../lib/format';

export default function CajaCanjesTab({
  pendientes = [],
  loading = false,
  incluirOtrasCajas = false,
  onToggleOtrasCajas,
  onRefresh,
}) {
  const [codigo, setCodigo] = useState('');
  const [confirmandoId, setConfirmandoId] = useState(null);
  const [error, setError] = useState('');
  const [exito, setExito] = useState(null);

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
          canje_expirado: 'La reserva venció. Pedile al cliente que vuelva a solicitar el canje.',
          lotes_vencidos_durante_reserva: 'Parte del saldo del cliente venció durante la reserva.',
          canje_ya_procesado_o_invalido: 'Este canje ya fue cancelado por el cliente o aceptado en otra caja.',
        };
        setError(mapa[data?.motivo] || 'No se pudo confirmar el canje.');
        if (onRefresh) await onRefresh();
        return;
      }
      setExito(data);
      if (onRefresh) await onRefresh();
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
    if (onRefresh) await onRefresh();
  }

  return (
    <div>
      {exito && (
        <div className="feedback-overlay" onClick={() => setExito(null)}>
          <CheckCircle2 size={72} />
          <h1>Canje aceptado</h1>
          <p style={{ fontSize: '1.2rem', fontWeight: 700 }}>
            {exito.snapshot_titulo} (
            {formatUnidad(
              -Math.abs(exito.puntos_usados),
              exito.snapshot_tipo === 'pesos_alcer' ? 'pesos_alcer' : 'puntos',
              { conSigno: true, sufijoAlcer: true }
            )}
            )
          </p>
        </div>
      )}

      <div className="card" style={{ maxWidth: 720, margin: '0 auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
          <div>
            <h2 style={{ margin: 0, color: 'var(--alcer-blue)', display: 'flex', alignItems: 'center', gap: 8 }}>
              <Bell size={22} color="var(--alcer-orange)" /> Solicitudes de Canje en vivo
            </h2>
            <small style={{ color: 'var(--text-muted)' }}>
              {incluirOtrasCajas
                ? 'Mostrando solicitudes de todas las cajas.'
                : 'Mostrando solo las solicitudes enviadas a esta caja.'}
            </small>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button
              type="button"
              className={`btn ${incluirOtrasCajas ? 'btn-blue' : 'btn-outline'}`}
              style={{ padding: '8px 12px', fontSize: '0.84rem' }}
              onClick={onToggleOtrasCajas}
            >
              <Store size={15} />
              {incluirOtrasCajas ? 'Ver solo esta caja' : 'Ver también otras cajas'}
            </button>
            <button type="button" className="btn btn-outline" onClick={onRefresh} title="Actualizar">
              <RefreshCw size={16} />
            </button>
          </div>
        </div>

        {error && <div className="alert alert-error">{error}</div>}

        {loading ? (
          <div className="spinner" />
        ) : pendientes.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '36px 12px', color: 'var(--text-muted)' }}>
            <Gift size={48} style={{ opacity: 0.25, marginBottom: 8 }} />
            <div style={{ fontWeight: 700 }}>No hay solicitudes de canje pendientes</div>
            <div style={{ fontSize: '0.88rem', marginTop: 4 }}>
              Apenas un cliente solicite un canje para esta caja, vas a verlo acá al instante.
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {pendientes.map((item) => {
              const cliNombre = item.cliente_nombre || 'Cliente';
              const cliCodigo = item.cliente_codigo || '';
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
                      <div style={{ fontWeight: 900, fontSize: '1.15rem', color: 'var(--alcer-blue)', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        {item.snapshot_tipo === 'pesos_alcer' ? (
                          <Wallet size={18} color="var(--alcer-orange)" />
                        ) : item.snapshot_tipo === 'oferta_descuento' ? (
                          <Tag size={18} color="var(--alcer-orange)" />
                        ) : (
                          <Gift size={18} color="var(--alcer-blue)" />
                        )}
                        {item.snapshot_titulo}
                        {item.caja_destino_nombre && (
                          <span className="topbar-badge" style={{ background: 'var(--alcer-blue)' }}>
                            {item.caja_destino_nombre}
                          </span>
                        )}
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
                        {formatUnidad(
                          -Math.abs(item.puntos_usados),
                          item.snapshot_tipo === 'pesos_alcer' ? 'pesos_alcer' : 'puntos',
                          { conSigno: true, sufijoAlcer: true }
                        )}
                      </div>
                    </div>
                  </div>

                  {item.snapshot_tipo === 'pesos_alcer' && (
                    <div className="alert alert-warn" style={{ marginTop: 10, marginBottom: 10 }}>
                      Descontá <strong>{formatUnidad(item.puntos_usados, 'pesos_alcer')}</strong> en el sistema. Verificá que el total de la compra sea igual o mayor al monto canjeado, y luego emití el QR solo por el <strong>neto pagado</strong>.
                    </div>
                  )}

                  {item.snapshot_tipo === 'oferta_descuento' && (
                    <div className="alert alert-warn" style={{ marginTop: 10, marginBottom: 10 }}>
                      Recordá aplicar el <strong>{item.snapshot_porcentaje_descuento}% de descuento</strong> manualmente en el sistema.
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
