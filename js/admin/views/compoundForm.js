// @ts-check
/**
 * View: Editor de um card da Vitrine de Compostos (`#/compostos/novo` e `#/compostos/:id`).
 *
 * Mesmo esqueleto do editor de produtos (productForm.js):
 *   - Desktop (≥1024px): duas colunas — formulário à esquerda e preview fixo (sticky) à direita.
 *   - Tablet/celular: alternador "Editar campos" / "Ver preview" no topo (mesmo componente dos produtos),
 *     para o preview ocupar a largura toda em vez de ficar perdido no fim de um formulário longo.
 *   - Barra inferior fixa com status (sem alterações / não salvo / salvando) e Cancelar / Salvar.
 *   - Abas de seção, validação inline perto do campo, Ctrl+S, aviso de alterações não salvas
 *     (o guardião de hash em main.js usa `state.isFormDirty`).
 *
 * Os textos do card (título e rótulo) são rótulos curtos em CAIXA ALTA guardados como texto puro
 * e renderizados com `textContent` (quebra de linha = Enter). Por isso usam <textarea>, não o
 * editor de texto rico dos produtos: HTML nesses campos apareceria como texto na loja.
 */

import { normalizeSupabaseError } from '../../supabaseClient.js';
import { classifySafeLink, isSafeNavigationLink } from '../../shared/urlSafety.js';
import {
  BADGE_COLORS,
  BOTANICAL_THEMES,
  CARD_THEMES,
  DEFAULT_BOTTLE_IMAGE_URL,
  THEME_BASE_COLORS,
  TITLE_ALIGNMENTS,
  getContrastRatio,
  isValidCompoundLink,
  normalizeHexColor,
  resolveCompoundDestination,
} from '../../shared/compoundShowcaseRenderer.js';
import { state, setState, subscribe } from '../state.js';
import { saveCompoundCard, validateImageFile } from '../api.js';
import { el, createIcon, showToast, setButtonLoading, formatBRL, createEmptyState } from '../ui.js';
import { createCompoundLivePreview } from '../compoundPreview.js';
import { getCompoundPlainTitle } from './compounds.js';

/** Limites de caracteres pensados para o texto caber no card (abaixo dos limites do banco). */
const LIMITS = { title: 90, labelSubtitle: 50, labelTitle: 60, labelBadge: 32, buttonText: 28, buttonLink: 500 };

/** Valores de um card novo (os mesmos do formulário antigo). */
const NEW_CARD_DEFAULTS = {
  title: '',
  label_subtitle: '',
  label_title: '',
  label_badge: '60 CÁPSULAS',
  show_label: true,
  button_text: 'COMPRAR',
  button_link: '',
  product_id: null,
  open_in_new_tab: false,
  show_button: true,
  card_theme: 'green',
  card_color: null,
  badge_color: 'green',
  title_align: 'center',
  botanical_theme: 'alcachofra',
  show_capsules: true,
  image_url: null,
  image_path: null,
  botanical_image_url: null,
  botanical_image_path: null,
  is_active: true,
};

/**
 * Renderiza o editor de um composto.
 * @param {HTMLElement} container
 * @param {{ compoundId: string | null, navigate: (hash: string) => void }} context
 * @returns {() => void} cleanup
 */
