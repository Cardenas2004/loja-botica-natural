// @ts-check
/**
 * Camada de dados e Storage do Painel Administrativo (Supabase singleton).
 * Inclui cache em memória com invalidação automática e pipeline de compressão WebP.
 */

import {
  supabase,
  DB_TABLES,
  STORAGE_BUCKET,
  getProductImageUrl,
  isTrustedStorageUrl,
  normalizeSupabaseError,
} from '../supabaseClient.js';

import {
  DEFAULT_PRODUCT_MESSAGE_TEMPLATE,
  SETTING_KEY_PRODUCT_TEMPLATE,
  fetchProductWhatsAppTemplate,
  setCachedProductWhatsAppTemplate,
} from '../whatsapp.js';

import { state, setState } from './state.js';
import { showToast, generateSlug } from './ui.js';
import {
  DEFAULT_COMPOUND_CARDS,
  isValidCompoundLink,
  normalizeHexColor,
} from '../shared/compoundShowcaseRenderer.js';

/**
 * Detecta erro de "coluna inexistente" (migração ainda não aplicada): 42703 no Postgres,
 * PGRST204 no PostgREST. Se o nome da coluna vier na mensagem, confere que é a esperada.
 * @param {any} error
 * @param {string} column
 */
function isMissingColumnError(error, column) {
  const code = String(error?.code || '');
  if (code !== '42703' && code !== 'PGRST204') return false;
  const message = String(error?.message || '');
  return !message || message.includes(column) || !/column/i.test(message);
}
import { classifySafeLink, isSafeNavigationLink } from '../shared/urlSafety.js';

export const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const MAX_RAW_IMAGE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB entrada bruta
export const MAX_STORAGE_UPLOAD_BYTES = 2 * 1024 * 1024; // 2 MB limite do bucket

const CACHE_TTL_MS = 60_000;

export const FALLBACK_ADMIN_THUMB =
  "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='96' height='96' viewBox='0 0 96 96'><rect width='96' height='96' rx='12' fill='%23F4EEFA'/><path d='M36 28h24v8H36zM32 36h32a4 4 0 0 1 4 4v28a8 8 0 0 1-8 8H36a8 8 0 0 1-8-8V40a4 4 0 0 1 4-4zm16 10v16m-8-8h16' stroke='%233D1E6D' stroke-width='3' stroke-linecap='round' fill='none' opacity='0.55'/></svg>";

export const FALLBACK_SLIDE_THUMB =
  "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='640' height='216' viewBox='0 0 640 216'><rect width='640' height='216' fill='%232B154D'/><text x='50%25' y='52%25' text-anchor='middle' fill='%23F4EEFA' font-family='Inter, sans-serif' font-size='16' font-weight='600'>Banner 1920x650 — Botica Natural</text></svg>";

/**
 * Resolve a URL segura de miniatura de um produto ou banner validando o host do Supabase Storage.
 * @param {any} item
 * @param {string} [fallback=FALLBACK_ADMIN_THUMB]
 * @returns {string}
 */
export function resolveAdminImageUrl(item, fallback = FALLBACK_ADMIN_THUMB) {
  if (!item) return fallback;
  if (typeof item.image_url === 'string' && isTrustedStorageUrl(item.image_url.trim())) {
    return item.image_url.trim();
  }
  if (typeof item.image_path === 'string' && item.image_path.trim() !== '') {
    const publicUrl = getProductImageUrl(item.image_path.trim());
    if (isTrustedStorageUrl(publicUrl)) return publicUrl;
  }
  return fallback;
}

/**
 * Valida se uma URL de botão do carrossel é segura (`https:`, `http:` ou caminho relativo).
 * Delega integralmente para `classifySafeLink` (`js/shared/urlSafety.js`).
 * @param {string} rawUrl
 * @returns {boolean}
 */
export function isValidBannerLink(rawUrl) {
  return isSafeNavigationLink(rawUrl, { allowEmpty: true });
}

/* ==========================================================================
   1. PIPELINE DE IMAGEM WEBP E SUPABASE STORAGE
   ========================================================================== */

/**
 * Valida tipo MIME e tamanho do arquivo de imagem selecionado.
 * @param {File | null | undefined} file
 * @returns {{ valid: boolean, error?: string }}
 */
export function validateImageFile(file) {
  if (!file) return { valid: false, error: 'Nenhum arquivo selecionado.' };
  if (!ALLOWED_IMAGE_MIME_TYPES.has(file.type)) {
    return {
      valid: false,
      error: 'Formato não suportado. Envie uma imagem JPG, PNG ou WebP.',
    };
  }
  if (file.size > MAX_RAW_IMAGE_SIZE_BYTES) {
    return {
      valid: false,
      error: 'A imagem selecionada excede 10 MB. Escolha um arquivo menor.',
    };
  }
  return { valid: true };
}

/**
 * Testa se o navegador atual suporta codificação real para `image/webp` via canvas.
 * @returns {boolean}
 */
export function supportsWebpExport() {
  try {
    const testCanvas = document.createElement('canvas');
    testCanvas.width = 1;
    testCanvas.height = 1;
    const dataUrl = testCanvas.toDataURL('image/webp');
    return Boolean(dataUrl && dataUrl.startsWith('data:image/webp'));
  } catch {
    return false;
  }
}

/**
 * Converte e redimensiona uma imagem no navegador para `image/webp` (ou `image/jpeg` caso WebP não seja suportado) garantindo `<= 2 MB`.
 * @param {File} file
 * @param {{ maxDimension?: number, quality?: number, onProgress?: (pct: number) => void }} [options]
 * @returns {Promise<{ blob: Blob, mimeType: string, extension: string }>}
 */
