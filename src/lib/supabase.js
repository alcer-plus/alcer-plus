import { createClient } from '@supabase/supabase-js';
import { IS_NATIVE_APP } from './api';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  console.error('Faltan VITE_SUPABASE_URL o VITE_SUPABASE_ANON_KEY en las variables de entorno.');
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    flowType: 'pkce',
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: !IS_NATIVE_APP,
  },
});

export function operadorAEmail(usuario) {
  const limpio = (usuario || '').trim().toLowerCase();
  if (!limpio) return '';
  if (limpio.includes('@')) return limpio;
  return `${limpio}@alcer.local`;
}
