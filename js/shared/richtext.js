// @ts-check
/**
 * Sanitizador de HTML e utilitários de Texto Rico (Botica Natural).
 * Compatível com navegadores (DOMParser nativo) e Node.js (parser AST puro sem dependências).
 */

import { classifySafeLink, decodeHtmlEntities } from './urlSafety.js';

/** @typedef {'paragraphs' | 'lines' | 'inline'} TextMode */

/** Modos padrão por campo de texto do produto */
export const DEFAULT_FIELD_MODES = Object.freeze({
  short_description: 'lines',
  description: 'paragraphs',
  usage_instructions: 'paragraphs',
  composition: 'paragraphs',
  package_info: 'lines',
  allergen_info: 'inline',
  quality_note: 'paragraphs',
  payment_info: 'inline',
});

/** Limites de caracteres visíveis recomendados por campo */
export const FIELD_CHAR_LIMITS = Object.freeze({
  short_description: 3000,
  description: 4000,
  usage_instructions: 2500,
  composition: 2500,
  package_info: 1200,
  allergen_info: 500,
  quality_note: 5000,
  payment_info: 220,
  whatsapp_message: 1000,
});

/* ============================================================================
   FORMATAÇÃO DE FONTE, TAMANHO E ALINHAMENTO
   O CSP do site (`style-src 'self'`) bloqueia `style="..."`, então toda formatação
   visual é representada por CLASSES de uma allowlist fixa, definidas em
   css/product.css (site) e css/admin.css (editor). Qualquer outra classe é descartada.
   ============================================================================ */

/**
 * Famílias de fonte oferecidas no editor (classe `rt-font-<id>`). Todas são auto-hospedadas em
 * fonts/ (o CSP só aceita fontes do próprio domínio) e o navegador só baixa uma fonte quando algum
 * texto a usa. Licenças: fonts/LICENSES.txt.
 */
export const RICH_TEXT_FONTS = Object.freeze([
  // Sem serifa — leitura limpa, padrão em saúde e farmácia
  { id: 'default', label: 'Inter (padrão do site)', group: 'Sem serifa' },
  { id: 'roboto', label: 'Roboto', group: 'Sem serifa' },
  { id: 'open-sans', label: 'Open Sans', group: 'Sem serifa' },
  { id: 'montserrat', label: 'Montserrat', group: 'Sem serifa' },
  { id: 'poppins', label: 'Poppins', group: 'Sem serifa' },
  { id: 'lato', label: 'Lato', group: 'Sem serifa' },
  { id: 'nunito', label: 'Nunito', group: 'Sem serifa' },
  { id: 'raleway', label: 'Raleway', group: 'Sem serifa' },
  { id: 'source-sans', label: 'Source Sans 3', group: 'Sem serifa' },
  { id: 'work-sans', label: 'Work Sans', group: 'Sem serifa' },
  { id: 'quicksand', label: 'Quicksand', group: 'Sem serifa' },
  // Com serifa — elegância e tradição magistral
  { id: 'display', label: 'Playfair Display (títulos do site)', group: 'Com serifa' },
  { id: 'lora', label: 'Lora', group: 'Com serifa' },
  { id: 'merriweather', label: 'Merriweather', group: 'Com serifa' },
  { id: 'cormorant', label: 'Cormorant Garamond', group: 'Com serifa' },
  { id: 'eb-garamond', label: 'EB Garamond', group: 'Com serifa' },
  { id: 'libre-baskerville', label: 'Libre Baskerville', group: 'Com serifa' },
  { id: 'dm-serif', label: 'DM Serif Display', group: 'Com serifa' },
  // Decorativas — destaques curtos (assinaturas, chamadas)
  { id: 'dancing-script', label: 'Dancing Script', group: 'Decorativas' },
  { id: 'great-vibes', label: 'Great Vibes', group: 'Decorativas' },
]);

/**
 * Tamanhos oferecidos, em px (classe `rt-size-<px>`; o CSS converte para rem). Mínimo 8.
 * No editor o tamanho fica em `<font size="<px>">` (ver js/admin/editor.js).
 */
export const RICH_TEXT_SIZES = Object.freeze(
  [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 28, 30, 32, 36].map((px) =>
    Object.freeze({ id: String(px), label: String(px), px })
  )
);

