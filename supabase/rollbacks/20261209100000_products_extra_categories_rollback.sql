-- ============================================================================
-- ROLLBACK de supabase/migrations/20261209100000_products_extra_categories.sql
-- Fica fora de migrations/ para nunca ser aplicado por `supabase db push`.
-- ATENÇÃO: apaga as categorias adicionais gravadas; cada produto volta a
-- aparecer só na categoria principal (category_id).
-- ============================================================================

BEGIN;

DROP TRIGGER IF EXISTS trg_categories_remove_from_products ON public.categories;
DROP FUNCTION IF EXISTS public.remove_deleted_category_from_products();

ALTER TABLE public.products
  DROP CONSTRAINT IF EXISTS chk_products_extra_category_ids;

ALTER TABLE public.products
  DROP COLUMN IF EXISTS extra_category_ids;

NOTIFY pgrst, 'reload schema';

COMMIT;
