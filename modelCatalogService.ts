import { loadEnv } from 'vite';
import {
  fetchOpenRouterCatalog,
  getOpenRouterPrivacyCapabilities,
  getOrFetchOpenRouterCatalog,
  isOpenRouterConfigured,
  isOpenRouterRouterModel,
  isOpenRouterSafetyRetentionValidated,
  normalizeDataPrivacyPolicy,
  SAFETY_RETENTION_ACK_REQUIRED_MESSAGE,
  SAFETY_RETENTION_UNAVAILABLE_MESSAGE,
  type AgentDataPrivacyPolicy,
  type ModelPrivacyTier,
  type OpenRouterCatalogResult,
  type OpenRouterFreeModelsBreakdown,
  type OpenRouterPrivacyCapabilities,
} from './openrouterService.ts';

export type { AgentDataPrivacyPolicy, ModelPrivacyTier, OpenRouterPrivacyCapabilities };
export { getOpenRouterPrivacyCapabilities };

export type ModelCategory = 'recommended' | 'compatible';
export type ModelStatus = 'discovered' | 'compatible' | 'operational' | 'unsupported';
export type SortOrder = 'newest' | 'oldest' | 'alphabetical';

export interface ModelPricingSummary {
  prompt: string | null;
  completion: string | null;
  inputPerMillionUsd: number | null;
  outputPerMillionUsd: number | null;
}

export interface ModelCapability {
  id: string; // Canonical OpenRouter ID, e.g. "openai/gpt-4o-mini"
  provider: 'openrouter';
  developer: string; // Ex: "OpenAI", "Anthropic", "Google", "Meta", "DeepSeek", "Mistral AI"
  developerSlug: string; // Ex: "openai", "anthropic", "meta-llama"
  displayName: string;
  description?: string;
  category: ModelCategory;
  isFree: boolean;
  pricing: ModelPricingSummary;
  supportsTools: boolean;
  zdrToolsSupported?: boolean;
  toolsRestrictedToNonZdr?: boolean;
  supportsThinking: boolean;
  supportsTemperature: boolean;
  supportsVision: boolean;
  supportsPdfInput: boolean;
  supportsPdfReading: boolean;
  supportsStructuredOutput: boolean;
  auditoriaCompatible: boolean;
  compatibleForSelection: boolean;
  ineligibilityReason: string | null;
  contextWindow: number;
  maxFileSizeMb: number;
  maxOutputTokens?: number;
  status: ModelStatus;
  lastVerifiedAt: string;
  createdAt?: number;
  hasKnownDate: boolean;
  dateFormatted: string;
  versionScore: number;
  versionLabel?: string;
  zdrCompatible: boolean | null;
  zdrProviders: string[];
  strictZdrProviders?: string[];
  safetyRetentionProviders?: string[];
  maxPrivacyCompatible?: boolean | null;
  safetyRetentionOnly?: boolean;
  safetyRetentionCompatible?: boolean | null;
  nonTrainingProven?: boolean;
  requiresZdrForSafetyRetention?: boolean;
  privacyTier?: ModelPrivacyTier;
  maxPrivacyToolsSupported?: boolean;
  safetyRetentionToolsSupported?: boolean;
  eligibleForAccount: boolean;
  supportedParameters: string[];
  inputModalities: string[];
  outputModalities: string[];
}

export interface OpenRouterCatalogStatus {
  provider: 'openrouter';
  state: 'success' | 'stale_cache' | 'missing_key' | 'rate_limit' | 'network_error' | 'not_checked';
  ok: boolean;
  rawCount: number;
  acceptedCount: number;
  eligibleCount: number;
  zdrCount: number;
  freeCount: number;
  paidCount: number;
  freeModelsBreakdown?: OpenRouterFreeModelsBreakdown;
  source: 'live_api' | 'cached_real_api' | 'not_configured';
  lastSuccessAt?: string;
  lastCheckedAt: string;
  message: string;
  errorDetail?: string;
}

export interface CatalogState {
  models: ModelCapability[];
  lastFetchedAt: number;
  isStale: boolean;
  lastError?: string;
  openrouterStatus: OpenRouterCatalogStatus;
}

const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const operationalVerifiedModelIds = new Set<string>();
const openrouterModelsCache = new Map<string, ModelCapability>();

const DEVELOPER_DISPLAY_MAP: Record<string, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google',
  'meta-llama': 'Meta',
  deepseek: 'DeepSeek',
  mistralai: 'Mistral AI',
  qwen: 'Qwen',
  'x-ai': 'xAI',
  cohere: 'Cohere',
  nvidia: 'NVIDIA',
  microsoft: 'Microsoft',
  perplexity: 'Perplexity',
  amazon: 'Amazon',
  minimax: 'MiniMax',
  moonshotai: 'Moonshot AI',
  'z-ai': 'Z.ai',
  tencent: 'Tencent',
  inclusionai: 'InclusionAI',
  nousresearch: 'Nous Research',
  liquid: 'Liquid AI',
};

export function formatDeveloperDisplayName(slugOrModelId: string): { slug: string; name: string } {
  const raw = String(slugOrModelId || '').trim();
  const slashIdx = raw.indexOf('/');
  const slug = (slashIdx > 0 ? raw.slice(0, slashIdx) : raw || 'unknown')
    .toLowerCase()
    .replace(/^~+/, '');
  if (DEVELOPER_DISPLAY_MAP[slug]) {
    return { slug, name: DEVELOPER_DISPLAY_MAP[slug] };
  }
  const formatted = slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
  return { slug, name: formatted || slug };
}

export function getRuntimeEnv(key: string): string {
  let val = (process.env[key] || '').trim();
  if (!val) {
    try {
      const loaded = loadEnv(process.env.NODE_ENV || 'development', process.cwd(), '');
      val = (loaded[key] || '').trim();
    } catch {
      // ignore env errors
    }
  }
  return val;
}