export function convertImageFileToWebp(file, options = {}) {
  const maxDimension = options.maxDimension ?? 1280;
  const initialQuality = options.quality ?? 0.84;
  const onProgress = options.onProgress;
  const isWebpSupported = supportsWebpExport();
  const mimeType = isWebpSupported ? 'image/webp' : 'image/jpeg';
  const extension = isWebpSupported ? 'webp' : 'jpg';

  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();

    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      if (onProgress) onProgress(35);

      let width = img.naturalWidth || img.width;
      let height = img.naturalHeight || img.height;

      if (width <= 0 || height <= 0) {
        reject(new Error('Dimensões de imagem inválidas.'));
        return;
      }

      if (width > maxDimension || height > maxDimension) {
        if (width >= height) {
          height = Math.round((height * maxDimension) / width);
          width = maxDimension;
        } else {
          width = Math.round((width * maxDimension) / height);
          height = maxDimension;
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Contexto gráfico 2D indisponível neste navegador.'));
        return;
      }

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, width, height);
      if (onProgress) onProgress(60);

      const encodeWithQuality = (/** @type {number} */ q) => {
        canvas.toBlob(
          (blob) => {
            if (!blob) {
              reject(new Error(`Não foi possível converter a imagem para ${isWebpSupported ? 'WebP' : 'JPEG'}.`));
              return;
            }
            if (blob.size > MAX_STORAGE_UPLOAD_BYTES && q > 0.5) {
              encodeWithQuality(Number((q - 0.1).toFixed(2)));
              return;
            }
            if (blob.size > MAX_STORAGE_UPLOAD_BYTES) {
              reject(new Error('Mesmo após otimização, a imagem excedeu 2 MB.'));
              return;
            }
            if (onProgress) onProgress(80);
            resolve({ blob, mimeType, extension });
          },
          mimeType,
          q
        );
      };

      encodeWithQuality(initialQuality);
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Arquivo de imagem corrompido ou ilegível.'));
    };

    img.src = objectUrl;
  });
}

/**
 * Faz upload de uma imagem convertida para o bucket `product-images`.
 * @param {File} file
 * @param {{ folder?: 'catalogo' | 'carousel', maxDimension?: number, quality?: number, onProgress?: (pct: number) => void }} [options]
 * @returns {Promise<{ imagePath: string, imageUrl: string }>}
 */
export async function uploadStorageWebpImage(file, options = {}) {
  const check = validateImageFile(file);
  if (!check.valid) {
    throw new Error(check.error);
  }

  const folder = options.folder || 'catalogo';
  const maxDimension = options.maxDimension ?? (folder === 'carousel' ? 1920 : 1280);
  const quality = options.quality ?? (folder === 'carousel' ? 0.85 : 0.84);

  if (options.onProgress) options.onProgress(15);
  const converted = await convertImageFileToWebp(file, {
    maxDimension,
    quality,
    onProgress: options.onProgress,
  });

  const baseName = file.name.replace(/\.[^/.]+$/, '');
  const safeBaseName = generateSlug(baseName) || (folder === 'carousel' ? 'banner' : 'produto');
  const randomSuffix = Math.random().toString(36).substring(2, 8);
  const storagePath = `${folder}/${Date.now()}-${randomSuffix}-${safeBaseName}.${converted.extension}`;

  const { error: uploadError } = await supabase.storage
    .from(STORAGE_BUCKET)
    .upload(storagePath, converted.blob, {
      contentType: converted.mimeType,
      cacheControl: '3600',
      upsert: false,
    });

  if (uploadError) {
    throw uploadError;
  }

  if (options.onProgress) options.onProgress(100);
  const publicUrl = getProductImageUrl(storagePath);
  return { imagePath: storagePath, imageUrl: publicUrl };
}

/**
 * Remove um arquivo antigo do Supabase Storage de forma segura para evitar órfãos.
 * @param {string | null | undefined} imagePath
 */
export async function removeStorageImageIfPresent(imagePath) {
  const cleanPath = String(imagePath || '').trim();
  if (!cleanPath) return;
  try {
    const { error } = await supabase.storage.from(STORAGE_BUCKET).remove([cleanPath]);
    if (error) {
      console.warn('[AdminAPI] Falha ao remover imagem antiga do Storage:', error.message || error);
    }
  } catch (err) {
    console.warn('[AdminAPI] Exceção ao remover imagem antiga do Storage:', err);
  }
}

/* ==========================================================================
   2. LEITURA DE DADOS COM CACHE E INVALIDAÇÃO
   ========================================================================== */

/**
 * Invalida o timestamp do cache em memória.
 */
export function invalidateCache() {
  state.lastFetchedAt = 0;
}

/**
 * Carrega todas as entidades necessárias ao painel administrativo.
 * @param {{ force?: boolean }} [options]
 */
export async function fetchAllAdminData(options = {}) {
  const now = Date.now();
  if (!options.force && state.lastFetchedAt > 0 && now - state.lastFetchedAt < CACHE_TTL_MS) {
    return;
  }

  setState({ isLoadingData: true });
  try {
    await Promise.all([
      fetchCategories(),
      fetchProducts(),
      fetchCarouselSlides(),
      fetchCompoundCards(),
      fetchWhatsAppSettings(),
    ]);
    setState({ lastFetchedAt: Date.now() });
  } finally {
    setState({ isLoadingData: false });
  }
}

/**
 * Busca todas as categorias ordenadas por `display_order` ASC e `name` ASC.
 */
export async function fetchCategories() {
  const { data, error } = await supabase
    .from(DB_TABLES.CATEGORIES)
    .select('*')
    .order('display_order', { ascending: true })
    .order('name', { ascending: true });

  if (error) {
    const normalized = normalizeSupabaseError(error, 'Erro ao carregar categorias');
    showToast(normalized.userMessage, 'error');
    return [];
  }

  const list = Array.isArray(data) ? data : [];
  setState({ categories: list });
  return list;
}

export const PRODUCT_LIST_SELECT_COLUMNS =
  'id, name, slug, sku_ref, price, is_active, is_best_seller, home_featured, home_position, category_id, extra_category_ids, categories(name), image_url, image_path, updated_at, short_description, description, usage_instructions, composition, package_info, allergen_info, quality_note, payment_info, whatsapp_message, text_options, benefits';

