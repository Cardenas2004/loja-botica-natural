// @ts-check
/**
 * Busca do cabeçalho com sugestões de produtos (todas as páginas públicas).
 *
 * - Sem JS o <form> continua funcionando: envia `?busca=` para o catálogo.
 * - A lista de produtos (id, nome, slug, categoria e foto) é baixada uma vez, no primeiro foco.
 * - Padrão WAI-ARIA 1.2 "combobox + listbox": setas navegam, Enter abre, Esc fecha.
 * - Em telas estreitas a barra vira um ícone (CSS) que abre a busca por cima do cabeçalho.
 */
import { DB_TABLES, fetchPublicTable, resolveSafeStorageImageUrl } from './publicApi.js';
import { buildProductDetailHref, loadBuiltProductSlugs } from './whatsapp.js';
import { createCategoryIconElement } from './shared/categoryIcons.js';

const MAX_SUGGESTIONS = 6;
const QUERY_MAX_LENGTH = 100;

/**
 * Minúsculas e sem acento, caractere a caractere: o índice de um trecho encontrado vale também no
 * texto original (para destacar o pedaço digitado no nome).
 * @param {string} text
 */
export function normalizeSearchText(text) {
  return Array.from(String(text || ''), (ch) => {
    const base = ch.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    return base.length === 1 ? base : ch.toLowerCase().charAt(0) || ' ';
  }).join('');
}

/**
 * Filtra e ordena produtos pelo texto digitado: todas as palavras precisam aparecer no nome ou na
 * categoria; nome que começa com o termo vem primeiro, depois palavra que começa com ele.
 * @param {Array<{ name: string, category: string }>} products
 * @param {string} rawQuery
 * @param {number} [limit]
 */
export function rankProducts(products, rawQuery, limit = MAX_SUGGESTIONS) {
  const query = normalizeSearchText(rawQuery).trim().replace(/\s+/g, ' ');
  if (!query) return [];
  const tokens = query.split(' ');

  /** @type {Array<{ product: any, score: number }>} */
  const scored = [];
  for (const product of products) {
    const name = normalizeSearchText(product.name);
    const haystack = `${name} ${normalizeSearchText(product.category)}`;
    if (!tokens.every((t) => haystack.includes(t))) continue;
    let score = 3;
    if (name.startsWith(query)) score = 0;
    else if (name.includes(` ${query}`)) score = 1;
    else if (name.includes(query)) score = 2;
    scored.push({ product, score });
  }
  return scored
    .sort((a, b) => a.score - b.score || a.product.name.localeCompare(b.product.name, 'pt-BR'))
    .slice(0, limit)
    .map((s) => s.product);
}

/**
 * Link da página do produto a partir da raiz do site (funciona também em /produtos/<slug>/).
 * @param {any} product
 * @param {Set<string> | null} builtSlugs
 */
function productHref(product, builtSlugs) {
  return `/${buildProductDetailHref(product, { builtSlugs })}`;
}

/** @type {Promise<Array<{ id: string, name: string, slug: string, category: string, categoryId: string, image: string, href: string }>> | null} */
let productsPromise = null;

function loadProducts() {
  productsPromise ??= Promise.all([
    fetchPublicTable(
      DB_TABLES.PRODUCTS,
      { select: 'id,name,slug,category_id,image_url,image_path,categories(name)', is_active: 'eq.true', order: 'name.asc' },
      { fallbackSelect: '*,categories(id,name,slug)' }
    ),
    loadBuiltProductSlugs().catch(() => null),
  ]).then(([{ data, error }, builtSlugs]) => {
    if (error || !Array.isArray(data)) {
      productsPromise = null; // permite tentar de novo no próximo foco
      throw error || new Error('Lista de produtos indisponível');
    }
    return data
      .filter((p) => p && String(p.name || '').trim())
      .map((p) => {
        const joined = Array.isArray(p.categories) ? p.categories[0] : p.categories;
        return {
          id: String(p.id),
          name: String(p.name).trim(),
          slug: String(p.slug || ''),
          category: String(joined?.name || '').trim(),
          categoryId: String(p.category_id || ''),
          image: resolveSafeStorageImageUrl(p.image_url, p.image_path),
          href: productHref(p, builtSlugs),
        };
      });
  });
  return productsPromise;
}

