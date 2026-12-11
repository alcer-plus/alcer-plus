import { useEffect, useState } from 'react';
import { Search, User } from 'lucide-react';
import { supabase } from '../lib/supabase';
import {
  formatFechaHora,
  formatPesosDesdeCentavos,
  formatUnidad,
  TIPO_MOVIMIENTO_LABEL,
} from '../lib/format';

export default function CajaClientesTab({ modoPrograma = 'puntos' }) {
  const [query, setQuery] = useState('');
  const [clientes, setClientes] = useState([]);
  const [loading, setLoading] = useState(false);
  const [seleccionado, setSeleccionado] = useState(null);
  const [movimientos, setMovimientos] = useState([]);
  const [loadingMovs, setLoadingMovs] = useState(false);

  useEffect(() => {
    buscar('');
  }, []);

  async function buscar(q) {
    setLoading(true);
    const { data, error } = await supabase.rpc('caja_buscar_clientes', { p_query: q });
    if (!error && data) {
      setClientes(data);
    }
    setLoading(false);
  }

  async function verCliente(cli) {
    setSeleccionado(cli);
    setLoadingMovs(true);
    const { data } = await supabase.rpc('caja_ver_movimientos_cliente', {
      p_cliente_id: cli.id,
    });
    setMovimientos(data || []);
    setLoadingMovs(false);
  }

  return (
    <div className="caja-grid">
      <div className="card">
        <h2 style={{ margin: '0 0 12px', color: 'var(--alcer-blue)' }}>Consultar Clientes</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            buscar(query);
          }}
          style={{ display: 'flex', gap: 8, marginBottom: 14 }}
        >
          <input
            type="text"
            placeholder="Código de 6 letras, nombre o email..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{ flex: 1, padding: '11px 12px', border: '1.5px solid var(--border)', borderRadius: 10 }}
          />
          <button type="submit" className="btn btn-blue">
            <Search size={18} />
          </button>
        </form>

        {loading ? (
          <div className="spinner" />
        ) : clientes.length === 0 ? (
          <p style={{ color: 'var(--text-muted)', margin: 0 }}>Sin resultados.</p>
        ) : (
          <div className="scroll-list-10">
            {clientes.map((c) => (
              <div
                key={c.id}
                className="mov-item"
                style={{ cursor: 'pointer', padding: '12px 8px', borderRadius: 10, background: seleccionado?.id === c.id ? '#eef2ff' : 'transparent' }}
                onClick={() => verCliente(c)}
              >
                <div>
                  <div style={{ fontWeight: 700 }}>{c.nombre || 'Sin nombre'}</div>
                  <small style={{ color: 'var(--text-muted)' }}>
                    {c.codigo_cliente} · {c.localidad || 'Sin localidad'}
                  </small>
                </div>
                <div style={{ fontWeight: 800, color: 'var(--alcer-blue)' }}>
                  {formatUnidad(c.puntos_disponibles, modoPrograma)}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="card">
        {!seleccionado ? (
          <div style={{ textAlign: 'center', padding: '44px 12px', color: 'var(--text-muted)' }}>
            <User size={44} style={{ opacity: 0.25, marginBottom: 8 }} />
            <div>Seleccioná un cliente para ver su saldo e historial</div>
          </div>
        ) : (
          <>
            <h3 style={{ margin: '0 0 4px', color: 'var(--alcer-blue)' }}>{seleccionado.nombre}</h3>
            <small style={{ color: 'var(--text-muted)' }}>
              Código: <strong>{seleccionado.codigo_cliente}</strong> · {seleccionado.email}
            </small>
            <div className="saldo-card" style={{ marginTop: 14, padding: 16 }}>
              <div className="saldo-label">Saldo disponible</div>
              <div className="saldo-valor" style={{ fontSize: '2rem' }}>
                {formatUnidad(seleccionado.puntos_disponibles, modoPrograma)}
              </div>
            </div>

            <h4 style={{ margin: '0 0 8px', color: 'var(--alcer-blue)' }}>Últimos movimientos</h4>
            {loadingMovs ? (
              <div className="spinner" />
            ) : movimientos.length === 0 ? (
              <p style={{ color: 'var(--text-muted)', margin: 0 }}>Sin movimientos todavía.</p>
            ) : (
              <div className="scroll-list-10">
                {movimientos.map((m) => (
                  <div key={m.id} className="mov-item">
                    <div>
                      <div style={{ fontWeight: 700 }}>{TIPO_MOVIMIENTO_LABEL[m.tipo] || m.tipo}</div>
                      <small style={{ color: 'var(--text-muted)' }}>
                        {formatFechaHora(m.created_at)}
                        {m.monto_centavos ? ` · ${formatPesosDesdeCentavos(m.monto_centavos)}` : ''}
                      </small>
                    </div>
                    <div className={m.puntos >= 0 ? 'mov-pts-pos' : 'mov-pts-neg'}>
                      {formatUnidad(m.puntos, m.unidad || modoPrograma, { conSigno: true })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