const PRODUCT_LIST_FALLBACK_COLUMNS =
  'id, name, sku_ref, price, is_active, is_best_seller, category_id, categories(name), image_url, image_path, updated_at, short_description, description, usage_instructions, composition, package_info, allergen_info, quality_note, payment_info, whatsapp_message, text_options, benefits';

/**
 * Busca produtos otimizados para a listagem do painel.
 * Se houver paginação explícita ou mais de 50 produtos, utiliza `.range()`.
 *
 * @param {{ page?: number, pageSize?: number }} [options]
 * @returns {Promise<Array<any>>}
 */
export async function fetchProducts(options = {}) {
  const page = options.page || 1;
  const pageSize = options.pageSize || 50;
  const start = (page - 1) * pageSize;
  const end = start + pageSize - 1;

  const buildQuery = (/** @type {string} */ cols) => {
    let q = supabase
      .from(DB_TABLES.PRODUCTS)
      .select(cols, { count: 'exact' })
      .order('created_at', { ascending: false });
    if (options.pageSize) {
      q = q.range(start, end);
    }
    return q;
  };

  let { data, error } = await buildQuery(PRODUCT_LIST_SELECT_COLUMNS);

  if (error && (String(error.code) === '42703' || String(error.code) === 'PGRST204')) {
    const retry = await buildQuery(PRODUCT_LIST_FALLBACK_COLUMNS);
    data = retry.data;
    error = retry.error;
  }

  if (error) {
    const normalized = normalizeSupabaseError(error, 'Erro ao carregar produtos');
    showToast(normalized.userMessage, 'error');
    return [];
  }

  const list = Array.isArray(data) ? data : [];
  setState({ products: list });
  return list;
}

/**
 * Busca o registro completo de um produto pelo ID para preenchimento no formulário de edição.
 * @param {string} productId
 * @returns {Promise<any | null>}
 */
export async function fetchProductById(productId) {
  if (!productId) return null;
  const { data, error } = await supabase
    .from(DB_TABLES.PRODUCTS)
    .select('*, categories(id, name, slug)')
    .eq('id', productId)
    .maybeSingle();

  if (error) {
    const normalized = normalizeSupabaseError(error, 'Erro ao carregar detalhes do produto');
    showToast(normalized.userMessage, 'error');
    return null;
  }

  return data;
}

/**
 * Busca todos os banners do carrossel ordenados por `display_order` ASC.
 */
export async function fetchCarouselSlides() {
  const { data, error } = await supabase
    .from(DB_TABLES.CAROUSEL)
    .select('*')
    .order('display_order', { ascending: true })
    .order('created_at', { ascending: false });

  if (error) {
    const code = String(error.code || '');
    if (code === '42P01' || code === 'PGRST205') {
      setState({ carouselSlides: [] });
      return [];
    }
    const normalized = normalizeSupabaseError(error, 'Erro ao carregar banners');
    showToast(normalized.userMessage, 'error');
    return [];
  }

  const list = Array.isArray(data) ? data : [];
  setState({ carouselSlides: list });
  return list;
}

/**
 * Busca todos os cards da Vitrine de Compostos Manipulados ordenados por `display_order` ASC.
 */
export async function fetchCompoundCards() {
  const { data, error } = await supabase
    .from(DB_TABLES.COMPOUNDS)
    .select('*')
    .order('display_order', { ascending: true })
    .order('created_at', { ascending: true });

  if (error) {
    const code = String(error.code || '');
    if (code === '42P01' || code === 'PGRST205') {
      setState({ compoundCards: [] });
      return [];
    }
    const normalized = normalizeSupabaseError(error, 'Erro ao carregar vitrine de compostos');
    showToast(normalized.userMessage, 'error');
    return [];
  }

  const list = Array.isArray(data) ? data : [];
  setState({ compoundCards: list });
  return list;
}

/**
 * Carrega o template global do WhatsApp salvo em `site_settings`.
 */
export async function fetchWhatsAppSettings() {
  try {
    const template = await fetchProductWhatsAppTemplate(true);
    setState({ whatsappTemplate: template || DEFAULT_PRODUCT_MESSAGE_TEMPLATE });
  } catch {
    setState({ whatsappTemplate: DEFAULT_PRODUCT_MESSAGE_TEMPLATE });
  }
}

/* ==========================================================================
   3. OPERAÇÕES CRUD: CATEGORIAS E HELPER DE CONCORRÊNCIA ATÔMICA
   ========================================================================== */

/**
 * Quando um `UPDATE ... WHERE id = :id AND updated_at = :expected_updated_at`
 * afeta 0 linhas (`!updatedRow`), verifica no banco se o registro foi alterado
 * concorrentemente por outra aba (`CONCURRENT_MODIFICATION`) ou removido (`RECORD_DELETED`).
 *
 * @param {string} table
 * @param {string} editingId
 * @param {string | null} originalUpdatedAt
 * @param {boolean} forceOverwrite
 * @param {any} updatedRow
 */
async function assertAtomicUpdateResult(
  table,
  editingId,
  originalUpdatedAt,
  forceOverwrite,
  updatedRow
) {
  if (!editingId || !originalUpdatedAt || forceOverwrite || updatedRow) {
    return;
  }

  const { data: currentRow } = await supabase
    .from(table)
    .select('id, updated_at')
    .eq('id', editingId)
    .maybeSingle();

  if (currentRow) {
    const conflictErr = new Error('CONCURRENT_MODIFICATION');
    // @ts-ignore
    conflictErr.isConflict = true;
    // @ts-ignore
    conflictErr.serverUpdatedAt = currentRow.updated_at;
    throw conflictErr;
  }

  const deletedErr = new Error('RECORD_DELETED');
  // @ts-ignore
  deletedErr.isDeleted = true;
  throw deletedErr;
}

/**
 * Cria ou atualiza uma categoria com controle de concorrência otimista atômico.
 * @param {{ name: string, slug: string, display_order: number, is_active: boolean }} payload
 * @param {string} [editingId]
 * @param {{ originalUpdatedAt?: string | null, forceOverwrite?: boolean }} [options]
 */
