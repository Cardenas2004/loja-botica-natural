-- ============================================================================
-- Botica Natural — Produto em mais de uma categoria
-- Arquivo: supabase/migrations/20261209100000_products_extra_categories.sql
-- Rollback: supabase/rollbacks/20261209100000_products_extra_categories_rollback.sql
-- ============================================================================
-- POR QUE: o painel passou a permitir que um produto apareça em várias
-- categorias do catálogo (ex.: um sérum em "Facial" e em "Antienvelhecimento").
--
-- O QUE FAZ:
--   * Adiciona `extra_category_ids` (UUID[], padrão vazio): categorias ADICIONAIS.
--   * `category_id` continua sendo a categoria PRINCIPAL (selo do card, trilha
--     da página do produto, SEO, mensagem do WhatsApp). Nada disso muda.
--   * CHECKs: sem NULL dentro da lista e no máximo 30 itens.
--   * Trigger: ao excluir uma categoria, o id dela sai da lista dos produtos
--     (array não tem FOREIGN KEY; sem isso ficariam ids órfãos).
--
-- O QUE NÃO MUDA:
--   * Policies RLS e grants (são por tabela; a coluna nova herda os mesmos).
--   * A trigger roda com o usuário que exclui a categoria (admin), sem
--     SECURITY DEFINER: o UPDATE continua sujeito ao RLS de products.
--
-- SEGURO PARA RODAR COM O SITE NO AR: o site e o painel já toleram a coluna
-- ausente (fallback de select) e a coluna nova tem padrão vazio.
-- ============================================================================

BEGIN;

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS extra_category_ids UUID[] NOT NULL DEFAULT '{}';

ALTER TABLE public.products
  DROP CONSTRAINT IF EXISTS chk_products_extra_category_ids;

ALTER TABLE public.products
  ADD CONSTRAINT chk_products_extra_category_ids
  CHECK (
    cardinality(extra_category_ids) <= 30
    AND array_position(extra_category_ids, NULL) IS NULL
  );

COMMENT ON COLUMN public.products.extra_category_ids IS
  'Categorias adicionais em que o produto também aparece no catálogo. category_id segue sendo a principal.';

CREATE OR REPLACE FUNCTION public.remove_deleted_category_from_products()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  UPDATE public.products
     SET extra_category_ids = array_remove(extra_category_ids, OLD.id)
   WHERE OLD.id = ANY (extra_category_ids);
  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION public.remove_deleted_category_from_products() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_categories_remove_from_products ON public.categories;
CREATE TRIGGER trg_categories_remove_from_products
  AFTER DELETE ON public.categories
  FOR EACH ROW
  EXECUTE FUNCTION public.remove_deleted_category_from_products();

-- Atualiza o cache de schema do PostgREST para a API enxergar a coluna na hora
NOTIFY pgrst, 'reload schema';

COMMIT;
