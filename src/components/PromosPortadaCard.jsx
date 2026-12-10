import { useEffect, useRef, useState } from 'react';
import { Megaphone, X } from 'lucide-react';
import { supabase } from '../lib/supabase';

export default function PromosPortadaCard() {
  const [promos, setPromos] = useState([]);
  const [indice, setIndice] = useState(0);
  const [cerrada, setCerrada] = useState(false);
  const touchStartX = useRef(null);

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

  // Carrusel automático (se reinicia cada vez que cambia el índice por swipe)
  useEffect(() => {
    if (promos.length <= 1 || cerrada) return;
    const id = setTimeout(() => {
      setIndice((prev) => (prev + 1) % promos.length);
    }, 6000);
    return () => clearTimeout(id);
  }, [promos.length, cerrada, indice]);

  if (cerrada || promos.length === 0) return null;

  const actual = promos[indice % promos.length];

  function handleTouchStart(e) {
    if (promos.length <= 1) return;
    touchStartX.current = e.touches[0].clientX;
  }

  function handleTouchEnd(e) {
    if (promos.length <= 1 || touchStartX.current === null) return;
    const deltaX = e.changedTouches[0].clientX - touchStartX.current;
    touchStartX.current = null;
    if (Math.abs(deltaX) < 35) return;
    if (deltaX < 0) {
      // Deslizamiento hacia la izquierda -> siguiente
      setIndice((prev) => (prev + 1) % promos.length);
    } else {
      // Deslizamiento hacia la derecha -> anterior
      setIndice((prev) => (prev - 1 + promos.length) % promos.length);
    }
  }

  return (
    <div
      key={actual.id}
      className="promo-float-card"
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      style={{ touchAction: 'pan-y', userSelect: 'none' }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span
            style={{
              background: 'var(--alcer-orange)',
              color: '#fff',
              fontSize: '0.68rem',
              fontWeight: 800,
              padding: '2px 7px',
              borderRadius: 999,
              textTransform: 'uppercase',
              letterSpacing: '0.04em',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            <Megaphone size={11} /> {actual.etiqueta || 'Novedad'}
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
            width: 24,
            height: 24,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--alcer-blue)',
            flexShrink: 0,
          }}
        >
          <X size={14} />
        </button>
      </div>

      <div style={{ fontWeight: 800, color: 'var(--alcer-blue)', fontSize: '0.96rem', marginTop: 5, lineHeight: 1.25 }}>
        {actual.titulo}
      </div>
      <p style={{ margin: '3px 0 0', color: 'var(--text)', fontSize: '0.84rem', lineHeight: 1.35 }}>
        {actual.mensaje}
      </p>

      {promos.length > 1 && (
        <div className="promo-dots" aria-hidden="true">
          {promos.map((p, i) => (
            <span
              key={p.id}
              className={`promo-dot ${i === indice % promos.length ? 'active' : ''}`}
            />
          ))}
        </div>
      )}
    </div>
  );
}