export function isOpenRouterCanonicalId(modelId?: string): boolean {
  const clean = String(modelId || '').trim();
  return clean.includes('/') && !isOpenRouterRouterId(clean);
}

export function isOpenRouterRouterId(modelId?: string): boolean {
  return isOpenRouterRouterModel(modelId);
}

function computeIsFreeModel(id: string, pricing: Record<string, any> | undefined): boolean {
  if (id.toLowerCase().endsWith(':free')) return true;
  if (!pricing || typeof pricing !== 'object') return false;
  const inputPrice = pricing.inputPerMillionUsd ?? (pricing.prompt !== undefined && pricing.prompt !== null ? Number(pricing.prompt) : null);
  const outputPrice = pricing.outputPerMillionUsd ?? (pricing.completion !== undefined && pricing.completion !== null ? Number(pricing.completion) : null);
  const requestPrice = pricing.request !== undefined && pricing.request !== null && pricing.request !== '' ? Number(pricing.request) : 0;
  return (
    inputPrice !== null &&
    outputPrice !== null &&
    Number.isFinite(Number(inputPrice)) &&
    Number.isFinite(Number(outputPrice)) &&
    Number(inputPrice) === 0 &&
    Number(outputPrice) === 0 &&
    (!Number.isFinite(requestPrice) || requestPrice === 0)
  );
}

function parsePricePerMillion(rawVal: unknown): number | null {
  if (rawVal === null || rawVal === undefined || rawVal === '') return null;
  const num = Number(rawVal);
  if (!Number.isFinite(num) || num < 0) return null;
  return Number((num * 1_000_000).toFixed(6));
}

