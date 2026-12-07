import { useEffect, useState } from 'react';
import { RefreshCw, Search, Shield, SlidersHorizontal, X } from 'lucide-react';
import { supabase } from '../lib/supabase';
import {
  formatFechaCorta,
  formatFechaHora,
  formatPesosDesdeCentavos,
  formatPuntos,
  LOCALIDADES_ZONA,
  TIPO_MOVIMIENTO_LABEL,
} from '../lib/format';

export default function AdminClientesTab() {
  const [clientes, setClientes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filtros, setFiltros] = useState({ query: '', localidad: '', franja: '', genero: '' });

  // Detalle de cliente seleccionado
  const [seleccionado, setSeleccionado] = useState(null);
  const [movimientos, setMovimientos] = useState([]);
  const [loadingMovs, setLoadingMovs] = useState(false);

  // Formulario ajuste / reversa
  const [ajusteTipo, setAjusteTipo] = useState('ajuste');
  const [ajusteSigno, setAjusteSigno] = useState('sumar');
  const [ajustePuntos, setAjustePuntos] = useState('');
  const [ajusteMotivo, setAjusteMotivo] = useState('');
  const [ajusteLoading, setAjusteLoading] = useState(false);
  const [ajusteMsg, setAjusteMsg] = useState({ type: '', text: '' });

  // Auditoría
  const [auditoria, setAuditoria] = useState([]);

  useEffect(() => {
    cargarClientes();
    cargarAuditoria();
  }, []);

  async function cargarClientes(customFiltros = filtros) {
    setLoading(true);
    const { data, error } = await supabase.rpc('admin_listar_clientes', {
      p_query: customFiltros.query,
      p_localidad: customFiltros.localidad,
      p_franja: customFiltros.franja,
      p_genero: customFiltros.genero,
    });
    if (!error && data) {
      setClientes(data);
    }
    setLoading(false);
  }

  async function cargarAuditoria() {
    const { data } = await supabase
      .from('auditoria')
      .select('id, accion, entidad, motivo, created_at')
      .order('created_at', { ascending: false })
      .limit(15);
    if (data) setAuditoria(data);
  }

  async function abrirDetalle(cli) {
    setSeleccionado(cli);
    setAjusteMsg({ type: '', text: '' });
    setAjustePuntos('');
    setAjusteMotivo('');
    setLoadingMovs(true);
    const { data } = await supabase
      .from('movimientos_puntos')
      .select('id, tipo, puntos, monto_centavos, motivo, created_at')
      .eq('cliente_id', cli.id)
      .order('created_at', { ascending: false })
      .limit(50);
    setMovimientos(data || []);
    setLoadingMovs(false);
  }

  async function handleAjuste(e) {
    e.preventDefault();
    if (!seleccionado) return;
    setAjusteMsg({ type: '', text: '' });
    setAjusteLoading(true);
    try {
      const cant = Math.abs(parseInt(ajustePuntos, 10));
      if (!cant || cant <= 0) throw new Error('Ingresá una cantidad válida de puntos.');
      const delta = ajusteSigno === 'restar' ? -cant : cant;

      const { data, error } = await supabase.rpc('admin_ajustar_puntos', {
        p_cliente_id: seleccionado.id,
        p_puntos: delta,
        p_tipo: ajusteTipo,
        p_motivo: ajusteMotivo,
      });
      if (error) throw error;

      setAjusteMsg({
        type: 'success',
        text: `Movimiento registrado. Nuevo saldo disponible: ${formatPuntos(data.saldo_disponible)} pts.`,
      });
      setAjustePuntos('');
      setAjusteMotivo('');

      const actualizado = { ...seleccionado, puntos_disponibles: data.saldo_disponible };
      setSeleccionado(actualizado);
      await Promise.all([abrirDetalle(actualizado), cargarClientes(), cargarAuditoria()]);
    } catch (err) {
      setAjusteMsg({ type: 'error', text: err.message || 'No se pudo aplicar el ajuste.' });
    } finally {
      setAjusteLoading(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <h2 style={{ margin: 0, color: 'var(--alcer-blue)' }}>Clientes ({clientes.length})</h2>
          <button type="button" className="btn btn-outline" onClick={() => cargarClientes()}>
            <RefreshCw size={16} /> Actualizar
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            cargarClientes(filtros);
          }}
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10, marginBottom: 16 }}
        >
          <input
            type="text"
            placeholder="Buscar nombre, email o código..."
            value={filtros.query}
            onChange={(e) => setFiltros({ ...filtros, query: e.target.value })}
            style={{ padding: '10px 12px', border: '1.5px solid var(--border)', borderRadius: 10 }}
          />
          <input
            type="text"
            list="admin-localidades"
            placeholder="Filtrar localidad..."
            value={filtros.localidad}
            onChange={(e) => setFiltros({ ...filtros, localidad: e.target.value })}
            style={{ padding: '10px 12px', border: '1.5px solid var(--border)', borderRadius: 10 }}
          />
          <datalist id="admin-localidades">
            {LOCALIDADES_ZONA.map((l) => (
              <option key={l} value={l} />
            ))}
          </datalist>
          <select
            value={filtros.franja}
            onChange={(e) => setFiltros({ ...filtros, franja: e.target.value })}
            style={{ padding: '10px 12px', border: '1.5px solid var(--border)', borderRadius: 10 }}
          >
            <option value="">Todas las edades</option>
            <option value="18+">18+ años</option>
            <option value="13-17">13 a 17 años</option>
            <option value="<13">Menores de 13 (bloqueados)</option>
          </select>
          <select
            value={filtros.genero}
            onChange={(e) => setFiltros({ ...filtros, genero: e.target.value })}
            style={{ padding: '10px 12px', border: '1.5px solid var(--border)', borderRadius: 10 }}
          >
            <option value="">Todos los géneros</option>
            <option value="femenino">Femenino</option>
            <option value="masculino">Masculino</option>
            <option value="no_binario">No binario</option>
            <option value="otro">Otro</option>
            <option value="prefiero_no_responder">Prefiero no responder</option>
          </select>
          <button type="submit" className="btn btn-blue">
            <Search size={16} /> Filtrar
          </button>
        </form>

        {loading ? (
          <div className="spinner" />
        ) : clientes.length === 0 ? (
          <p style={{ color: 'var(--text-muted)', margin: 0 }}>No se encontraron clientes con esos filtros.</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.92rem' }}>
              <thead>
                <tr style={{ borderBottom: '2px solid var(--border)', textAlign: 'left', color: 'var(--text-muted)' }}>
                  <th style={{ padding: '8px 6px' }}>Cliente</th>
                  <th style={{ padding: '8px 6px' }}>Localidad</th>
                  <th style={{ padding: '8px 6px' }}>Edad</th>
                  <th style={{ padding: '8px 6px' }}>Saldo</th>
                  <th style={{ padding: '8px 6px' }}>Acción</th>
                </tr>
              </thead>
              <tbody>
                {clientes.map((c) => (
                  <tr key={c.id} style={{ borderBottom: '1px solid var(--border)' }}>
                    <td style={{ padding: '10px 6px' }}>
                      <div style={{ fontWeight: 700 }}>{c.nombre || 'Sin nombre'}</div>
                      <small style={{ color: 'var(--text-muted)' }}>
                        {c.codigo_cliente} · {c.email}
                      </small>
                    </td>
                    <td style={{ padding: '10px 6px' }}>{c.localidad || '—'}</td>
                    <td style={{ padding: '10px 6px' }}>
                      {c.edad != null ? `${c.edad} años` : '—'}
                      {c.franja_etaria === '13-17' && (
                        <div>
                          <small style={{ color: c.tutor_estado === 'aprobada' ? 'var(--success)' : 'var(--warn)', fontWeight: 700 }}>
                            Tutor: {c.tutor_estado || 'pendiente'}
                          </small>
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '10px 6px', fontWeight: 800, color: 'var(--alcer-blue)' }}>
                      {formatPuntos(c.puntos_disponibles)} pts
                    </td>
                    <td style={{ padding: '10px 6px' }}>
                      <button type="button" className="btn btn-outline" style={{ padding: '6px 12px', fontSize: '0.85rem' }} onClick={() => abrirDetalle(c)}>
                        Ver historial
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Auditoría reciente */}
      <div className="card">
        <h3 style={{ margin: '0 0 10px', color: 'var(--alcer-blue)', display: 'flex', alignItems: 'center', gap: 8 }}>
          <Shield size={18} /> Últimos eventos de auditoría
        </h3>
        {auditoria.length === 0 ? (
          <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: '0.9rem' }}>Sin registros aún.</p>
        ) : (
          auditoria.map((a) => (
            <div key={a.id} className="mov-item">
              <div>
                <div style={{ fontWeight: 700 }}>{a.accion}</div>
                <small style={{ color: 'var(--text-muted)' }}>{a.motivo || a.entidad}</small>
              </div>
              <small style={{ color: 'var(--text-muted)' }}>{formatFechaHora(a.created_at)}</small>
            </div>
          ))
        )}
      </div>

      {/* Modal detalle de cliente + ajustes/reversas */}
      {seleccionado && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.55)',
            zIndex: 50,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <div className="card" style={{ width: '100%', maxWidth: 640, maxHeight: '90dvh', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <div>
                <h3 style={{ margin: 0, color: 'var(--alcer-blue)' }}>{seleccionado.nombre}</h3>
                <small style={{ color: 'var(--text-muted)' }}>
                  Código: <strong>{seleccionado.codigo_cliente}</strong> · {seleccionado.email}
                </small>
              </div>
              <button className="btn btn-outline" style={{ padding: 6 }} onClick={() => setSeleccionado(null)}>
                <X size={18} />
              </button>
            </div>

            <div className="form-grid-2" style={{ marginBottom: 14, fontSize: '0.9rem' }}>
              <div style={{ background: 'var(--bg)', padding: 12, borderRadius: 10 }}>
                <div><strong>Saldo disponible:</strong> {formatPuntos(seleccionado.puntos_disponibles)} pts</div>
                <div><strong>Reservado en canje:</strong> {formatPuntos(seleccionado.puntos_reservados)} pts</div>
              </div>
              <div style={{ background: 'var(--bg)', padding: 12, borderRadius: 10 }}>
                <div><strong>Localidad:</strong> {seleccionado.localidad || '—'}</div>
                <div><strong>Nacimiento:</strong> {formatFechaCorta(seleccionado.fecha_nacimiento)} ({seleccionado.edad ?? '—'} años)</div>
                {seleccionado.tutor_email && <div><strong>Tutor:</strong> {seleccionado.tutor_email} ({seleccionado.tutor_estado})</div>}
              </div>
            </div>

            {/* Formulario de ajuste / reversa */}
            <div style={{ border: '1.5px solid var(--border)', borderRadius: 12, padding: 14, marginBottom: 16 }}>
              <h4 style={{ margin: '0 0 10px', color: 'var(--alcer-blue)', display: 'flex', alignItems: 'center', gap: 6 }}>
                <SlidersHorizontal size={16} /> Ajuste manual / Reversa por devolución
              </h4>
              {ajusteMsg.text && (
                <div className={`alert ${ajusteMsg.type === 'success' ? 'alert-success' : 'alert-error'}`}>
                  {ajusteMsg.text}
                </div>
              )}
              <form onSubmit={handleAjuste}>
                <div className="form-grid-2">
                  <div className="field">
                    <label>Operación</label>
                    <select value={ajusteSigno} onChange={(e) => setAjusteSigno(e.target.value)}>
                      <option value="sumar">Sumar puntos (+)</option>
                      <option value="restar">Descontar puntos (-)</option>
                    </select>
                  </div>
                  <div className="field">
                    <label>Tipo</label>
                    <select value={ajusteTipo} onChange={(e) => setAjusteTipo(e.target.value)}>
                      <option value="ajuste">Ajuste administrativo</option>
                      <option value="reversa">Reversa / Devolución</option>
                    </select>
                  </div>
                </div>
                <div className="form-grid-2">
                  <div className="field">
                    <label>Cantidad de puntos</label>
                    <input
                      type="number"
                      min="1"
                      step="1"
                      value={ajustePuntos}
                      onChange={(e) => setAjustePuntos(e.target.value)}
                      required
                    />
                  </div>
                  <div className="field">
                    <label>Motivo (obligatorio)</label>
                    <input
                      type="text"
                      placeholder="Ej: Error de importe en Caja 1"
                      value={ajusteMotivo}
                      onChange={(e) => setAjusteMotivo(e.target.value)}
                      required
                    />
                  </div>
                </div>
                <button type="submit" className="btn btn-primary" disabled={ajusteLoading}>
                  {ajusteLoading ? 'Aplicando...' : 'Aplicar movimiento'}
                </button>
              </form>
            </div>

            <h4 style={{ margin: '0 0 8px', color: 'var(--alcer-blue)' }}>Historial de movimientos</h4>
            {loadingMovs ? (
              <div className="spinner" />
            ) : movimientos.length === 0 ? (
              <p style={{ color: 'var(--text-muted)', margin: 0 }}>Sin movimientos registrados.</p>
            ) : (
              movimientos.map((m) => (
                <div key={m.id} className="mov-item">
                  <div>
                    <div style={{ fontWeight: 700 }}>{TIPO_MOVIMIENTO_LABEL[m.tipo] || m.tipo}</div>
                    <small style={{ color: 'var(--text-muted)' }}>
                      {formatFechaHora(m.created_at)}
                      {m.monto_centavos ? ` · ${formatPesosDesdeCentavos(m.monto_centavos)}` : ''}
                      {m.motivo ? ` · ${m.motivo}` : ''}
                    </small>
                  </div>
                  <div className={m.puntos >= 0 ? 'mov-pts-pos' : 'mov-pts-neg'}>
                    {m.puntos > 0 ? `+${formatPuntos(m.puntos)}` : formatPuntos(m.puntos)} pts
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
