import { useEffect, useRef, useState } from 'react';
import QrScanner from 'qr-scanner';
import { Camera, CheckCircle2, Gift, KeyRound, XCircle } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { formatPuntos } from '../lib/format';

export default function CajaCanjesTab() {
  const [camaraActiva, setCamaraActiva] = useState(false);
  const [codigo, setCodigo] = useState('');
  const [canje, setCanje] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [exito, setExito] = useState(null);

  const videoRef = useRef(null);
  const scannerRef = useRef(null);
  const procesandoRef = useRef(false);

  useEffect(() => {
    if (!camaraActiva || !videoRef.current) return;
    const scanner = new QrScanner(
      videoRef.current,
      (result) => {
        const val = typeof result === 'string' ? result : result?.data;
        if (val && !procesandoRef.current) {
          procesandoRef.current = true;
          detenerCamara();
          consultar({ p_token: val, p_codigo_corto: null });
        }
      },
      { preferredCamera: 'environment', highlightScanRegion: true }
    );
    scannerRef.current = scanner;
    scanner.start().catch(() => {
      setError('No se pudo abrir la cámara. Ingresá el código de 8 letras que muestra el cliente.');
      setCamaraActiva(false);
    });
    return () => {
      scanner.stop();
      scanner.destroy();
      scannerRef.current = null;
    };
  }, [camaraActiva]);

  function detenerCamara() {
    if (scannerRef.current) scannerRef.current.stop();
    setCamaraActiva(false);
  }

  async function consultar(params) {
    setError('');
    setLoading(true);
    try {
      const { data, error: rpcErr } = await supabase.rpc('caja_consultar_canje', params);
      if (rpcErr) throw rpcErr;
      if (!data?.ok) {
        setError('QR de canje inválido, expirado o ya utilizado.');
        return;
      }
      setCanje(data);
      setCodigo('');
    } catch (err) {
      setError(err.message || 'No se pudo consultar el canje.');
    } finally {
      setLoading(false);
      procesandoRef.current = false;
    }
  }

  async function confirmarCanje() {
    if (!canje) return;
    setError('');
    setLoading(true);
    try {
      const { data, error: rpcErr } = await supabase.rpc('caja_confirmar_canje', {
        p_canje_id: canje.id,
      });
      if (rpcErr) throw rpcErr;
      if (!data?.ok) {
        const mapa = {
          canje_expirado: 'La reserva venció. Pedile al cliente que genere un nuevo QR.',
          lotes_vencidos_durante_reserva: 'Parte de los puntos del cliente vencieron durante la reserva.',
          canje_ya_procesado_o_invalido: 'Este canje ya fue validado o cancelado.',
        };
        setError(mapa[data?.motivo] || 'No se pudo confirmar el canje.');
        setCanje(null);
        return;
      }
      setExito(data);
      setCanje(null);
      setTimeout(() => setExito(null), 3500);
    } catch (err) {
      setError(err.message || 'Error al confirmar canje.');
    } finally {
      setLoading(false);
    }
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

      <div className="card" style={{ maxWidth: 560, margin: '0 auto' }}>
        <h2 style={{ margin: '0 0 8px', color: 'var(--alcer-blue)', display: 'flex', alignItems: 'center', gap: 8 }}>
          <Gift size={22} /> Aceptar Canjes
        </h2>
        <p style={{ margin: '0 0 14px', color: 'var(--text-muted)', fontSize: '0.92rem' }}>
          Escaneá el QR de canje del cliente o ingresá su código de 8 letras para validar la entrega.
        </p>

        {error && <div className="alert alert-error">{error}</div>}

        {canje ? (
          <div style={{ border: '2px solid var(--alcer-blue)', borderRadius: 14, padding: 18 }}>
            <div className="topbar-badge" style={{ display: 'inline-block', marginBottom: 8 }}>
              QR de canje válido
            </div>
            <h3 style={{ margin: '4px 0', color: 'var(--alcer-blue)', fontSize: '1.35rem' }}>
              {canje.snapshot_titulo}
            </h3>
            <div style={{ fontSize: '1rem', marginBottom: 10 }}>
              Cliente: <strong>{canje.cliente_nombre}</strong> ({canje.cliente_codigo})
            </div>
            <div style={{ fontSize: '1.25rem', fontWeight: 900, color: 'var(--alcer-orange)', marginBottom: 12 }}>
              Descuenta: {formatPuntos(canje.puntos_usados)} pts
            </div>

            {canje.snapshot_tipo === 'oferta_descuento' && (
              <div className="alert alert-warn">
                Recordá aplicar el <strong>{canje.snapshot_porcentaje_descuento}% de descuento</strong> manualmente en Ábaco.
              </div>
            )}

            <div style={{ display: 'flex', gap: 10 }}>
              <button
                type="button"
                className="btn btn-primary btn-full btn-lg"
                disabled={loading}
                onClick={confirmarCanje}
              >
                <CheckCircle2 size={20} />
                {loading ? 'Confirmando...' : 'Confirmar canje'}
              </button>
              <button
                type="button"
                className="btn btn-outline"
                disabled={loading}
                onClick={() => setCanje(null)}
              >
                <XCircle size={18} />
              </button>
            </div>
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
                  setError('');
                  setCamaraActiva(true);
                }}
              >
                <Camera size={22} /> Escanear QR de canje
              </button>
            )}

            <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '18px 0 14px' }} />

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (codigo.trim()) consultar({ p_token: null, p_codigo_corto: codigo.trim() });
              }}
            >
              <div className="field">
                <label>O ingresá el código de 8 letras del canje</label>
                <input
                  type="text"
                  maxLength={10}
                  placeholder="Ej: K9M2P4QW"
                  value={codigo}
                  onChange={(e) => setCodigo(e.target.value.toUpperCase())}
                  style={{ textTransform: 'uppercase', letterSpacing: '0.12em', fontWeight: 800 }}
                />
              </div>
              <button type="submit" className="btn btn-blue btn-full" disabled={loading || codigo.trim().length < 6}>
                <KeyRound size={18} /> {loading ? 'Buscando...' : 'Buscar canje'}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