export function mapOpenRouterMetadataToCapability(meta: any): ModelCapability | null {
  if (!meta || typeof meta !== 'object') return null;
  const id = String(meta.id || '').trim();
  if (!id || isOpenRouterRouterId(id)) return null;

  const { slug: developerSlug, name: developer } = formatDeveloperDisplayName(meta.developer || id);

  const supportedParams: string[] = Array.isArray(meta.supportedParameters)
    ? meta.supportedParameters.map((p: unknown) => String(p))
    : Array.isArray(meta.supported_parameters)
    ? meta.supported_parameters.map((p: unknown) => String(p))
    : [];

  const inputModalities: string[] = Array.isArray(meta.inputModalities)
    ? meta.inputModalities.map((m: unknown) => String(m))
    : Array.isArray(meta.architecture?.input_modalities)
    ? meta.architecture.input_modalities.map((m: unknown) => String(m))
    : [];

  const outputModalities: string[] = Array.isArray(meta.outputModalities)
    ? meta.outputModalities.map((m: unknown) => String(m))
    : Array.isArray(meta.architecture?.output_modalities)
    ? meta.architecture.output_modalities.map((m: unknown) => String(m))
    : [];

  const supportsTools =
    typeof meta.supportsTools === 'boolean'
      ? meta.supportsTools
      : supportedParams.includes('tools');
  const zdrToolsSupported =
    typeof meta.zdrToolsSupported === 'boolean' ? meta.zdrToolsSupported : supportsTools;
  const toolsRestrictedToNonZdr = Boolean(meta.toolsRestrictedToNonZdr);

  const supportsThinking =
    typeof meta.supportsReasoning === 'boolean'
      ? meta.supportsReasoning
      : supportedParams.includes('reasoning') || supportedParams.includes('include_reasoning');

  const supportsTemperature =
    supportedParams.length === 0 ? true : supportedParams.includes('temperature');

  const supportsStructuredOutput =
    typeof meta.supportsStructuredOutputs === 'boolean'
      ? meta.supportsStructuredOutputs
      : supportedParams.includes('structured_outputs') || supportedParams.includes('response_format');

  const supportsVision = inputModalities.includes('image');
  const supportsPdfInput = typeof meta.supportsPdfInput === 'boolean'
    ? meta.supportsPdfInput
    : inputModalities.includes('file');

  const rawPricing = meta.pricing && typeof meta.pricing === 'object' ? meta.pricing : {};
  const inputPerMillionUsd =
    typeof rawPricing.inputPerMillionUsd === 'number'
      ? rawPricing.inputPerMillionUsd
      : parsePricePerMillion(rawPricing.prompt);
  const outputPerMillionUsd =
    typeof rawPricing.outputPerMillionUsd === 'number'
      ? rawPricing.outputPerMillionUsd
      : parsePricePerMillion(rawPricing.completion);

  const pricing: ModelPricingSummary = {
    prompt: rawPricing.prompt !== undefined && rawPricing.prompt !== null ? String(rawPricing.prompt) : null,
    completion: rawPricing.completion !== undefined && rawPricing.completion !== null ? String(rawPricing.completion) : null,
    inputPerMillionUsd,
    outputPerMillionUsd,
  };

  const isFree =
    typeof meta.isFree === 'boolean'
      ? meta.isFree
      : computeIsFreeModel(id, { ...rawPricing, inputPerMillionUsd, outputPerMillionUsd });

  const eligibleForAccount = typeof meta.eligibleForAccount === 'boolean' ? meta.eligibleForAccount : true;
  const zdrProviders: string[] = Array.isArray(meta.zdrProviders) ? meta.zdrProviders.map(String) : [];
  const safetyRetentionOnly = Boolean(meta.safetyRetentionOnly);
  const rawZdrCompatible: boolean | null = meta.zdrCompatible ?? null;
  const maxPrivacyCompatible: boolean | null =
    typeof meta.maxPrivacyCompatible === 'boolean'
      ? meta.maxPrivacyCompatible
      : safetyRetentionOnly
      ? false
      : rawZdrCompatible;
  const zdrCompatible: boolean | null = maxPrivacyCompatible;
  const strictZdrProviders: string[] = Array.isArray(meta.strictZdrProviders)
    ? meta.strictZdrProviders.map(String)
    : maxPrivacyCompatible === true
    ? zdrProviders
    : [];
  const safetyRetentionProviders: string[] = Array.isArray(meta.safetyRetentionProviders)
    ? meta.safetyRetentionProviders.map(String)
    : safetyRetentionOnly
    ? zdrProviders
    : [];
  const safetyRetentionCompatible: boolean | null =
    typeof meta.safetyRetentionCompatible === 'boolean'
      ? meta.safetyRetentionCompatible
      : maxPrivacyCompatible === null
      ? null
      : Boolean(maxPrivacyCompatible === true || safetyRetentionOnly);
  const nonTrainingProven =
    typeof meta.nonTrainingProven === 'boolean'
      ? meta.nonTrainingProven
      : Boolean(maxPrivacyCompatible === true || safetyRetentionOnly);
  const requiresZdrForSafetyRetention =
    typeof meta.requiresZdrForSafetyRetention === 'boolean'
      ? meta.requiresZdrForSafetyRetention
      : safetyRetentionProviders.length > 0;
  const privacyTier: ModelPrivacyTier =
    meta.privacyTier ||
    (maxPrivacyCompatible === true
      ? 'max_privacy'
      : safetyRetentionOnly
      ? 'safety_retention'
      : 'incompatible');
  const maxPrivacyToolsSupported =
    typeof meta.maxPrivacyToolsSupported === 'boolean'
      ? meta.maxPrivacyToolsSupported
      : maxPrivacyCompatible === true
      ? supportsTools
      : false;
  const safetyRetentionToolsSupported =
    typeof meta.safetyRetentionToolsSupported === 'boolean'
      ? meta.safetyRetentionToolsSupported
      : supportsTools;

  const createdRaw = typeof meta.created === 'number' && meta.created > 0 ? meta.created : undefined;
  const hasKnownDate = typeof createdRaw === 'number';
  const dateFormatted = hasKnownDate
    ? new Date(createdRaw! * 1000).toLocaleDateString('pt-BR')
    : 'Data não informada';

  const contextWindow =
    typeof meta.contextLength === 'number' && meta.contextLength > 0
      ? meta.contextLength
      : typeof meta.context_length === 'number' && meta.context_length > 0
      ? meta.context_length
      : 128000;

  const maxOutputTokens =
    typeof meta.maxCompletionTokens === 'number' && meta.maxCompletionTokens > 0
      ? meta.maxCompletionTokens
      : 4096;

  const compatibleForSelection = eligibleForAccount === true && maxPrivacyCompatible === true;
  const auditoriaCompatible = compatibleForSelection && maxPrivacyToolsSupported === true;

  let ineligibilityReason: string | null = null;
  if (!eligibleForAccount) {
    ineligibilityReason = 'Modelo não liberado para a chave/política atual da conta.';
  } else if (safetyRetentionOnly) {
    ineligibilityReason =
      'Modelo realiza retenção temporária de segurança pelo provedor (incompatível com Privacidade Máxima).';
  } else if (maxPrivacyCompatible !== true) {
    ineligibilityReason =
      'Modelo sem provedores com privacidade Zero Data Retention (ZDR) exigida pela Triverus.';
  }

  return {
    id,
    provider: 'openrouter',
    developer,
    developerSlug,
    displayName: String(meta.name || id),
    description: typeof meta.description === 'string' ? meta.description : '',
    category: compatibleForSelection && supportsTools && !isFree ? 'recommended' : 'compatible',
    isFree,
    pricing,
    supportsTools,
    zdrToolsSupported,
    toolsRestrictedToNonZdr,
    supportsThinking,
    supportsTemperature,
    supportsVision,
    supportsPdfInput,
    // Leitura multimodal direta de PDF sem plugins externos permanece false até homologação explícita;
    // Auditoria opera com busca indexada (search_document_content / read_document_section / search_auditoria_memorias) + extração no backend.
    supportsPdfReading: false,
    supportsStructuredOutput,
    auditoriaCompatible,
    compatibleForSelection,
    ineligibilityReason,
    contextWindow,
    maxFileSizeMb: 30,
    maxOutputTokens,
    status: !compatibleForSelection
      ? 'unsupported'
      : isModelOperational(id)
      ? 'operational'
      : 'compatible',
    lastVerifiedAt: new Date().toISOString(),
    createdAt: createdRaw,
    hasKnownDate,
    dateFormatted,
    versionScore: createdRaw || 0,
    zdrCompatible,
    zdrProviders,
    strictZdrProviders,
    safetyRetentionProviders,
    maxPrivacyCompatible,
    safetyRetentionOnly,
    safetyRetentionCompatible,
    nonTrainingProven,
    requiresZdrForSafetyRetention,
    privacyTier,
    maxPrivacyToolsSupported,
    safetyRetentionToolsSupported,
    eligibleForAccount,
    supportedParameters: supportedParams,
    inputModalities,
    outputModalities,
  };
}

export function syncOpenRouterCatalogToModels(
  catalogResult: { ok?: boolean; models?: any[] } | null | undefined
): number {
  if (!catalogResult || !Array.isArray(catalogResult.models)) return 0;
  openrouterModelsCache.clear();
  let count = 0;
  for (const meta of catalogResult.models) {
    const cap = mapOpenRouterMetadataToCapability(meta);
    if (cap) {
      openrouterModelsCache.set(cap.id.toLowerCase(), cap);
      count++;
    }
  }
  return count;
}