/** Classes nomeadas da versão anterior do editor → px equivalente (conteúdo já salvo continua igual). */
const LEGACY_SIZE_PX = Object.freeze({ sm: 14, md: 16, lg: 20, xl: 24, xxl: 30 });

/**
 * Converte um tamanho (px numérico, ex. "14", ou classe antiga, ex. "rt-size-lg") na classe canônica.
 * @param {string | null | undefined} raw
 * @returns {string} `rt-size-<px>` ou '' se não estiver na allowlist
 */
export function toSizeClass(raw) {
  const value = String(raw ?? '').trim().replace(/^rt-size-/, '');
  const px = Object.hasOwn(LEGACY_SIZE_PX, value)
    ? /** @type {Record<string, number>} */ (LEGACY_SIZE_PX)[value]
    : Number(value);
  return RICH_TEXT_SIZES.some((s) => s.px === px) ? `rt-size-${px}` : '';
}

/** Alinhamentos por campo (classe `rt-align-<id>` no container). '' = padrão (esquerda). */
export const RICH_TEXT_ALIGNS = Object.freeze(['', 'center', 'right', 'justify']);

const FONT_CLASS_SET = new Set(RICH_TEXT_FONTS.map((f) => `rt-font-${f.id}`));

/**
 * Filtra classes de um `<span>`: no máximo 1 de fonte e 1 de tamanho, ambas da allowlist.
 * @param {string | undefined} rawClass
 * @returns {string} classes válidas separadas por espaço ('' se nenhuma)
 */
function sanitizeFormatClasses(rawClass) {
  const tokens = String(rawClass || '').split(/\s+/).filter(Boolean);
  const font = tokens.find((t) => FONT_CLASS_SET.has(t));
  const size = tokens.map((t) => (t.startsWith('rt-size-') ? toSizeClass(t) : '')).find(Boolean);
  return [font, size].filter(Boolean).join(' ');
}

/**
 * Converte `<font face size>` (gerado pelo `execCommand` no editor) para as classes da allowlist.
 * Fontes de colagem externa (ex.: face="Calibri") não estão na allowlist e são descartadas.
 * @param {Record<string, string> | undefined} attrs
 */
function fontTagToFormatClasses(attrs) {
  const face = String(attrs?.face || '').trim();
  const fontClass = FONT_CLASS_SET.has(face) ? face : '';
  // `size` aqui é o px do editor; tamanhos 1–7 de colagem externa não estão na allowlist e caem fora
  return [fontClass, toSizeClass(attrs?.size)].filter(Boolean).join(' ');
}

/**
 * Normaliza o alinhamento salvo em `text_options.align[campo]`.
 * @param {unknown} value
 * @returns {'' | 'center' | 'right' | 'justify'}
 */
export function normalizeTextAlign(value) {
  const v = String(value ?? '').trim();
  return /** @type {any} */ (RICH_TEXT_ALIGNS.includes(v) ? v : '');
}

/**
 * Alinhamento configurado para um campo do produto (`text_options.align`).
 * @param {any} product
 * @param {string} fieldName
 */
export function getFieldTextAlign(product, fieldName) {
  const alignMap = product?.text_options?.align;
  return normalizeTextAlign(alignMap && typeof alignMap === 'object' ? alignMap[fieldName] : '');
}

/**
 * Aplica (ou remove) a classe de alinhamento em um container de texto rico.
 * @param {Element | null} container
 * @param {unknown} align
 */
export function applyTextAlignClass(container, align) {
  if (!container) return;
  RICH_TEXT_ALIGNS.filter(Boolean).forEach((a) => container.classList.remove(`rt-align-${a}`));
  const normalized = normalizeTextAlign(align);
  if (normalized) container.classList.add(`rt-align-${normalized}`);
}

/** Tags cujo conteúdo interno deve ser integralmente descartado por segurança */
const DROP_WITH_CONTENT_TAGS = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'option',
  'noscript',
  'template',
  'head',
  'meta',
  'link',
  'base',
  'applet',
  'frame',
  'frameset',
  'video',
  'audio',
  'source',
  'track',
  'canvas',
  'map',
  'area',
  'img',
]);

/** Tags void do HTML que não possuem tag de fechamento */
const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

