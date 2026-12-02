-- ============================================================================
-- ROLLBACK de supabase/migrations/20261201100000_compound_cards_custom_color.sql
-- Fica fora de migrations/ para nunca ser aplicado por `supabase db push`.
-- ATENÇÃO: apaga as cores personalizadas gravadas; os cards voltam ao tema de card_theme.
-- ============================================================================

BEGIN;

ALTER TABLE public.compound_showcase_cards
  DROP CONSTRAINT IF EXISTS chk_compound_cards_card_color_hex;

ALTER TABLE public.compound_showcase_cards
  DROP COLUMN IF EXISTS card_color;

NOTIFY pgrst, 'reload schema';

COMMIT;