export function registerOpenRouterModelsForTesting(models: Array<Partial<ModelCapability> & { id: string }>): void {
  for (const item of models) {
    if (!item || !item.id || isOpenRouterRouterId(item.id)) continue;
    const id = item.id.trim();
    const norm = id.toLowerCase();
    const { slug: developerSlug, name: developer } = formatDeveloperDisplayName(item.developer || id);
    const eligibleForAccount = item.eligibleForAccount ?? true;
    const safetyRetentionOnly = Boolean(item.safetyRetentionOnly);
    const zdrCompatible = item.zdrCompatible ?? (safetyRetentionOnly ? false : true);
    const maxPrivacyCompatible =
      typeof item.maxPrivacyCompatible === 'boolean'
        ? item.maxPrivacyCompatible
        : safetyRetentionOnly
        ? false
        : zdrCompatible;
    const safetyRetentionCompatible =
      typeof item.safetyRetentionCompatible === 'boolean'
        ? item.safetyRetentionCompatible
        : Boolean(maxPrivacyCompatible === true || safetyRetentionOnly);
    const nonTrainingProven =
      typeof item.nonTrainingProven === 'boolean'
        ? item.nonTrainingProven
        : Boolean(maxPrivacyCompatible === true || safetyRetentionOnly);
    const privacyTier: ModelPrivacyTier =
      item.privacyTier ||
      (maxPrivacyCompatible === true
        ? 'max_privacy'
        : safetyRetentionOnly
        ? 'safety_retention'
        : 'incompatible');
    const supportsTools = item.supportsTools ?? false;
    const maxPrivacyToolsSupported =
      typeof item.maxPrivacyToolsSupported === 'boolean'
        ? item.maxPrivacyToolsSupported
        : maxPrivacyCompatible === true
        ? supportsTools
        : false;
    const safetyRetentionToolsSupported =
      typeof item.safetyRetentionToolsSupported === 'boolean'
        ? item.safetyRetentionToolsSupported
        : supportsTools;
    const zdrProviders = item.zdrProviders || [];
    const strictZdrProviders =
      item.strictZdrProviders || (maxPrivacyCompatible === true ? (zdrProviders.length > 0 ? zdrProviders : ['verified-zdr']) : []);
    const safetyRetentionProviders =
      item.safetyRetentionProviders || (safetyRetentionOnly ? (zdrProviders.length > 0 ? zdrProviders : ['verified-safety']) : []);
    const compatibleForSelection = eligibleForAccount === true && maxPrivacyCompatible === true;
    const isFree = item.isFree ?? id.toLowerCase().endsWith(':free');

    let ineligibilityReason: string | null = item.ineligibilityReason ?? null;
    if (!ineligibilityReason) {
      if (!eligibleForAccount) {
        ineligibilityReason = 'Modelo não elegível para a conta OpenRouter.';
      } else if (safetyRetentionOnly) {
        ineligibilityReason = 'Modelo requer retenção temporária de segurança.';
      } else if (maxPrivacyCompatible !== true) {
        ineligibilityReason = 'Modelo sem suporte a Zero Data Retention (ZDR).';
      }
    }

    const full: ModelCapability = {
      id,
      provider: 'openrouter',
      developer: item.developer || developer,
      developerSlug: item.developerSlug || developerSlug,
      displayName: item.displayName || id,
      description: item.description || '',
      category: item.category || (compatibleForSelection && supportsTools ? 'recommended' : 'compatible'),
      isFree,
      pricing: item.pricing || {
        prompt: isFree ? '0' : null,
        completion: isFree ? '0' : null,
        inputPerMillionUsd: isFree ? 0 : null,
        outputPerMillionUsd: isFree ? 0 : null,
      },
      supportsTools,
      maxPrivacyToolsSupported,
      safetyRetentionToolsSupported,
      supportsThinking: item.supportsThinking ?? false,
      supportsTemperature: item.supportsTemperature ?? true,
      supportsVision: item.supportsVision ?? false,
      supportsPdfInput: item.supportsPdfInput ?? false,
      supportsPdfReading: item.supportsPdfReading ?? false,
      supportsStructuredOutput: item.supportsStructuredOutput ?? false,
      auditoriaCompatible: item.auditoriaCompatible ?? (compatibleForSelection && maxPrivacyToolsSupported),
      compatibleForSelection,
      ineligibilityReason,
      contextWindow: item.contextWindow ?? 128000,
      maxFileSizeMb: item.maxFileSizeMb ?? 30,
      maxOutputTokens: item.maxOutputTokens ?? 4096,
      status: item.status || (compatibleForSelection ? 'compatible' : 'unsupported'),
      lastVerifiedAt: item.lastVerifiedAt || new Date().toISOString(),
      hasKnownDate: item.hasKnownDate ?? false,
      dateFormatted: item.dateFormatted || 'Data não informada',
      versionScore: item.versionScore ?? 0,
      zdrCompatible,
      zdrProviders,
      strictZdrProviders,
      safetyRetentionProviders,
      maxPrivacyCompatible,
      safetyRetentionOnly,
      safetyRetentionCompatible,
      nonTrainingProven,
      requiresZdrForSafetyRetention:
        item.requiresZdrForSafetyRetention ?? safetyRetentionProviders.length > 0,
      privacyTier,
      eligibleForAccount,
      supportedParameters: item.supportedParameters || [],
      inputModalities: item.inputModalities || ['text'],
      outputModalities: item.outputModalities || ['text'],
    };
    openrouterModelsCache.set(norm, full);
  }
}

export function clearOpenRouterModelsForTesting(): void {
  openrouterModelsCache.clear();
  globalCatalogState = createInitialEmptyCatalogState();
}

export function markModelAsOperational(modelId?: string): void {
  if (!modelId) return;
  const norm = modelId.trim().toLowerCase();
  operationalVerifiedModelIds.add(norm);

  if (globalCatalogState && Array.isArray(globalCatalogState.models)) {
    for (const m of globalCatalogState.models) {
      if (m && m.id && m.id.toLowerCase() === norm && m.compatibleForSelection) {
        m.status = 'operational';
      }
    }
  }

  const orModel = openrouterModelsCache.get(norm);
  if (orModel && orModel.compatibleForSelection) {
    orModel.status = 'operational';
  }
}

