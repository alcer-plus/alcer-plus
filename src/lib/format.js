export function formatPuntos(valor) {
  const num = Number(valor || 0);
  return new Intl.NumberFormat('es-AR').format(num);
}

export function formatUnidad(valor, modo = 'puntos', { conSigno = false, sufijoAlcer = false } = {}) {
  const num = Number(valor || 0);
  const absFmt = new Intl.NumberFormat('es-AR').format(Math.abs(num));
  const signo = conSigno ? (num > 0 ? '+' : num < 0 ? '-' : '') : num < 0 ? '-' : '';
  if (modo === 'pesos_alcer') {
    return `${signo}$ ${absFmt}${sufijoAlcer ? ' Alcer' : ''}`;
  }
  return `${signo}${absFmt} pts`;
}

export function calcularPesosAlcerPreview(montoPesos, porcentaje, redondeo = 'abajo') {
  const monto = Number(montoPesos || 0);
  const pct = Number(porcentaje || 0);
  if (monto <= 0 || pct <= 0) return 0;
  const centavos = Math.round(monto * 100);
  const bps = Math.round(pct * 100);
  const exacto = (centavos * bps) / 1000000;
  if (redondeo === 'arriba') return Math.ceil(exacto);
  if (redondeo === 'cercano') return Math.floor(exacto + 0.5);
  return Math.floor(exacto);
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
  compra_abaco: 'Compra (ticket del sistema)',
  canje: 'Canje de beneficio',
  vencimiento: 'Vencimiento de puntos',
  ajuste: 'Ajuste administrativo',
  reversa: 'Reversa / Devolución',
};
