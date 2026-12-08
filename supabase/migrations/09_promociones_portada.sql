-- ============================================================================
-- Fidelización-Alcer+ — Migración 09: Promociones y avisos de texto en portada
-- Solo texto, gestionadas por admin y visibles para clientes en /.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.promociones_portada (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  etiqueta text NOT NULL DEFAULT 'Novedad',
  titulo text NOT NULL,
  mensaje text NOT NULL,
  activo boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_promociones_portada_activo
  ON public.promociones_portada (activo, created_at DESC);

ALTER TABLE public.promociones_portada ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS promos_portada_select ON public.promociones_portada;
CREATE POLICY promos_portada_select ON public.promociones_portada
  FOR SELECT TO authenticated
  USING (activo = true OR public.mi_rol() = 'admin');

DROP POLICY IF EXISTS promos_portada_admin_all ON public.promociones_portada;
CREATE POLICY promos_portada_admin_all ON public.promociones_portada
  FOR ALL TO authenticated
  USING (public.mi_rol() = 'admin')
  WITH CHECK (public.mi_rol() = 'admin');
