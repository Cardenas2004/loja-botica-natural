// @ts-check
import { test, expect } from '@playwright/test';
import { setupPageMocks } from './helpers.js';

/**
 * Busca do cabeçalho (sugestões de produtos) e produto em mais de uma categoria.
 * Dados: tests/e2e/fixtures/fake-supabase.js ("Sérum Renovador C" fica em cat-1 / Dermocosméticos).
 */
test.describe('Busca do cabeçalho', () => {
  test.beforeEach(async ({ page }) => {
    await setupPageMocks(page);
  });

  test('sugere produtos ao digitar, navega pelo teclado e abre o produto', async ({ page }) => {
    await page.setViewportSize({ width: 950, height: 800 });
    await page.goto('/index.html');
    const input = page.locator('#header-search-input');
    await expect(input).toHaveAttribute('placeholder', 'Buscar produto');

    await input.fill('renov');
    const option = page.locator('.header-search__option', { hasText: 'Sérum Renovador C' });
    await expect(option).toBeVisible();
    await expect(option.locator('mark')).toHaveText('Renov');
    // Foto do produto ou, sem foto válida, o ícone da categoria (nunca os dois, nunca vazio)
    await expect(option.locator('img.header-search__photo, .category-svg-icon')).toHaveCount(1);
    await expect(input).toHaveAttribute('aria-expanded', 'true');

    await input.press('ArrowDown');
    await expect(input).toHaveAttribute('aria-activedescendant', /header-search-opt-0/);
    await input.press('Enter');
    // O produto tem página estática no sitemap, então o link vai para ela
    await expect(page).toHaveURL(/\/produtos\/serum-renovador-c\/$/);
  });

  test('Enter sem sugestão escolhida leva ao catálogo já filtrado', async ({ page }) => {
    await page.setViewportSize({ width: 950, height: 800 });
    await page.goto('/index.html');
    const input = page.locator('#header-search-input');
    await input.fill('renov');
    await expect(page.locator('.header-search__option').first()).toBeVisible();
    await input.press('Enter');
    await expect(page).toHaveURL(/produtos\.html\?busca=renov/);
    await expect(page.locator('[data-catalog-search]')).toHaveValue('renov');
    await expect(page.locator('#catalog-grid .product-card', { hasText: 'Sérum Renovador C' })).toBeVisible();
  });

  test('no celular vira ícone que abre e fecha a busca (Esc devolve o foco ao ícone)', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/index.html');
    const input = page.locator('#header-search-input');
    const toggle = page.locator('.header-search-toggle');
    await expect(input).toBeHidden();
    await toggle.click();
    await expect(input).toBeVisible();
    await expect(input).toBeFocused();
    await input.fill('renov');
    await expect(page.locator('.header-search__option', { hasText: 'Sérum Renovador C' })).toBeVisible();
    await input.press('Escape'); // fecha a lista
    await input.press('Escape'); // fecha a busca
    await expect(input).toBeHidden();
    await expect(toggle).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});

test.describe('Catálogo', () => {
  test.beforeEach(async ({ page }) => {
    await setupPageMocks(page);
  });

  test('busca com placeholder curto e sem a barra "Exibindo… / Orientação farmacêutica"', async ({ page }) => {
    await page.goto('/produtos.html');
    await expect(page.locator('[data-catalog-search]')).toHaveAttribute('placeholder', 'Buscar produto');
    await expect(page.locator('#catalog-grid .product-card').first()).toBeVisible();
    await expect(page.getByText('Orientação farmacêutica inclusa')).toHaveCount(0);
    // A contagem continua anunciada para leitores de tela, mas não aparece na tela
    await expect(page.locator('#catalog-count')).toHaveClass(/sr-only/);
  });
});

test.describe('Produto em mais de uma categoria', () => {
  test.beforeEach(async ({ page }) => {
    await setupPageMocks(page);
  });

  test('categoria adicional marcada no painel faz o produto aparecer nos dois filtros do catálogo', async ({ page }) => {
    await page.goto('/admin.html#/produtos');
    await page.locator('#products-tbody a.product-cell-title', { hasText: 'Sérum Renovador C' }).click();

    const chips = page.locator('.category-chips .category-chip');
    // A categoria principal (Dermocosméticos) não aparece como opção extra
    await expect(chips.filter({ hasText: 'Dermocosméticos' })).toHaveCount(0);
    await chips.filter({ hasText: 'Fitoterapia' }).click();
    await expect(page.locator('.category-chips__count')).toHaveText('1 selecionada');

    await page.locator('.product-sticky-footer button', { hasText: 'Salvar e continuar' }).click();
    await expect(page.locator('.toast--success')).toBeVisible();

    for (const hash of ['fitoterapia', 'dermocosmeticos']) {
      await page.goto(`/produtos.html#${hash}`);
      await expect(page.locator('#catalog-grid .product-card', { hasText: 'Sérum Renovador C' })).toBeVisible();
    }

    // Trocar a principal para a categoria que era extra tira ela da lista de extras
    await page.goto('/admin.html#/produtos');
    await page.locator('#products-tbody a.product-cell-title', { hasText: 'Sérum Renovador C' }).click();
    await expect(page.locator('.category-chip:has(input:checked)')).toHaveText(/Fitoterapia/);
    await page.locator('#prod-category').selectOption('cat-2');
    await expect(chips.filter({ hasText: 'Fitoterapia' })).toHaveCount(0);
    await expect(page.locator('.category-chips__count')).toHaveText('');
  });
});