export async function saveCategory(payload, editingId = '', options = {}) {
  const originalUpdatedAt = options.originalUpdatedAt || null;
  const forceOverwrite = Boolean(options.forceOverwrite);

  const record = {
    name: payload.name.trim(),
    slug: generateSlug(payload.slug || payload.name),
    display_order: Math.max(0, Number(payload.display_order) || 0),
    is_active: Boolean(payload.is_active),
    updated_at: new Date().toISOString(),
  };

  if (editingId) {
    let updateQuery = supabase
      .from(DB_TABLES.CATEGORIES)
      .update(record)
      .eq('id', editingId);

    if (originalUpdatedAt && !forceOverwrite) {
      updateQuery = updateQuery.eq('updated_at', originalUpdatedAt);
    }

    const { data, error } = await updateQuery.select('*').maybeSingle();
    if (error) throw error;

    await assertAtomicUpdateResult(
      DB_TABLES.CATEGORIES,
      editingId,
      originalUpdatedAt,
      forceOverwrite,
      data
    );
  } else {
    const { error } = await supabase.from(DB_TABLES.CATEGORIES).insert([record]);
    if (error) throw error;
  }

  invalidateCache();
  await Promise.all([fetchCategories(), fetchProducts()]);
}

/**
 * Exclui uma categoria pelo ID.
 * @param {string} categoryId
 */
export async function deleteCategoryById(categoryId) {
  const { error } = await supabase.from(DB_TABLES.CATEGORIES).delete().eq('id', categoryId);
  if (error) throw error;

  invalidateCache();
  await Promise.all([fetchCategories(), fetchProducts()]);
}

/* ==========================================================================
   4. OPERAÇÕES CRUD: BANNERS DO CARROSSEL
   ========================================================================== */

/**
 * Cria ou atualiza um slide do carrossel com upload WebP opcional, ponto de foco 16:9 e limpeza de órfãos.
 * @param {{
 *   title: string,
 *   button_link: string,
 *   display_order: number,
 *   is_active: boolean,
 *   focus_x?: number,
 *   focus_y?: number
 * }} payload
 * @param {{
 *   editingId?: string,
 *   oldImagePath?: string,
 *   originalUpdatedAt?: string | null,
 *   file?: File | null,
 *   onProgress?: (pct: number) => void
 * }} [options]
 */
export async function saveCarouselSlide(payload, options = {}) {
  const editingId = options.editingId || '';
  const oldImagePath = options.oldImagePath || '';
  const originalUpdatedAt = options.originalUpdatedAt || null;
  const forceOverwrite = Boolean(options.forceOverwrite);
  const file = options.file || null;

  if (!isValidBannerLink(payload.button_link)) {
    throw new Error('Link do banner inválido. Use https://, http:// ou um caminho relativo.');
  }
  const bannerLinkCheck = classifySafeLink(payload.button_link);
  const safeBannerLink =
    bannerLinkCheck.valid && bannerLinkCheck.href ? bannerLinkCheck.href : '';

  const clampFocus = (val) => {
    const num = Number(val);
    if (!Number.isFinite(num)) return 50;
    return Math.min(100, Math.max(0, Math.round(num * 100) / 100));
  };

  /** @type {{ imagePath: string, imageUrl: string } | null} */
  let uploaded = null;

  try {
    if (file) {
      uploaded = await uploadStorageWebpImage(file, {
        folder: 'carousel',
        maxDimension: 1920,
        quality: 0.85,
        onProgress: options.onProgress,
      });
    }

    /** @type {Record<string, any>} */
    const record = {
      title: payload.title.trim(),
      button_link: safeBannerLink,
      display_order: Math.max(0, Number(payload.display_order) || 0),
      is_active: Boolean(payload.is_active),
      focus_x: clampFocus(payload.focus_x ?? 50),
      focus_y: clampFocus(payload.focus_y ?? 50),
      updated_at: new Date().toISOString(),
    };

    if (uploaded) {
      record.image_path = uploaded.imagePath;
      record.image_url = uploaded.imageUrl;
    }

    const executeSave = async (/** @type {Record<string, any>} */ dataToSave) => {
      if (editingId) {
        let updateQuery = supabase
          .from(DB_TABLES.CAROUSEL)
          .update(dataToSave)
          .eq('id', editingId);

        if (originalUpdatedAt && !forceOverwrite) {
          updateQuery = updateQuery.eq('updated_at', originalUpdatedAt);
        }

        return updateQuery.select('*').maybeSingle();
      }
      return supabase.from(DB_TABLES.CAROUSEL).insert([dataToSave]).select('*').maybeSingle();
    };

    let { data, error } = await executeSave(record);

    // Fallback gracioso caso a migração 20261114100000_carousel_focus_point.sql ainda não tenha sido aplicada
    if (error && (String(error.code) === '42703' || String(error.code) === 'PGRST204')) {
      const fallbackRecord = { ...record };
      delete fallbackRecord.focus_x;
      delete fallbackRecord.focus_y;
      const retry = await executeSave(fallbackRecord);
      data = retry.data;
      error = retry.error;
    }

    if (error) throw error;

    await assertAtomicUpdateResult(
      DB_TABLES.CAROUSEL,
      editingId,
      originalUpdatedAt,
      forceOverwrite,
      data
    );

    if (editingId && uploaded && oldImagePath && oldImagePath !== uploaded.imagePath) {
      await removeStorageImageIfPresent(oldImagePath);
    }

    invalidateCache();
    await fetchCarouselSlides();
  } catch (err) {
    if (uploaded?.imagePath) {
      await removeStorageImageIfPresent(uploaded.imagePath);
    }
    throw err;
  }
}

/**
 * Exclui um banner do carrossel e remove sua imagem do Storage.
 * @param {any} slide
 */
export async function deleteCarouselSlide(slide) {
  const { error } = await supabase.from(DB_TABLES.CAROUSEL).delete().eq('id', slide.id);
  if (error) throw error;

  if (slide.image_path) {
    await removeStorageImageIfPresent(slide.image_path);
  }
  if (slide.mobile_image_path) {
    await removeStorageImageIfPresent(slide.mobile_image_path);
  }

  invalidateCache();
  await fetchCarouselSlides();
}

