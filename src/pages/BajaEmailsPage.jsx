import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CheckCircle2, MailX } from 'lucide-react';

export default function BajaEmailsPage() {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [estado, setEstado] = useState('pendiente'); // pendiente | cargando | ok | error

  async function confirmarBaja() {
    setEstado('cargando');
    try {
      const resp = await fetch(`/.netlify/functions/baja-marketing?token=${encodeURIComponent(token)}`, {
        method: 'POST',
      });
      const data = await resp.json();
      setEstado(data?.ok ? 'ok' : 'error');
    } catch {
      setEstado('error');
    }
  }

  return (
    <div className="page-center">
      <div className="card login-card" style={{ maxWidth: 440 }}>
        <img src="/alcer-logo.jpg" alt="Supermercado Alcer" className="brand-logo" />
        <h2 style={{ color: 'var(--alcer-blue)', margin: '14px 0 8px' }}>
          Preferencias de correo
        </h2>

        {!token ? (
          <div className="alert alert-error">Enlace de baja inválido.</div>
        ) : estado === 'ok' ? (
          <>
            <CheckCircle2 size={54} color="var(--success)" style={{ margin: '10px 0' }} />
            <div className="alert alert-success" style={{ textAlign: 'center' }}>
              Listo: te dimos de baja de los correos promocionales de Alcer+. Seguís sumando y canjeando puntos normalmente en la app.
            </div>
          </>
        ) : (
          <>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.94rem' }}>
              Si confirmás, dejarás de recibir correos de novedades y beneficios semanales de <strong>Supermercado Alcer</strong>. Podés volver a activarlos cuando quieras desde tu Perfil en la app.
            </p>
            {estado === 'error' && (
              <div className="alert alert-error">No pudimos procesar la baja. Verificá el enlace o hacelo desde tu Perfil.</div>
            )}
            <button
              type="button"
              className="btn btn-primary btn-full btn-lg"
              disabled={estado === 'cargando'}
              onClick={confirmarBaja}
            >
              <MailX size={20} />
              {estado === 'cargando' ? 'Procesando...' : 'Confirmar baja de correos'}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