export function renderCompoundFormView(container, context) {
  const allCards = state.compoundCards || [];
  const editingCard = context.compoundId
    ? allCards.find((c) => String(c.id) === String(context.compoundId)) || null
    : null;

  // Id inexistente (excluído em outra aba ou link antigo): estado vazio com volta para a lista
  if (context.compoundId && !editingCard) {
    setState({ isFormDirty: false });
    container.replaceChildren(
      el('section', { className: 'admin-panel' }, [
        createEmptyState({
          icon: 'fa-solid fa-magnifying-glass',
          title: 'Composto não encontrado',
          description: 'Este card pode ter sido excluído. Volte para a lista e escolha outro.',
          ctaLabel: 'Voltar para a lista',
          onCtaClick: () => context.navigate('#/compostos'),
        }),
      ])
    );
    return () => {};
  }

  /** Registro de origem (existente ou padrões de um card novo). */
  const source = editingCard
    ? { ...NEW_CARD_DEFAULTS, ...editingCard }
    : { ...NEW_CARD_DEFAULTS, display_order: allCards.length };

  /* ======================================================================
     ESTADO LOCAL DO EDITOR
     ====================================================================== */
  let currentId = editingCard ? String(editingCard.id) : '';
  let oldImagePath = source.image_path || '';
  let oldBotanicalImagePath = source.botanical_image_path || '';
  let savedBottleUrl = source.image_url || '';
  let savedBotanicalUrl = source.botanical_image_url || '';

  /** @type {File | null} */ let bottleFile = null;
  /** @type {File | null} */ let botanicalFile = null;
  let bottleObjectUrl = '';
  let botanicalObjectUrl = '';
  let clearBottleImage = false;
  let clearBotanicalImage = false;
  let isSaving = false;

  /** Retrato serializado do formulário no último carregamento/salvamento (detecção de "sujo"). */
  let baselineSnapshot = '';

  function revokeObjectUrls() {
    if (bottleObjectUrl) URL.revokeObjectURL(bottleObjectUrl);
    if (botanicalObjectUrl) URL.revokeObjectURL(botanicalObjectUrl);
    bottleObjectUrl = '';
    botanicalObjectUrl = '';
  }

  /* ======================================================================
     FÁBRICAS DE CAMPOS (mantêm o markup igual ao do editor de produtos)
     ====================================================================== */

  /** @type {Map<string, { input: HTMLElement, errorEl: HTMLElement, tab: string }>} */
  const fieldRegistry = new Map();

  /**
   * Grupo de formulário com rótulo, dica, contador e área de erro inline.
   * @param {{ id: string, label: string, input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, hint?: string, required?: boolean, maxLength?: number, tab: string }} opts
   */
  function createField({ id, label, input, hint, required = false, maxLength, tab }) {
    const errorEl = el('p', { className: 'form-error', id: `${id}-error`, role: 'alert', hidden: true });
    const describedBy = [`${id}-error`];
    const children = [
      el('label', { className: 'form-label', for: id }, [
        label,
        required ? el('span', { className: 'required-mark', 'aria-hidden': 'true', textContent: ' *' }) : null,
      ]),
      input,
    ];

    if (hint || maxLength) {
      const counter = maxLength
        ? el('span', { className: 'char-counter', 'aria-live': 'polite' })
        : null;
      if (counter && 'value' in input) {
        const updateCounter = () => {
          const len = String(/** @type {HTMLInputElement} */ (input).value || '').length;
          counter.textContent = `${len}/${maxLength}`;
          counter.classList.toggle('is-warning', len >= maxLength * 0.9);
        };
        input.addEventListener('input', updateCounter);
        // Atualização inicial após o preenchimento do formulário
        queueMicrotask(updateCounter);
      }
      describedBy.push(`${id}-hint`);
      children.push(
        el('div', { className: 'compound-field-meta', id: `${id}-hint` }, [
          el('span', { className: 'form-hint', textContent: hint || '' }),
          counter,
        ])
      );
    }
    children.push(errorEl);

    input.id = id;
    input.setAttribute('aria-describedby', describedBy.join(' '));
    if (required) input.setAttribute('aria-required', 'true');
    fieldRegistry.set(id, { input, errorEl, tab });
    return el('div', { className: 'form-group' }, children);
  }

  /**
   * Interruptor no mesmo estilo do editor de produtos (`.toggle-card`).
   * @param {{ id: string, title: string, desc: string, checked: boolean }} opts
   */
  function createToggle({ id, title, desc, checked }) {
    const input = /** @type {HTMLInputElement} */ (
      el('input', { type: 'checkbox', id, className: 'toggle-switch', checked })
    );
    const wrap = el('div', { className: 'form-group toggle-group' }, [
      el('label', { for: id, className: 'toggle-card' }, [
        input,
        el('span', { className: 'toggle-content' }, [
          el('strong', { className: 'toggle-title', textContent: title }),
          el('span', { className: 'toggle-desc', textContent: desc }),
        ]),
      ]),
    ]);
    return { input, wrap };
  }

  /**
   * @param {Array<{ id: string, label: string }>} options
   * @param {string} value
   */
  function createSelect(options, value) {
    const select = /** @type {HTMLSelectElement} */ (
      el('select', { className: 'form-control form-select' }, options.map((o) => el('option', { value: o.id, textContent: o.label })))
    );
    select.value = value;
    return select;
  }

  /* ======================================================================
     ABA 1 — TEXTOS DO CARD
     ====================================================================== */
  const titleInput = /** @type {HTMLTextAreaElement} */ (
    el('textarea', {
      className: 'form-control form-textarea compound-textarea',
      rows: '2',
      maxlength: String(LIMITS.title),
      placeholder: 'Ex.: COMPOSTO\nALCACHOFRA + BERINJELA',
      value: source.title || '',
    })
  );
  const labelSubtitleInput = /** @type {HTMLInputElement} */ (
    el('input', {
      type: 'text',
      className: 'form-control',
      maxlength: String(LIMITS.labelSubtitle),
      placeholder: 'Ex.: COMPOSTO DIGESTIVO',
      value: source.label_subtitle || '',
    })
  );
  const labelTitleInput = /** @type {HTMLTextAreaElement} */ (
    el('textarea', {
      className: 'form-control form-textarea compound-textarea',
      rows: '2',
      maxlength: String(LIMITS.labelTitle),
      placeholder: 'Ex.: ALCACHOFRA\n+ BERINJELA',
      value: source.label_title || '',
    })
  );
  const labelBadgeInput = /** @type {HTMLInputElement} */ (
    el('input', {
      type: 'text',
      className: 'form-control',
      maxlength: String(LIMITS.labelBadge),
      placeholder: 'Ex.: 60 CÁPSULAS ou 30 ML',
      value: source.label_badge || '',
    })
  );
  const showLabelToggle = createToggle({
    id: 'compound-show-label',
    title: 'Mostrar rótulo no frasco',
    desc: 'Subtítulo, nome e selo impressos sobre o frasco',
    checked: source.show_label !== false,
  });
  // `<textarea>` não aceita `value` como atributo — preenche via propriedade
  titleInput.value = source.title || '';
  labelTitleInput.value = source.label_title || '';

  const labelFieldsWrap = el('div', { className: 'compound-label-fields' }, [
    el('div', { className: 'form-row form-row--2col' }, [
      createField({ id: 'compound-label-subtitle', label: 'Linha de cima do rótulo', input: labelSubtitleInput, maxLength: LIMITS.labelSubtitle, tab: 'textos' }),
      createField({ id: 'compound-label-badge', label: 'Selo (quantidade)', input: labelBadgeInput, maxLength: LIMITS.labelBadge, tab: 'textos' }),
    ]),
    createField({
      id: 'compound-label-title',
      label: 'Nome em destaque no rótulo',
      input: labelTitleInput,
      hint: 'Até 2 linhas — use Enter para quebrar.',
      maxLength: LIMITS.labelTitle,
      tab: 'textos',
    }),
  ]);

  const panelTextos = el('div', { className: 'product-form-section', dataset: { panel: 'textos' } }, [
    createField({
      id: 'compound-title',
      label: 'Título no topo do card',
      input: titleInput,
      hint: 'Use Enter para dividir em 2 linhas (ex.: COMPOSTO ⏎ DRENANTE).',
      required: true,
      maxLength: LIMITS.title,
      tab: 'textos',
    }),
    showLabelToggle.wrap,
    labelFieldsWrap,
  ]);

  /* ======================================================================
     ABA 2 — BOTÃO E LINK
     ====================================================================== */
  const showButtonToggle = createToggle({
    id: 'compound-show-button',
    title: 'Mostrar botão',
    desc: 'Botão na base do card',
    checked: source.show_button !== false,
  });
  const newTabToggle = createToggle({
    id: 'compound-open-new-tab',
    title: 'Abrir em nova aba',
    desc: 'Links externos sempre abrem em nova aba',
    checked: Boolean(source.open_in_new_tab),
  });
  const buttonTextInput = /** @type {HTMLInputElement} */ (
    el('input', {
      type: 'text',
      className: 'form-control',
      maxlength: String(LIMITS.buttonText),
      placeholder: 'Ex.: COMPRAR',
      value: source.button_text || 'COMPRAR',
    })
  );
  const productSelect = /** @type {HTMLSelectElement} */ (el('select', { className: 'form-control form-select' }));
  const buttonLinkInput = /** @type {HTMLInputElement} */ (
    el('input', {
      type: 'text',
      className: 'form-control',
      inputmode: 'url',
      autocomplete: 'off',
      maxlength: String(LIMITS.buttonLink),
      placeholder: 'produto.html?id=... · #produtos · https://...',
      value: source.button_link || '',
    })
  );

  /** @param {string} selectedId */
  function populateProductSelect(selectedId) {
    const sorted = [...(state.products || [])].sort((a, b) =>
      String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR')
    );
    productSelect.replaceChildren(
      el('option', { value: '', textContent: '— Nenhum (usar a URL abaixo) —' }),
      ...sorted.map((p) =>
        el('option', {
          value: String(p.id),
          textContent: `${p.name}${Number(p.price) > 0 ? ` — ${formatBRL(p.price)}` : ''}${p.is_active === false ? ' [inativo]' : ''}`,
        })
      )
    );
    productSelect.value = selectedId && sorted.some((p) => String(p.id) === String(selectedId)) ? String(selectedId) : '';
  }
  populateProductSelect(source.product_id || '');

  const autofillBtn = el(
    'button',
    { type: 'button', className: 'btn btn-secondary btn-sm', id: 'btn-compound-autofill' },
    [createIcon('fa-solid fa-wand-magic-sparkles'), el('span', { textContent: 'Preencher textos com este produto' })]
  );

  const panelBotao = el('div', { className: 'product-form-section', dataset: { panel: 'botao' }, hidden: true }, [
    el('div', { className: 'form-row form-row--2col' }, [showButtonToggle.wrap, newTabToggle.wrap]),
    createField({ id: 'compound-button-text', label: 'Texto do botão', input: buttonTextInput, maxLength: LIMITS.buttonText, tab: 'botao' }),
    createField({
      id: 'compound-product-id',
      label: 'Produto vinculado',
      input: productSelect,
      hint: 'Ao escolher um produto, o link abaixo é preenchido automaticamente.',
      tab: 'botao',
    }),
    el('div', { className: 'compound-inline-action' }, [autofillBtn]),
    createField({
      id: 'compound-button-link',
      label: 'Link de destino',
      input: buttonLinkInput,
      hint: 'Caminho do site (produto.html?id=…, #produtos) ou endereço https://. Vazio = busca automática pelo título.',
      tab: 'botao',
    }),
  ]);

  /* ======================================================================
     ABA 3 — VISUAL
     ====================================================================== */
  /* ---------- Cor do card: seletor livre ----------
   * `card_color` (#rrggbb) sobrepõe o tema pronto (`card_theme`). Vazio = card usa o tema
   * original — por isso cards antigos não mudam até alguém escolher uma cor. */
  const originalTheme = CARD_THEMES.some((t) => t.id === source.card_theme) ? source.card_theme : 'green';
  const themeBaseColor = THEME_BASE_COLORS[originalTheme] || THEME_BASE_COLORS.green;
  /** Cor personalizada atual ('' = usando o tema). */
  let customColor = normalizeHexColor(source.card_color);

  const colorPicker = /** @type {HTMLInputElement} */ (
    el('input', {
      type: 'color',
      id: 'compound-card-color',
      className: 'compound-color-input',
      list: 'compound-color-suggestions',
      value: customColor || themeBaseColor.toLowerCase(),
      'aria-label': 'Escolher a cor do card',
    })
  );
  // Sugestões no seletor nativo (Chrome/Edge mostram as cores da marca dentro do picker)
  const colorSuggestions = el(
    'datalist',
    { id: 'compound-color-suggestions' },
    Object.values(THEME_BASE_COLORS).map((hex) => el('option', { value: hex.toLowerCase() }))
  );
  const colorHexInput = /** @type {HTMLInputElement} */ (
    el('input', {
      type: 'text',
      className: 'form-control compound-color-hex',
      maxlength: '7',
      autocomplete: 'off',
      spellcheck: 'false',
      placeholder: '#1E7D28',
      value: (customColor || themeBaseColor).toUpperCase(),
    })
  );
  const resetColorBtn = /** @type {HTMLButtonElement} */ (
    el('button', { type: 'button', className: 'btn btn-secondary btn-sm', id: 'btn-compound-color-reset' }, [
      createIcon('fa-solid fa-rotate-left'),
      el('span', { textContent: 'Voltar à cor original' }),
    ])
  );
  const contrastNote = el('p', { className: 'compound-contrast-note', 'aria-live': 'polite' });

  /** Atualiza botão de restaurar e o aviso de legibilidade do título branco. */
  function syncColorUI() {
    const effective = customColor || themeBaseColor.toLowerCase();
    resetColorBtn.hidden = !customColor;
    const ratio = getContrastRatio(effective, '#ffffff');
    const ratioLabel = ratio.toFixed(1).replace('.', ',');
    // Título do card: branco, ~18px em negrito → WCAG exige 3:1 (texto grande); 4,5:1 é o ideal.
    if (ratio < 3) {
      contrastNote.className = 'compound-contrast-note is-warning';
      contrastNote.replaceChildren(
        createIcon('fa-solid fa-triangle-exclamation'),
        el('span', { textContent: `O título branco fica difícil de ler nesta cor (contraste ${ratioLabel}:1). Escolha um tom mais escuro.` })
      );
    } else if (ratio < 4.5) {
      contrastNote.className = 'compound-contrast-note is-info';
      contrastNote.replaceChildren(
        createIcon('fa-solid fa-circle-info'),
        el('span', { textContent: `Contraste do título: ${ratioLabel}:1 — legível, mas um tom mais escuro melhora a leitura.` })
      );
    } else {
      contrastNote.className = 'compound-contrast-note is-ok';
      contrastNote.replaceChildren(
        createIcon('fa-solid fa-circle-check'),
        el('span', { textContent: `Boa leitura do título (contraste ${ratioLabel}:1).` })
      );
    }
  }

  colorPicker.addEventListener('input', () => {
    customColor = normalizeHexColor(colorPicker.value);
    colorHexInput.value = colorPicker.value.toUpperCase();
    setFieldError('compound-card-color-hex', '');
    syncColorUI();
  });

  colorHexInput.addEventListener('input', () => {
    // Aceita digitar sem "#" e aplica assim que o código estiver completo
    const typed = colorHexInput.value.trim();
    const candidate = normalizeHexColor(typed.startsWith('#') ? typed : `#${typed}`);
    if (candidate) {
      customColor = candidate;
      colorPicker.value = candidate;
      setFieldError('compound-card-color-hex', '');
      syncColorUI();
    }
  });
  colorHexInput.addEventListener('blur', () => validateForm());

  resetColorBtn.addEventListener('click', () => {
    customColor = '';
    colorPicker.value = themeBaseColor.toLowerCase();
    colorHexInput.value = themeBaseColor.toUpperCase();
    setFieldError('compound-card-color-hex', '');
    syncColorUI();
    onFormChanged();
  });

  const colorField = el('div', { className: 'compound-color-field' }, [
    el('div', { className: 'compound-color-row' }, [
      colorPicker,
      createField({
        id: 'compound-card-color-hex',
        label: 'Cor do card',
        input: colorHexInput,
        hint: 'Clique no quadrado para escolher qualquer cor ou digite o código (#RRGGBB).',
        tab: 'visual',
      }),
    ]),
    colorSuggestions,
    el('div', { className: 'compound-color-actions' }, [contrastNote, resetColorBtn]),
  ]);

  const badgeColorSelect = createSelect(BADGE_COLORS, source.badge_color || 'green');
  const titleAlignSelect = createSelect(TITLE_ALIGNMENTS, source.title_align || 'center');
  const botanicalSelect = createSelect(BOTANICAL_THEMES, source.botanical_theme || 'alcachofra');
  const showCapsulesToggle = createToggle({
    id: 'compound-show-capsules',
    title: 'Cápsulas flutuantes',
    desc: 'As 4 cápsulas 3D ao redor do frasco',
    checked: source.show_capsules !== false,
  });

  const panelVisual = el('div', { className: 'product-form-section', dataset: { panel: 'visual' }, hidden: true }, [
    colorField,
    el('div', { className: 'form-row form-row--2col' }, [
      createField({ id: 'compound-badge-color', label: 'Cor do selo no rótulo', input: badgeColorSelect, tab: 'visual' }),
      createField({ id: 'compound-title-align', label: 'Alinhamento do título', input: titleAlignSelect, tab: 'visual' }),
    ]),
    createField({
      id: 'compound-botanical-theme',
      label: 'Ilustração botânica',
      input: botanicalSelect,
      hint: 'Desenho no canto inferior do card. Para usar sua própria imagem, envie-a na aba Imagens.',
      tab: 'visual',
    }),
    showCapsulesToggle.wrap,
  ]);

  /* ======================================================================
     ABA 4 — IMAGENS (frasco e ilustração botânica)
     ====================================================================== */

  /**
   * Bloco de upload com miniatura, status e botão de remover/restaurar (mesmas classes do upload de produtos).
   * @param {{ id: string, label: string, title: string, subtitle: string, icon: string }} opts
   */
  function createUploadBlock({ id, label, title, subtitle, icon }) {
    const fileInput = /** @type {HTMLInputElement} */ (
      el('input', { type: 'file', id, className: 'upload-zone__input', accept: 'image/webp,image/png,image/jpeg' })
    );
    const zone = el('label', { className: 'upload-zone', for: id }, [
      fileInput,
      el('div', { className: 'upload-zone__prompt' }, [
        el('div', { className: 'upload-zone__icon' }, [createIcon(icon)]),
        el('div', { className: 'upload-zone__text' }, [
          el('strong', { textContent: title }),
          el('span', { textContent: subtitle }),
        ]),
      ]),
    ]);
    const thumb = /** @type {HTMLImageElement} */ (el('img', { className: 'compound-image-thumb', alt: '' }));
    const note = el('span', { className: 'image-preview-card__note' });
    const actionBtn = /** @type {HTMLButtonElement} */ (el('button', { type: 'button', className: 'btn btn-secondary btn-sm' }));
    const card = el('div', { className: 'image-preview-card' }, [
      thumb,
      el('div', { className: 'image-preview-card__info' }, [note, actionBtn]),
    ]);
    const errorEl = el('p', { className: 'form-error', id: `${id}-error`, role: 'alert', hidden: true });
    fileInput.setAttribute('aria-describedby', `${id}-error`);

    // Realce ao arrastar arquivo sobre a área
    zone.addEventListener('dragover', () => zone.classList.add('is-dragover'));
    zone.addEventListener('dragleave', () => zone.classList.remove('is-dragover'));
    zone.addEventListener('drop', () => zone.classList.remove('is-dragover'));

    const wrap = el('div', { className: 'form-group' }, [
      el('span', { className: 'form-label', textContent: label }),
      card,
      zone,
      errorEl,
    ]);
    return { wrap, fileInput, thumb, note, actionBtn, card, errorEl };
  }

  const bottleUpload = createUploadBlock({
    id: 'compound-bottle-file',
    label: 'Imagem do frasco',
    title: 'Trocar imagem do frasco',
    subtitle: 'PNG com fundo transparente ou WebP · convertida para WebP ao salvar',
    icon: 'fa-solid fa-cloud-arrow-up',
  });
  const botanicalUpload = createUploadBlock({
    id: 'compound-botanical-file',
    label: 'Ilustração botânica personalizada (opcional)',
    title: 'Enviar planta/ingrediente recortado',
    subtitle: 'Substitui o desenho do canto do card',
    icon: 'fa-solid fa-seedling',
  });

  const uploadProgress = el('div', { className: 'upload-progress', hidden: true }, [
    el('div', { className: 'upload-progress__fill' }),
  ]);
  const uploadProgressFill = /** @type {HTMLElement} */ (uploadProgress.firstElementChild);

  const panelImagens = el('div', { className: 'product-form-section', dataset: { panel: 'imagens' }, hidden: true }, [
    bottleUpload.wrap,
    uploadProgress,
    botanicalUpload.wrap,
  ]);

  /** Sincroniza a miniatura/status do frasco com o estado atual. */
  function syncBottleUI() {
    const url = bottleObjectUrl || (!clearBottleImage && savedBottleUrl) || '';
    bottleUpload.thumb.src = url || DEFAULT_BOTTLE_IMAGE_URL;
    if (bottleObjectUrl) {
      bottleUpload.note.textContent = 'Nova imagem selecionada — será enviada ao salvar.';
    } else if (url) {
      bottleUpload.note.textContent = 'Imagem personalizada deste card.';
    } else {
      bottleUpload.note.textContent = 'Usando o frasco padrão da Botica Natural.';
    }
    bottleUpload.actionBtn.hidden = !url;
    bottleUpload.actionBtn.replaceChildren(
      createIcon('fa-solid fa-rotate-left'),
      el('span', { textContent: 'Usar frasco padrão' })
    );
  }

  /** Sincroniza a miniatura/status da ilustração botânica. */
  function syncBotanicalUI() {
    const url = botanicalObjectUrl || (!clearBotanicalImage && savedBotanicalUrl) || '';
    botanicalUpload.card.hidden = !url;
    if (url) botanicalUpload.thumb.src = url;
    botanicalUpload.note.textContent = botanicalObjectUrl
      ? 'Nova ilustração selecionada — será enviada ao salvar.'
      : 'Ilustração personalizada ativa.';
    botanicalUpload.actionBtn.replaceChildren(
      createIcon('fa-regular fa-trash-can'),
      el('span', { textContent: 'Remover e voltar ao desenho' })
    );
  }

  /**
   * Valida e aplica um arquivo escolhido. A URL `blob:` alimenta o preview imediatamente, antes do upload.
   * @param {'bottle' | 'botanical'} kind
   */
  function handleFileSelected(kind) {
    const block = kind === 'bottle' ? bottleUpload : botanicalUpload;
    const file = block.fileInput.files?.[0] || null;
    if (!file) return;

    const check = validateImageFile(file);
    if (!check.valid) {
      block.errorEl.textContent = check.error || 'Imagem inválida.';
      block.errorEl.hidden = false;
      block.fileInput.value = '';
      return;
    }
    block.errorEl.hidden = true;

    if (kind === 'bottle') {
      if (bottleObjectUrl) URL.revokeObjectURL(bottleObjectUrl);
      bottleFile = file;
      bottleObjectUrl = URL.createObjectURL(file);
      clearBottleImage = false;
      syncBottleUI();
    } else {
      if (botanicalObjectUrl) URL.revokeObjectURL(botanicalObjectUrl);
      botanicalFile = file;
      botanicalObjectUrl = URL.createObjectURL(file);
      clearBotanicalImage = false;
      botanicalSelect.value = 'custom';
      syncBotanicalUI();
    }
    onFormChanged();
  }

  bottleUpload.fileInput.addEventListener('change', () => handleFileSelected('bottle'));
  botanicalUpload.fileInput.addEventListener('change', () => handleFileSelected('botanical'));

  bottleUpload.actionBtn.addEventListener('click', () => {
    if (bottleObjectUrl) URL.revokeObjectURL(bottleObjectUrl);
    bottleObjectUrl = '';
    bottleFile = null;
    bottleUpload.fileInput.value = '';
    clearBottleImage = Boolean(savedBottleUrl);
    syncBottleUI();
    onFormChanged();
  });

  botanicalUpload.actionBtn.addEventListener('click', () => {
    if (botanicalObjectUrl) URL.revokeObjectURL(botanicalObjectUrl);
    botanicalObjectUrl = '';
    botanicalFile = null;
    botanicalUpload.fileInput.value = '';
    clearBotanicalImage = Boolean(savedBotanicalUrl);
    if (botanicalSelect.value === 'custom') botanicalSelect.value = 'alcachofra';
    syncBotanicalUI();
    onFormChanged();
  });

  /* ======================================================================
     ABA 5 — PUBLICAÇÃO
     ====================================================================== */
  const orderInput = /** @type {HTMLInputElement} */ (
    el('input', {
      type: 'number',
      className: 'form-control',
      min: '0',
      step: '1',
      inputmode: 'numeric',
      value: String(source.display_order ?? 0),
    })
  );
  const activeToggle = createToggle({
    id: 'compound-active',
    title: 'Composto ativo',
    desc: 'Visível na vitrine da loja',
    checked: source.is_active !== false,
  });

  const panelPublicacao = el('div', { className: 'product-form-section', dataset: { panel: 'publicacao' }, hidden: true }, [
    el('div', { className: 'form-row form-row--2col' }, [
      createField({
        id: 'compound-order',
        label: 'Posição na vitrine',
        input: orderInput,
        hint: '0 = primeiro. Também dá para reordenar pelas setas na lista.',
        tab: 'publicacao',
      }),
      activeToggle.wrap,
    ]),
  ]);

  /* ======================================================================
     ABAS DE SEÇÃO (mesmo componente `.form-tabs-nav` dos produtos)
     ====================================================================== */
  const tabPanels = {
    textos: panelTextos,
    botao: panelBotao,
    visual: panelVisual,
    imagens: panelImagens,
    publicacao: panelPublicacao,
  };
  /** @type {Array<{ id: keyof typeof tabPanels, label: string, icon: string }>} */
  const tabDefs = [
    { id: 'textos', label: 'Textos', icon: 'fa-solid fa-heading' },
    { id: 'botao', label: 'Botão & link', icon: 'fa-solid fa-link' },
    { id: 'visual', label: 'Visual', icon: 'fa-solid fa-shapes' },
    { id: 'imagens', label: 'Imagens', icon: 'fa-solid fa-image' },
    { id: 'publicacao', label: 'Publicação', icon: 'fa-solid fa-sliders' },
  ];
  /** @type {Map<string, HTMLButtonElement>} */
  const tabButtons = new Map();
  const tabsNav = el('div', { className: 'form-tabs-nav', role: 'tablist', 'aria-label': 'Seções do composto' });

  /** @param {keyof typeof tabPanels} tabId */
  function activateTab(tabId) {
    for (const [id, panel] of Object.entries(tabPanels)) panel.hidden = id !== tabId;
    for (const [id, btn] of tabButtons.entries()) {
      const active = id === tabId;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    }
  }

  tabDefs.forEach((t, idx) => {
    const panel = tabPanels[t.id];
    panel.id = `compound-tab-${t.id}`;
    panel.setAttribute('role', 'tabpanel');
    const btn = /** @type {HTMLButtonElement} */ (
      el(
        'button',
        {
          type: 'button',
          role: 'tab',
          className: `form-tab-btn ${idx === 0 ? 'is-active' : ''}`,
          'aria-selected': idx === 0 ? 'true' : 'false',
          'aria-controls': panel.id,
          dataset: { tab: t.id },
          onClick: () => activateTab(t.id),
        },
        [createIcon(t.icon), el('span', { textContent: t.label })]
      )
    );
    tabButtons.set(t.id, btn);
    tabsNav.appendChild(btn);
  });

  /* ======================================================================
     COLETA, VALIDAÇÃO E ESTADO "SUJO"
     ====================================================================== */

  /** Valores atuais do formulário no formato da tabela `compound_showcase_cards`. */
  function collectFormValues() {
    return {
      title: titleInput.value.trim(),
      label_subtitle: labelSubtitleInput.value.trim(),
      label_title: labelTitleInput.value.trim(),
      label_badge: labelBadgeInput.value.trim(),
      show_label: showLabelToggle.input.checked,
      button_text: buttonTextInput.value.trim() || 'COMPRAR',
      button_link: buttonLinkInput.value.trim(),
      product_id: productSelect.value || null,
      open_in_new_tab: newTabToggle.input.checked,
      show_button: showButtonToggle.input.checked,
      // O tema original é preservado como fallback; a cor livre vai em `card_color`
      card_theme: originalTheme,
      card_color: customColor || null,
      badge_color: badgeColorSelect.value || 'green',
      title_align: titleAlignSelect.value || 'center',
      botanical_theme: botanicalSelect.value || 'alcachofra',
      show_capsules: showCapsulesToggle.input.checked,
      display_order: Math.max(0, Math.trunc(Number(orderInput.value) || 0)),
      is_active: activeToggle.input.checked,
    };
  }

  /** Inclui as imagens pendentes para que trocar/remover imagem também conte como alteração. */
  function takeSnapshot() {
    return JSON.stringify({
      ...collectFormValues(),
      _bottle: bottleFile ? `file:${bottleFile.name}:${bottleFile.size}` : clearBottleImage ? 'cleared' : 'kept',
      _botanical: botanicalFile ? `file:${botanicalFile.name}:${botanicalFile.size}` : clearBotanicalImage ? 'cleared' : 'kept',
    });
  }

  /**
   * @param {string} fieldId
   * @param {string} message vazio = limpa o erro
   */
  function setFieldError(fieldId, message) {
    const entry = fieldRegistry.get(fieldId);
    if (!entry) return;
    entry.errorEl.textContent = message;
    entry.errorEl.hidden = !message;
    entry.input.classList.toggle('is-invalid', Boolean(message));
    if (message) entry.input.setAttribute('aria-invalid', 'true');
    else entry.input.removeAttribute('aria-invalid');
  }

  /**
   * Valida os campos e marca as abas com erro.
   * @returns {string | null} id do primeiro campo inválido
   */
  function validateForm() {
    /** @type {Array<[string, string]>} */
    const errors = [];
    const values = collectFormValues();

    if (values.title.length < 2) {
      errors.push(['compound-title', 'Informe o título do card (mínimo 2 caracteres).']);
    }
    const typedHex = colorHexInput.value.trim();
    if (typedHex && !normalizeHexColor(typedHex.startsWith('#') ? typedHex : `#${typedHex}`)) {
      errors.push(['compound-card-color-hex', 'Código de cor inválido. Use o formato #RRGGBB (ex.: #1E7D28) ou o seletor.']);
    }
    if (values.label_title.split('\n').length > 2) {
      errors.push(['compound-label-title', 'O nome no rótulo aceita no máximo 2 linhas.']);
    }
    if (
      values.button_link &&
      (!isSafeNavigationLink(values.button_link, { allowEmpty: true }) || !isValidCompoundLink(values.button_link))
    ) {
      errors.push(['compound-button-link', 'Link inválido. Use um caminho do site (ex.: produto.html?id=…) ou um endereço https://.']);
    }
    const rawOrder = orderInput.value.trim();
    if (rawOrder !== '' && (!Number.isInteger(Number(rawOrder)) || Number(rawOrder) < 0)) {
      errors.push(['compound-order', 'A posição deve ser um número inteiro igual ou maior que 0.']);
    }

    for (const id of fieldRegistry.keys()) {
      const found = errors.find(([errId]) => errId === id);
      setFieldError(id, found ? found[1] : '');
    }
    const tabsWithError = new Set(errors.map(([id]) => fieldRegistry.get(id)?.tab));
    for (const [tabId, btn] of tabButtons.entries()) btn.classList.toggle('has-error', tabsWithError.has(tabId));

    return errors.length ? errors[0][0] : null;
  }

  // Indicador de estado na barra fixa (mesmo componente do editor de produtos)
  const dirtyBadge = el('span', { className: 'badge badge-muted dirty-status-badge', 'aria-live': 'polite' });

  /** @param {'clean' | 'dirty' | 'saving' | 'saved'} mode */
  function setStatusBadge(mode) {
    const map = {
      clean: ['badge badge-muted', 'fa-solid fa-check', 'Sem alterações pendentes'],
      dirty: ['badge badge-warning', 'fa-solid fa-circle-dot', 'Alterações não salvas'],
      saving: ['badge badge-muted', 'fa-solid fa-circle-notch fa-spin', 'Salvando...'],
      saved: ['badge badge-success', 'fa-solid fa-circle-check', 'Salvo no banco'],
    };
    const [cls, icon, text] = map[mode];
    dirtyBadge.className = `${cls} dirty-status-badge`;
    dirtyBadge.replaceChildren(createIcon(icon), el('span', { textContent: text }));
  }

  /* ======================================================================
     PREVIEW EM TEMPO REAL
     ====================================================================== */
  const livePreview = createCompoundLivePreview();

  function buildDraftForPreview() {
    const values = collectFormValues();
    return {
      ...values,
      id: currentId || 'draft-preview',
      // Placeholder só no preview para o card não ficar vazio enquanto o título é digitado
      title: values.title || 'TÍTULO DO\nCOMPOSTO',
      image_url: bottleObjectUrl || (!clearBottleImage && savedBottleUrl) || null,
      botanical_image_url: botanicalObjectUrl || (!clearBotanicalImage && savedBotanicalUrl) || null,
    };
  }

  function syncPreview() {
    const draft = buildDraftForPreview();
    const neighbours = (state.compoundCards || []).filter(
      (c) => String(c.id) !== currentId && c.is_active !== false
    );
    livePreview.scheduleUpdate(draft, { products: state.products || [], neighbours });

    // Resumo do destino do botão (texto puro via textContent dentro de el())
    const resolved = resolveCompoundDestination(draft, state.products || []);
    const target = draft.open_in_new_tab || resolved.isExternal ? ' (nova aba)' : '';
    if (!draft.show_button) {
      livePreview.setDestinationInfo([createIcon('fa-solid fa-eye-slash'), el('span', { textContent: 'Botão oculto neste card.' })]);
    } else if (resolved.matchedProduct) {
      livePreview.setDestinationInfo([
        createIcon('fa-solid fa-link'),
        el('span', { textContent: `Botão leva ao produto "${resolved.matchedProduct.name}"${target}` }),
      ]);
    } else {
      livePreview.setDestinationInfo([
        createIcon('fa-solid fa-link'),
        el('span', { textContent: `Botão leva para ${resolved.href}${target}` }),
      ]);
    }
  }

  /** Chamado a cada mudança: atualiza "sujo", preview e o campo de rótulo. */
  function onFormChanged() {
    const isDirty = takeSnapshot() !== baselineSnapshot;
    if (isDirty !== state.isFormDirty) setState({ isFormDirty: isDirty });
    if (!isSaving) setStatusBadge(isDirty ? 'dirty' : 'clean');
    labelFieldsWrap.hidden = !showLabelToggle.input.checked;
    syncPreview();
  }

  /* ======================================================================
     EVENTOS DOS CAMPOS
     ====================================================================== */
  const form = /** @type {HTMLFormElement} */ (
    el('form', { id: 'compound-form', className: 'admin-form', novalidate: true }, [
      panelTextos,
      panelBotao,
      panelVisual,
      panelImagens,
      panelPublicacao,
    ])
  );

  // Delegação: qualquer input/change no formulário atualiza estado e preview
  form.addEventListener('input', onFormChanged);
  form.addEventListener('change', onFormChanged);

  // Erros somem assim que o campo é corrigido (revalida só se já houver erro visível)
  form.addEventListener('input', (event) => {
    const target = /** @type {HTMLElement} */ (event.target);
    if (target?.id && fieldRegistry.get(target.id)?.errorEl.hidden === false) validateForm();
  });
  // Valida o link ao sair do campo, para o erro aparecer antes de clicar em Salvar
  buttonLinkInput.addEventListener('blur', () => {
    if (buttonLinkInput.value.trim()) validateForm();
  });

  productSelect.addEventListener('change', () => {
    if (productSelect.value) {
      buttonLinkInput.value = `produto.html?id=${productSelect.value}`;
      setFieldError('compound-button-link', '');
    }
  });

  autofillBtn.addEventListener('click', () => {
    const product = (state.products || []).find((p) => String(p.id) === String(productSelect.value));
    if (!product) {
      setFieldError('compound-product-id', 'Escolha primeiro um produto na lista acima.');
      productSelect.focus();
      return;
    }
    setFieldError('compound-product-id', '');
    // Mesma heurística do editor antigo: "COMPOSTO PARA X" → título em 2 linhas + rótulo
    const upperName = String(product.name || '').trim().toUpperCase();
    if (upperName.startsWith('COMPOSTO ')) {
      const prefix = upperName.startsWith('COMPOSTO PARA ') ? 'COMPOSTO PARA' : 'COMPOSTO';
      const rest = upperName.replace(/^COMPOSTO\s+(PARA\s+)?/i, '');
      titleInput.value = `${prefix}\n${rest}`.slice(0, LIMITS.title);
      labelSubtitleInput.value = prefix.slice(0, LIMITS.labelSubtitle);
      labelTitleInput.value = rest.slice(0, LIMITS.labelTitle);
    } else {
      titleInput.value = upperName.slice(0, LIMITS.title);
      labelSubtitleInput.value = 'FÓRMULA MAGISTRAL';
      labelTitleInput.value = upperName.slice(0, LIMITS.labelTitle);
    }
    const dose = String(product.package_info || '').match(/(\d+\s*(cápsulas|capsulas|ml|g|sachês|saches))/i);
    if (dose) labelBadgeInput.value = dose[1].toUpperCase().slice(0, LIMITS.labelBadge);
    buttonLinkInput.value = `produto.html?id=${product.id}`;
    // Dispara os contadores de caracteres e o preview
    [titleInput, labelSubtitleInput, labelTitleInput, labelBadgeInput, buttonLinkInput].forEach((input) =>
      input.dispatchEvent(new Event('input', { bubbles: true }))
    );
    showToast(`Textos preenchidos a partir de "${product.name}". Confira na aba Textos.`, 'info');
  });

  /* ======================================================================
     SALVAR
     ====================================================================== */
  const btnSave = /** @type {HTMLButtonElement} */ (
    el('button', { type: 'button', id: 'btn-save-compound', className: 'btn btn-primary' }, [
      createIcon('fa-solid fa-check'),
      el('span', { textContent: 'Salvar' }),
    ])
  );
  const btnSaveContinue = /** @type {HTMLButtonElement} */ (
    el('button', { type: 'button', className: 'btn btn-secondary', title: 'Atalho: Ctrl+S / Cmd+S' }, [
      createIcon('fa-solid fa-floppy-disk'),
      el('span', { textContent: 'Salvar e continuar' }),
    ])
  );
  // Cancelar = voltar para a lista; se houver alterações, o guardião de navegação (main.js)
  // pergunta antes e descarta tudo se confirmado.
  const btnCancel = el(
    'button',
    { type: 'button', id: 'btn-cancel-compound', className: 'btn btn-secondary', onClick: () => context.navigate('#/compostos') },
    [createIcon('fa-solid fa-xmark'), el('span', { textContent: 'Cancelar' })]
  );

  /** @param {{ stayOnPage: boolean }} opts */
  async function performSave({ stayOnPage }) {
    if (isSaving) return;

    const invalidFieldId = validateForm();
    if (invalidFieldId) {
      const entry = fieldRegistry.get(invalidFieldId);
      if (entry) {
        activateTab(/** @type {any} */ (entry.tab));
        entry.input.focus();
      }
      showToast('Corrija os campos destacados antes de salvar.', 'warning');
      return;
    }

    const values = collectFormValues();
    const linkInfo = classifySafeLink(values.button_link);

    isSaving = true;
    setStatusBadge('saving');
    setButtonLoading(btnSave, true, 'Salvando...', 'Salvar');
    setButtonLoading(btnSaveContinue, true, 'Salvando...', 'Salvar e continuar', 'fa-solid fa-floppy-disk');
    if (bottleFile) {
      uploadProgress.hidden = false;
      uploadProgressFill.style.width = '10%';
    }

    try {
      const saved = await saveCompoundCard(
        { ...values, button_link: linkInfo.isEmpty ? '' : linkInfo.href || '' },
        {
          editingId: currentId,
          oldImagePath,
          oldBotanicalImagePath,
          bottleFile,
          botanicalFile,
          clearBottleImage,
          clearBotanicalImage,
          onProgress: (/** @type {number} */ pct) => {
            uploadProgressFill.style.width = `${pct}%`;
          },
        }
      );

      const wasNew = !currentId;
      // Atualiza o estado local com o que o banco devolveu (id novo, URLs de imagem definitivas)
      if (saved) {
        currentId = String(saved.id);
        oldImagePath = saved.image_path || '';
        oldBotanicalImagePath = saved.botanical_image_path || '';
        savedBottleUrl = saved.image_url || '';
        savedBotanicalUrl = saved.botanical_image_url || '';
        if (saved.botanical_theme) botanicalSelect.value = saved.botanical_theme;
      }
      revokeObjectUrls();
      bottleFile = null;
      botanicalFile = null;
      clearBottleImage = false;
      clearBotanicalImage = false;
      bottleUpload.fileInput.value = '';
      botanicalUpload.fileInput.value = '';
      syncBottleUI();
      syncBotanicalUI();

      baselineSnapshot = takeSnapshot();
      setState({ isFormDirty: false });
      setStatusBadge('saved');
      headingTitle.textContent = getCompoundPlainTitle(values);
      showToast(wasNew ? 'Composto adicionado à vitrine!' : 'Composto salvo com sucesso!', 'success');
      // Banco ainda sem a coluna `card_color` (migração 20261201100000 não aplicada):
      // o resto foi salvo, mas a cor personalizada não — avisa em vez de falhar em silêncio.
      if (saved?.customColorSkipped) {
        showToast(
          'A cor personalizada não foi gravada: o banco ainda não tem a coluna card_color. Aplique a migração da cor no Supabase e salve de novo.',
          'warning'
        );
      }

      if (!stayOnPage) {
        context.navigate('#/compostos');
      } else if (wasNew && currentId) {
        // Passa a URL para a rota de edição sem re-renderizar (mesmo comportamento dos produtos)
        window.history.replaceState(null, '', `#/compostos/${encodeURIComponent(currentId)}`);
      }
    } catch (err) {
      console.error('[compostos] falha ao salvar', err);
      setStatusBadge(state.isFormDirty ? 'dirty' : 'clean');
      showToast(normalizeSupabaseError(err, 'Não foi possível salvar o composto').userMessage, 'error');
    } finally {
      isSaving = false;
      uploadProgress.hidden = true;
      setButtonLoading(btnSave, false, 'Salvando...', 'Salvar');
      setButtonLoading(btnSaveContinue, false, 'Salvando...', 'Salvar e continuar', 'fa-solid fa-floppy-disk');
    }
  }

  btnSave.addEventListener('click', () => performSave({ stayOnPage: false }));
  btnSaveContinue.addEventListener('click', () => performSave({ stayOnPage: true }));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    performSave({ stayOnPage: false });
  });

  const onKeyDownSave = (/** @type {KeyboardEvent} */ e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      performSave({ stayOnPage: true });
    }
  };
  window.addEventListener('keydown', onKeyDownSave);

  /* ======================================================================
     LAYOUT (mesmas classes do editor de produtos)
     ====================================================================== */
  const headingTitle = el('h2', {
    className: 'admin-panel__title',
    textContent: editingCard ? getCompoundPlainTitle(editingCard) : 'Novo composto',
  });

  const workspaceLayout = el('div', { className: 'product-editor-split-layout compound-editor-layout' });

  /** Alternador mobile/tablet "Editar campos" ↔ "Ver preview" (escondido no desktop via CSS). */
  /** @param {boolean} showPreview */
  function setMobileView(showPreview) {
    workspaceLayout.classList.toggle('show-mobile-preview', showPreview);
    mobileEditBtn.classList.toggle('is-active', !showPreview);
    mobilePreviewBtn.classList.toggle('is-active', showPreview);
    mobileEditBtn.setAttribute('aria-pressed', showPreview ? 'false' : 'true');
    mobilePreviewBtn.setAttribute('aria-pressed', showPreview ? 'true' : 'false');
    if (showPreview) livePreview.refreshScale();
  }
  const mobileEditBtn = el(
    'button',
    { type: 'button', className: 'btn btn-secondary btn-sm is-active', 'aria-pressed': 'true', onClick: () => setMobileView(false) },
    [createIcon('fa-solid fa-pen'), el('span', { textContent: 'Editar campos' })]
  );
  const mobilePreviewBtn = el(
    'button',
    { type: 'button', className: 'btn btn-secondary btn-sm', 'aria-pressed': 'false', onClick: () => setMobileView(true) },
    [createIcon('fa-regular fa-eye'), el('span', { textContent: 'Ver preview' })]
  );
  const mobileModeBar = el('div', { className: 'mobile-editor-preview-switcher', role: 'group', 'aria-label': 'Alternar entre edição e preview' }, [
    mobileEditBtn,
    mobilePreviewBtn,
  ]);

  const formColumn = el('div', { className: 'product-editor-column admin-panel' }, [
    el('div', { className: 'admin-panel__header' }, [
      el('div', {}, [
        el('span', { className: 'admin-panel__eyebrow' }, [
          createIcon('fa-solid fa-vial'),
          el('span', { textContent: editingCard ? ' Editando composto da vitrine' : ' Novo composto da vitrine' }),
        ]),
        headingTitle,
      ]),
      el('a', { href: '#/compostos', className: 'btn btn-secondary btn-sm' }, [
        createIcon('fa-solid fa-arrow-left'),
        el('span', { textContent: 'Voltar para a lista' }),
      ]),
    ]),
    tabsNav,
    form,
  ]);

  workspaceLayout.append(formColumn, livePreview.element);

  const stickyFooter = el('div', { className: 'product-sticky-footer' }, [
    el('div', { className: 'product-sticky-footer__status' }, [
      dirtyBadge,
      el('span', { className: 'product-sticky-footer__shortcut', textContent: 'Dica: Ctrl+S salva sem sair' }),
    ]),
    el('div', { className: 'product-sticky-footer__actions' }, [btnCancel, btnSaveContinue, btnSave]),
  ]);

  container.replaceChildren(
    el('div', { className: 'product-form-page-wrap compound-form-page' }, [mobileModeBar, workspaceLayout, stickyFooter])
  );

  /* ======================================================================
     INICIALIZAÇÃO
     ====================================================================== */
  syncBottleUI();
  syncBotanicalUI();
  syncColorUI();
  baselineSnapshot = takeSnapshot();
  setState({ isFormDirty: false });
  setStatusBadge('clean');
  labelFieldsWrap.hidden = !showLabelToggle.input.checked;
  syncPreview();
  // A rota anterior (lista) pode ter deixado a página rolada; o editor sempre abre no topo
  window.scrollTo({ top: 0 });
  if (!editingCard) titleInput.focus({ preventScroll: true });

  // Mantém o alternador mobile logo abaixo da barra superior fixa (altura varia com o título)
  const topbarEl = document.querySelector('.admin-topbar');
  /** @type {ResizeObserver | null} */
  let topbarObserver = null;
  if (topbarEl && typeof ResizeObserver !== 'undefined') {
    topbarObserver = new ResizeObserver(() => {
      mobileModeBar.style.top = `${Math.round(topbarEl.getBoundingClientRect().height)}px`;
    });
    topbarObserver.observe(topbarEl);
  }

  // Teclado virtual no celular: mantém a barra fixa acima do teclado (mesma técnica dos produtos)
  /** @type {(() => void) | null} */
  let cleanupViewport = null;
  if (window.visualViewport) {
    const onViewport = () => {
      const vv = window.visualViewport;
      if (!vv) return;
      stickyFooter.style.bottom = `${Math.max(0, window.innerHeight - vv.height - vv.offsetTop)}px`;
    };
    window.visualViewport.addEventListener('resize', onViewport);
    window.visualViewport.addEventListener('scroll', onViewport);
    cleanupViewport = () => {
      window.visualViewport?.removeEventListener('resize', onViewport);
      window.visualViewport?.removeEventListener('scroll', onViewport);
    };
  }

  // Produtos carregados/alterados depois → atualiza o select (preservando a escolha) e o preview
  const unsubscribe = subscribe((_state, changedKeys) => {
    if (changedKeys.includes('products')) {
      populateProductSelect(productSelect.value);
      syncPreview();
    } else if (changedKeys.includes('compoundCards')) {
      syncPreview();
    }
  });

  return () => {
    unsubscribe();
    if (topbarObserver) topbarObserver.disconnect();
    window.removeEventListener('keydown', onKeyDownSave);
    if (cleanupViewport) cleanupViewport();
    revokeObjectUrls();
    livePreview.destroy();
  };
}