export function isModelOperational(modelId?: string): boolean {
  if (!modelId) return false;
  return operationalVerifiedModelIds.has(modelId.trim().toLowerCase());
}

function createInitialEmptyCatalogState(): CatalogState {
  return {
    models: [],
    lastFetchedAt: 0,
    isStale: false,
    openrouterStatus: {
      provider: 'openrouter',
      state: 'not_checked',
      ok: false,
      rawCount: 0,
      acceptedCount: 0,
      eligibleCount: 0,
      zdrCount: 0,
      freeCount: 0,
      paidCount: 0,
      source: 'not_configured',
      lastCheckedAt: new Date().toISOString(),
      message: 'Catálogo OpenRouter ainda não sincronizado.',
    },
  };
}

let globalCatalogState: CatalogState = createInitialEmptyCatalogState();
let activeFetchPromise: Promise<CatalogState> | null = null;

export function sortCatalogModels(models: ModelCapability[], order: SortOrder = 'newest'): ModelCapability[] {
  const list = [...models];

  list.sort((a, b) => {
    // Elegíveis ZDR com suporte a tools sempre antes de incompatíveis
    if (a.compatibleForSelection !== b.compatibleForSelection) {
      return a.compatibleForSelection ? -1 : 1;
    }

    if (order === 'alphabetical') {
      return (a.displayName || a.id).localeCompare(b.displayName || b.id);
    }

    if (order === 'newest') {
      if (typeof a.createdAt === 'number' && typeof b.createdAt === 'number' && b.createdAt !== a.createdAt) {
        return b.createdAt - a.createdAt;
      }
      if (typeof a.createdAt === 'number' && typeof b.createdAt !== 'number') return -1;
      if (typeof a.createdAt !== 'number' && typeof b.createdAt === 'number') return 1;
      return (a.displayName || a.id).localeCompare(b.displayName || b.id);
    }

    if (order === 'oldest') {
      if (typeof a.createdAt === 'number' && typeof b.createdAt === 'number' && a.createdAt !== b.createdAt) {
        return a.createdAt - b.createdAt;
      }
      return (a.displayName || a.id).localeCompare(b.displayName || b.id);
    }

    return 0;
  });

  return list;
}

function buildStateFromOpenRouterResult(orResult: OpenRouterCatalogResult): CatalogState {
  const now = Date.now();
  const nowIso = new Date().toISOString();

  if (!orResult.keyConfigured) {
    return {
      models: globalCatalogState.models || [],
      lastFetchedAt: now,
      isStale: true,
      lastError: 'OPENROUTER_API_KEY não configurada no servidor.',
      openrouterStatus: {
        provider: 'openrouter',
        state: 'missing_key',
        ok: false,
        rawCount: 0,
        acceptedCount: globalCatalogState.models.length,
        eligibleCount: 0,
        zdrCount: 0,
        freeCount: 0,
        paidCount: 0,
        source: globalCatalogState.models.length > 0 ? 'cached_real_api' : 'not_configured',
        lastCheckedAt: nowIso,
        message: 'OPENROUTER_API_KEY ausente no servidor. Configure a chave nos Secrets/Variáveis de ambiente.',
        errorDetail: orResult.error,
      },
    };
  }

  if (!orResult.ok) {
    const prevModels = globalCatalogState.models || [];
    const statusCode = orResult.endpointsChecked?.userModels?.status;
    const isRateLimit = statusCode === 429;

    return {
      models: prevModels,
      lastFetchedAt: now,
      isStale: true,
      lastError: orResult.error || 'Falha ao consultar a API da OpenRouter.',
      openrouterStatus: {
        provider: 'openrouter',
        state: prevModels.length > 0 ? 'stale_cache' : isRateLimit ? 'rate_limit' : 'network_error',
        ok: false,
        rawCount: orResult.generalCount || 0,
        acceptedCount: prevModels.length,
        eligibleCount: prevModels.filter((m) => m.eligibleForAccount).length,
        zdrCount: prevModels.filter((m) => m.zdrCompatible === true).length,
        freeCount: prevModels.filter((m) => m.isFree).length,
        paidCount: prevModels.filter((m) => !m.isFree).length,
        source: prevModels.length > 0 ? 'cached_real_api' : 'not_configured',
        lastCheckedAt: nowIso,
        message:
          prevModels.length > 0
            ? `Falha temporária na OpenRouter. Exibindo ${prevModels.length} modelos reais em cache.`
            : `Falha ao consultar OpenRouter: ${orResult.error || 'Erro de comunicação'}`,
        errorDetail: orResult.error,
      },
    };
  }

  syncOpenRouterCatalogToModels(orResult);
  const mappedModels = sortCatalogModels(Array.from(openrouterModelsCache.values()), 'newest');

  const eligibleCount = mappedModels.filter((m) => m.eligibleForAccount).length;
  const zdrCount = mappedModels.filter((m) => m.zdrCompatible === true).length;
  const freeCount = mappedModels.filter((m) => m.isFree).length;
  const paidCount = mappedModels.filter((m) => !m.isFree).length;

  return {
    models: mappedModels,
    lastFetchedAt: now,
    isStale: false,
    openrouterStatus: {
      provider: 'openrouter',
      state: 'success',
      ok: true,
      rawCount: orResult.generalCount,
      acceptedCount: mappedModels.length,
      eligibleCount,
      zdrCount,
      freeCount,
      paidCount,
      freeModelsBreakdown: orResult.freeModelsBreakdown,
      source: 'live_api',
      lastSuccessAt: nowIso,
      lastCheckedAt: nowIso,
      message: `Catálogo sincronizado (${mappedModels.length} modelos · ${zdrCount} com privacidade ZDR).`,
    },
  };
}

