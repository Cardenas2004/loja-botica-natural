// @ts-check
/**
 * Componente de Editor de Texto Rico acessível e seguro (Botica Natural).
 * Zero dependências externas, zero uso de `innerHTML` (construção e colagem via DOM API + AST).
 */

import {
  sanitizeRichHtml,
  legacyPlainTextToHtml,
  extractPlainText,
  normalizeTextMode,
  normalizeTextAlign,
  applyTextAlignClass,
  renderSanitizedRichText,
  DEFAULT_FIELD_MODES,
  FIELD_CHAR_LIMITS,
  RICH_TEXT_FONTS,
  RICH_TEXT_SIZES,
  toSizeClass,
} from '../shared/richtext.js';

import { el, createIcon } from './ui.js';

/**
 * Serializa os filhos de um elemento DOM do editor para HTML bruto antes de passar pelo sanitizador.
 * Evita leitura de `.innerHTML`.
 * @param {Node} rootNode
 * @returns {string}
 */
function serializeDomChildren(rootNode) {
  let out = '';
  const childNodes = rootNode.childNodes;
  for (let i = 0; i < childNodes.length; i += 1) {
    const node = childNodes[i];
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.nodeValue || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      out += text;
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const elem = /** @type {HTMLElement} */ (node);
      const tag = elem.tagName.toLowerCase();
      if (tag === 'br') {
        out += '<br>';
      } else {
        let attr = '';
        const escapeAttr = (/** @type {string} */ v) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
        if (tag === 'a') {
          const href = elem.getAttribute('href');
          if (href) attr = ` href="${escapeAttr(href)}"`;
        } else if (tag === 'font') {
          // Gerado pelo execCommand (fontName/fontSize); o sanitizador converte para classes .rt-*
          const face = elem.getAttribute('face');
          const size = elem.getAttribute('size');
          if (face) attr += ` face="${escapeAttr(face)}"`;
          if (size) attr += ` size="${escapeAttr(size)}"`;
        } else if (tag === 'span') {
          const cls = elem.getAttribute('class');
          if (cls) attr = ` class="${escapeAttr(cls)}"`;
        }
        out += `<${tag}${attr}>${serializeDomChildren(elem)}</${tag}>`;
      }
    }
  }
  return out;
}

/**
 * Adaptador isolado de comandos de formatação no elemento `contenteditable`.
 * @param {HTMLElement} editableEl
 * @param {string} command
 * @param {string} [value]
 */
function applyEditorCommand(editableEl, command, value = '') {
  editableEl.focus();

  try {
    if (command === 'h3' || command === 'h4' || command === 'p' || command === 'blockquote') {
      document.execCommand('formatBlock', false, `<${command}>`);
      return;
    }
    if (command === 'fontName' || command === 'fontSize') {
      // Força <font face/size> em vez de style="..." (que o CSP do site bloquearia)
      document.execCommand('styleWithCSS', false, 'false');
      document.execCommand(command, false, value);
      return;
    }
    if (command === 'removeFormat') {
      document.execCommand('removeFormat', false);
      document.execCommand('formatBlock', false, '<p>');
      return;
    }
    document.execCommand(command, false, value);
  } catch {
    // Fallback silencioso caso o navegador restrinja algum comando específico
  }
}

/**
 * Cria uma instância completa do Editor de Texto Rico para um campo do formulário.
 *
 * @param {{
 *   fieldName: string,
 *   label: string,
 *   hint?: string,
 *   placeholder?: string,
 *   initialValue?: string,
 *   initialMode?: 'paragraphs' | 'lines' | 'inline',
 *   initialAlign?: '' | 'center' | 'right' | 'justify',
 *   maxLength?: number,
 *   minHeight?: number,
 *   onChange?: (sanitizedHtml: string, mode: 'paragraphs' | 'lines' | 'inline') => void,
 *   onFocusField?: (fieldName: string) => void
 * }} config
 */
