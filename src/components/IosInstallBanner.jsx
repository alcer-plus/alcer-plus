import { useState } from 'react';
import { Share, X } from 'lucide-react';

export default function IosInstallBanner() {
  const [oculto, setOculto] = useState(() => localStorage.getItem('alcer_ios_banner_dismissed') === '1');

  const esIos = /iPhone|iPad|iPod/i.test(navigator.userAgent);
  const esStandalone =
    window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

  if (!esIos || esStandalone || oculto) return null;

  function cerrar() {
    localStorage.setItem('alcer_ios_banner_dismissed', '1');
    setOculto(true);
  }

  return (
    <div
      className="card"
      style={{
        marginBottom: 14,
        padding: '12px 14px',
        background: '#EEF2FF',
        borderColor: 'var(--alcer-blue)',
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: 10,
      }}
    >
      <div style={{ fontSize: '0.86rem', color: 'var(--alcer-blue)' }}>
        <strong>Instalá Alcer+ en tu iPhone:</strong> tocá{' '}
        <Share size={14} style={{ verticalAlign: 'middle' }} /> <strong>Compartir</strong> abajo y luego{' '}
        <strong>Agregar a pantalla de inicio</strong>.
      </div>
      <button
        type="button"
        onClick={cerrar}
        style={{ background: 'none', border: 'none', color: 'var(--alcer-blue)', padding: 2 }}
        aria-label="Cerrar"
      >
        <X size={16} />
      </button>
    </div>
  );
}