/** Tags de bloco que geram quebras estruturais */
const BLOCK_LEVEL_TAGS = new Set([
  'p',
  'div',
  'section',
  'article',
  'header',
  'footer',
  'main',
  'aside',
  'nav',
  'blockquote',
  'ul',
  'ol',
  'li',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'pre',
  'table',
  'tr',
]);

/** Whitelist de tags permitidas por modo */
const ALLOWED_TAGS_BY_MODE = {
  paragraphs: new Set([
    'p',
    'br',
    'strong',
    'em',
    'u',
    's',
    'ul',
    'ol',
    'li',
    'h3',
    'h4',
    'blockquote',
    'a',
  ]),
  lines: new Set(['br', 'strong', 'em', 'u', 's', 'a']),
  inline: new Set(['strong', 'em', 'u', 's', 'a']),
};

/**
 * Normaliza o modo de texto para um valor válido.
 * @param {string | undefined | null} mode
 * @param {TextMode} [fallback='paragraphs']
 * @returns {TextMode}
 */
export function normalizeTextMode(mode, fallback = 'paragraphs') {
  if (mode === 'paragraphs' || mode === 'lines' || mode === 'inline') {
    return mode;
  }
  return fallback;
}

/**
 * Normaliza o mapa de opções de texto do produto, extraindo versão e modos por campo.
 * Garante que metadados como `_v` não sejam tratados como campos de texto.
 *
 * @param {Record<string, any> | null | undefined} rawOptions
 * @returns {{ _v: number } & Record<string, TextMode>}
 */
export function normalizeTextOptions(rawOptions) {
  const options = rawOptions && typeof rawOptions === 'object' ? rawOptions : {};
  const version =
    typeof options._v === 'number'
      ? options._v
      : options._v
      ? Number(options._v) || 1
      : 1;

  /** @type {{ _v: number } & Record<string, TextMode>} */
  const result = { _v: version };
  for (const [key, defaultMode] of Object.entries(DEFAULT_FIELD_MODES)) {
    result[key] = normalizeTextMode(options[key], defaultMode);
  }
  return result;
}

/**
 * Escapa caracteres especiais HTML em texto puro.
 * @param {string} value
 * @returns {string}
 */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Valida e normaliza o atributo `href` de links `<a>`.
 * Permite apenas `https:`, `http:`, `mailto:`, `tel:` ou caminhos relativos seguros.
 * Delega integralmente para `classifySafeLink` (`js/shared/urlSafety.js`).
 *
 * @param {string | null | undefined} rawHref
 * @returns {string | null}
 */
export function sanitizeLinkHref(rawHref) {
  const result = classifySafeLink(rawHref);
  return result.valid ? result.href : null;
}

/**
 * Detecta se uma string contém marcação HTML estrutural da whitelist ou entidades HTML.
 * @param {string} raw
 * @returns {boolean}
 */
export function isLikelyRichHtml(raw) {
  if (!raw || typeof raw !== 'string') return false;
  return (
    /<\/?(p|br|strong|b|em|i|u|s|ul|ol|li|h[1-6]|blockquote|a|div|span|font|script|style|iframe|img|svg|form|object|embed)\b/i.test(
      raw
    ) ||
    /&(?:amp|lt|gt|quot|apos|nbsp|#\d+|#x[0-9a-f]+);/i.test(raw)
  );
}

/**
 * Converte texto puro legado (com `\n`) para HTML estruturado conforme o modo.
 * @param {string} plainText
 * @param {TextMode} mode
 * @returns {string}
 */
function convertPlainTextToHtml(plainText, mode) {
  const normalized = String(plainText ?? '').replace(/\r\n?/g, '\n').trim();
  if (!normalized) return '';

  if (mode === 'inline') {
    return escapeHtml(normalized.replace(/\s*\n+\s*/g, ' ').replace(/\s{2,}/g, ' '));
  }

  if (mode === 'lines') {
    return normalized
      .split('\n')
      .map((line) => escapeHtml(line))
      .join('<br>');
  }

  // Modo 'paragraphs': blocos separados por linha em branco viram <p>, quebras simples viram <br>
  const blocks = normalized
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean);

  return blocks
    .map((block) => {
      const inner = block
        .split('\n')
        .map((line) => escapeHtml(line.trim()))
        .join('<br>');
      return `<p>${inner}</p>`;
    })
    .join('');
}

/**
 * Parser leve de HTML para árvore AST pura (usado em Node.js e como motor unificado).
 * @param {string} html
 * @returns {{ type: 'root', children: Array<any> }}
 */
