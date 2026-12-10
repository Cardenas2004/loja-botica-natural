// @ts-check
import { test, expect } from '@playwright/test';
import { setupPageMocks } from './helpers.js';

/**
 * Editor de texto rico: fonte, tamanho e alinhamento chegam ao site; botões removidos não aparecem.
 * Toda formatação vira CLASSE (.rt-*) porque o CSP do site bloqueia style="...".
 */
test.describe('Editor de texto rico — fonte, tamanho e alinhamento', () => {
  test.beforeEach(async ({ page }) => {
    await setupPageMocks(page);
  });

  test('formatação aplicada no admin aparece igual na página pública, sem violar o CSP', async ({ page }) => {
    /** @type {string[]} */
    const cspViolations = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error' && msg.text().includes('Content Security Policy')) cspViolations.push(msg.text());
    });

    await page.goto('/admin.html#/produtos');
    const firstLink = page.locator('#products-tbody a.product-cell-title').first();
    const productHref = String(await firstLink.getAttribute('href'));
    const productId = decodeURIComponent(productHref.split('/').pop() || '');
    await firstLink.click();
    await page.locator('[data-tab="conteudo"]').click();

    const field = page.locator('.rte-field[data-field="description"]');
    const toolbarLabels = await field.locator('.rte-toolbar__btn').evaluateAll((buttons) =>
      buttons.map((b) => b.getAttribute('aria-label') || '')
    );
    // Removidos: tachado, títulos (H3/H4) e link
    expect(toolbarLabels.join('|')).not.toMatch(/Tachado|Subtítulo|link/i);
    expect(toolbarLabels.join('|')).toMatch(/Justificar/);

    const editable = field.locator('.rte-editable');
    await editable.click();
    await page.keyboard.press('Control+A');
    await field.locator('.rte-toolbar__select--font').selectOption('rt-font-lora');
    await page.keyboard.press('Control+A');
    await field.locator('.rte-toolbar__select--size').selectOption('20');
    await field.getByRole('button', { name: /Justificar/ }).click();
    await expect(editable).toHaveClass(/rt-align-justify/);

    // Preview ao vivo (iframe produto.html?preview=1)
    const preview = page.frameLocator('.live-preview-iframe').locator('#pdp-desc-full');
    await expect(preview).toHaveClass(/rt-align-justify/);
    await expect(preview.locator('span.rt-font-lora.rt-size-20').first()).toBeVisible();

    await page.locator('.product-sticky-footer button', { hasText: 'Salvar e continuar' }).click();
    await expect(page.locator('.toast--success')).toBeVisible();

    // Página pública reflete a formatação salva
    await page.goto(`/produto.html?id=${encodeURIComponent(productId)}`);
    const publicDesc = page.locator('#pdp-desc-full');
    await expect(publicDesc).toHaveClass(/rt-align-justify/);
    await expect(publicDesc).toHaveCSS('text-align', 'justify');
    const styledSpan = publicDesc.locator('span.rt-font-lora.rt-size-20').first();
    await expect(styledSpan).toHaveCSS('font-family', /Lora/);
    await expect(styledSpan).toHaveCSS('font-size', '20px');
    // O arquivo auto-hospedado (fonts/lora-latin.woff2) foi baixado e está em uso — não é só o fallback
    await expect
      .poll(() => page.evaluate(async () => { await document.fonts.ready; return document.fonts.check('20px Lora'); }))
      .toBe(true);

    expect(cspViolations).toEqual([]);
  });

  test('modo de texto diferente do padrão continua salvo ao reabrir o produto', async ({ page }) => {
    await page.goto('/admin.html#/produtos');
    const firstLink = page.locator('#products-tbody a.product-cell-title').first();
    await firstLink.click();
    await page.locator('[data-tab="conteudo"]').click();
    const modeSelect = page.locator('.rte-field[data-field="description"] .rte-mode-select');
    await modeSelect.selectOption('lines');
    await page.locator('.product-sticky-footer button', { hasText: 'Salvar e continuar' }).click();
    await expect(page.locator('.toast--success')).toBeVisible();

    await page.reload();
    await page.locator('[data-tab="conteudo"]').click();
    await expect(page.locator('.rte-field[data-field="description"] .rte-mode-select')).toHaveValue('lines');
  });

  test('tamanho da fonte é numérico (mínimo 8) e trocar o tamanho de um trecho já formatado funciona', async ({ page }) => {
    await page.goto('/admin.html#/produtos');
    await page.locator('#products-tbody a.product-cell-title').first().click();
    await page.locator('[data-tab="conteudo"]').click();

    const field = page.locator('.rte-field[data-field="description"]');
    const sizeSelect = field.locator('.rte-toolbar__select--size');
    const options = await sizeSelect.locator('option:not([hidden])').allTextContents();
    expect(options.every((t) => /^\d+$/.test(t.trim()))).toBe(true);
    expect(Math.min(...options.map(Number))).toBe(8);
    // Sem tamanho próprio, mostra o tamanho herdado em número (não a palavra "Tamanho")
    await expect(sizeSelect.locator('option:checked')).toHaveText(/^\d+$/);

    const editable = field.locator('.rte-editable');
    // Cada troca precisa substituir a anterior, inclusive de grande para pequeno
    for (const px of ['36', '8', '20']) {
      await editable.click();
      await page.keyboard.press('Control+A');
      await sizeSelect.selectOption(px);
      await expect(editable.locator(`font.rt-size-${px}`).first()).toHaveCSS('font-size', `${px}px`);
    }

    const preview = page.frameLocator('.live-preview-iframe').locator('#pdp-desc-full');
    await expect(preview.locator('span.rt-size-20').first()).toHaveCSS('font-size', '20px');
    await expect(preview.locator('span.rt-size-36, span.rt-size-8')).toHaveCount(0);
  });
});