export function createRichTextEditor(config) {
  const fieldName = config.fieldName;
  const defaultMode =
    DEFAULT_FIELD_MODES[/** @type {keyof typeof DEFAULT_FIELD_MODES} */ (fieldName)] ||
    'paragraphs';
  let currentMode = normalizeTextMode(config.initialMode, defaultMode);
  /** Alinhamento do campo inteiro (salvo em text_options.align[campo]); '' = esquerda */
  let currentAlign = normalizeTextAlign(config.initialAlign);
  const maxLength =
    config.maxLength ||
    FIELD_CHAR_LIMITS[/** @type {keyof typeof FIELD_CHAR_LIMITS} */ (fieldName)] ||
    2000;

  /** @type {string[]} */
  const historyStack = [];
  let historyIndex = -1;
  let isApplyingHistory = false;

  const pushHistory = (/** @type {string} */ snapshot) => {
    if (isApplyingHistory) return;
    if (historyIndex >= 0 && historyStack[historyIndex] === snapshot) return;
    historyStack.splice(historyIndex + 1);
    historyStack.push(snapshot);
    if (historyStack.length > 40) {
      historyStack.shift();
    } else {
      historyIndex += 1;
    }
  };

  // Seletor de "Modo do texto"
  const modeSelect = /** @type {HTMLSelectElement} */ (
    el(
      'select',
      {
        className: 'rte-mode-select',
        'aria-label': `Modo do texto para ${config.label}`,
        title: 'Define como parágrafos e quebras de linha são renderizados na página do produto',
      },
      [
        el('option', { value: 'paragraphs', textContent: 'Modo: Parágrafos (<p>, listas)' }),
        el('option', { value: 'lines', textContent: 'Modo: Quebras de linha (<br>)' }),
        el('option', { value: 'inline', textContent: 'Modo: Texto corrido (sem quebras)' }),
      ]
    )
  );
  modeSelect.value = currentMode;

  // Definição dos botões da Toolbar
  /**
   * @typedef {{
   *   id: string,
   *   icon: string,
   *   label: string,
   *   cmd: string,
   *   blockOnly?: boolean,
   *   queryTag?: string,
   *   value?: string
   * }} ToolbarItem
   */

  /** @type {ToolbarItem[]} */
  const toolbarItems = [
    { id: 'bold', icon: 'fa-solid fa-bold', label: 'Negrito (Ctrl+B)', cmd: 'bold', queryTag: 'STRONG' },
    { id: 'italic', icon: 'fa-solid fa-italic', label: 'Itálico (Ctrl+I)', cmd: 'italic', queryTag: 'EM' },
    { id: 'underline', icon: 'fa-solid fa-underline', label: 'Sublinhado (Ctrl+U)', cmd: 'underline', queryTag: 'U' },
    { id: 'ul', icon: 'fa-solid fa-list-ul', label: 'Lista com marcadores', cmd: 'insertUnorderedList', blockOnly: true, queryTag: 'UL' },
    { id: 'ol', icon: 'fa-solid fa-list-ol', label: 'Lista numerada', cmd: 'insertOrderedList', blockOnly: true, queryTag: 'OL' },
    { id: 'quote', icon: 'fa-solid fa-quote-left', label: 'Citação / Destaque', cmd: 'blockquote', blockOnly: true, queryTag: 'BLOCKQUOTE' },
    { id: 'align-left', icon: 'fa-solid fa-align-left', label: 'Alinhar à esquerda (campo inteiro)', cmd: 'align', value: '' },
    { id: 'align-center', icon: 'fa-solid fa-align-center', label: 'Centralizar (campo inteiro)', cmd: 'align', value: 'center' },
    { id: 'align-right', icon: 'fa-solid fa-align-right', label: 'Alinhar à direita (campo inteiro)', cmd: 'align', value: 'right' },
    { id: 'align-justify', icon: 'fa-solid fa-align-justify', label: 'Justificar (campo inteiro)', cmd: 'align', value: 'justify' },
    { id: 'clear', icon: 'fa-solid fa-eraser', label: 'Limpar formatação', cmd: 'removeFormat' },
    { id: 'undo', icon: 'fa-solid fa-rotate-left', label: 'Desfazer (Ctrl+Z)', cmd: 'undo' },
    { id: 'redo', icon: 'fa-solid fa-rotate-right', label: 'Refazer (Ctrl+Y)', cmd: 'redo' },
  ];

  /** @type {Map<string, HTMLButtonElement>} */
  const toolbarButtons = new Map();

  const toolbarEl = el('div', {
    className: 'rte-toolbar',
    role: 'toolbar',
    'aria-label': `Formatação de ${config.label}`,
  });

  // Seletores de Fonte e Tamanho (aplicam na seleção; sem seleção, valem para o que for digitado)
  const fontSelect = /** @type {HTMLSelectElement} */ (
    el(
      'select',
      {
        className: 'rte-toolbar__select rte-toolbar__select--font',
        'aria-label': `Fonte do texto em ${config.label}`,
        title: 'Fonte',
      },
      [
        el('option', { value: '', textContent: 'Fonte' }),
        // Agrupa por estilo; cada opção usa a própria fonte (navegadores de desktop exibem a prévia)
        ...[...new Set(RICH_TEXT_FONTS.map((f) => f.group))].map((group) =>
          el(
            'optgroup',
            { label: group },
            RICH_TEXT_FONTS.filter((f) => f.group === group).map((f) =>
              el('option', { value: `rt-font-${f.id}`, className: `rt-font-${f.id}`, textContent: f.label })
            )
          )
        ),
      ]
    )
  );
  // Sem tamanho próprio no trecho, o seletor mostra o tamanho herdado (ex.: 16) nesta opção oculta da lista;
  // escolher o mesmo número na lista ainda dispara `change`, porque o valor dela é ''.
  const inheritedSizeOption = /** @type {HTMLOptionElement} */ (
    el('option', { value: '', textContent: '16', hidden: true })
  );
  const sizeSelect = /** @type {HTMLSelectElement} */ (
    el(
      'select',
      {
        className: 'rte-toolbar__select rte-toolbar__select--size',
        'aria-label': `Tamanho da fonte em ${config.label}`,
        title: 'Tamanho da fonte',
      },
      [inheritedSizeOption, ...RICH_TEXT_SIZES.map((sz) => el('option', { value: sz.id, textContent: sz.label }))]
    )
  );

  /** @type {Range | null} */
  let savedSelectionRange = null;
  /** Último tamanho (px) escolhido: substitui o marcador `<font size="7">` criado pelo execCommand */
  let pendingSizePx = '';

  const saveCurrentSelection = () => {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && editableArea.contains(sel.anchorNode)) {
      savedSelectionRange = sel.getRangeAt(0).cloneRange();
    }
  };

  const restoreSavedSelection = () => {
    if (!savedSelectionRange) return;
    const sel = window.getSelection();
    if (sel) {
      sel.removeAllRanges();
      sel.addRange(savedSelectionRange);
    }
  };

  // Guarda a última seleção dentro do editor: ao abrir o <select> de fonte/tamanho o foco sai
  // do texto, e é essa seleção que recebe a formatação escolhida.
  const onSelectionChange = () => {
    const sel = window.getSelection();
    if (!sel || !editableArea.contains(sel.anchorNode)) return;
    saveCurrentSelection();
    updateToolbarActiveStates();
  };
  document.addEventListener('selectionchange', onSelectionChange);

  /**
   * O conteúdo salvo usa <span class="rt-font-* rt-size-*">; dentro do editor convertemos para
   * <font face/size>, o formato que o execCommand entende — assim aplicar outra fonte por cima
   * ou "Limpar formatação" funcionam de forma nativa. Ao salvar, o sanitizador volta para classes.
   */
  function convertFormatSpansToFontTags() {
    editableArea.querySelectorAll('span[class]').forEach((span) => {
      const classes = Array.from(span.classList);
      const fontClass = classes.find((c) => c.startsWith('rt-font-'));
      // Aceita também as classes antigas (rt-size-lg…), já convertidas para px
      const sizePx = classes
        .filter((c) => c.startsWith('rt-size-'))
        .map(toSizeClass)
        .find(Boolean)
        ?.slice('rt-size-'.length);
      if (!fontClass && !sizePx) return;
      const outer = document.createElement('font');
      let inner = outer;
      if (fontClass) outer.setAttribute('face', fontClass);
      if (sizePx) {
        if (fontClass) {
          inner = document.createElement('font');
          outer.appendChild(inner);
        }
        inner.setAttribute('size', sizePx);
      }
      while (span.firstChild) inner.appendChild(span.firstChild);
      span.replaceWith(outer);
    });
  }

  /**
   * Dá às tags <font> do editor as MESMAS classes .rt-* usadas no site (bloco RICHTEXT FORMAT do CSS),
   * para o editor exibir exatamente a fonte/tamanho finais. O que vale ao salvar continua sendo
   * `face`/`size` (o sanitizador lê esses atributos e descarta a classe).
   */
  function syncFontTagClasses() {
    editableArea.querySelectorAll('font').forEach((fontEl) => {
      const face = fontEl.getAttribute('face') || '';
      if (fontEl.getAttribute('size') === '7' && pendingSizePx) fontEl.setAttribute('size', pendingSizePx);
      const classes = [
        RICH_TEXT_FONTS.some((f) => `rt-font-${f.id}` === face) ? face : '',
        toSizeClass(fontEl.getAttribute('size')),
      ].filter(Boolean);
      fontEl.className = classes.join(' ');
      if (!fontEl.className) fontEl.removeAttribute('class');
    });
  }

  /**
   * Renderiza HTML sanitizado na área editável já no formato do editor (font tags).
   * @param {string} html
   */
  function renderIntoEditor(html) {
    renderSanitizedRichText(editableArea, html, { mode: currentMode, isV2: true });
    convertFormatSpansToFontTags();
    syncFontTagClasses();
  }

  // Área editável principal
  const editableArea = el('div', {
    className: 'rte-editable pd-richtext',
    contenteditable: 'true',
    role: 'textbox',
    'aria-multiline': currentMode === 'inline' ? 'false' : 'true',
    'aria-label': config.label,
    dataset: {
      placeholder: config.placeholder || 'Digite ou cole o texto aqui...',
      field: fieldName,
    },
  });

  // Mesma classe de alinhamento usada no site (css: bloco RICHTEXT FORMAT)
  applyTextAlignClass(editableArea, currentAlign);

  if (config.minHeight) {
    const sizeMod =
      config.minHeight >= 180
        ? 'rte-editable--tall'
        : config.minHeight >= 100
          ? 'rte-editable--medium'
          : 'rte-editable--compact';
    editableArea.classList.add(sizeMod);
  }

  // Contador de caracteres
  const charCounterEl = el('span', {
    className: 'char-counter',
    textContent: `0 / ${maxLength} caracteres`,
  });

  const modeHintEl = el('span', {
    className: 'rte-footer-hint',
    textContent: getModeDescription(currentMode),
  });

  function getModeDescription(/** @type {'paragraphs' | 'lines' | 'inline'} */ mode) {
    if (mode === 'inline') return 'Texto corrido (Enter desativado)';
    if (mode === 'lines') return 'Quebras simples (<br>)';
    return 'Parágrafos e listas ativas';
  }

  /**
   * Obtém o HTML sanitizado atual do editor.
   */
  function getSanitizedValue() {
    const rawHtml = serializeDomChildren(editableArea);
    return sanitizeRichHtml(rawHtml, { mode: currentMode });
  }

  /**
   * Atualiza o contador de caracteres e dispara `onChange`.
   */
  function syncEditorState(recordHistory = true) {
    // Novas <font> criadas por execCommand/digitação recebem as classes do site
    syncFontTagClasses();
    const sanitized = getSanitizedValue();
    const plain = extractPlainText(sanitized);
    const len = plain.length;

    charCounterEl.textContent = `${len} / ${maxLength} caracteres`;
    charCounterEl.classList.toggle('is-warning', len >= maxLength * 0.85 && len <= maxLength);
    charCounterEl.classList.toggle('is-danger', len > maxLength);

    if (recordHistory) {
      pushHistory(sanitized);
    }

    updateToolbarActiveStates();

    if (typeof config.onChange === 'function') {
      config.onChange(sanitized, currentMode);
    }
  }

  /**
   * Atualiza os atributos `aria-pressed` e habilitação dos botões de bloco conforme o modo.
   */
  function updateToolbarActiveStates() {
    const isParagraphMode = currentMode === 'paragraphs';
    const sel = window.getSelection();
    const anchorNode = sel?.anchorNode || null;
    const anchorEl =
      anchorNode instanceof HTMLElement ? anchorNode : anchorNode?.parentElement || null;

    for (const item of toolbarItems) {
      const btn = toolbarButtons.get(item.id);
      if (!btn) continue;

      if (item.blockOnly) {
        btn.disabled = !isParagraphMode;
      }

      if (item.cmd === 'align') {
        const isActive = (item.value || '') === currentAlign;
        btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        btn.classList.toggle('is-active', isActive);
        continue;
      }

      if (item.queryTag && anchorEl && editableArea.contains(anchorEl)) {
        const isActive = Boolean(anchorEl.closest(item.queryTag.toLowerCase()));
        btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        btn.classList.toggle('is-active', isActive);
      } else {
        btn.setAttribute('aria-pressed', 'false');
        btn.classList.remove('is-active');
      }
    }

    // Mostra nos seletores a fonte/tamanho do trecho onde está o cursor
    const insideEditor = Boolean(anchorEl && editableArea.contains(anchorEl));
    const faceEl = insideEditor ? anchorEl?.closest('font[face]') : null;
    const sizeEl = insideEditor ? anchorEl?.closest('font[size]') : null;
    fontSelect.value = faceEl && editableArea.contains(faceEl) ? faceEl.getAttribute('face') || '' : '';
    sizeSelect.value = sizeEl && editableArea.contains(sizeEl) ? sizeEl.getAttribute('size') || '' : '';
    if (fontSelect.selectedIndex === -1) fontSelect.value = '';
    if (sizeSelect.selectedIndex === -1) sizeSelect.value = '';
    if (!sizeSelect.value) {
      const sizeSource = insideEditor && anchorEl ? anchorEl : editableArea;
      inheritedSizeOption.textContent = String(Math.round(parseFloat(getComputedStyle(sizeSource).fontSize)) || 16);
    }
  }

  /**
   * Define o alinhamento do campo inteiro.
   * @param {unknown} align
   */
  function setAlign(align) {
    currentAlign = normalizeTextAlign(align);
    applyTextAlignClass(editableArea, currentAlign);
  }

  /**
   * Executa Desfazer (`undo`) ou Refazer (`redo`) usando a pilha de histórico sanitizada.
   * @param {'undo' | 'redo'} direction
   */
  function handleHistoryStep(direction) {
    if (direction === 'undo' && historyIndex > 0) {
      historyIndex -= 1;
    } else if (direction === 'redo' && historyIndex < historyStack.length - 1) {
      historyIndex += 1;
    } else {
      return;
    }

    isApplyingHistory = true;
    const targetHtml = historyStack[historyIndex] || '';
    renderIntoEditor(targetHtml);
    isApplyingHistory = false;
    syncEditorState(false);
  }

  // Constrói os botões da toolbar com suporte a navegação por setas (Roving Tabindex)
  toolbarItems.forEach((item, index) => {
    const btn = /** @type {HTMLButtonElement} */ (
      el(
        'button',
        {
          type: 'button',
          className: 'rte-toolbar__btn',
          title: item.label,
          'aria-label': item.label,
          'aria-pressed': 'false',
          tabindex: index === 0 ? '0' : '-1',
          onMouseDown: (/** @type {MouseEvent} */ e) => {
            // Preserva a seleção do texto ao clicar no botão da barra
            e.preventDefault();
          },
          onClick: () => {
            if (btn.disabled) return;
            if (item.cmd === 'undo') {
              handleHistoryStep('undo');
              return;
            }
            if (item.cmd === 'redo') {
              handleHistoryStep('redo');
              return;
            }
            if (item.cmd === 'align') {
              setAlign(item.value || '');
              syncEditorState(true);
              return;
            }
            applyEditorCommand(editableArea, item.cmd);
            syncEditorState(true);
          },
        },
        [createIcon(item.icon)]
      )
    );

    toolbarButtons.set(item.id, btn);
    toolbarEl.appendChild(btn);
    if (item.id === 'underline') {
      toolbarEl.append(fontSelect, sizeSelect);
    }
  });

  /**
   * Aplica fonte/tamanho escolhidos no <select> sobre a seleção guardada.
   * @param {'fontName' | 'fontSize'} command
   * @param {HTMLSelectElement} select
   */
  function applySelectFormat(command, select) {
    const value = select.value;
    if (!value) return;
    editableArea.focus();
    restoreSavedSelection();
    if (command === 'fontSize') {
      // execCommand só conhece os tamanhos 1–7: marca o trecho com "7" e syncFontTagClasses troca pelo px.
      // Passar por "1" antes garante que o 7 seja aplicado mesmo se o navegador já considerar o trecho "grande".
      pendingSizePx = value;
      applyEditorCommand(editableArea, command, '1');
      applyEditorCommand(editableArea, command, '7');
    } else {
      applyEditorCommand(editableArea, command, value);
    }
    syncEditorState(true);
  }
  fontSelect.addEventListener('change', () => applySelectFormat('fontName', fontSelect));
  sizeSelect.addEventListener('change', () => applySelectFormat('fontSize', sizeSelect));

  // Navegação por teclado (ArrowLeft / ArrowRight) na toolbar
  toolbarEl.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    const enabledButtons = Array.from(toolbarButtons.values()).filter((b) => !b.disabled);
    if (enabledButtons.length === 0) return;

    const currentIndex = enabledButtons.indexOf(/** @type {HTMLButtonElement} */ (document.activeElement));
    if (currentIndex === -1) return;

    event.preventDefault();
    const delta = event.key === 'ArrowRight' ? 1 : -1;
    const nextIndex = (currentIndex + delta + enabledButtons.length) % enabledButtons.length;
    enabledButtons.forEach((b, i) => b.setAttribute('tabindex', i === nextIndex ? '0' : '-1'));
    enabledButtons[nextIndex].focus();
  });

  // Atalhos de teclado e comportamento de Enter conforme o modo
  editableArea.addEventListener('keydown', (event) => {
    const isMod = event.ctrlKey || event.metaKey;
    if (isMod && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === 'b') {
        event.preventDefault();
        applyEditorCommand(editableArea, 'bold');
        syncEditorState(true);
        return;
      }
      if (key === 'i') {
        event.preventDefault();
        applyEditorCommand(editableArea, 'italic');
        syncEditorState(true);
        return;
      }
      if (key === 'u') {
        event.preventDefault();
        applyEditorCommand(editableArea, 'underline');
        syncEditorState(true);
        return;
      }
      if (key === 'z') {
        event.preventDefault();
        handleHistoryStep(event.shiftKey ? 'redo' : 'undo');
        return;
      }
      if (key === 'y') {
        event.preventDefault();
        handleHistoryStep('redo');
        return;
      }
    }

    if (event.key === 'Enter') {
      if (currentMode === 'inline') {
        event.preventDefault();
        return;
      }
      if (currentMode === 'lines') {
        event.preventDefault();
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0);
          range.deleteContents();
          const br = document.createElement('br');
          range.insertNode(br);
          range.setStartAfter(br);
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
        }
        syncEditorState(true);
      }
    }
  });

  // Colagem limpa (Paste sanitizado via AST sem innerHTML)
  editableArea.addEventListener('paste', (event) => {
    event.preventDefault();
    const clipboard = event.clipboardData;
    if (!clipboard) return;

    const pastedHtml = clipboard.getData('text/html');
    const pastedText = clipboard.getData('text/plain');
    if (!pastedHtml && !pastedText) return;

    // HTML colado passa pela allowlist SEM link, tachado e títulos (a barra não os oferece mais)
    const tempContainer = document.createElement('div');
    if (pastedHtml) {
      renderSanitizedRichText(tempContainer, pastedHtml, { mode: currentMode, isV2: true, toolbarOnly: true });
    } else {
      renderSanitizedRichText(tempContainer, legacyPlainTextToHtml(pastedText, { mode: currentMode }), {
        mode: currentMode,
        isV2: true,
      });
    }

    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && editableArea.contains(sel.anchorNode)) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      const frag = document.createDocumentFragment();
      while (tempContainer.firstChild) {
        frag.appendChild(tempContainer.firstChild);
      }
      range.insertNode(frag);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
    } else {
      while (tempContainer.firstChild) {
        editableArea.appendChild(tempContainer.firstChild);
      }
    }

    // Normaliza toda a área editável após a colagem
    const cleanFull = getSanitizedValue();
    renderIntoEditor(cleanFull);
    syncEditorState(true);
  });

  editableArea.addEventListener('input', () => {
    syncEditorState(true);
  });

  editableArea.addEventListener('keyup', updateToolbarActiveStates);
  editableArea.addEventListener('mouseup', updateToolbarActiveStates);

  editableArea.addEventListener('focus', () => {
    if (typeof config.onFocusField === 'function') {
      config.onFocusField(fieldName);
    }
  });

  // Mudança de modo do texto (paragraphs | lines | inline)
  modeSelect.addEventListener('change', () => {
    currentMode = normalizeTextMode(modeSelect.value, defaultMode);
    editableArea.setAttribute('aria-multiline', currentMode === 'inline' ? 'false' : 'true');
    modeHintEl.textContent = getModeDescription(currentMode);

    const reSanitized = getSanitizedValue();
    renderIntoEditor(reSanitized);
    syncEditorState(true);
  });

  // Montagem do container do campo
  const headerRow = el(
    'div',
    { className: 'rte-header' },
    [
      el('label', { className: 'form-label', textContent: config.label }),
      modeSelect,
    ]
  );

  const footerRow = el(
    'div',
    { className: 'rte-footer' },
    [modeHintEl, charCounterEl]
  );

  const wrapper = el(
    'div',
    { className: 'form-group rte-field', dataset: { field: fieldName } },
    [
      headerRow,
      config.hint ? el('span', { className: 'form-hint', textContent: config.hint }) : null,
      el('div', { className: 'rte-box' }, [toolbarEl, editableArea, footerRow]),
    ]
  );

  /**
   * Define conteúdo, modo e alinhamento do campo.
   * Correção: antes o 2º parâmetro era `[nextMode]`, que desestruturava a STRING do modo
   * ('lines' → 'l'), descartando o modo salvo ao abrir o produto.
   * @param {string} rawValue
   * @param {'paragraphs' | 'lines' | 'inline'} [nextMode]
   * @param {unknown} [nextAlign] undefined = mantém o alinhamento atual
   */
  function setValue(rawValue, nextMode, nextAlign) {
    if (nextMode) {
      currentMode = normalizeTextMode(nextMode, defaultMode);
      modeSelect.value = currentMode;
      modeHintEl.textContent = getModeDescription(currentMode);
      editableArea.setAttribute('aria-multiline', currentMode === 'inline' ? 'false' : 'true');
    }
    if (nextAlign !== undefined) setAlign(nextAlign);
    renderIntoEditor(rawValue || '');
    const sanitized = getSanitizedValue();
    historyStack.length = 0;
    historyIndex = -1;
    pushHistory(sanitized);
    syncEditorState(false);
    updateToolbarActiveStates();
  }

  setValue(config.initialValue || '', currentMode);

  return {
    element: wrapper,
    editableArea,
    getValue: () => getSanitizedValue(),
    getPlainText: () => extractPlainText(getSanitizedValue()),
    getMode: () => currentMode,
    getAlign: () => currentAlign,
    setValue,
    destroy: () => document.removeEventListener('selectionchange', onSelectionChange),
    focus: () => editableArea.focus(),
    isOverLimit: () => extractPlainText(getSanitizedValue()).length > maxLength,
  };
}

/**
 * Insere uma variável (ex: `{produto}`) ou envolve a seleção com sintaxe do WhatsApp (`*negrito*`, `_itálico_`)
 * em um `<textarea>` de texto puro.
 *
 * @param {HTMLTextAreaElement | null} textarea
 * @param {string} snippetOrWrapper
 * @param {{ wrap?: boolean }} [options]
 */
export function insertPlainTextSnippet(textarea, snippetOrWrapper, options = {}) {
  if (!textarea) return;
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? textarea.value.length;
  const before = textarea.value.slice(0, start);
  const selected = textarea.value.slice(start, end);
  const after = textarea.value.slice(end);

  let inserted = snippetOrWrapper;
  let nextCursorPos = start + inserted.length;

  if (options.wrap) {
    const content = selected || 'texto';
    inserted = `${snippetOrWrapper}${content}${snippetOrWrapper}`;
    nextCursorPos = start + snippetOrWrapper.length + content.length;
  }

  textarea.value = `${before}${inserted}${after}`;
  textarea.focus();
  textarea.setSelectionRange(nextCursorPos, nextCursorPos);
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
}