function parseHtmlToAst(html) {
  const root = { type: 'root', children: [] };
  const stack = [root];
  const tagRegex = /<!--[\s\S]*?-->|<\/?([a-zA-Z][a-zA-Z0-9:-]*)(\s[^<>]*?)?\s*\/?>/g;
  let lastIndex = 0;
  let match;

  while ((match = tagRegex.exec(html)) !== null) {
    if (match.index > lastIndex) {
      const rawText = html.slice(lastIndex, match.index);
      if (rawText) {
        stack[stack.length - 1].children.push({
          type: 'text',
          value: decodeHtmlEntities(rawText),
        });
      }
    }
    lastIndex = tagRegex.lastIndex;

    const fullToken = match[0];
    if (fullToken.startsWith('<!--')) {
      continue;
    }

    const isClosing = fullToken.startsWith('</');
    const tagName = String(match[1] || '').toLowerCase();
    const attrString = match[2] || '';
    const isSelfClosing = fullToken.endsWith('/>') || VOID_TAGS.has(tagName);

    if (isClosing) {
      for (let i = stack.length - 1; i >= 1; i -= 1) {
        if (stack[i].tag === tagName) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    /** @type {Record<string, string>} */
    const attrs = {};
    if (attrString) {
      const attrRegex =
        /([a-zA-Z_:][a-zA-Z0-9_.:-]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
      let attrMatch;
      while ((attrMatch = attrRegex.exec(attrString)) !== null) {
        const attrName = attrMatch[1].toLowerCase();
        const attrVal = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? '';
        attrs[attrName] = attrVal;
      }
    }

    const node = {
      type: 'element',
      tag: tagName,
      attrs,
      children: [],
    };

    stack[stack.length - 1].children.push(node);
    if (!isSelfClosing) {
      stack.push(node);
    }
  }

  if (lastIndex < html.length) {
    const tailText = html.slice(lastIndex);
    if (tailText) {
      stack[stack.length - 1].children.push({
        type: 'text',
        value: decodeHtmlEntities(tailText),
      });
    }
  }

  return root;
}

/**
 * Converte um DOM Node do navegador (`DOMParser`) para a mesma estrutura AST.
 * @param {Node} domNode
 * @returns {any}
 */
function domNodeToAst(domNode) {
  if (domNode.nodeType === 3) {
    return { type: 'text', value: domNode.nodeValue || '' };
  }
  if (domNode.nodeType !== 1) {
    return null;
  }

  const el = /** @type {Element} */ (domNode);
  const tag = el.tagName.toLowerCase();
  /** @type {Record<string, string>} */
  const attrs = {};
  for (let i = 0; i < el.attributes.length; i += 1) {
    const attr = el.attributes[i];
    attrs[attr.name.toLowerCase()] = attr.value;
  }

  const children = [];
  for (let i = 0; i < el.childNodes.length; i += 1) {
    const childAst = domNodeToAst(el.childNodes[i]);
    if (childAst) children.push(childAst);
  }

  return { type: 'element', tag, attrs, children };
}

/**
 * Constrói a AST a partir do HTML bruto usando `DOMParser` quando disponível no navegador.
 * @param {string} html
 * @returns {{ type: 'root', children: Array<any> }}
 */
function buildAstFromHtml(html) {
  // Remove iterativamente blocos perigosos completos antes de limpar tags órfãs
  let stripped = html;
  let previous;
  do {
    previous = stripped;
    stripped = stripped.replace(
      /<(script|style|iframe|object|embed|svg|math|form|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
      ''
    );
  } while (stripped !== previous);

  stripped = stripped
    .replace(
      /<(script|style|iframe|object|embed|svg|math|form|noscript|template)\b[^>]*\/?>/gi,
      ''
    )
    .replace(
      /<\/(script|style|iframe|object|embed|svg|math|form|noscript|template)\s*>/gi,
      ''
    );

  if (typeof DOMParser !== 'undefined') {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(stripped, 'text/html');
      const root = { type: 'root', children: [] };
      if (doc && doc.body) {
        for (let i = 0; i < doc.body.childNodes.length; i += 1) {
          const childAst = domNodeToAst(doc.body.childNodes[i]);
          if (childAst) root.children.push(childAst);
        }
        return root;
      }
    } catch {
      // Fallback para o parser puro
    }
  }

  return parseHtmlToAst(stripped);
}

/**
 * Normaliza o nome da tag (`b` -> `strong`, `i` -> `em`, `h1`/`h2` -> `h3`, `h5`/`h6` -> `h4`).
 * @param {string} rawTag
 * @returns {string}
 */
function normalizeTagName(rawTag) {
  const tag = String(rawTag || '').toLowerCase();
  if (tag === 'b') return 'strong';
  if (tag === 'i') return 'em';
  if (tag === 'strike' || tag === 'del') return 's';
  if (tag === 'h1' || tag === 'h2') return 'h3';
  if (tag === 'h5' || tag === 'h6') return 'h4';
  return tag;
}

/**
 * Serializa uma lista de nós AST sanitizados para string HTML.
 * @param {Array<any>} nodes
 * @returns {string}
 */
function serializeAstNodes(nodes) {
  let out = '';
  for (const node of nodes) {
    if (!node) continue;
    if (node.type === 'text') {
      out += escapeHtml(node.value);
    } else if (node.type === 'element') {
      if (node.tag === 'br') {
        out += '<br>';
        continue;
      }
      let attrStr = '';
      if (node.tag === 'a' && node.attrs?.href) {
        attrStr = ` href="${escapeHtml(node.attrs.href)}" target="_blank" rel="noopener noreferrer"`;
      } else if (node.tag === 'span' && node.attrs?.class) {
        // Revalida na saída: só classes da allowlist chegam ao HTML final
        const safeClass = sanitizeFormatClasses(node.attrs.class);
        if (safeClass) attrStr = ` class="${safeClass}"`;
      }
      const inner = serializeAstNodes(node.children || []);
      out += `<${node.tag}${attrStr}>${inner}</${node.tag}>`;
    }
  }
  return out;
}

/**
 * Percorre e limpa recursivamente os nós da AST conforme o modo selecionado.
 * @param {Array<any>} nodes
 * @param {TextMode} mode
 * @param {boolean} [insideList=false]
 * @param {{ toolbarOnly?: boolean }} [opts]
 *   `toolbarOnly`: descarta formatos que o editor não oferece mais (link, tachado, títulos).
 *   Usado na COLAGEM; conteúdo já salvo continua aceitando esses formatos legados.
 * @returns {Array<any>}
 */
function sanitizeAstNodes(nodes, mode, insideList = false, opts = {}) {
  const allowedTags = ALLOWED_TAGS_BY_MODE[mode];
  /** @type {Array<any>} */
  const result = [];

  for (const node of nodes) {
    if (!node) continue;

    if (node.type === 'text') {
      let textVal = String(node.value ?? '');
      if (mode === 'inline') {
        textVal = textVal.replace(/\r?\n+/g, ' ');
      }
      if (textVal) {
        result.push({ type: 'text', value: textVal });
      }
      continue;
    }

    if (node.type !== 'element') continue;

    const rawTag = String(node.tag || '').toLowerCase();
    if (DROP_WITH_CONTENT_TAGS.has(rawTag)) {
      continue;
    }

    const tag = normalizeTagName(rawTag);

    // Tratamento de <br>
    if (tag === 'br') {
      if (mode === 'inline') {
        result.push({ type: 'text', value: ' ' });
      } else {
        result.push({ type: 'element', tag: 'br', attrs: {}, children: [] });
      }
      continue;
    }

    // Listas <ul> e <ol> só podem conter <li> diretamente no modo 'paragraphs'
    if ((tag === 'ul' || tag === 'ol') && mode === 'paragraphs') {
      const sanitizedChildren = sanitizeAstNodes(node.children || [], mode, true, opts).filter(
        (child) => child.type === 'element' && child.tag === 'li'
      );
      if (sanitizedChildren.length > 0) {
        result.push({
          type: 'element',
          tag,
          attrs: {},
          children: sanitizedChildren,
        });
      }
      continue;
    }

    // Se encontrar <li> fora de <ul>/<ol>, envolve em <ul> no modo paragraphs
    if (tag === 'li' && mode === 'paragraphs') {
      const liChildren = sanitizeAstNodes(node.children || [], mode, false, opts);
      const liNode = { type: 'element', tag: 'li', attrs: {}, children: liChildren };
      if (insideList) {
        result.push(liNode);
      } else {
        result.push({ type: 'element', tag: 'ul', attrs: {}, children: [liNode] });
      }
      continue;
    }

    // Formatação de fonte/tamanho: <span class="rt-..."> (salvo) ou <font face size> (execCommand).
    // Só sobrevivem classes da allowlist; sem nenhuma válida, o elemento é desembrulhado.
    if (tag === 'span' || tag === 'font') {
      const formatClasses =
        tag === 'font' ? fontTagToFormatClasses(node.attrs) : sanitizeFormatClasses(node.attrs?.class);
      const childNodes = sanitizeAstNodes(node.children || [], mode, false, opts);
      if (!formatClasses) {
        result.push(...childNodes);
      } else if (childNodes.length > 0) {
        result.push({ type: 'element', tag: 'span', attrs: { class: formatClasses }, children: childNodes });
      }
      continue;
    }

    // Colagem: link, tachado e títulos não existem mais na barra → mantém só o texto
    if (opts.toolbarOnly && (tag === 'a' || tag === 's')) {
      result.push(...sanitizeAstNodes(node.children || [], mode, false, opts));
      continue;
    }
    if (opts.toolbarOnly && (tag === 'h3' || tag === 'h4')) {
      const childNodes = sanitizeAstNodes(node.children || [], mode, false, opts);
      if (mode === 'paragraphs') {
        if (childNodes.length > 0) result.push({ type: 'element', tag: 'p', attrs: {}, children: childNodes });
      } else {
        // Sem blocos nestes modos: o título vira uma linha própria (quebra antes e depois;
        // quebras sobrando nas pontas são removidas depois por trimBrNodes / trim)
        const lineBreak = () =>
          mode === 'lines' ? { type: 'element', tag: 'br', attrs: {}, children: [] } : { type: 'text', value: ' ' };
        if (result.length > 0) result.push(lineBreak());
        result.push(...childNodes, lineBreak());
      }
      continue;
    }

    // Tratamento de <a>
    if (tag === 'a') {
      const safeHref = sanitizeLinkHref(node.attrs?.href);
      const childNodes = sanitizeAstNodes(node.children || [], mode, false, opts);
      if (!safeHref) {
        // Sem href seguro: desenrola mantendo apenas o texto/filhos
        result.push(...childNodes);
      } else if (childNodes.length > 0) {
        result.push({
          type: 'element',
          tag: 'a',
          attrs: {
            href: safeHref,
            target: '_blank',
            rel: 'noopener noreferrer',
          },
          children: childNodes,
        });
      }
      continue;
    }

    // Se a tag está na whitelist do modo atual
    if (allowedTags.has(tag)) {
      const childNodes = sanitizeAstNodes(node.children || [], mode, false, opts);
      result.push({
        type: 'element',
        tag,
        attrs: {},
        children: childNodes,
      });
      continue;
    }

    // Tag não permitida no modo atual (ex: <div>, <span>, <p> em 'lines'/'inline')
    const unwrappedChildren = sanitizeAstNodes(node.children || [], mode, insideList, opts);
    if (unwrappedChildren.length > 0) {
      const isBlock = BLOCK_LEVEL_TAGS.has(rawTag) || BLOCK_LEVEL_TAGS.has(tag);
      if (isBlock && result.length > 0) {
        if (mode === 'lines') {
          const prev = result[result.length - 1];
          if (!(prev.type === 'element' && prev.tag === 'br')) {
            result.push({ type: 'element', tag: 'br', attrs: {}, children: [] });
          }
        } else if (mode === 'inline') {
          result.push({ type: 'text', value: ' ' });
        } else if (mode === 'paragraphs' && rawTag === 'div') {
          result.push({
            type: 'element',
            tag: 'p',
            attrs: {},
            children: unwrappedChildren,
          });
          continue;
        }
      }
      result.push(...unwrappedChildren);
    }
  }

  return result;
}

/**
 * No modo 'paragraphs', garante que nós inline soltos na raiz sejam agrupados em `<p>`.
 * @param {Array<any>} nodes
 * @returns {Array<any>}
 */
function wrapOrphanInlineNodesInParagraphs(nodes) {
  const blockTags = new Set(['p', 'ul', 'ol', 'h3', 'h4', 'blockquote']);
  const hasAnyBlock = nodes.some((n) => n.type === 'element' && blockTags.has(n.tag));
  if (!hasAnyBlock) {
    // Se há apenas texto/inline na raiz, envolve em um único <p> se não estiver vazio
    const trimmed = trimBrNodes(nodes);
    if (trimmed.length === 0) return [];
    const onlyWhitespace = trimmed.every(
      (n) => n.type === 'text' && !String(n.value || '').trim()
    );
    if (onlyWhitespace) return [];
    return [{ type: 'element', tag: 'p', attrs: {}, children: trimmed }];
  }

  /** @type {Array<any>} */
  const grouped = [];
  /** @type {Array<any>} */
  let inlineBuffer = [];

  const flushBuffer = () => {
    const cleaned = trimBrNodes(inlineBuffer);
    inlineBuffer = [];
    const hasContent = cleaned.some(
      (n) => n.type === 'element' || (n.type === 'text' && String(n.value || '').trim().length > 0)
    );
    if (hasContent) {
      grouped.push({ type: 'element', tag: 'p', attrs: {}, children: cleaned });
    }
  };

  for (const node of nodes) {
    if (node.type === 'element' && blockTags.has(node.tag)) {
      flushBuffer();
      // Remove parágrafos totalmente vazios
      if (node.tag === 'p') {
        const cleanedChildren = trimBrNodes(node.children || []);
        const hasVisible = cleanedChildren.some(
          (c) =>
            c.type === 'element' || (c.type === 'text' && String(c.value || '').trim().length > 0)
        );
        if (hasVisible) {
          grouped.push({ ...node, children: cleanedChildren });
        }
      } else {
        grouped.push(node);
      }
    } else {
      inlineBuffer.push(node);
    }
  }
  flushBuffer();

  return grouped;
}

/**
 * Remove tags `<br>` redundantes no início e fim de um bloco.
 * @param {Array<any>} nodes
 * @returns {Array<any>}
 */
function trimBrNodes(nodes) {
  const copy = [...nodes];
  while (copy.length > 0) {
    const first = copy[0];
    if (first.type === 'element' && first.tag === 'br') {
      copy.shift();
    } else if (first.type === 'text' && !String(first.value || '').trim()) {
      copy.shift();
    } else {
      break;
    }
  }
  while (copy.length > 0) {
    const last = copy[copy.length - 1];
    if (last.type === 'element' && last.tag === 'br') {
      copy.pop();
    } else if (last.type === 'text' && !String(last.value || '').trim()) {
      copy.pop();
    } else {
      break;
    }
  }
  return copy;
}

/**
 * Sanitiza HTML rico exclusivamente através do parser AST/DOMParser contra a allowlist da Botica Natural.
 * Assume que a entrada É HTML (do editor ou já gravada no formato versionado v2).
 * NUNCA executa detecção heurística nem escapeHtml em cascata.
 *
 * @param {string | null | undefined} input
 * @param {{ mode?: TextMode, toolbarOnly?: boolean }} [options]
 *   `toolbarOnly`: remove link, tachado e títulos (formatos que a barra não oferece) — usado na colagem.
 * @returns {string}
 */
export function sanitizeRichHtml(input, options = {}) {
  const mode = normalizeTextMode(options.mode, 'paragraphs');
  const raw = String(input ?? '').trim();
  if (!raw) return '';

  const ast = buildAstFromHtml(raw);
  let cleanNodes = sanitizeAstNodes(ast.children, mode, false, { toolbarOnly: Boolean(options.toolbarOnly) });

  if (mode === 'paragraphs') {
    cleanNodes = wrapOrphanInlineNodesInParagraphs(cleanNodes);
  } else if (mode === 'lines') {
    cleanNodes = trimBrNodes(cleanNodes);
  }

  let html = serializeAstNodes(cleanNodes).trim();
  if (mode === 'inline') {
    html = html.replace(/\s{2,}/g, ' ').trim();
  }
  return html;
}

/**
 * Converte texto puro legado (sem formatação rica) em HTML seguro conforme o modo.
 * Escapa caracteres especiais apenas uma vez.
 *
 * @param {string | null | undefined} input
 * @param {{ mode?: TextMode }} [options]
 * @returns {string}
 */
export function legacyPlainTextToHtml(input, options = {}) {
  const mode = normalizeTextMode(options.mode, 'paragraphs');
  return convertPlainTextToHtml(input || '', mode);
}

/**
 * Sanitiza HTML rico de acordo com a whitelist da Botica Natural e o modo do campo.
 * Se o conteúdo for texto puro legado (sem tags e sem entidades HTML), converte usando legacyPlainTextToHtml.
 * Caso contrário, processa como HTML rico via sanitizeRichHtml.
 *
 * @param {string | null | undefined} input
 * @param {{ mode?: TextMode }} [options]
 * @returns {string}
 */
export function sanitizeRichText(input, options = {}) {
  const mode = normalizeTextMode(options.mode, 'paragraphs');
  const raw = String(input ?? '').trim();
  if (!raw) return '';

  // Retrocompatibilidade: se o valor salvo não possui tags HTML conhecidas nem entidades, converte quebras
  if (!isLikelyRichHtml(raw)) {
    return legacyPlainTextToHtml(raw, { mode });
  }

  return sanitizeRichHtml(raw, { mode });
}

/**
 * Extrai apenas o texto visível (sem tags HTML) de um conteúdo rico ou texto puro.
 * Útil para contadores de caracteres, resumos na listagem e meta tags SEO.
 *
 * @param {string | null | undefined} htmlOrText
 * @returns {string}
 */
export function extractPlainText(htmlOrText) {
  const raw = String(htmlOrText ?? '').trim();
  if (!raw) return '';

  if (!isLikelyRichHtml(raw)) {
    return raw.replace(/\r\n?/g, '\n').trim();
  }

  const sanitized = sanitizeRichHtml(raw, { mode: 'lines' });
  const withLineBreaks = sanitized.replace(/<br\s*\/?>/gi, '\n').replace(/<\/?[a-z0-9]+[^>]*>/gi, '');
  return decodeHtmlEntities(withLineBreaks)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Converte um nó da AST sanitizada diretamente em um `Node` DOM real do navegador,
 * evitando atribuição de `innerHTML` no elemento de destino.
 *
 * @param {any} astNode
 * @param {Document} doc
 * @returns {Node | null}
 */
function astNodeToDom(astNode, doc) {
  if (!astNode) return null;
  if (astNode.type === 'text') {
    return doc.createTextNode(String(astNode.value ?? ''));
  }
  if (astNode.type === 'element') {
    const el = doc.createElement(astNode.tag);
    if (astNode.tag === 'a' && astNode.attrs?.href) {
      el.setAttribute('href', astNode.attrs.href);
      el.setAttribute('target', '_blank');
      el.setAttribute('rel', 'noopener noreferrer');
    } else if (astNode.tag === 'span' && astNode.attrs?.class) {
      const safeClass = sanitizeFormatClasses(astNode.attrs.class);
      if (safeClass) el.className = safeClass;
    }
    if (Array.isArray(astNode.children)) {
      for (const child of astNode.children) {
        const childDom = astNodeToDom(child, doc);
        if (childDom) el.appendChild(childDom);
      }
    }
    return el;
  }
  return null;
}

/**
 * Renderiza texto rico sanitizado dentro de um container DOM usando construção segura de nós.
 *
 * @param {HTMLElement | null} container
 * @param {string | null | undefined} rawContent
 * @param {{ mode?: TextMode, fallbackText?: string, isV2?: boolean, align?: unknown, toolbarOnly?: boolean }} [options]
 */
export function renderSanitizedRichText(container, rawContent, options = {}) {
  if (!container) return;

  const mode = normalizeTextMode(options.mode, 'paragraphs');
  const source = String(rawContent ?? '').trim() || String(options.fallbackText ?? '').trim();

  // Alinhamento do campo inteiro (text_options.align): só mexe se a opção foi informada
  if (options.align !== undefined) {
    applyTextAlignClass(container, options.align);
  }

  if (!source) {
    container.replaceChildren();
    return;
  }

  const safeHtml = options.isV2
    ? sanitizeRichHtml(source, { mode, toolbarOnly: Boolean(options.toolbarOnly) })
    : sanitizeRichText(source, { mode });
  const ast = parseHtmlToAst(safeHtml);
  const doc = container.ownerDocument || document;
  const fragment = doc.createDocumentFragment();

  for (const node of ast.children) {
    const domNode = astNodeToDom(node, doc);
    if (domNode) fragment.appendChild(domNode);
  }

  container.replaceChildren(fragment);
}
