import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CheckCircle2, ShieldCheck } from 'lucide-react';
import { supabase } from '../lib/supabase';

export default function AutorizarTutorPage() {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [estado, setEstado] = useState('pendiente'); // pendiente | cargando | aprobada | error
  const [nombreMenor, setNombreMenor] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  async function handleConfirmar() {
    setEstado('cargando');
    setErrorMsg('');
    try {
      const { data, error } = await supabase.rpc('tutor_aprobar_por_enlace', {
        p_token: token,
      });
      if (error) throw error;
      if (!data?.ok) {
        setEstado('error');
        setErrorMsg(
          data?.motivo === 'enlace_expirado'
            ? 'Este enlace ya venció. Pedile al menor que solicite un nuevo correo desde la app.'
            : 'Este enlace no es válido o ya fue utilizado.'
        );
        return;
      }
      setNombreMenor(data.nombre_menor || '');
      setEstado('aprobada');
    } catch (err) {
      setEstado('error');
      setErrorMsg(err.message || 'No se pudo procesar la autorización.');
    }
  }

  return (
    <div className="page-center">
      <div className="card login-card" style={{ maxWidth: 460 }}>
        <img src="/alcer-logo.jpg" alt="Supermercado Alcer" className="brand-logo" />
        <h2 style={{ color: 'var(--alcer-blue)', margin: '14px 0 8px' }}>
          Autorización de Adulto Responsable
        </h2>

        {!token ? (
          <div className="alert alert-error">Falta el código de autorización en el enlace.</div>
        ) : estado === 'aprobada' ? (
          <>
            <CheckCircle2 size={56} color="var(--success)" style={{ margin: '10px 0' }} />
            <div className="alert alert-success" style={{ textAlign: 'center' }}>
              ¡Autorización confirmada{nombreMenor ? ` para ${nombreMenor}` : ''}! Ya puede usar Alcer+ con normalidad (los beneficios +18 permanecen bloqueados).
            </div>
          </>
        ) : (
          <>
            <p style={{ color: 'var(--text-muted)', textAlign: 'left', fontSize: '0.94rem' }}>
              Al confirmar, declarás ser madre, padre o adulto responsable y autorizás la participación del menor en el programa de fidelización <strong>Alcer+</strong> de Supermercado Alcer (Av. Garré 626, Carlos Tejedor).
            </p>
            {estado === 'error' && <div className="alert alert-error">{errorMsg}</div>}
            <button
              type="button"
              className="btn btn-primary btn-full btn-lg"
              disabled={estado === 'cargando'}
              onClick={handleConfirmar}
            >
              <ShieldCheck size={20} />
              {estado === 'cargando' ? 'Confirmando...' : 'Confirmar autorización'}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
