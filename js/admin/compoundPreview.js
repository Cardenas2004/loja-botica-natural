// @ts-check
/**
 * Pré-visualização em tempo real de um card da Vitrine de Compostos.
 *
 * Por que um iframe?
 *   O admin não carrega `css/style.css` (ele quebraria os estilos do painel) e a cópia que
 *   existia em `admin.css` divergia do site (outras cores, tamanhos e fonte). Aqui o card é
 *   renderizado dentro de um `<iframe srcdoc>` que carrega o PRÓPRIO `css/style.css` da loja,
 *   com a mesma estrutura de marcação da home (`.container > .compounds-showcase > __track`).
 *   Assim o preview é idêntico ao que o cliente vê — inclusive os breakpoints reais, porque a
 *   largura do iframe define as media queries (390px = celular, 1280px = desktop).
 *
 * Segurança:
 *   - O iframe é `sandbox="allow-same-origin"`: nenhum script roda lá dentro, nem popups/navegação.
 *   - O conteúdo é montado pelo renderizador compartilhado `createCompoundCardElement`, que só
 *     usa `textContent`/`createElement` (zero innerHTML). O `srcdoc` é uma string fixa sem dados
 *     do usuário.
 *   - Nenhum `style=""` inline é usado (o CSP do admin é `style-src 'self'`); escala e tamanho são
 *     aplicados via CSSOM (`element.style.x = ...`), que o CSP permite.
 */

import { el, createIcon, debounce } from './ui.js';
import { createCompoundCardElement } from '../shared/compoundShowcaseRenderer.js';

/** @typedef {'card' | 'mobile' | 'desktop'} CompoundPreviewMode */

/** Largura simulada (px) de cada modo. `card` usa a largura do card na vitrine desktop. */
const MODE_FRAME_WIDTHS = { card: 340, mobile: 390, desktop: 1280 };

/**
 * Largura de um card no desktop real: (container 1320px − 3 gaps de 20px) / 4,18 colunas ≈ 300px
 * (ver `.compounds-showcase__track` em css/style.css, breakpoint ≥1024px).
 */
const DESKTOP_CARD_WIDTH = 300;

const FRAME_SRCDOC = [
  '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">',
  '<link rel="stylesheet" href="css/fonts.css">',
  '<link rel="stylesheet" href="css/icons.css">',
  '<link rel="stylesheet" href="css/style.css">',
  '<link rel="stylesheet" href="css/compound-preview-frame.css">',
  '</head><body class="compound-preview-frame"><div id="preview-root"></div></body></html>',
].join('');

/**
 * Cria o painel de preview.
 * @returns {{
 *   element: HTMLElement,
 *   scheduleUpdate: (draft: any, context: { products: any[], neighbours: any[] }) => void,
 *   setDestinationInfo: (nodes: Array<Node | string>) => void,
 *   refreshScale: () => void,
 *   destroy: () => void,
 * }}
 */
