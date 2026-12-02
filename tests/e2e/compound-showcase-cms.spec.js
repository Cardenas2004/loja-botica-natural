// @ts-check
import { test, expect } from '@playwright/test';
import { setupPageMocks } from './helpers.js';

test.describe('CMS Vitrine de Compostos (#/compostos -> #compounds-showcase)', () => {
  test.beforeEach(async ({ page }) => {
    await setupPageMocks(page);
  });

  test('Permite editar card no painel administrativo com prévia ao vivo e reflete automaticamente na loja pública', async ({
    page,
  }) => {
    await page.goto('/admin.html#/compostos');

    // 1. Tela inicial = lista dos 6 compostos; o formulário NÃO aparece até clicar em Editar
    await expect(page.locator('#compounds-admin-list tr')).toHaveCount(6);
    await expect(page.locator('#compound-form')).toHaveCount(0);

    // 2. Clica em "Editar" no primeiro card ("COMPOSTO ALCACHOFRA + BERINJELA")
    await page.locator('#compounds-admin-list [data-action="edit"]').first().click();
    await expect(page).toHaveURL(/#\/compostos\/.+/);
    await expect(page.locator('#compound-form')).toBeVisible();

    // 3. Modifica título, rótulo impresso, selo de cápsulas, texto do botão e tema visual
    await page.locator('#compound-title').fill('COMPOSTO ESPECIAL\nCOLESTEROL & FÍGADO');
    await page.locator('#compound-label-subtitle').fill('FÓRMULA AVANÇADA');
    await page.locator('#compound-label-title').fill('COLESTEROL\n& FÍGADO');
    await page.locator('#compound-label-badge').fill('90 CÁPSULAS');
    await page.locator('[data-tab="botao"]').click();
    await page.locator('#compound-button-text').fill('EU QUERO');
    await page.locator('[data-tab="visual"]').click();
    // Cor livre pelo seletor (input type=color) — substitui os temas prontos
    await page.locator('#compound-card-color').fill('#5b2a86');
    await expect(page.locator('#compound-card-color-hex')).toHaveValue('#5B2A86');

    // 4. Pré-visualização em tempo real (iframe com o css/style.css público) antes de salvar
    const previewCard = page.frameLocator('.compound-preview-iframe').locator('.compound-card').first();
    await expect(previewCard).toHaveClass(/compound-card--custom/);
    await expect(previewCard).toHaveCSS('background-image', /rgb\(91, 42, 134\)/);
    await expect(previewCard.locator('.compound-card__title')).toContainText('COLESTEROL & FÍGADO');
    await expect(previewCard.locator('.compound-card__label-sub')).toHaveText('FÓRMULA AVANÇADA');
    await expect(previewCard.locator('.compound-card__label-dose')).toHaveText('90 CÁPSULAS');
    await expect(previewCard.locator('.compound-card__btn')).toHaveText('EU QUERO');

    // 5. Salva no Supabase, confirma visualmente e volta para a lista
    await page.locator('#btn-save-compound').click();
    await expect(page.locator('.toast--success')).toBeVisible();
    await expect(page).toHaveURL(/#\/compostos$/);

    // 6. Navega para a loja pública e comprova que a seção #compounds-showcase reflete as alterações
    await page.goto('/index.html');
    const publicFirstCard = page.locator('#compounds-showcase .compound-card').first();
    await expect(publicFirstCard).toBeVisible();
    // A cor livre chega na loja via CSSOM (sem violar o CSP style-src 'self')
    await expect(publicFirstCard).toHaveClass(/compound-card--custom/);
    await expect(publicFirstCard).toHaveCSS('background-image', /rgb\(91, 42, 134\)/);
    await expect(publicFirstCard.locator('.compound-card__title')).toContainText('COLESTEROL & FÍGADO');
    await expect(publicFirstCard.locator('.compound-card__label-sub')).toHaveText('FÓRMULA AVANÇADA');
    await expect(publicFirstCard.locator('.compound-card__label-dose')).toHaveText('90 CÁPSULAS');
    await expect(publicFirstCard.locator('.compound-card__btn')).toHaveText('EU QUERO');
  });

  test('Fluxo lista → editor: validação inline, aviso ao cancelar, exclusão confirmada e preview seguro', async ({
    page,
  }) => {
    /** @type {string[]} */
    const cspViolations = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error' && msg.text().includes('Content Security Policy')) cspViolations.push(msg.text());
    });

    await page.goto('/admin.html#/compostos');
    await expect(page.locator('#compounds-admin-list tr')).toHaveCount(6);

    // Novo composto: título vazio → erro perto do campo, sem salvar
    await page.locator('#btn-new-compound').click();
    await expect(page).toHaveURL(/#\/compostos\/novo$/);
    await page.locator('#btn-save-compound').click();
    await expect(page.locator('#compound-title-error')).toBeVisible();
    await expect(page.locator('#compound-title')).toHaveAttribute('aria-invalid', 'true');

    // Texto com HTML aparece escapado no preview (nenhum elemento injetado)
    await page.locator('#compound-title').fill('<img src=x onerror=alert(1)>');
    const preview = page.frameLocator('.compound-preview-iframe');
    await expect(preview.locator('.compound-card__title')).toContainText('<img src=x onerror=alert(1)>');
    await expect(preview.locator('.compound-card__title img')).toHaveCount(0);
    await expect(page.locator('#compound-title-error')).toBeHidden();

    // Código de cor inválido → erro inline na aba Visual; cor clara → aviso de contraste
    await page.locator('[data-tab="visual"]').click();
    await page.locator('#compound-card-color-hex').fill('#12ZZ00');
    await page.locator('#compound-card-color-hex').blur();
    await expect(page.locator('#compound-card-color-hex-error')).toBeVisible();
    await page.locator('#compound-card-color-hex').fill('#F5E663');
    await expect(page.locator('#compound-card-color-hex-error')).toBeHidden();
    await expect(page.locator('.compound-contrast-note')).toHaveClass(/is-warning/);

    // Cancelar com alterações pendentes pede confirmação; "Descartar" volta para a lista sem salvar
    await page.locator('#btn-cancel-compound').click();
    await page.getByRole('button', { name: /Descartar/ }).click();
    await expect(page).toHaveURL(/#\/compostos$/);
    await expect(page.locator('#compounds-admin-list tr')).toHaveCount(6);

    // Excluir pede confirmação
    await page.locator('#compounds-admin-list [data-action="delete"]').last().click();
    await page.getByRole('button', { name: /Excluir definitivamente/ }).click();
    await expect(page.locator('#compounds-admin-list tr')).toHaveCount(5);

    expect(cspViolations).toEqual([]);
  });

  test('Preserva fallback seguro com os 6 cards oficiais se a tabela retornar vazia', async ({
    page,
  }) => {
    await page.goto('/index.html');
    await page.evaluate(() => {
      window.sessionStorage.setItem(
        '__bn_fake_db__',
        JSON.stringify({
          categories: [],
          products: [],
          carousel_slides: [],
          site_settings: [],
          compound_showcase_cards: [],
          admin_users: ['user-admin-123'],
        })
      );
    });

    await page.reload();
    const cards = page.locator('#compounds-showcase .compound-card');
    await expect(cards).toHaveCount(6);
    await expect(cards.first().locator('.compound-card__title')).toContainText('ALCACHOFRA + BERINJELA');
  });
});