/**
 * Atualiza a ordem de exibição (`display_order`) de uma lista ordenada de IDs de banners.
 * @param {string[]} orderedIds
 */
export async function reorderCarouselSlides(orderedIds) {
  const updates = orderedIds.map((id, index) =>
    supabase
      .from(DB_TABLES.CAROUSEL)
      .update({ display_order: index + 1, updated_at: new Date().toISOString() })
      .eq('id', id)
  );

  const results = await Promise.all(updates);
  const firstError = results.find((r) => r.error)?.error;
  if (firstError) throw firstError;

  invalidateCache();
  await fetchCarouselSlides();
}

/* ==========================================================================
   5. OPERAÇÕES CRUD: PRODUTOS (INDIVIDUAL E EM MASSA)
   ========================================================================== */

/**
 * Cria ou atualiza um produto com suporte a versionamento v2 e detecção de concorrência.
 * @param {Record<string, any>} payload
 * @param {{
 *   editingId?: string,
 *   oldImagePath?: string,
 *   originalUpdatedAt?: string | null,
 *   forceOverwrite?: boolean,
 *   file?: File | null,
 *   clearImage?: boolean,
 *   onProgress?: (pct: number) => void
 * }} [options]
 * @returns {Promise<any>} Registro salvo
 */
export async function saveProductRecord(payload, options = {}) {
  const editingId = options.editingId || '';
  const oldImagePath = options.oldImagePath || '';
  const originalUpdatedAt = options.originalUpdatedAt || null;
  const forceOverwrite = Boolean(options.forceOverwrite);
  const file = options.file || null;
  const clearImage = Boolean(options.clearImage);

  /** @type {{ imagePath: string, imageUrl: string } | null} */
  let uploaded = null;

  try {
    if (file) {
      uploaded = await uploadStorageWebpImage(file, {
        folder: 'catalogo',
        maxDimension: 1280,
        quality: 0.84,
        onProgress: options.onProgress,
      });
    }

    /** @type {Record<string, any>} */
    const record = {
      ...payload,
      updated_at: new Date().toISOString(),
    };
    const normalizedSlug = generateSlug(String(payload.slug || payload.name || ''));
    if (normalizedSlug) {
      record.slug = normalizedSlug;
    }

    if (uploaded) {
      record.image_path = uploaded.imagePath;
      record.image_url = uploaded.imageUrl;
    } else if (clearImage) {
      record.image_path = '';
      record.image_url = '';
    }

    const executeQuery = async (/** @type {Record<string, any>} */ dataToSave) => {
      if (editingId) {
        let updateQuery = supabase
          .from(DB_TABLES.PRODUCTS)
          .update(dataToSave)
          .eq('id', editingId);

        if (originalUpdatedAt && !forceOverwrite) {
          updateQuery = updateQuery.eq('updated_at', originalUpdatedAt);
        }

        return updateQuery.select('*, categories(id, name, slug)').maybeSingle();
      }
      return supabase
        .from(DB_TABLES.PRODUCTS)
        .insert([dataToSave])
        .select('*, categories(id, name, slug)')
        .maybeSingle();
    };

    let { data, error } = await executeQuery(record);

    // Fallback caso a migração 20261114110000_products_home_featured.sql ou slug ainda não tenha sido aplicada
    if (error && (String(error.code) === '42703' || String(error.code) === 'PGRST204')) {
      const fallbackRecord = { ...record };
      delete fallbackRecord.home_featured;
      delete fallbackRecord.home_position;
      delete fallbackRecord.slug;
      delete fallbackRecord.extra_category_ids;
      const retry = await executeQuery(fallbackRecord);
      data = retry.data;
      error = retry.error;
      if (!error && Array.isArray(record.extra_category_ids) && record.extra_category_ids.length) {
        showToast(
          'Produto salvo, mas as categorias adicionais não: o banco ainda não tem a migração 20261209100000_products_extra_categories.sql.',
          'warning'
        );
      }
    }

    if (error) {
      throw error;
    }

    await assertAtomicUpdateResult(
      DB_TABLES.PRODUCTS,
      editingId,
      originalUpdatedAt,
      forceOverwrite,
      data
    );

    if (editingId && uploaded && oldImagePath && oldImagePath !== uploaded.imagePath) {
      await removeStorageImageIfPresent(oldImagePath);
    } else if (editingId && clearImage && !uploaded && oldImagePath) {
      await removeStorageImageIfPresent(oldImagePath);
    }

    invalidateCache();
    await fetchProducts();
    return data;
  } catch (err) {
    if (uploaded?.imagePath) {
      await removeStorageImageIfPresent(uploaded.imagePath);
    }
    throw err;
  }
}

/**
 * Duplica um produto existente criando uma cópia "(Cópia)" inativa para revisão segura.
 * @param {any} sourceProduct
 * @returns {Promise<any>}
 */
export async function duplicateProductRecord(sourceProduct) {
  const copyName = `${String(sourceProduct.name || 'Produto').slice(0, 185)} (Cópia)`;
  const baseSlug = generateSlug(sourceProduct.slug || sourceProduct.name || 'produto') || 'produto';
  const copySuffix = `copia-${Date.now().toString(36).slice(-4)}`;
  /** @type {Record<string, any>} */
  const payload = {
    name: copyName,
    slug: `${baseSlug}-${copySuffix}`,
    sku_ref: sourceProduct.sku_ref ? `${sourceProduct.sku_ref}-COPIA` : '',
    category_id: sourceProduct.category_id || null,
    extra_category_ids: Array.isArray(sourceProduct.extra_category_ids) ? sourceProduct.extra_category_ids : [],
    price: Number(sourceProduct.price) || 0,
    short_description: sourceProduct.short_description || '',
    payment_info: sourceProduct.payment_info || '',
    description: sourceProduct.description || '',
    usage_instructions: sourceProduct.usage_instructions || '',
    composition: sourceProduct.composition || '',
    package_info: sourceProduct.package_info || '',
    allergen_info: sourceProduct.allergen_info || '',
    quality_note: sourceProduct.quality_note || '',
    whatsapp_message: sourceProduct.whatsapp_message || '',
    text_options: sourceProduct.text_options || {},
    // Mantém apenas a URL pública de imagem para não compartilhar o mesmo image_path físico na exclusão
    image_url: sourceProduct.image_url || '',
    image_path: '',
    is_active: false,
    is_best_seller: Boolean(sourceProduct.is_best_seller),
    home_featured: Boolean(sourceProduct.home_featured),
    home_position: Number(sourceProduct.home_position) || 0,
  };

  return saveProductRecord(payload);
}

