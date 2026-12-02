// @ts-check
/**
 * View: Lista da Vitrine de Compostos (`#/compostos`).
 *
 * Segue o mesmo fluxo da área de Produtos: primeiro a lista dos cards cadastrados
 * (tabela responsiva que vira cards no celular), com busca, filtro de status, reordenação
 * e ações em linha. O formulário só aparece ao clicar em "Editar" ou "Adicionar composto",
 * que levam para `#/compostos/:id` e `#/compostos/novo` (ver `compoundForm.js`).
 */

import { normalizeSupabaseError } from '../../supabaseClient.js';
import { state, subscribe } from '../state.js';
import {
  saveCompoundCard,
  deleteCompoundCard,
  reorderCompoundCards,
  toggleCompoundCardStatus,
  seedDefaultCompoundCards,
} from '../api.js';
import {
  el,
  createIcon,
  debounce,
  showToast,
  confirmAction,
  setButtonLoading,
  createEmptyState,
} from '../ui.js';
import {
  CARD_THEMES,
  DEFAULT_BOTTLE_IMAGE_URL,
  applyCompoundCardColor,
  normalizeHexColor,
  resolveCompoundDestination,
} from '../../shared/compoundShowcaseRenderer.js';

/**
 * Converte o título multilinha do card ("COMPOSTO\nDRENANTE") em uma linha só para listagens.
 * @param {any} card
 */
export function getCompoundPlainTitle(card) {
  return String(card?.title || '').replace(/\s+/g, ' ').trim() || 'Composto sem título';
}

/**
 * Miniatura do card: fundo na cor do tema (classe CSS, sem style inline) + imagem do frasco.
 * @param {any} card
 */
export function createCompoundThumb(card) {
  const theme = CARD_THEMES.some((t) => t.id === card?.card_theme) ? card.card_theme : 'green';
  const img = /** @type {HTMLImageElement} */ (
    el('img', {
      src: String(card?.image_url || '').trim() || DEFAULT_BOTTLE_IMAGE_URL,
      alt: '',
      width: '40',
      height: '70',
      loading: 'lazy',
      decoding: 'async',
    })
  );
  img.addEventListener('error', () => {
    if (!img.src.endsWith(DEFAULT_BOTTLE_IMAGE_URL)) img.src = DEFAULT_BOTTLE_IMAGE_URL;
  });
  const customColor = normalizeHexColor(card?.card_color);
  const thumb = el(
    'span',
    { className: `compound-thumb compound-thumb--${customColor ? 'custom' : theme}`, 'aria-hidden': 'true' },
    [img]
  );
  if (customColor) applyCompoundCardColor(thumb, customColor);
  return thumb;
}

/**
 * Renderiza a listagem da Vitrine de Compostos.
 * @param {HTMLElement} container
 * @param {{ navigate: (hash: string) => void }} router
 * @returns {() => void} cleanup
 */
