import { useState } from 'react';
import { Lock, User } from 'lucide-react';
import { supabase, operadorAEmail } from '../lib/supabase';

export default function OperadorLogin({ titulo, subtitulo, placeholderUsuario, rolEsperado, onSuccess }) {
  const [usuario, setUsuario] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const email = operadorAEmail(usuario);
      const { data, error: authErr } = await supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (authErr || !data?.user) {
        setError('Usuario o contraseña incorrectos.');
        return;
      }

      const { data: perfil, error: perfErr } = await supabase
        .from('perfiles')
        .select('id, rol, nombre, email')
        .eq('id', data.user.id)
        .single();

      if (perfErr || !perfil || perfil.rol !== rolEsperado) {
        await supabase.auth.signOut();
        setError(`Esta cuenta no tiene permisos de ${rolEsperado}.`);
        return;
      }

      onSuccess(perfil);
    } catch (err) {
      setError(err.message || 'Error al iniciar sesión.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="page-center">
      <div className="card login-card">
        <img src="/alcer-logo.jpg" alt="Supermercado Alcer" className="brand-logo" />
        <h2 style={{ margin: '14px 0 4px', color: 'var(--alcer-blue)' }}>{titulo}</h2>
        <p style={{ margin: '0 0 20px', color: 'var(--text-muted)', fontSize: '0.92rem' }}>
          {subtitulo}
        </p>

        {error && <div className="alert alert-error">{error}</div>}

        <form onSubmit={handleSubmit}>
          <div className="field">
            <label>Usuario</label>
            <div style={{ position: 'relative' }}>
              <input
                type="text"
                value={usuario}
                onChange={(e) => setUsuario(e.target.value)}
                placeholder={placeholderUsuario}
                autoComplete="username"
                required
              />
            </div>
          </div>

          <div className="field">
            <label>Contraseña</label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••"
              autoComplete="current-password"
              required
            />
          </div>

          <button type="submit" className="btn btn-primary btn-full btn-lg" disabled={loading}>
            <Lock size={18} />
            {loading ? 'Ingresando...' : 'Ingresar'}
          </button>
        </form>
      </div>
    </div>
  );
}