/**
 * Alterna rapidamente o status `is_active` de um único produto.
 * @param {string} productId
 * @param {boolean} isActive
 */
export async function toggleProductStatus(productId, isActive) {
  const { error } = await supabase
    .from(DB_TABLES.PRODUCTS)
    .update({ is_active: Boolean(isActive), updated_at: new Date().toISOString() })
    .eq('id', productId);

  if (error) throw error;
  invalidateCache();
  await fetchProducts();
}

/**
 * Arquiva um produto (`is_active = false`), ocultando-o da vitrine pública sem perder histórico nem quebrar links.
 * @param {string} productId
 */
export async function archiveProductRecord(productId) {
  return toggleProductStatus(productId, false);
}

/**
 * Verifica se um produto está referenciado em banners do carrossel (`carousel_slides.button_link`)
 * ou em cards da vitrine de compostos (`compound_showcase_cards`).
 * @param {any} product
 * @returns {{
 *   hasReferences: boolean,
 *   slides: Array<{ id: string, title: string, button_link: string }>,
 *   compounds: Array<{ id: string, title: string, button_link: string }>
 * }}
 */
export function findProductReferences(product) {
  if (!product || !product.id) {
    return { hasReferences: false, slides: [], compounds: [] };
  }
  const prodId = String(product.id).trim();
  const prodSlug = String(product.slug || '').trim();

  const matchesProductUrl = (/** @type {string | null | undefined} */ rawLink) => {
    const link = String(rawLink || '').trim();
    if (!link) return false;
    if (prodId && (link.includes(`id=${prodId}`) || link.includes(prodId))) {
      return true;
    }
    if (
      prodSlug &&
      (link.includes(`/produtos/${prodSlug}`) || link.includes(`produtos/${prodSlug}`))
    ) {
      return true;
    }
    return false;
  };

  const slides = (state.carouselSlides || []).filter((s) => matchesProductUrl(s.button_link));
  const compounds = (state.compoundCards || []).filter(
    (c) => String(c.product_id || '') === prodId || matchesProductUrl(c.button_link)
  );

  return {
    hasReferences: slides.length > 0 || compounds.length > 0,
    slides,
    compounds,
  };
}

/**
 * Ativa ou desativa múltiplos produtos selecionados em massa.
 * @param {string[]} productIds
 * @param {boolean} isActive
 */
export async function bulkUpdateProductsStatus(productIds, isActive) {
  if (!Array.isArray(productIds) || productIds.length === 0) return;
  const { error } = await supabase
    .from(DB_TABLES.PRODUCTS)
    .update({ is_active: Boolean(isActive), updated_at: new Date().toISOString() })
    .in('id', productIds);

  if (error) throw error;
  invalidateCache();
  await fetchProducts();
}

/**
 * Exclui um produto e apaga sua imagem física do Storage se houver `image_path`.
 * @param {any} product
 */
export async function deleteProductRecord(product) {
  const { error } = await supabase.from(DB_TABLES.PRODUCTS).delete().eq('id', product.id);
  if (error) throw error;

  if (product.image_path) {
    await removeStorageImageIfPresent(product.image_path);
  }

  invalidateCache();
  await fetchProducts();
}

/* ==========================================================================
   6. OPERAÇÕES DE TEMPLATE DO WHATSAPP
   ========================================================================== */

/**
 * Salva e persiste um novo template de mensagem no Supabase (`public.site_settings`).
 * Requer privilégios de administrador validados por RLS (`public.is_admin()`).
 *
 * @param {string} newTemplate - Conteúdo do novo modelo com as variáveis.
 * @param {string} [adminEmail=''] - Identificador do administrador para auditoria.
 * @returns {Promise<{ success: boolean, template: string }>}
 */
export async function saveProductWhatsAppTemplate(newTemplate, adminEmail = '') {
  if (typeof newTemplate !== 'string' || !newTemplate.trim()) {
    throw new Error('A mensagem do WhatsApp não pode ser vazia.');
  }

  const cleanTemplate = newTemplate.trim();

  if (!isSupabaseConfigured) {
    throw new Error(
      'O Supabase não está configurado. Verifique as credenciais em "js/supabaseClient.js".'
    );
  }

  let adminIdentifier = String(adminEmail || 'admin').trim();
  let userUuid = null;
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    if (sessionData?.session?.user) {
      userUuid = sessionData.session.user.id;
      if (!adminEmail && sessionData.session.user.email) {
        adminIdentifier = sessionData.session.user.email;
      }
    }
  } catch {
    // Fallback silencioso
  }

  const payload = {
    key: SETTING_KEY_PRODUCT_TEMPLATE,
    value: cleanTemplate,
    description:
      'Template de mensagem personalizada pré-preenchida no WhatsApp para interesse em produtos do catálogo e PDP.',
    updated_by: adminIdentifier,
    updated_at: new Date().toISOString(),
  };

  let { error } = await supabase
    .from(DB_TABLES.SETTINGS || 'site_settings')
    .upsert(payload, { onConflict: 'key' });

  // Se o banco estiver com a coluna updated_by tipada como UUID (erro 22P02),
  // realiza nova tentativa transparente utilizando o UUID do usuário autenticado.
  if (error && String(error.code) === '22P02' && userUuid) {
    payload.updated_by = userUuid;
    const retry = await supabase
      .from(DB_TABLES.SETTINGS || 'site_settings')
      .upsert(payload, { onConflict: 'key' });
    error = retry.error;
  }

  if (error) {
    const normalized = normalizeSupabaseError(error, 'Falha ao salvar template do WhatsApp');
    throw new Error(normalized.userMessage);
  }

  setCachedProductWhatsAppTemplate(cleanTemplate);

  return {
    success: true,
    template: cleanTemplate,
  };
}

