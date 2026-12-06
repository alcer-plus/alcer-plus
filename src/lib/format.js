export function formatPuntos(valor) {
  const num = Number(valor || 0);
  return new Intl.NumberFormat('es-AR').format(num);
}

export function formatPesosDesdeCentavos(centavos) {
  const pesos = Number(centavos || 0) / 100;
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    minimumFractionDigits: pesos % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(pesos);
}

export function formatFechaHora(iso) {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('es-AR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}

export function formatFechaCorta(iso) {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('es-AR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(new Date(iso));
}

export const LOCALIDADES_ZONA = [
  'Carlos Tejedor',
  'Tres Algarrobos',
  'Colonia Seré',
  'Curarú',
  'Timote',
  'General Villegas',
  'América',
  'Trenque Lauquen',
  'Pehuajó',
  'Henderson',
  'Roberts',
  'Pasteur',
];

export const TIPO_MOVIMIENTO_LABEL = {
  bienvenida: 'Puntos de bienvenida',
  compra_caja: 'Compra en supermercado',
  compra_abaco: 'Compra (ticket Ábaco)',
  canje: 'Canje de beneficio',
  vencimiento: 'Vencimiento de puntos',
  ajuste: 'Ajuste administrativo',
  reversa: 'Reversa / Devolución',
};