export async function refreshModelCatalog(): Promise<CatalogState> {
  if (activeFetchPromise) {
    return activeFetchPromise;
  }

  activeFetchPromise = (async () => {
    try {
      const orResult = await fetchOpenRouterCatalog();
      globalCatalogState = buildStateFromOpenRouterResult(orResult);
      return globalCatalogState;
    } finally {
      activeFetchPromise = null;
    }
  })();

  return activeFetchPromise;
}

export async function getModelCatalog(forceRefresh = false): Promise<CatalogState> {
  const isExpired = Date.now() - globalCatalogState.lastFetchedAt > CACHE_TTL_MS;
  if (forceRefresh || isExpired || globalCatalogState.lastFetchedAt === 0) {
    if (!forceRefresh && isOpenRouterConfigured()) {
      const cachedOrResult = await getOrFetchOpenRouterCatalog(5 * 60 * 1000);
      if (cachedOrResult.ok) {
        globalCatalogState = buildStateFromOpenRouterResult(cachedOrResult);
        return globalCatalogState;
      }
    }
    return refreshModelCatalog();
  }
  return globalCatalogState;
}

export async function ensureOpenRouterCatalogLoaded(): Promise<void> {
  if (openrouterModelsCache.size > 0) return;
  if (!isOpenRouterConfigured()) return;
  await getModelCatalog(false);
}

export function resolveModelCapability(modelId?: string): {
  isValid: boolean;
  model: ModelCapability | null;
  provider: 'openrouter' | null;
  canonicalModel: string;
  displayName: string;
} {
  const rawId = (modelId || '').trim();
  if (!rawId) {
    return {
      isValid: false,
      model: null,
      provider: null,
      canonicalModel: '',
      displayName: 'Não configurado',
    };
  }

  const norm = rawId.toLowerCase();

  if (isOpenRouterRouterId(norm)) {
    return {
      isValid: false,
      model: null,
      provider: 'openrouter',
      canonicalModel: rawId,
      displayName: `${rawId} (Roteador não permitido)`,
    };
  }

  const cachedMatch = openrouterModelsCache.get(norm);
  if (cachedMatch) {
    return {
      isValid: true,
      model: cachedMatch,
      provider: 'openrouter',
      canonicalModel: cachedMatch.id,
      displayName: cachedMatch.displayName,
    };
  }

  const stateMatch = (globalCatalogState.models || []).find(
    (m) => m && m.id && m.id.toLowerCase() === norm
  );
  if (stateMatch) {
    return {
      isValid: true,
      model: stateMatch,
      provider: 'openrouter',
      canonicalModel: stateMatch.id,
      displayName: stateMatch.displayName,
    };
  }

  return {
    isValid: false,
    model: null,
    provider: isOpenRouterCanonicalId(rawId) ? 'openrouter' : null,
    canonicalModel: rawId,
    displayName: rawId,
  };
}

export interface AgentPrivacyCheckOptions {
  dataPrivacyPolicy?: AgentDataPrivacyPolicy;
  dataPrivacyAcknowledged?: boolean;
  safetyRetentionValidated?: boolean;
}

export interface ModelValidationResult {
  isCompatible: boolean;
  reason?: string;
  model: ModelCapability | null;
  canonicalModel: string;
  displayName: string;
  provider: 'openrouter' | null;
  privacyPolicy?: AgentDataPrivacyPolicy;
  privacyTier?: ModelPrivacyTier;
  verifiedNonTrainingProviders?: string[];
  excludedSafetyRetentionProviders?: string[];
  requiresZdr?: boolean;
}