export function createCompoundLivePreview() {
  /** @type {CompoundPreviewMode} */
  let currentMode = 'card';
  let isFrameReady = false;
  /** @type {{ draft: any, context: { products: any[], neighbours: any[] } } | null} */
  let lastPayload = null;
  let renderCounter = 0;

  /* ---------------- Alternador de modo (reaproveita as classes do preview de produtos) ---------------- */
  /** @type {Map<CompoundPreviewMode, HTMLButtonElement>} */
  const modeButtons = new Map();
  const modeSwitcher = el('div', {
    className: 'preview-device-switcher',
    role: 'group',
    'aria-label': 'Modo da pré-visualização',
  });

  /** @type {Array<{ id: CompoundPreviewMode, icon: string, label: string, short: string }>} */
  const modes = [
    { id: 'card', icon: 'fa-solid fa-image', label: 'Card isolado', short: 'Card' },
    { id: 'mobile', icon: 'fa-solid fa-mobile-screen', label: 'Vitrine no celular (390px)', short: 'Celular' },
    { id: 'desktop', icon: 'fa-solid fa-desktop', label: 'Vitrine no desktop (1280px)', short: 'Desktop' },
  ];

  modes.forEach((mode) => {
    const btn = /** @type {HTMLButtonElement} */ (
      el(
        'button',
        {
          type: 'button',
          className: `preview-device-btn ${mode.id === currentMode ? 'is-active' : ''}`,
          title: mode.label,
          'aria-label': mode.label,
          'aria-pressed': mode.id === currentMode ? 'true' : 'false',
          dataset: { mode: mode.id },
          onClick: () => setMode(mode.id),
        },
        [createIcon(mode.icon), el('span', { className: 'preview-device-btn__text', textContent: mode.short })]
      )
    );
    modeButtons.set(mode.id, btn);
    modeSwitcher.appendChild(btn);
  });

  /* ---------------- Iframe isolado com o CSS público ---------------- */
  const iframe = /** @type {HTMLIFrameElement} */ (
    el('iframe', {
      className: 'compound-preview-iframe',
      title: 'Pré-visualização do card na vitrine pública',
      sandbox: 'allow-same-origin',
      tabindex: '-1',
      'aria-hidden': 'true',
    })
  );
  iframe.srcdoc = FRAME_SRCDOC;

  const frameWrap = el('div', { className: 'compound-preview-viewport' }, [iframe]);
  const stage = el('div', { className: 'compound-preview-stage', id: 'compound-live-preview-stage' }, [frameWrap]);

  const destinationInfo = el('div', { className: 'compound-preview-destination' });

  const panelRoot = el(
    'aside',
    { className: 'live-preview-panel compound-preview-panel', 'aria-label': 'Pré-visualização do composto' },
    [
      el('div', { className: 'live-preview-header' }, [
        el('div', { className: 'live-preview-header__title' }, [
          createIcon('fa-regular fa-eye'),
          el('span', { textContent: 'Preview da Vitrine' }),
          el('span', { className: 'badge badge-success preview-sync-badge' }, [
            createIcon('fa-solid fa-bolt'),
            el('span', { textContent: 'Ao vivo' }),
          ]),
        ]),
        el('div', { className: 'live-preview-header__controls' }, [modeSwitcher]),
      ]),
      stage,
      destinationInfo,
      el('div', { className: 'live-preview-footer' }, [
        createIcon('fa-solid fa-circle-info'),
        el('span', {
          textContent: 'Mesmo renderizador e mesmo CSS (css/style.css) da página inicial da loja.',
        }),
      ]),
    ]
  );

  /* ---------------- Renderização ---------------- */

  /** @returns {Document | null} */
  function getFrameDocument() {
    try {
      return iframe.contentDocument;
    } catch {
      return null;
    }
  }

  /**
   * Monta a vitrine dentro do iframe. Os nós são criados no documento do admin pelo renderizador
   * compartilhado e "adotados" pelo documento do iframe (adoptNode preserva os listeners, como o
   * fallback de imagem quebrada).
   */
  function renderIntoFrame() {
    const doc = getFrameDocument();
    const root = doc?.getElementById('preview-root');
    if (!doc || !root || !lastPayload) return;

    const { draft, context } = lastPayload;
    const renderId = ++renderCounter;

    const draftCard = createCompoundCardElement(draft, {
      products: context.products,
      isPreview: true,
      uniqueIndex: 900 + renderId,
    });
    draftCard.classList.add('is-preview-current');

    /** @type {HTMLElement} */
    let content;
    if (currentMode === 'card') {
      content = el('div', { className: 'compound-preview-frame__single' }, [draftCard]);
      content.style.width = `${DESKTOP_CARD_WIDTH}px`;
    } else {
      // Mesma hierarquia da home: .container > .compounds-showcase > .compounds-showcase__track
      const track = el('div', { className: 'compounds-showcase__track' }, [draftCard]);
      (context.neighbours || []).slice(0, 4).forEach((card, idx) => {
        const neighbourEl = createCompoundCardElement(card, {
          products: context.products,
          isPreview: true,
          uniqueIndex: 950 + idx + renderId * 10,
        });
        neighbourEl.classList.add('is-preview-neighbour');
        track.appendChild(neighbourEl);
      });
      content = el('div', { className: 'container' }, [
        el('div', { className: 'compounds-showcase compound-preview-frame__showcase' }, [track]),
      ]);
    }

    root.replaceChildren(doc.adoptNode(content));

    // Recalcula altura quando as imagens (frasco/botânico) terminarem de carregar
    root.querySelectorAll('img').forEach((img) => {
      if (!(/** @type {HTMLImageElement} */ (img).complete)) {
        img.addEventListener('load', updateScale, { once: true });
      }
    });
    updateScale();
  }

  /**
   * Ajusta largura simulada + escala do iframe para caber no painel, e a altura ao conteúdo.
   */
  function updateScale() {
    const doc = getFrameDocument();
    const frameWidth = MODE_FRAME_WIDTHS[currentMode];
    const available = Math.max(200, stage.clientWidth - 24);
    const scale = Math.min(1, available / frameWidth);

    iframe.style.width = `${frameWidth}px`;
    // Mede o conteúdo (não o documento): `scrollHeight` nunca fica menor que a altura atual do
    // iframe, então o palco não encolheria ao trocar de modo/imagem. 20px = respiro inferior.
    const root = doc?.getElementById('preview-root');
    const contentHeight = root ? Math.ceil(root.getBoundingClientRect().bottom + 20) : 480;
    iframe.style.height = `${contentHeight}px`;
    iframe.style.transform = `scale(${scale.toFixed(4)})`;

    frameWrap.style.width = `${Math.round(frameWidth * scale)}px`;
    frameWrap.style.height = `${Math.round(contentHeight * scale)}px`;
  }

  /**
   * @param {CompoundPreviewMode} nextMode
   */
  function setMode(nextMode) {
    currentMode = nextMode;
    for (const [id, btn] of modeButtons.entries()) {
      const active = id === nextMode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    stage.dataset.mode = nextMode;
    // A largura do iframe muda → as media queries do style.css reavaliam → re-renderiza
    updateScale();
    renderIntoFrame();
  }

  const debouncedRender = debounce(() => renderIntoFrame(), 150);

  iframe.addEventListener('load', () => {
    isFrameReady = true;
    renderIntoFrame();
    // As fontes/CSS podem alterar a altura depois do primeiro paint
    window.setTimeout(updateScale, 250);
  });

  /** @type {ResizeObserver | null} */
  let resizeObserver = null;
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => updateScale());
    resizeObserver.observe(stage);
  }

  return {
    element: panelRoot,
    scheduleUpdate(draft, context) {
      lastPayload = { draft, context };
      if (isFrameReady) debouncedRender();
    },
    setDestinationInfo(nodes) {
      destinationInfo.replaceChildren(...nodes);
    },
    refreshScale() {
      updateScale();
      renderIntoFrame();
    },
    destroy() {
      if (resizeObserver) resizeObserver.disconnect();
    },
  };
}
