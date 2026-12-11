import { useEffect, useState } from 'react';
import { Edit3, Gift, ImagePlus, Plus, Tag, ToggleLeft, ToggleRight, Trash2 } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { formatPuntos } from '../lib/format';
import AdminPromosPortadaSection from './AdminPromosPortadaSection';

const FORM_INICIAL = {
  id: null,
  tipo: 'oferta_descuento',
  titulo: '',
  descripcion: '',
  puntos_requeridos: '',
  porcentaje_descuento: '',
  stock: '',
  imagen_url: '',
  solo_mayores_18: false,
  activo: true,
};

// Comprime y redimensiona la imagen en el navegador (máx 800px, JPEG 82%) para que cargue rápido en 4G
async function comprimirImagen(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const maxDim = 800;
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        if (width >= height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob(
        (blob) => {
          if (!blob) reject(new Error('No se pudo procesar la imagen'));
          else resolve(blob);
        },
        'image/jpeg',
        0.82
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Archivo de imagen inválido'));
    };
    img.src = url;
  });
}

export default function AdminBeneficiosTab({ modoPrograma = 'puntos' }) {
  const [lista, setLista] = useState([]);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState(FORM_INICIAL);
  const [saving, setSaving] = useState(false);
  const [subiendoImg, setSubiendoImg] = useState(false);
  const [msg, setMsg] = useState({ type: '', text: '' });

  useEffect(() => {
    cargar();
  }, []);

  async function cargar() {
    setLoading(true);
    const { data } = await supabase
      .from('beneficios')
      .select('*')
      .order('activo', { ascending: false })
      .order('puntos_requeridos', { ascending: true });
    setLista(data || []);
    setLoading(false);
  }

  async function handleSubirFoto(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setMsg({ type: '', text: '' });
    setSubiendoImg(true);
    try {
      const blob = await comprimirImagen(file);
      const nombreArchivo = `prod_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`;
      const { error: upErr } = await supabase.storage
        .from('beneficios-imagenes')
        .upload(nombreArchivo, blob, { contentType: 'image/jpeg', upsert: false });

      if (upErr) throw upErr;

      const { data: pub } = supabase.storage
        .from('beneficios-imagenes')
        .getPublicUrl(nombreArchivo);

      setForm((prev) => ({ ...prev, imagen_url: pub.publicUrl }));
    } catch (err) {
      setMsg({ type: 'error', text: err.message || 'No se pudo subir la imagen.' });
    } finally {
      setSubiendoImg(false);
      e.target.value = '';
    }
  }

  async function handleGuardar(e) {
    e.preventDefault();
    setMsg({ type: '', text: '' });
    setSaving(true);
    try {
      const payload = {
        tipo: form.tipo,
        titulo: form.titulo.trim(),
        descripcion: form.descripcion.trim() || null,
        puntos_requeridos: parseInt(form.puntos_requeridos, 10),
        porcentaje_descuento:
          form.tipo === 'oferta_descuento' && form.porcentaje_descuento !== ''
            ? Number(form.porcentaje_descuento)
            : null,
        stock: form.stock === '' ? null : parseInt(form.stock, 10),
        imagen_url: form.tipo === 'producto_catalogo' ? (form.imagen_url || null) : null,
        solo_mayores_18: Boolean(form.solo_mayores_18),
        activo: Boolean(form.activo),
        updated_at: new Date().toISOString(),
      };

      if (form.id) {
        const { error } = await supabase.from('beneficios').update(payload).eq('id', form.id);
        if (error) throw error;
        setMsg({ type: 'success', text: 'Beneficio actualizado correctamente.' });
      } else {
        const { error } = await supabase.from('beneficios').insert(payload);
        if (error) throw error;
        setMsg({ type: 'success', text: 'Beneficio creado correctamente.' });
      }
      setForm(FORM_INICIAL);
      await cargar();
    } catch (err) {
      setMsg({ type: 'error', text: err.message || 'No se pudo guardar el beneficio.' });
    } finally {
      setSaving(false);
    }
  }

  async function toggleActivo(item) {
    await supabase
      .from('beneficios')
      .update({ activo: !item.activo, updated_at: new Date().toISOString() })
      .eq('id', item.id);
    await cargar();
  }

  function editar(item) {
    setForm({
      id: item.id,
      tipo: item.tipo,
      titulo: item.titulo,
      descripcion: item.descripcion || '',
      puntos_requeridos: String(item.puntos_requeridos),
      porcentaje_descuento: item.porcentaje_descuento != null ? String(item.porcentaje_descuento) : '',
      stock: item.stock != null ? String(item.stock) : '',
      imagen_url: item.imagen_url || '',
      solo_mayores_18: Boolean(item.solo_mayores_18),
      activo: Boolean(item.activo),
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {modoPrograma === 'pesos_alcer' && (
        <div className="alert alert-warn" style={{ marginBottom: 0 }}>
          <strong>Modo Pesos Alcer activo:</strong> las ofertas y premios del catálogo de puntos están ocultos para los clientes.
          Las <strong>Promociones y avisos en portada (solo texto)</strong> al final de esta pantalla siguen visibles normalmente.
        </div>
      )}
      <div className="card">
        <h2 style={{ margin: '0 0 14px', color: 'var(--alcer-blue)' }}>
          {form.id ? 'Editar Oferta / Premio' : 'Nueva Oferta o Premio del Catálogo'}
        </h2>

        {msg.text && (
          <div className={`alert ${msg.type === 'success' ? 'alert-success' : 'alert-error'}`}>
            {msg.text}
          </div>
        )}

        <form onSubmit={handleGuardar}>
          <div className="form-grid-2">
            <div className="field">
              <label>Tipo</label>
              <select
                value={form.tipo}
                onChange={(e) => setForm({ ...form, tipo: e.target.value })}
              >
                <option value="oferta_descuento">Oferta de descuento (%)</option>
                <option value="producto_catalogo">Producto físico del catálogo</option>
              </select>
            </div>

            <div className="field">
              <label>Título</label>
              <input
                type="text"
                placeholder={form.tipo === 'oferta_descuento' ? 'Ej: 10% de descuento en tu compra' : 'Ej: Pava eléctrica'}
                value={form.titulo}
                onChange={(e) => setForm({ ...form, titulo: e.target.value })}
                required
              />
            </div>

            <div className="field">
              <label>Puntos requeridos</label>
              <input
                type="number"
                min="1"
                step="1"
                placeholder="Ej: 10000"
                value={form.puntos_requeridos}
                onChange={(e) => setForm({ ...form, puntos_requeridos: e.target.value })}
                required
              />
            </div>

            {form.tipo === 'oferta_descuento' ? (
              <div className="field">
                <label>Porcentaje de descuento (%)</label>
                <input
                  type="number"
                  min="1"
                  max="100"
                  step="0.5"
                  placeholder="Ej: 10"
                  value={form.porcentaje_descuento}
                  onChange={(e) => setForm({ ...form, porcentaje_descuento: e.target.value })}
                  required
                />
              </div>
            ) : (
              <div className="field">
                <label>Stock disponible (vacío = ilimitado)</label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  placeholder="Ej: 5"
                  value={form.stock}
                  onChange={(e) => setForm({ ...form, stock: e.target.value })}
                />
              </div>
            )}
          </div>

          {form.tipo === 'producto_catalogo' && (
            <div className="field">
              <label>Foto del producto (opcional)</label>
              <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
                {form.imagen_url && (
                  <img
                    src={form.imagen_url}
                    alt="Vista previa"
                    style={{
                      width: 78,
                      height: 78,
                      objectFit: 'cover',
                      borderRadius: 12,
                      border: '1.5px solid var(--border)',
                    }}
                  />
                )}
                <label className="btn btn-outline" style={{ cursor: 'pointer', marginBottom: 0 }}>
                  <ImagePlus size={18} />
                  {subiendoImg ? 'Subiendo...' : form.imagen_url ? 'Cambiar foto' : 'Subir foto'}
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={handleSubirFoto}
                    disabled={subiendoImg}
                    style={{ display: 'none' }}
                  />
                </label>
                {form.imagen_url && (
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() => setForm((prev) => ({ ...prev, imagen_url: '' }))}
                  >
                    <Trash2 size={16} /> Quitar
                  </button>
                )}
              </div>
              <small>Se comprime automáticamente para cargar rápido en el celular del cliente.</small>
            </div>
          )}

          <div className="field">
            <label>Descripción / condiciones (opcional)</label>
            <input
              type="text"
              placeholder="Ej: Tope de reintegro o retiro por línea de cajas"
              value={form.descripcion}
              onChange={(e) => setForm({ ...form, descripcion: e.target.value })}
            />
          </div>

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={form.solo_mayores_18}
              onChange={(e) => setForm({ ...form, solo_mayores_18: e.target.checked })}
            />
            <span>
              <strong>Solo mayores de 18 años</strong> (se oculta automáticamente a clientes de 13 a 17 años).
            </span>
          </label>

          <div style={{ display: 'flex', gap: 10, marginTop: 10 }}>
            <button type="submit" className="btn btn-primary" disabled={saving || subiendoImg}>
              <Plus size={18} />
              {saving ? 'Guardando...' : form.id ? 'Guardar cambios' : 'Crear beneficio'}
            </button>
            {form.id && (
              <button type="button" className="btn btn-outline" onClick={() => setForm(FORM_INICIAL)}>
                Cancelar edición
              </button>
            )}
          </div>
        </form>
      </div>

      <div className="card">
        <h3 style={{ margin: '0 0 12px', color: 'var(--alcer-blue)' }}>
          Beneficios configurados ({lista.length})
        </h3>
        {loading ? (
          <div className="spinner" />
        ) : lista.length === 0 ? (
          <p style={{ color: 'var(--text-muted)', margin: 0 }}>Todavía no cargaste ofertas ni premios.</p>
        ) : (
          <div className="scroll-list-5">
            {lista.map((b) => (
              <div key={b.id} className="mov-item" style={{ opacity: b.activo ? 1 : 0.55 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  {b.imagen_url && (
                    <img
                      src={b.imagen_url}
                      alt={b.titulo}
                      style={{
                        width: 52,
                        height: 52,
                        objectFit: 'cover',
                        borderRadius: 10,
                        border: '1px solid var(--border)',
                        flexShrink: 0,
                      }}
                    />
                  )}
                  <div>
                    <div style={{ fontWeight: 800, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      {b.tipo === 'oferta_descuento' ? <Tag size={16} color="var(--alcer-orange)" /> : <Gift size={16} color="var(--alcer-blue)" />}
                      {b.titulo}
                      {b.solo_mayores_18 && (
                        <span className="topbar-badge" style={{ background: 'var(--danger)' }}>+18</span>
                      )}
                    </div>
                    <small style={{ color: 'var(--text-muted)' }}>
                      <strong>{formatPuntos(b.puntos_requeridos)} pts</strong>
                      {b.porcentaje_descuento ? ` · ${b.porcentaje_descuento}% desc.` : ''}
                      {b.stock != null ? ` · Stock: ${b.stock}` : ''}
                      {b.descripcion ? ` · ${b.descripcion}` : ''}
                    </small>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="btn btn-outline" style={{ padding: '6px 10px' }} onClick={() => editar(b)} title="Editar">
                    <Edit3 size={16} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline"
                    style={{ padding: '6px 10px' }}
                    onClick={() => toggleActivo(b)}
                    title={b.activo ? 'Desactivar' : 'Activar'}
                  >
                    {b.activo ? <ToggleRight size={20} color="var(--success)" /> : <ToggleLeft size={20} />}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <AdminPromosPortadaSection />
    </div>
  );
}