export function checkModelCapabilityForAgent(
  modelId?: string,
  agentCapabilities?: Record<string, boolean>,
  privacyOptions?: AgentPrivacyCheckOptions
): ModelValidationResult {
  const cleanId = String(modelId || '').trim();
  const policy = normalizeDataPrivacyPolicy(privacyOptions?.dataPrivacyPolicy);
  const safetyRetentionValidated =
    typeof privacyOptions?.safetyRetentionValidated === 'boolean'
      ? privacyOptions.safetyRetentionValidated
      : isOpenRouterSafetyRetentionValidated();

  if (isOpenRouterRouterId(cleanId)) {
    return {
      isCompatible: false,
      reason: `O roteador "${cleanId}" não é permitido na Triverus. Selecione um modelo explícito com provedor/slug canônico.`,
      model: null,
      canonicalModel: cleanId,
      displayName: cleanId,
      provider: 'openrouter',
      privacyPolicy: policy,
    };
  }

  if (policy === 'safety_retention' && !safetyRetentionValidated) {
    return {
      isCompatible: false,
      reason: SAFETY_RETENTION_UNAVAILABLE_MESSAGE,
      model: null,
      canonicalModel: cleanId,
      displayName: cleanId || 'Não configurado',
      provider: 'openrouter',
      privacyPolicy: policy,
    };
  }

  if (policy === 'safety_retention' && privacyOptions?.dataPrivacyAcknowledged !== true) {
    return {
      isCompatible: false,
      reason: SAFETY_RETENTION_ACK_REQUIRED_MESSAGE,
      model: null,
      canonicalModel: cleanId,
      displayName: cleanId || 'Não configurado',
      provider: 'openrouter',
      privacyPolicy: policy,
    };
  }

  const resolved = resolveModelCapability(cleanId);
  if (!resolved.isValid || !resolved.model) {
    return {
      isCompatible: false,
      reason: !cleanId
        ? 'Nenhum modelo de inteligência está selecionado para o agente.'
        : isOpenRouterCanonicalId(cleanId)
        ? `O modelo OpenRouter "${cleanId}" não foi encontrado no catálogo ativo da conta ou está indisponível.`
        : `O modelo legado "${cleanId}" não é compatível com a arquitetura exclusiva OpenRouter. Selecione um modelo no catálogo OpenRouter.`,
      model: null,
      canonicalModel: resolved.canonicalModel,
      displayName: resolved.displayName,
      provider: resolved.provider,
      privacyPolicy: policy,
    };
  }

  const model = resolved.model;
  const caps = agentCapabilities || {};
  const maxPrivacyOk = model.maxPrivacyCompatible === true || (model.maxPrivacyCompatible == null && model.zdrCompatible === true);
  const safetyRetentionOk =
    (model.safetyRetentionCompatible === true || maxPrivacyOk) &&
    model.nonTrainingProven !== false;

  if (model.eligibleForAccount === false) {
    return {
      isCompatible: false,
      reason: `O modelo ${model.displayName} (${model.id}) não está elegível pelas políticas da conta OpenRouter.`,
      model,
      canonicalModel: resolved.canonicalModel,
      displayName: resolved.displayName,
      provider: 'openrouter',
      privacyPolicy: policy,
      privacyTier: model.privacyTier,
    };
  }

  if (policy === 'max_privacy' && !maxPrivacyOk) {
    const reason = model.safetyRetentionOnly
      ? `O modelo ${model.displayName} (${model.id}) utiliza endpoints com retenção temporária de segurança pelo provedor e não atende à política "Privacidade máxima" (ZDR estrito).`
      : `O modelo ${model.displayName} (${model.id}) não possui endpoints com Zero Data Retention (ZDR) exigido pela política de privacidade da Triverus.`;
    return {
      isCompatible: false,
      reason,
      model,
      canonicalModel: resolved.canonicalModel,
      displayName: resolved.displayName,
      provider: 'openrouter',
      privacyPolicy: policy,
      privacyTier: model.privacyTier,
    };
  }

  if (policy === 'safety_retention' && !safetyRetentionOk) {
    return {
      isCompatible: false,
      reason: `O modelo ${model.displayName} (${model.id}) não possui endpoint com exclusão de treinamento verificada para retenção de segurança.`,
      model,
      canonicalModel: resolved.canonicalModel,
      displayName: resolved.displayName,
      provider: 'openrouter',
      privacyPolicy: policy,
      privacyTier: model.privacyTier,
    };
  }

  const reqTools = Boolean(
    caps.crm || caps.auditoria || caps.google_drive || caps.memorias || caps.agenda
  );
  const tierSupportsTools =
    policy === 'safety_retention'
      ? (model.safetyRetentionToolsSupported ?? model.supportsTools)
      : (model.maxPrivacyToolsSupported ?? model.supportsTools);

  if (reqTools && tierSupportsTools !== true) {
    const reason = model.toolsRestrictedToNonZdr
      ? `Os provedores com privacidade ativa (ZDR) do modelo ${model.displayName} não oferecem suporte confirmado a consulta de dados e chamadas de ferramentas exigidas por este agente.`
      : `O modelo ${model.displayName} não possui suporte confirmado a consulta de dados e chamadas de ferramentas exigidas pelas capacidades ativas do agente.`;
    return {
      isCompatible: false,
      reason,
      model,
      canonicalModel: resolved.canonicalModel,
      displayName: resolved.displayName,
      provider: 'openrouter',
      privacyPolicy: policy,
      privacyTier: model.privacyTier,
    };
  }

  const strictProviders = Array.isArray(model.strictZdrProviders) && model.strictZdrProviders.length > 0
    ? model.strictZdrProviders
    : maxPrivacyOk && Array.isArray(model.zdrProviders)
    ? model.zdrProviders
    : [];
  const safetyProviders = Array.isArray(model.safetyRetentionProviders)
    ? model.safetyRetentionProviders
    : [];

  const verifiedNonTrainingProviders =
    policy === 'safety_retention'
      ? Array.from(new Set([...strictProviders, ...safetyProviders, ...(model.zdrProviders || [])])).filter(Boolean)
      : strictProviders;

  return {
    isCompatible: true,
    model,
    canonicalModel: resolved.canonicalModel,
    displayName: resolved.displayName,
    provider: 'openrouter',
    privacyPolicy: policy,
    privacyTier: model.privacyTier || (maxPrivacyOk ? 'max_privacy' : 'safety_retention'),
    verifiedNonTrainingProviders,
    excludedSafetyRetentionProviders: policy === 'max_privacy' ? safetyProviders : [],
    requiresZdr: policy === 'max_privacy' ? true : (model.requiresZdrForSafetyRetention !== false),
  };
}

const KNOWN_LEGACY_ALIASES: Record<string, string> = {
  'gpt-4o-mini': 'openai/gpt-4o-mini',
  'gpt-4o': 'openai/gpt-4o',
  'gpt-4.1-mini': 'openai/gpt-4.1-mini',
  'gpt-4.1': 'openai/gpt-4.1',
  'gpt-4.1-nano': 'openai/gpt-4.1-nano',
  'o4-mini': 'openai/o4-mini',
  'o3-mini': 'openai/o3-mini',
  'gemini-2.5-flash': 'google/gemini-2.5-flash',
  'gemini-2.5-pro': 'google/gemini-2.5-pro',
  'gemini-2.0-flash': 'google/gemini-2.0-flash-001',
  'gemini-2.0-flash-001': 'google/gemini-2.0-flash-001',
  'claude-3-5-sonnet': 'anthropic/claude-3.5-sonnet',
  'claude-3.5-sonnet': 'anthropic/claude-3.5-sonnet',
  'claude-3-5-haiku': 'anthropic/claude-3.5-haiku',
  'claude-3.5-haiku': 'anthropic/claude-3.5-haiku',
  'claude-3-7-sonnet': 'anthropic/claude-3.7-sonnet',
  'claude-3.7-sonnet': 'anthropic/claude-3.7-sonnet',
};

