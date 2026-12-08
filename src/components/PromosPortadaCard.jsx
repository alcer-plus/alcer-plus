import { useEffect, useState } from 'react';
import { Megaphone, X } from 'lucide-react';
import { supabase } from '../lib/supabase';

export default function PromosPortadaCard() {
  const [promos, setPromos] = useState([]);
  const [indice, setIndice] = useState(0);
  const [cerrada, setCerrada] = useState(false);

  useEffect(() => {
    supabase
      .from('promociones_portada')
      .select('id, etiqueta, titulo, mensaje')
      .eq('activo', true)
      .order('created_at', { ascending: false })
      .then(({ data }) => {
        if (data && data.length > 0) setPromos(data);
      });
  }, []);

  // Rotación automática suave si hay más de una promoción activa
  useEffect(() => {
    if (promos.length <= 1 || cerrada) return;
    const id = setInterval(() => {
      setIndice((prev) => (prev + 1) % promos.length);
    }, 6000);
    return () => clearInterval(id);
  }, [promos.length, cerrada]);

  if (cerrada || promos.length === 0) return null;

  const actual = promos[indice % promos.length];

  return (
    <div key={actual.id} className="promo-float-card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span
            style={{
              background: 'var(--alcer-orange)',
              color: '#fff',
              fontSize: '0.7rem',
              fontWeight: 800,
              padding: '3px 8px',
              borderRadius: 999,
              textTransform: 'uppercase',
              letterSpacing: '0.04em',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            <Megaphone size={12} /> {actual.etiqueta || 'Novedad'}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setCerrada(true)}
          aria-label="Cerrar aviso"
          style={{
            background: 'rgba(0, 56, 147, 0.08)',
            border: 'none',
            borderRadius: 999,
            width: 26,
            height: 26,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--alcer-blue)',
            flexShrink: 0,
          }}
        >
          <X size={15} />
        </button>
      </div>

      <div style={{ fontWeight: 800, color: 'var(--alcer-blue)', fontSize: '1.02rem', marginTop: 8 }}>
        {actual.titulo}
      </div>
      <p style={{ margin: '4px 0 0', color: 'var(--text)', fontSize: '0.9rem', lineHeight: 1.45 }}>
        {actual.mensaje}
      </p>

      {promos.length > 1 && (
        <div className="promo-dots">
          {promos.map((p, i) => (
            <button
              key={p.id}
              type="button"
              className={`promo-dot ${i === indice % promos.length ? 'active' : ''}`}
              onClick={() => setIndice(i)}
              aria-label={`Ver promoción ${i + 1}`}
            />
          ))}
        </div>
      )}
    </div>
  );
}