export function renderCompoundsView(container, router) {
  /** Filtros locais desta tela (não precisam persistir entre rotas). */
  const filters = { search: '', status: 'all' };

  /* ---------------- Controles de busca e filtro (mesmas classes de produtos) ---------------- */
  const searchInput = /** @type {HTMLInputElement} */ (
    el('input', {
      type: 'search',
      id: 'search-compounds',
      className: 'form-control form-control--with-icon',
      placeholder: 'Buscar por título ou texto do rótulo...',
      'aria-label': 'Buscar compostos da vitrine',
    })
  );

  const statusSelect = /** @type {HTMLSelectElement} */ (
    el(
      'select',
      { id: 'filter-compound-status', className: 'form-control form-select', 'aria-label': 'Filtrar por status' },
      [
        el('option', { value: 'all', textContent: 'Todos os status' }),
        el('option', { value: 'active', textContent: 'Apenas ativos' }),
        el('option', { value: 'inactive', textContent: 'Apenas ocultos' }),
      ]
    )
  );

  const counterBadge = el('span', { className: 'badge badge-muted', id: 'compounds-counter' });

  const tbody = el('tbody', { id: 'compounds-admin-list' });
  const tableWrap = el('div', { className: 'table-responsive' }, [
    el('table', { className: 'admin-table compound-table', 'aria-label': 'Cards da Vitrine de Compostos' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { scope: 'col', className: 'col-order', textContent: 'Ordem' }),
          el('th', { scope: 'col', className: 'col-thumb', textContent: 'Miniatura' }),
          el('th', { scope: 'col', textContent: 'Composto' }),
          el('th', { scope: 'col', textContent: 'Botão leva para' }),
          el('th', { scope: 'col', textContent: 'Status' }),
          el('th', { scope: 'col', className: 'col-actions', textContent: 'Ações' }),
        ]),
      ]),
      tbody,
    ]),
  ]);

  const reorderHint = el('p', {
    className: 'form-hint compound-reorder-hint',
    textContent: 'Use as setas (ou arraste a linha no computador) para mudar a ordem na página inicial.',
  });
  const emptyStateSlot = el('div', {});

  /* ---------------- Ações ---------------- */

  /**
   * Troca a posição de um card com o vizinho e persiste a nova ordem completa.
   * @param {number} index posição atual na lista completa
   * @param {-1 | 1} direction
   */
  async function moveCard(index, direction) {
    const ids = (state.compoundCards || []).map((c) => String(c.id));
    const target = index + direction;
    if (target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    await persistOrder(ids);
  }

  /** @param {string[]} orderedIds */
  async function persistOrder(orderedIds) {
    try {
      await reorderCompoundCards(orderedIds);
      showToast('Ordem da vitrine atualizada!', 'success');
    } catch (err) {
      console.error('[compostos] falha ao reordenar', err);
      showToast(normalizeSupabaseError(err, 'Erro ao reordenar a vitrine').userMessage, 'error');
    }
  }

  /** @param {any} card */
  async function toggleStatus(card) {
    const willActivate = card.is_active === false;
    try {
      await toggleCompoundCardStatus(card.id, willActivate);
      showToast(
        willActivate
          ? `"${getCompoundPlainTitle(card)}" agora aparece na loja.`
          : `"${getCompoundPlainTitle(card)}" foi ocultado da loja.`,
        'success'
      );
    } catch (err) {
      console.error('[compostos] falha ao alterar status', err);
      showToast(normalizeSupabaseError(err, 'Erro ao alterar a visibilidade').userMessage, 'error');
    }
  }

  /**
   * Duplica como rascunho inativo. As imagens personalizadas não são copiadas de propósito:
   * os dois cards apontariam para o mesmo arquivo e excluir um apagaria a imagem do outro.
   * @param {any} card
   */
  async function duplicateCard(card) {
    try {
      await saveCompoundCard({
        ...card,
        title: `${card.title} (CÓPIA)`.slice(0, 120),
        display_order: (state.compoundCards || []).length,
        is_active: false,
      });
      showToast('Cópia criada como oculta (sem as imagens personalizadas). Edite e ative quando quiser.', 'success');
    } catch (err) {
      console.error('[compostos] falha ao duplicar', err);
      showToast(normalizeSupabaseError(err, 'Erro ao duplicar o card').userMessage, 'error');
    }
  }

  /** @param {any} card */
  async function deleteCard(card) {
    const title = getCompoundPlainTitle(card);
    const confirmed = await confirmAction({
      title: 'Excluir composto da vitrine',
      message: `Tem certeza que deseja excluir "${title}"? As imagens personalizadas dele também serão apagadas. Para apenas tirar da loja, use "Ocultar". Esta ação não pode ser desfeita.`,
      confirmLabel: 'Excluir definitivamente',
    });
    if (!confirmed) return;

    try {
      await deleteCompoundCard(card);
      showToast(`"${title}" foi excluído da vitrine.`, 'success');
    } catch (err) {
      console.error('[compostos] falha ao excluir', err);
      showToast(normalizeSupabaseError(err, 'Erro ao excluir o card').userMessage, 'error');
    }
  }

  /** @param {HTMLButtonElement} btn */
  async function restoreDefaults(btn) {
    const ok = await confirmAction({
      title: 'Restaurar os 6 compostos oficiais?',
      message:
        'Os 6 cards originais (Alcachofra + Berinjela, Menopausa, Anti-Reumático, Drenante, Calmante e Manchas na Pele) serão recriados ou restaurados e ficarão ativos. Os demais cards não são alterados.',
      confirmLabel: 'Restaurar oficiais',
      variant: 'primary',
    });
    if (!ok) return;

    setButtonLoading(btn, true, 'Restaurando...', 'Restaurar 6 oficiais', 'fa-solid fa-rotate-left');
    try {
      await seedDefaultCompoundCards();
      showToast('Compostos oficiais restaurados!', 'success');
    } catch (err) {
      console.error('[compostos] falha ao restaurar padrões', err);
      showToast(normalizeSupabaseError(err, 'Erro ao restaurar os compostos oficiais').userMessage, 'error');
    } finally {
      setButtonLoading(btn, false, 'Restaurando...', 'Restaurar 6 oficiais', 'fa-solid fa-rotate-left');
    }
  }

  /* ---------------- Renderização da tabela ---------------- */

  function getFilteredCards() {
    const term = filters.search.trim().toLowerCase();
    return (state.compoundCards || []).filter((card) => {
      if (filters.status === 'active' && card.is_active === false) return false;
      if (filters.status === 'inactive' && card.is_active !== false) return false;
      if (!term) return true;
      const haystack = `${card.title || ''} ${card.label_title || ''} ${card.label_subtitle || ''} ${card.label_badge || ''}`;
      return haystack.toLowerCase().includes(term);
    });
  }

  /** Linhas "esqueleto" enquanto os dados ainda não chegaram do Supabase. */
  function renderSkeleton() {
    tableWrap.hidden = false;
    emptyStateSlot.replaceChildren();
    tbody.replaceChildren(
      ...[0, 1, 2].map(() =>
        el('tr', { className: 'compound-row--skeleton', 'aria-hidden': 'true' }, [
          el('td', { colspan: '6' }, [el('span', { className: 'skeleton-bar' })]),
        ])
      )
    );
  }

  function renderTable() {
    const allCards = state.compoundCards || [];
    const activeCount = allCards.filter((c) => c.is_active !== false).length;
    counterBadge.textContent = `${activeCount} ativo(s) de ${allCards.length}`;

    if (state.isLoadingData && state.lastFetchedAt === 0) {
      renderSkeleton();
      return;
    }

    if (allCards.length === 0) {
      tableWrap.hidden = true;
      reorderHint.hidden = true;
      const empty = createEmptyState({
        icon: 'fa-solid fa-vial',
        title: 'Nenhum composto cadastrado na vitrine',
        description:
          'Enquanto a vitrine estiver vazia, a loja mostra os 6 compostos padrão. Adicione um card ou importe os oficiais para editá-los.',
        ctaLabel: 'Adicionar composto',
        onCtaClick: () => router.navigate('#/compostos/novo'),
      });
      const seedBtn = /** @type {HTMLButtonElement} */ (
        el(
          'button',
          { type: 'button', id: 'btn-seed-compounds', className: 'btn btn-secondary compound-empty-seed' },
          [createIcon('fa-solid fa-rotate-left'), el('span', { textContent: 'Importar os 6 compostos oficiais' })]
        )
      );
      seedBtn.addEventListener('click', async () => {
        setButtonLoading(seedBtn, true, 'Importando...', 'Importar os 6 compostos oficiais', 'fa-solid fa-rotate-left');
        try {
          await seedDefaultCompoundCards();
          showToast('Os 6 compostos oficiais foram importados!', 'success');
        } catch (err) {
          console.error('[compostos] falha ao importar padrões', err);
          showToast(normalizeSupabaseError(err, 'Erro ao importar os compostos oficiais').userMessage, 'error');
          setButtonLoading(seedBtn, false, 'Importando...', 'Importar os 6 compostos oficiais', 'fa-solid fa-rotate-left');
        }
      });
      empty.appendChild(seedBtn);
      emptyStateSlot.replaceChildren(empty);
      return;
    }

    const visibleCards = getFilteredCards();
    // Reordenar com filtro ativo seria confuso (as posições "pulam" itens ocultos pelo filtro)
    const canReorder = !filters.search.trim() && filters.status === 'all';
    reorderHint.hidden = false;
    reorderHint.textContent = canReorder
      ? 'Use as setas (ou arraste a linha no computador) para mudar a ordem na página inicial.'
      : 'Limpe a busca e o filtro para reordenar os cards.';

    if (visibleCards.length === 0) {
      tableWrap.hidden = true;
      emptyStateSlot.replaceChildren(
        createEmptyState({
          icon: 'fa-solid fa-magnifying-glass',
          title: 'Nenhum composto corresponde aos filtros',
          description: 'Tente outro termo de busca ou limpe o filtro de status.',
          ctaLabel: 'Limpar filtros',
          onCtaClick: () => {
            filters.search = '';
            filters.status = 'all';
            searchInput.value = '';
            statusSelect.value = 'all';
            renderTable();
          },
        })
      );
      return;
    }

    tableWrap.hidden = false;
    emptyStateSlot.replaceChildren();

    /** @type {string | null} id da linha sendo arrastada */
    let draggedId = null;

    const rows = visibleCards.map((card) => {
      const fullIndex = allCards.findIndex((c) => c.id === card.id);
      const title = getCompoundPlainTitle(card);
      const isActive = card.is_active !== false;
      const destination = resolveCompoundDestination(card, state.products);
      const labelLine = [card.label_subtitle, String(card.label_title || '').replace(/\s+/g, ' '), card.label_badge]
        .map((part) => String(part || '').trim())
        .filter(Boolean)
        .join(' · ');

      const row = el('tr', { dataset: { id: String(card.id) }, className: isActive ? '' : 'is-muted-row' }, [
        el('td', { className: 'col-order', 'data-label': 'Ordem' }, [
          el('div', { className: 'compound-order-cell' }, [
            el('span', { className: 'badge-order', textContent: String(fullIndex + 1) }),
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-secondary btn-icon',
                title: 'Mover para cima',
                'aria-label': `Mover ${title} para cima`,
                disabled: !canReorder || fullIndex <= 0,
                onClick: () => moveCard(fullIndex, -1),
              },
              [createIcon('fa-solid fa-arrow-up')]
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-secondary btn-icon',
                title: 'Mover para baixo',
                'aria-label': `Mover ${title} para baixo`,
                disabled: !canReorder || fullIndex >= allCards.length - 1,
                onClick: () => moveCard(fullIndex, 1),
              },
              [createIcon('fa-solid fa-arrow-down')]
            ),
          ]),
        ]),
        el('td', { className: 'col-thumb', 'data-label': 'Miniatura' }, [createCompoundThumb(card)]),
        el('td', { 'data-label': 'Composto' }, [
          // Agrupa título + rótulo: no celular a <td> vira flex em linha (rótulo à esquerda)
          el('div', { className: 'table-title-cell' }, [
            el('a', { href: `#/compostos/${encodeURIComponent(card.id)}`, className: 'product-cell-title', textContent: title }),
            el('span', { className: 'product-cell-desc', textContent: labelLine ? `Rótulo: ${labelLine}` : 'Sem rótulo impresso' }),
          ]),
        ]),
        el('td', { 'data-label': 'Botão leva para' }, [
          el('span', {
            className: 'product-cell-desc compound-dest-cell',
            textContent: card.show_button === false
              ? 'Botão oculto'
              : destination.matchedProduct
                ? `Produto: ${destination.matchedProduct.name}`
                : destination.href,
          }),
        ]),
        el('td', { 'data-label': 'Status' }, [
          el('span', {
            className: isActive ? 'badge badge-success' : 'badge badge-muted',
            textContent: isActive ? 'Ativo' : 'Oculto',
          }),
        ]),
        el('td', { className: 'col-actions', 'data-label': 'Ações' }, [
          el('div', { className: 'table-actions' }, [
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-secondary btn-icon',
                title: 'Editar composto',
                'aria-label': `Editar ${title}`,
                dataset: { action: 'edit' },
                onClick: () => router.navigate(`#/compostos/${encodeURIComponent(card.id)}`),
              },
              [createIcon('fa-regular fa-pen-to-square')]
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-secondary btn-icon',
                title: 'Duplicar composto',
                'aria-label': `Duplicar ${title}`,
                onClick: () => duplicateCard(card),
              },
              [createIcon('fa-regular fa-copy')]
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-secondary btn-icon',
                title: isActive ? 'Ocultar da loja' : 'Mostrar na loja',
                'aria-label': `${isActive ? 'Ocultar' : 'Mostrar'} ${title} na loja`,
                onClick: () => toggleStatus(card),
              },
              [createIcon(isActive ? 'fa-solid fa-eye-slash' : 'fa-solid fa-eye')]
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-danger btn-icon',
                title: 'Excluir composto',
                'aria-label': `Excluir ${title}`,
                dataset: { action: 'delete' },
                onClick: () => deleteCard(card),
              },
              [createIcon('fa-regular fa-trash-can')]
            ),
          ]),
        ]),
      ]);

      // Arrastar e soltar (complementa as setas; só faz sentido com mouse e sem filtro)
      if (canReorder) {
        row.draggable = true;
        row.addEventListener('dragstart', (event) => {
          draggedId = String(card.id);
          row.classList.add('is-dragging');
          if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
        });
        row.addEventListener('dragend', () => {
          draggedId = null;
          row.classList.remove('is-dragging');
        });
        row.addEventListener('dragover', (event) => event.preventDefault());
        row.addEventListener('drop', (event) => {
          event.preventDefault();
          const targetId = String(card.id);
          if (!draggedId || draggedId === targetId) return;
          const ids = allCards.map((c) => String(c.id));
          const from = ids.indexOf(draggedId);
          const to = ids.indexOf(targetId);
          if (from === -1 || to === -1) return;
          ids.splice(from, 1);
          ids.splice(to, 0, draggedId);
          persistOrder(ids);
        });
      }

      return row;
    });

    tbody.replaceChildren(...rows);
  }

  /* ---------------- Eventos ---------------- */
  const onDebouncedSearch = debounce((/** @type {string} */ value) => {
    filters.search = value;
    renderTable();
  }, 200);
  searchInput.addEventListener('input', () => onDebouncedSearch(searchInput.value));
  statusSelect.addEventListener('change', () => {
    filters.status = statusSelect.value;
    renderTable();
  });

  const restoreBtn = /** @type {HTMLButtonElement} */ (
    el(
      'button',
      {
        type: 'button',
        id: 'btn-restore-compounds-defaults',
        className: 'btn btn-secondary',
        title: 'Recria ou restaura os 6 cards oficiais da Botica Natural',
      },
      [createIcon('fa-solid fa-rotate-left'), el('span', { textContent: 'Restaurar 6 oficiais' })]
    )
  );
  restoreBtn.addEventListener('click', () => restoreDefaults(restoreBtn));

  /* ---------------- Estrutura (mesma do painel de produtos) ---------------- */
  const panel = el('section', { className: 'admin-panel' }, [
    el('div', { className: 'admin-panel__header' }, [
      el('div', {}, [
        el('span', { className: 'admin-panel__eyebrow' }, [
          createIcon('fa-solid fa-vial'),
          el('span', { textContent: ' Faixa abaixo dos Mais Vendidos' }),
        ]),
        el('h2', { className: 'admin-panel__title', textContent: 'Vitrine de Compostos' }),
      ]),
      el('div', { className: 'compound-list-header__actions' }, [
        el(
          'a',
          {
            href: 'index.html#compounds-showcase',
            target: '_blank',
            rel: 'noopener noreferrer',
            className: 'btn btn-secondary',
          },
          [createIcon('fa-solid fa-arrow-up-right-from-square'), el('span', { textContent: 'Ver na loja' })]
        ),
        restoreBtn,
        el(
          'button',
          {
            type: 'button',
            id: 'btn-new-compound',
            className: 'btn btn-primary',
            onClick: () => router.navigate('#/compostos/novo'),
          },
          [createIcon('fa-solid fa-plus'), el('span', { textContent: 'Adicionar composto' })]
        ),
      ]),
    ]),
    el('div', { className: 'catalog-toolbar' }, [
      el('div', { className: 'catalog-toolbar__search' }, [
        createIcon('fa-solid fa-magnifying-glass catalog-toolbar__search-icon'),
        searchInput,
      ]),
      el('div', { className: 'catalog-toolbar__filters compound-toolbar__filters' }, [statusSelect, counterBadge]),
    ]),
    reorderHint,
    tableWrap,
    emptyStateSlot,
  ]);

  container.replaceChildren(panel);
  renderTable();

  // Re-renderiza quando os dados mudam (salvar, excluir, reordenar, recarregar)
  const unsubscribe = subscribe((_state, changedKeys) => {
    if (
      changedKeys.includes('compoundCards') ||
      changedKeys.includes('products') ||
      changedKeys.includes('isLoadingData')
    ) {
      renderTable();
    }
  });

  return () => unsubscribe();
}