/**
 * Salva a mensagem exclusiva do WhatsApp para um produto específico (`public.products.whatsapp_message`).
 * Se `message` for vazia, limpa o campo fazendo com que o produto volte a usar o modelo geral da loja.
 *
 * @param {string} productId - UUID do produto.
 * @param {string} message - Nova mensagem exclusiva (ou string vazia para herdar do geral).
 * @param {string} [adminEmail=''] - Identificador do administrador para auditoria.
 * @returns {Promise<{ success: boolean, whatsapp_message: string }>}
 */
export async function saveIndividualProductWhatsAppMessage(
  productId,
  message,
  adminEmail = ''
) {
  const cleanId = String(productId || '').trim();
  if (!cleanId) {
    throw new Error('Identificador do produto inválido.');
  }

  if (!isSupabaseConfigured) {
    throw new Error(
      'O Supabase não está configurado. Verifique as credenciais em "js/supabaseClient.js".'
    );
  }

  const cleanMessage = String(message || '').trim();

  const payload = {
    whatsapp_message: cleanMessage,
    updated_at: new Date().toISOString(),
  };

  const { error } = await supabase
    .from(DB_TABLES.PRODUCTS)
    .update(payload)
    .eq('id', cleanId);

  if (error) {
    const normalized = normalizeSupabaseError(error, 'Falha ao salvar mensagem exclusiva do produto');
    throw new Error(normalized.userMessage);
  }

  return {
    success: true,
    whatsapp_message: cleanMessage,
  };
}

/**
 * Salva o template global ou a mensagem individual de um produto para o WhatsApp.
 * @param {{ scope: string, templateText: string, adminEmail: string }} params
 */
export async function saveWhatsAppConfiguration({ scope, templateText, adminEmail }) {
  if (scope === '__global__') {
    await saveProductWhatsAppTemplate(templateText, adminEmail);
    setState({ whatsappTemplate: templateText });
  } else {
    await saveIndividualProductWhatsAppMessage(scope, templateText, adminEmail);
    invalidateCache();
    await fetchProducts();
  }
}

/* ==========================================================================
   6. OPERAÇÕES CRUD: VITRINE DE COMPOSTOS MANIPULADOS
   ========================================================================== */

/**
 * Cria ou atualiza um card da Vitrine de Compostos com upload WebP opcional para frasco
 * e ilustração botânica personalizada, além de limpeza automática de arquivos órfãos.
 *
 * @param {Record<string, any>} payload
 * @param {{
 *   editingId?: string,
 *   oldImagePath?: string,
 *   oldBotanicalImagePath?: string,
 *   bottleFile?: File | null,
 *   botanicalFile?: File | null,
 *   clearBottleImage?: boolean,
 *   clearBotanicalImage?: boolean,
 *   onProgress?: (pct: number) => void
 * }} [options]
 */
