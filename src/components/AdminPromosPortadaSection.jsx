import { useEffect, useState } from 'react';
import { Edit3, Megaphone, Plus, ToggleLeft, ToggleRight, Trash2 } from 'lucide-react';
import { supabase } from '../lib/supabase';

const PROMO_INICIAL = {
  id: null,
  etiqueta: 'Promo',
  titulo: '',
  mensaje: '',
  activo: true,
};

export default function AdminPromosPortadaSection() {
  const [promos, setPromos] = useState([]);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState(PROMO_INICIAL);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState({ type: '', text: '' });

  useEffect(() => {
    cargar();
  }, []);

  async function cargar() {
    setLoading(true);
    const { data } = await supabase
      .from('promociones_portada')
      .select('*')
      .order('activo', { ascending: false })
      .order('created_at', { ascending: false });
    setPromos(data || []);
    setLoading(false);
  }

  async function handleGuardar(e) {
    e.preventDefault();
    setMsg({ type: '', text: '' });
    setSaving(true);
    try {
      const payload = {
        etiqueta: form.etiqueta.trim() || 'Novedad',
        titulo: form.titulo.trim(),
        mensaje: form.mensaje.trim(),
        activo: Boolean(form.activo),
        updated_at: new Date().toISOString(),
      };
      if (form.id) {
        const { error } = await supabase.from('promociones_portada').update(payload).eq('id', form.id);
        if (error) throw error;
        setMsg({ type: 'success', text: 'Aviso de portada actualizado.' });
      } else {
        const { error } = await supabase.from('promociones_portada').insert(payload);
        if (error) throw error;
        setMsg({ type: 'success', text: 'Aviso de portada creado.' });
      }
      setForm(PROMO_INICIAL);
      await cargar();
    } catch (err) {
      setMsg({ type: 'error', text: err.message || 'No se pudo guardar.' });
    } finally {
      setSaving(false);
    }
  }

  async function toggleActivo(item) {
    await supabase
      .from('promociones_portada')
      .update({ activo: !item.activo, updated_at: new Date().toISOString() })
      .eq('id', item.id);
    await cargar();
  }

  async function eliminar(item) {
    if (!window.confirm(`¿Eliminar "${item.titulo}"?`)) return;
    await supabase.from('promociones_portada').delete().eq('id', item.id);
    await cargar();
  }

  return (
    <div className="card">
      <h2 style={{ margin: '0 0 6px', color: 'var(--alcer-blue)', display: 'flex', alignItems: 'center', gap: 8 }}>
        <Megaphone size={20} color="var(--alcer-orange)" /> Promociones y avisos en portada (solo texto)
      </h2>
      <p style={{ margin: '0 0 14px', color: 'var(--text-muted)', fontSize: '0.9rem' }}>
        Aparecen como tarjeta flotante en la pantalla principal del cliente (debajo de Sumar puntos) para difundir ofertas generales o avisos del supermercado.
      </p>

      {msg.text && (
        <div className={`alert ${msg.type === 'success' ? 'alert-success' : 'alert-error'}`}>
          {msg.text}
        </div>
      )}

      <form onSubmit={handleGuardar}>
        <div className="form-grid-2">
          <div className="field">
            <label>Etiqueta</label>
            <select
              value={form.etiqueta}
              onChange={(e) => setForm({ ...form, etiqueta: e.target.value })}
            >
              <option value="Promo">Promo</option>
              <option value="Oferta">Oferta</option>
              <option value="Novedad">Novedad</option>
              <option value="Aviso">Aviso</option>
            </select>
          </div>

          <div className="field">
            <label>Título</label>
            <input
              type="text"
              maxLength={80}
              placeholder="Ej: ¡Jueves de Carnicería!"
              value={form.titulo}
              onChange={(e) => setForm({ ...form, titulo: e.target.value })}
              required
            />
          </div>
        </div>

        <div className="field">
          <label>Texto del aviso</label>
          <input
            type="text"
            maxLength={220}
            placeholder="Ej: 15% de descuento en cortes seleccionados abonando en efectivo o débito."
            value={form.mensaje}
            onChange={(e) => setForm({ ...form, mensaje: e.target.value })}
            required
          />
        </div>

        <div style={{ display: 'flex', gap: 10 }}>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            <Plus size={18} />
            {saving ? 'Guardando...' : form.id ? 'Guardar aviso' : 'Agregar a portada'}
          </button>
          {form.id && (
            <button type="button" className="btn btn-outline" onClick={() => setForm(PROMO_INICIAL)}>
              Cancelar
            </button>
          )}
        </div>
      </form>

      <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '18px 0 12px' }} />

      {loading ? (
        <div className="spinner" />
      ) : promos.length === 0 ? (
        <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: '0.9rem' }}>
          Sin avisos cargados todavía.
        </p>
      ) : (
        <div className="scroll-list-5">
          {promos.map((p) => (
            <div key={p.id} className="mov-item" style={{ opacity: p.activo ? 1 : 0.55 }}>
              <div>
                <div style={{ fontWeight: 800, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span className="topbar-badge">{p.etiqueta}</span>
                  {p.titulo}
                </div>
                <small style={{ color: 'var(--text-muted)' }}>{p.mensaje}</small>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-outline"
                  style={{ padding: '6px 9px' }}
                  onClick={() => setForm({ id: p.id, etiqueta: p.etiqueta, titulo: p.titulo, mensaje: p.mensaje, activo: p.activo })}
                  title="Editar"
                >
                  <Edit3 size={15} />
                </button>
                <button
                  type="button"
                  className="btn btn-outline"
                  style={{ padding: '6px 9px' }}
                  onClick={() => toggleActivo(p)}
                  title={p.activo ? 'Ocultar' : 'Mostrar'}
                >
                  {p.activo ? <ToggleRight size={19} color="var(--success)" /> : <ToggleLeft size={19} />}
                </button>
                <button
                  type="button"
                  className="btn btn-outline"
                  style={{ padding: '6px 9px', color: 'var(--danger)' }}
                  onClick={() => eliminar(p)}
                  title="Eliminar"
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