/**
 * Nome com o trecho digitado em <mark> (texto montado por nós DOM, sem innerHTML).
 * @param {string} name
 * @param {string} rawQuery
 */
function highlightedName(name, rawQuery) {
  const frag = document.createDocumentFragment();
  const query = normalizeSearchText(rawQuery).trim().replace(/\s+/g, ' ');
  const normalized = normalizeSearchText(name);
  const start = query && normalized.length === name.length ? normalized.indexOf(query) : -1;
  if (start < 0) {
    frag.append(name);
    return frag;
  }
  const mark = document.createElement('mark');
  mark.textContent = name.slice(start, start + query.length);
  frag.append(name.slice(0, start), mark, name.slice(start + query.length));
  return frag;
}

/**
 * @param {HTMLFormElement} form
 */
export function initHeaderSearch(form) {
  const input = /** @type {HTMLInputElement | null} */ (form.querySelector('.header-search__input'));
  const list = /** @type {HTMLUListElement | null} */ (form.querySelector('.header-search__list'));
  const closeBtn = form.querySelector('.header-search__close');
  const header = form.closest('.header');
  const toggle = /** @type {HTMLButtonElement | null} */ (
    header?.querySelector(`.header-search-toggle[aria-controls="${form.id}"]`) || null
  );
  if (!input || !list || form.dataset.bound === '1') return;
  form.dataset.bound = '1';

  /** @type {HTMLElement[]} */
  let options = [];
  let activeIndex = -1;
  let renderToken = 0;

  const catalogHref = (/** @type {string} */ q) => {
    const url = new URL(form.getAttribute('action') || 'produtos.html', window.location.href);
    if (q) url.searchParams.set('busca', q);
    return url.pathname + url.search;
  };

  const setActive = (/** @type {number} */ index) => {
    options.forEach((opt, i) => {
      const isActive = i === index;
      opt.classList.toggle('is-active', isActive);
      opt.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });
    activeIndex = index;
    if (index >= 0 && options[index]) {
      input.setAttribute('aria-activedescendant', options[index].id);
      options[index].scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  };

  const closeList = () => {
    list.hidden = true;
    list.replaceChildren();
    options = [];
    setActive(-1);
    input.setAttribute('aria-expanded', 'false');
  };

  const openList = () => {
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };

  /**
   * @param {string} id
   * @param {string} href
   * @param {Node[]} children
   * @param {string} [extraClass]
   */
  const buildOption = (id, href, children, extraClass = '') => {
    const li = document.createElement('li');
    li.id = id;
    li.className = `header-search__option${extraClass ? ` ${extraClass}` : ''}`;
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', 'false');
    li.dataset.href = href;
    li.append(...children);
    return li;
  };

  /** @param {string} text */
  const buildMessage = (text) => {
    const li = document.createElement('li');
    li.className = 'header-search__message';
    li.setAttribute('role', 'presentation');
    li.textContent = text;
    return li;
  };

  const render = async () => {
    const query = input.value.trim().slice(0, QUERY_MAX_LENGTH);
    const token = ++renderToken;
    if (!query) {
      closeList();
      return;
    }

    /** @type {Awaited<ReturnType<typeof loadProducts>> | null} */
    let products = null;
    try {
      const pending = loadProducts();
      if (list.hidden || !options.length) {
        list.replaceChildren(buildMessage('Buscando produtos…'));
        openList();
      }
      products = await pending;
    } catch {
      products = null;
    }
    if (token !== renderToken) return; // o usuário continuou digitando

    const matches = products ? rankProducts(products, query) : [];
    const items = matches.map((p, i) => {
      const icon = document.createElement('span');
      icon.className = 'header-search__icon-badge';
      icon.setAttribute('aria-hidden', 'true');
      const categoryIcon = () => icon.replaceChildren(createCategoryIconElement(p.category, p.categoryId));
      if (p.image) {
        // Foto do produto; sem foto (ou se ela falhar) fica o ícone da categoria
        icon.classList.add('header-search__icon-badge--photo');
        const img = document.createElement('img');
        img.className = 'header-search__photo';
        img.src = p.image;
        img.alt = '';
        img.width = 44;
        img.height = 44;
        img.decoding = 'async';
        img.addEventListener('error', () => {
          icon.classList.remove('header-search__icon-badge--photo');
          categoryIcon();
        }, { once: true });
        icon.append(img);
      } else {
        categoryIcon();
      }
      const text = document.createElement('span');
      text.className = 'header-search__text';
      const name = document.createElement('span');
      name.className = 'header-search__name';
      name.append(highlightedName(p.name, query));
      text.append(name);
      if (p.category) {
        const cat = document.createElement('span');
        cat.className = 'header-search__category';
        cat.textContent = p.category;
        text.append(cat);
      }
      return buildOption(`${form.id}-opt-${i}`, p.href, [icon, text]);
    });

    const seeAllLabel = document.createElement('span');
    seeAllLabel.className = 'header-search__see-all-label';
    seeAllLabel.textContent = `Ver todos os resultados para “${query}”`;
    const seeAll = buildOption(`${form.id}-opt-all`, catalogHref(query), [seeAllLabel], 'header-search__option--all');

    const children = [];
    if (!products) children.push(buildMessage('Não foi possível carregar as sugestões agora.'));
    else if (!matches.length) children.push(buildMessage(`Nenhum produto encontrado para “${query}”.`));
    children.push(...items, seeAll);

    list.replaceChildren(...children);
    options = [...items, seeAll];
    setActive(-1);
    openList();
  };

  /** @param {HTMLElement} option */
  const go = (option) => {
    const href = option.dataset.href;
    if (href) window.location.assign(href);
  };

  const setCompactOpen = (/** @type {boolean} */ open) => {
    if (!header || !toggle) return;
    header.classList.toggle('is-search-open', open);
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      input.focus();
    } else {
      closeList();
    }
  };

  let debounceTimer = 0;
  input.addEventListener('input', () => {
    window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(render, 90);
  });

  input.addEventListener('focus', () => {
    loadProducts().catch(() => {});
    if (input.value.trim()) render();
  });

  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (list.hidden) {
        render();
        return;
      }
      if (!options.length) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = activeIndex < 0 && step < 0 ? options.length - 1 : (activeIndex + step + options.length) % options.length;
      setActive(next);
    } else if (event.key === 'Enter') {
      if (activeIndex >= 0 && options[activeIndex]) {
        event.preventDefault();
        go(options[activeIndex]);
      }
      // sem item ativo: o <form> envia normalmente para o catálogo com ?busca=
    } else if (event.key === 'Escape') {
      if (!list.hidden) {
        event.preventDefault();
        closeList();
      } else if (header?.classList.contains('is-search-open')) {
        event.preventDefault();
        setCompactOpen(false);
        toggle?.focus();
      }
    } else if (event.key === 'Tab') {
      closeList();
    }
  });

  // mousedown no item não pode tirar o foco do campo antes do clique
  list.addEventListener('mousedown', (event) => event.preventDefault());
  list.addEventListener('click', (event) => {
    const option = /** @type {HTMLElement | null} */ (
      /** @type {HTMLElement} */ (event.target).closest('.header-search__option')
    );
    if (option) go(option);
  });
  list.addEventListener('mousemove', (event) => {
    const option = /** @type {HTMLElement | null} */ (
      /** @type {HTMLElement} */ (event.target).closest('.header-search__option')
    );
    const index = option ? options.indexOf(option) : -1;
    if (index >= 0 && index !== activeIndex) setActive(index);
  });

  form.addEventListener('submit', (event) => {
    const query = input.value.trim();
    if (!query) {
      event.preventDefault();
      input.focus();
      return;
    }
    input.value = query.slice(0, QUERY_MAX_LENGTH);
  });

  toggle?.addEventListener('click', () => setCompactOpen(!header?.classList.contains('is-search-open')));
  closeBtn?.addEventListener('click', () => {
    setCompactOpen(false);
    toggle?.focus();
  });

  document.addEventListener('pointerdown', (event) => {
    const target = /** @type {Node} */ (event.target);
    if (form.contains(target) || toggle?.contains(target)) return;
    closeList();
    if (header?.classList.contains('is-search-open') && !input.value.trim()) setCompactOpen(false);
  });
}