export async function saveCompoundCard(payload, options = {}) {
  const editingId = options.editingId || '';
  const oldImagePath = options.oldImagePath || '';
  const oldBotanicalImagePath = options.oldBotanicalImagePath || '';
  const bottleFile = options.bottleFile || null;
  const botanicalFile = options.botanicalFile || null;
  const clearBottleImage = Boolean(options.clearBottleImage);
  const clearBotanicalImage = Boolean(options.clearBotanicalImage);

  const cleanTitle = String(payload.title || '').trim();
  if (cleanTitle.length < 2) {
    throw new Error('O título principal do card deve ter pelo menos 2 caracteres.');
  }

  const rawLink = String(payload.button_link || '').trim();
  if (!isValidCompoundLink(rawLink)) {
    throw new Error('O link de destino informado é inválido ou utiliza um esquema bloqueado.');
  }
  const compoundLinkCheck = classifySafeLink(rawLink);
  const safeCompoundLink =
    compoundLinkCheck.valid && compoundLinkCheck.href ? compoundLinkCheck.href : '';

  /** @type {{ imagePath: string, imageUrl: string } | null} */
  let uploadedBottle = null;
  /** @type {{ imagePath: string, imageUrl: string } | null} */
  let uploadedBotanical = null;

  try {
    if (bottleFile) {
      uploadedBottle = await uploadStorageWebpImage(bottleFile, {
        folder: 'catalogo',
        maxDimension: 1080,
        quality: 0.86,
        onProgress: options.onProgress,
      });
    }

    if (botanicalFile) {
      uploadedBotanical = await uploadStorageWebpImage(botanicalFile, {
        folder: 'catalogo',
        maxDimension: 640,
        quality: 0.86,
      });
    }

    /** @type {Record<string, any>} */
    const record = {
      title: cleanTitle,
      label_subtitle: String(payload.label_subtitle ?? '').trim(),
      label_title: String(payload.label_title ?? '').trim(),
      label_badge: String(payload.label_badge ?? '60 CÁPSULAS').trim(),
      show_label: payload.show_label !== false,
      button_text: String(payload.button_text || 'COMPRAR').trim() || 'COMPRAR',
      button_link: safeCompoundLink,
      product_id: payload.product_id ? String(payload.product_id).trim() : null,
      open_in_new_tab: Boolean(payload.open_in_new_tab),
      show_button: payload.show_button !== false,
      card_theme: String(payload.card_theme || 'green'),
      // Cor livre (#rrggbb) ou null = usa o tema. Só hex estrito chega ao banco (mesmo CHECK do SQL).
      card_color: normalizeHexColor(payload.card_color) || null,
      badge_color: String(payload.badge_color || 'green'),
      title_align: String(payload.title_align || 'center'),
      botanical_theme: String(payload.botanical_theme || 'alcachofra'),
      show_capsules: payload.show_capsules !== false,
      display_order: Math.max(0, Number(payload.display_order) || 0),
      is_active: Boolean(payload.is_active),
      updated_at: new Date().toISOString(),
    };

    if (uploadedBottle) {
      record.image_path = uploadedBottle.imagePath;
      record.image_url = uploadedBottle.imageUrl;
    } else if (clearBottleImage) {
      record.image_path = null;
      record.image_url = null;
    }

    if (uploadedBotanical) {
      record.botanical_image_path = uploadedBotanical.imagePath;
      record.botanical_image_url = uploadedBotanical.imageUrl;
      record.botanical_theme = 'custom';
    } else if (clearBotanicalImage) {
      record.botanical_image_path = null;
      record.botanical_image_url = null;
    }

    // `.select('*').maybeSingle()` devolve a linha gravada — o editor usa o `id`
    // retornado para continuar editando um card recém-criado ("Salvar e continuar").
    /** @param {Record<string, any>} row */
    const runSave = (row) =>
      editingId
        ? supabase.from(DB_TABLES.COMPOUNDS).update(row).eq('id', editingId).select('*').maybeSingle()
        : supabase.from(DB_TABLES.COMPOUNDS).insert([row]).select('*').maybeSingle();

    let { data: savedRow, error } = await runSave(record);
    let customColorSkipped = false;

    // Banco sem a coluna `card_color` (migração 20261201100000 ainda não aplicada): o PostgREST
    // responde PGRST204. Salva o restante para não bloquear a edição e sinaliza ao editor.
    if (error && isMissingColumnError(error, 'card_color')) {
      const { card_color: _skipped, ...recordWithoutColor } = record;
      customColorSkipped = Boolean(record.card_color);
      ({ data: savedRow, error } = await runSave(recordWithoutColor));
    }
    if (error) throw error;

    if (editingId && uploadedBottle && oldImagePath && oldImagePath !== uploadedBottle.imagePath) {
      await removeStorageImageIfPresent(oldImagePath);
    } else if (editingId && clearBottleImage && oldImagePath) {
      await removeStorageImageIfPresent(oldImagePath);
    }

    if (
      editingId &&
      uploadedBotanical &&
      oldBotanicalImagePath &&
      oldBotanicalImagePath !== uploadedBotanical.imagePath
    ) {
      await removeStorageImageIfPresent(oldBotanicalImagePath);
    } else if (editingId && clearBotanicalImage && oldBotanicalImagePath) {
      await removeStorageImageIfPresent(oldBotanicalImagePath);
    }

    invalidateCache();
    await fetchCompoundCards();
    return savedRow ? { ...savedRow, customColorSkipped } : null;
  } catch (err) {
    if (uploadedBottle?.imagePath) {
      await removeStorageImageIfPresent(uploadedBottle.imagePath);
    }
    if (uploadedBotanical?.imagePath) {
      await removeStorageImageIfPresent(uploadedBotanical.imagePath);
    }
    throw err;
  }
}

/**
 * Exclui um card da Vitrine de Compostos e remove suas imagens personalizadas do Storage.
 * @param {any} card
 */
export async function deleteCompoundCard(card) {
  const { error } = await supabase.from(DB_TABLES.COMPOUNDS).delete().eq('id', card.id);
  if (error) throw error;

  if (card.image_path) {
    await removeStorageImageIfPresent(card.image_path);
  }
  if (card.botanical_image_path) {
    await removeStorageImageIfPresent(card.botanical_image_path);
  }

  invalidateCache();
  await fetchCompoundCards();
}

/**
 * Alterna rapidamente o status ativo/inativo de um card da Vitrine de Compostos.
 * @param {string} cardId
 * @param {boolean} isActive
 */
export async function toggleCompoundCardStatus(cardId, isActive) {
  const { error } = await supabase
    .from(DB_TABLES.COMPOUNDS)
    .update({ is_active: Boolean(isActive), updated_at: new Date().toISOString() })
    .eq('id', cardId);

  if (error) throw error;

  invalidateCache();
  await fetchCompoundCards();
}

/**
 * Atualiza a ordem de exibição (`display_order`) de uma lista ordenada de IDs de cards de compostos.
 * @param {string[]} orderedIds
 */
export async function reorderCompoundCards(orderedIds) {
  const updates = orderedIds.map((id, index) =>
    supabase
      .from(DB_TABLES.COMPOUNDS)
      .update({ display_order: index, updated_at: new Date().toISOString() })
      .eq('id', id)
  );

  const results = await Promise.all(updates);
  const firstError = results.find((r) => r.error)?.error;
  if (firstError) throw firstError;

  invalidateCache();
  await fetchCompoundCards();
}

/**
 * Restaura/popula no Supabase os 6 cards padrões oficiais da Botica Natural.
 */
export async function seedDefaultCompoundCards() {
  const activeProductIds = new Set((state.products || []).map((p) => String(p.id)));
  const records = DEFAULT_COMPOUND_CARDS.map((card, index) => ({
    id: card.id,
    title: card.title,
    label_subtitle: card.label_subtitle,
    label_title: card.label_title,
    label_badge: card.label_badge,
    show_label: card.show_label,
    button_text: card.button_text,
    button_link: card.button_link,
    product_id: card.product_id && activeProductIds.has(String(card.product_id)) ? card.product_id : null,
    open_in_new_tab: card.open_in_new_tab,
    show_button: card.show_button,
    card_theme: card.card_theme,
    badge_color: card.badge_color,
    title_align: card.title_align,
    botanical_theme: card.botanical_theme,
    show_capsules: card.show_capsules,
    display_order: index,
    is_active: true,
    updated_at: new Date().toISOString(),
  }));

  const { error } = await supabase
    .from(DB_TABLES.COMPOUNDS)
    .upsert(records, { onConflict: 'id' });

  if (error) throw error;

  invalidateCache();
  await fetchCompoundCards();
}

