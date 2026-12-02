-- ============================================================================
-- Botica Natural — Cor livre nos cards da Vitrine de Compostos
-- Arquivo: supabase/migrations/20261201100000_compound_cards_custom_color.sql
-- Rollback: supabase/rollbacks/20261201100000_compound_cards_custom_color_rollback.sql
-- ============================================================================
-- POR QUE: o painel passou a oferecer um seletor de cor livre para o fundo do
-- card. `card_theme` só aceita 5 temas fixos (CHECK), então a cor escolhida
-- precisa de uma coluna própria.
--
-- O QUE FAZ:
--   * Adiciona `card_color` (hex #RRGGBB, opcional).
--   * NULL = o card continua usando o tema de `card_theme` (cards existentes
--     não mudam de aparência).
--   * CHECK aceita apenas o formato #RRGGBB: o valor é aplicado no front via
--     CSSOM (`style.setProperty`), e o formato estrito impede qualquer valor
--     CSS arbitrário mesmo se alguém gravar direto pela API.
--
-- O QUE NÃO MUDA:
--   * Policies RLS e grants (são por tabela; a coluna nova herda os mesmos).
--   * `card_theme` continua existindo e obrigatório (fallback e compatibilidade).
--
-- SEGURO PARA RODAR COM O SITE NO AR: a vitrine pública já cai para `select=*`
-- se a coluna não existir, e a coluna nova é opcional.
-- ============================================================================

BEGIN;

ALTER TABLE public.compound_showcase_cards
  ADD COLUMN IF NOT EXISTS card_color TEXT;

ALTER TABLE public.compound_showcase_cards
  DROP CONSTRAINT IF EXISTS chk_compound_cards_card_color_hex;

ALTER TABLE public.compound_showcase_cards
  ADD CONSTRAINT chk_compound_cards_card_color_hex
  CHECK (card_color IS NULL OR card_color ~ '^#[0-9A-Fa-f]{6}$');

COMMENT ON COLUMN public.compound_showcase_cards.card_color IS
  'Cor de fundo personalizada do card (#RRGGBB). NULL = usa o tema de card_theme.';

-- Atualiza o cache de schema do PostgREST para a API enxergar a coluna na hora
NOTIFY pgrst, 'reload schema';

COMMIT;