export interface LegacyModelMatchResult {
  isLegacy: boolean;
  legacyId: string;
  matchedModel: ModelCapability | null;
  matchedModelId: string | null;
  isCompatibleWithAgent: boolean;
  incompatibilityReason: string | null;
  guidance: string;
}

export function findLegacyModelMatch(
  rawModelId?: string,
  catalogModels?: ModelCapability[],
  agentCapabilities?: Record<string, boolean>,
  privacyOptions?: AgentPrivacyCheckOptions
): LegacyModelMatchResult {
  const cleanId = String(rawModelId || '').trim();
  if (!cleanId || cleanId.includes('/')) {
    return {
      isLegacy: false,
      legacyId: cleanId,
      matchedModel: null,
      matchedModelId: null,
      isCompatibleWithAgent: false,
      incompatibilityReason: null,
      guidance: '',
    };
  }

  const lower = cleanId.toLowerCase();
  const list = Array.isArray(catalogModels) && catalogModels.length > 0
    ? catalogModels
    : (globalCatalogState.models && globalCatalogState.models.length > 0
        ? globalCatalogState.models
        : Array.from(openrouterModelsCache.values()));

  let matched: ModelCapability | null = null;

  const aliasTarget = KNOWN_LEGACY_ALIASES[lower];
  if (aliasTarget) {
    matched = list.find((m) => m && m.id && m.id.toLowerCase() === aliasTarget.toLowerCase()) || null;
  }

  if (!matched) {
    const suffixMatches = list.filter((m) => {
      const id = String(m?.id || '').toLowerCase();
      const slash = id.indexOf('/');
      return slash > 0 && id.slice(slash + 1) === lower;
    });
    if (suffixMatches.length === 1) {
      matched = suffixMatches[0];
    }
  }

  if (!matched) {
    return {
      isLegacy: true,
      legacyId: cleanId,
      matchedModel: null,
      matchedModelId: null,
      isCompatibleWithAgent: false,
      incompatibilityReason: 'Equivalente não encontrado no catálogo ativo.',
      guidance: `O identificador legado "${cleanId}" não possui equivalente disponível no catálogo atual. Selecione manualmente um modelo compatível abaixo.`,
    };
  }

  const caps = agentCapabilities || {};
  const policy = normalizeDataPrivacyPolicy(privacyOptions?.dataPrivacyPolicy);
  const safetyRetentionValidated =
    typeof privacyOptions?.safetyRetentionValidated === 'boolean'
      ? privacyOptions.safetyRetentionValidated
      : isOpenRouterSafetyRetentionValidated();
  const reqTools = Boolean(
    caps.crm || caps.auditoria || caps.google_drive || caps.memorias || caps.agenda
  );
  const maxPrivacyOk =
    matched.maxPrivacyCompatible === true ||
    (matched.maxPrivacyCompatible == null && matched.zdrCompatible === true);
  const safetyRetentionOk =
    (matched.safetyRetentionCompatible === true || maxPrivacyOk) &&
    matched.nonTrainingProven !== false;
  const tierToolsSupported =
    policy === 'safety_retention'
      ? (matched.safetyRetentionToolsSupported ?? matched.supportsTools)
      : (matched.maxPrivacyToolsSupported ?? matched.supportsTools);

  let incompatibilityReason: string | null = null;
  if (matched.eligibleForAccount === false) {
    incompatibilityReason = `O equivalente "${matched.id}" está restrito pelas políticas da conta atual.`;
  } else if (policy === 'max_privacy' && !maxPrivacyOk) {
    incompatibilityReason = matched.safetyRetentionOnly
      ? `O equivalente "${matched.id}" requer permissão de retenção temporária de segurança (não atende Privacidade Máxima).`
      : `O equivalente "${matched.id}" não atende à política de privacidade (ZDR) exigida pela Triverus.`;
  } else if (policy === 'safety_retention' && !safetyRetentionValidated) {
    incompatibilityReason = SAFETY_RETENTION_UNAVAILABLE_MESSAGE;
  } else if (policy === 'safety_retention' && !safetyRetentionOk) {
    incompatibilityReason = `O equivalente "${matched.id}" não possui garantia de exclusão de treinamento.`;
  } else if (reqTools && tierToolsSupported !== true) {
    incompatibilityReason = matched.toolsRestrictedToNonZdr
      ? `O equivalente "${matched.id}" não oferece consulta de dados/ferramentas nos provedores compatíveis.`
      : `O equivalente "${matched.id}" não oferece suporte a consulta de dados/ferramentas exigidas por este agente.`;
  }

  const isCompatibleWithAgent = incompatibilityReason === null;
  const guidance = isCompatibleWithAgent
    ? `Modelo legado "${cleanId}" identificado. Equivalente compatível encontrado: ${matched.displayName} (${matched.id}).`
    : `Modelo legado "${cleanId}" corresponde a "${matched.id}", mas ele é incompatível com este agente: ${incompatibilityReason} Selecione um modelo compatível abaixo.`;

  return {
    isLegacy: true,
    legacyId: cleanId,
    matchedModel: matched,
    matchedModelId: matched.id,
    isCompatibleWithAgent,
    incompatibilityReason,
    guidance,
  };
}

export function setCatalogStateForTesting(state: Partial<CatalogState>): void {
  globalCatalogState = {
    ...globalCatalogState,
    ...state,
  };
  if (Array.isArray(state.models)) {
    openrouterModelsCache.clear();
    const mapped: ModelCapability[] = [];
    for (const m of state.models) {
      if (m && m.id) {
        const cap = mapOpenRouterMetadataToCapability(m);
        if (cap) {
          openrouterModelsCache.set(cap.id.toLowerCase(), cap);
          mapped.push(cap);
        }
      }
    }
    globalCatalogState.models = mapped;
  }
}
