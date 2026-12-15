import { assistantText } from './openrouterText.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

export const OPENROUTER_MANDATORY_PROVIDER_PREFERENCES = Object.freeze({
  zdr: true,
  data_collection: 'deny',
  allow_fallbacks: false,
});

export const DEFAULT_AGENT_DATA_PRIVACY_POLICY = 'max_privacy';
export const SAFETY_RETENTION_UNAVAILABLE_MESSAGE =
  'Aguardando configuração de privacidade na OpenRouter.';
export const SAFETY_RETENTION_ACK_REQUIRED_MESSAGE =
  'Confirmação explícita de administrador ativo é obrigatória para permitir retenção de segurança.';
export const SAFETY_RETENTION_ACKNOWLEDGMENT_TEXT =
  'Este modelo pode armazenar temporariamente informações enviadas pela Triverus para fins de segurança. Isso pode incluir documentos e dados financeiros de condomínios. Confirme que sua organização autoriza esse tratamento.';

function readEnvFallback(key) {
  let val = (process.env[key] || '').trim();
  if (val) return val;

  try {
    const envPath = path.join(__dirname, '.env');
    if (fs.existsSync(envPath)) {
      const content = fs.readFileSync(envPath, 'utf8');
      for (const line of content.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const idx = trimmed.indexOf('=');
        if (idx > 0) {
          const k = trimmed.slice(0, idx).trim();
          if (k === key) {
            val = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
            break;
          }
        }
      }
    }
  } catch {
    // ignore env file read failures
  }
  return val;
}

function getOpenRouterApiKey() {
  return readEnvFallback('OPENROUTER_API_KEY');
}

function getOpenRouterManagementKey() {
  return readEnvFallback('OPENROUTER_MANAGEMENT_KEY');
}

function getAppReferer() {
  return readEnvFallback('APP_URL') || 'https://triveruscondo.com';
}

export function isOpenRouterConfigured() {
  return getOpenRouterApiKey().length > 0;
}

export function normalizeDataPrivacyPolicy(raw) {
  const clean = String(raw ?? '').trim().toLowerCase();
  if (clean === 'safety_retention') return 'safety_retention';
  return 'max_privacy';
}

export function isOpenRouterSafetyRetentionValidated() {
  const val = readEnvFallback('OPENROUTER_SAFETY_RETENTION_VALIDATED');
  return val.toLowerCase() === 'true';
}

export function getOpenRouterPrivacyPolicy() {
  return {
    zdr: true,
    data_collection: 'deny',
    allow_fallbacks: false,
    external_plugins_allowed: false,
  };
}

export function getOpenRouterPrivacyCapabilities() {
  const safetyRetentionValidated = isOpenRouterSafetyRetentionValidated();
  const unavailableReason = safetyRetentionValidated ? null : SAFETY_RETENTION_UNAVAILABLE_MESSAGE;
  return {
    safetyRetentionValidated,
    safetyRetentionUnavailableReason: unavailableReason,
    defaultPolicy: 'max_privacy',
    options: {
      max_privacy: {
        id: 'max_privacy',
        label: 'Privacidade máxima',
        subtitle: 'Seus dados não ficam armazenados rotineiramente após o processamento.',
        available: true,
        requiresZdr: true,
        dataCollection: 'deny',
      },
      safety_retention: {
        id: 'safety_retention',
        label: 'Permitir retenção de segurança',
        subtitle: 'O provedor poderá armazenar temporariamente solicitações e respostas para prevenção de abusos, sem utilizá-las para treinamento.',
        available: safetyRetentionValidated,
        unavailableReason,
        requiresAdminAcknowledgment: true,
        acknowledgmentText: SAFETY_RETENTION_ACKNOWLEDGMENT_TEXT,
        dataCollection: 'deny',
        allowsTraining: false,
      },
    },
  };
}

export function isOpenRouterRouterModel(modelId) {
  const norm = String(modelId || '').trim().toLowerCase();
  if (!norm) return false;
  return (
    norm === 'openrouter/auto' ||
    norm === 'openrouter/free' ||
    norm.startsWith('openrouter/')
  );
}

let cachedCatalogSnapshot = null;
let cachedUsageSnapshot = null;

export function getCachedOpenRouterCatalog() {
  return cachedCatalogSnapshot ? cachedCatalogSnapshot.result : null;
}

export function clearOpenRouterCatalogCacheForTesting() {
  cachedCatalogSnapshot = null;
}

export function clearOpenRouterUsageCacheForTesting() {
  cachedUsageSnapshot = null;
}

export function validateOpenRouterPrivacyExecution(privacyContext) {
  const policy = normalizeDataPrivacyPolicy(privacyContext?.policy);
  if (policy === 'max_privacy') {
    return { ok: true, policy: 'max_privacy', requiresZdr: true };
  }

  if (!isOpenRouterSafetyRetentionValidated()) {
    return {
      ok: false,
      policy: 'safety_retention',
      requiresZdr: true,
      code: 'PRIVACY_POLICY_SAFETY_RETENTION_BLOCKED',
      message: SAFETY_RETENTION_UNAVAILABLE_MESSAGE,
    };
  }

  if (privacyContext?.acknowledged !== true) {
    return {
      ok: false,
      policy: 'safety_retention',
      requiresZdr: true,
      code: 'PRIVACY_POLICY_ACK_REQUIRED',
      message: SAFETY_RETENTION_ACK_REQUIRED_MESSAGE,
    };
  }

  if (
    !Array.isArray(privacyContext?.verifiedNonTrainingProviders) ||
    privacyContext.verifiedNonTrainingProviders.length === 0
  ) {
    return {
      ok: false,
      policy: 'safety_retention',
      requiresZdr: true,
      code: 'PRIVACY_POLICY_TRAINING_NOT_EXCLUDED',
      message:
        'Nenhum endpoint com exclusão comprovada de treinamento foi validado para este modelo sob retenção de segurança.',
    };
  }

  return {
    ok: true,
    policy: 'safety_retention',
    requiresZdr: privacyContext?.requiresZdr !== false,
  };
}

export function buildEnforcedProviderPreferences(callerProvider, privacyContext) {
  const safeBase = callerProvider && typeof callerProvider === 'object' ? { ...callerProvider } : {};
  const policy = normalizeDataPrivacyPolicy(privacyContext?.policy);

  if (policy === 'safety_retention') {
    const validation = validateOpenRouterPrivacyExecution(privacyContext);
    if (!validation.ok) {
      throw new Error(validation.message || SAFETY_RETENTION_UNAVAILABLE_MESSAGE);
    }

    const result = {
      ...safeBase,
      data_collection: 'deny',
      allow_fallbacks: false,
    };

    if (validation.requiresZdr) {
      result.zdr = true;
    } else {
      delete result.zdr;
    }

    const verifiedOnly = Array.isArray(privacyContext?.verifiedNonTrainingProviders)
      ? Array.from(new Set(privacyContext.verifiedNonTrainingProviders.map((p) => String(p).trim()).filter(Boolean)))
      : [];
    if (verifiedOnly.length > 0) {
      result.only = verifiedOnly;
    }
    return result;
  }

  const result = {
    ...safeBase,
    zdr: true,
    data_collection: 'deny',
    allow_fallbacks: false,
  };

  if (Array.isArray(privacyContext?.excludedSafetyRetentionProviders) && privacyContext.excludedSafetyRetentionProviders.length > 0) {
    const existingIgnore = Array.isArray(safeBase.ignore) ? safeBase.ignore.map((p) => String(p)) : [];
    const mergedIgnore = Array.from(
      new Set([
        ...existingIgnore,
        ...privacyContext.excludedSafetyRetentionProviders.map((p) => String(p).trim()).filter(Boolean),
      ])
    );
    if (mergedIgnore.length > 0) {
      result.ignore = mergedIgnore;
    }
  }

  return result;
}

function buildAuthHeaders(apiKey) {
  const headers = {
    'Content-Type': 'application/json',
    'HTTP-Referer': getAppReferer(),
    'X-Title': 'Triverus',
  };
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }
  return headers;
}

function parsePerMillionPrice(rawValue) {
  if (rawValue === null || rawValue === undefined || rawValue === '') return null;
  const num = Number(rawValue);
  if (!Number.isFinite(num) || num < 0) return null;
  return Number((num * 1_000_000).toFixed(6));
}

function extractDeveloperFromId(modelId) {
  const idx = modelId.indexOf('/');
  if (idx > 0) {
    return modelId.slice(0, idx).replace(/^~+/, '') || 'unknown';
  }
  return 'unknown';
}

export function normalizeOpenRouterModel(raw, options = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim();
  if (!id) return null;

  const arch = raw.architecture && typeof raw.architecture === 'object' ? raw.architecture : {};
  const pricing = raw.pricing && typeof raw.pricing === 'object' ? raw.pricing : {};
  const topProvider = raw.top_provider && typeof raw.top_provider === 'object' ? raw.top_provider : {};

  const inputModalities = Array.isArray(arch.input_modalities)
    ? arch.input_modalities.map((m) => String(m))
    : [];
  const outputModalities = Array.isArray(arch.output_modalities)
    ? arch.output_modalities.map((m) => String(m))
    : [];
  const modelLevelParameters = Array.isArray(raw.supported_parameters)
    ? raw.supported_parameters.map((p) => String(p))
    : [];

  const eligibleForAccount = options.eligibleUserIds ? options.eligibleUserIds.has(id) : false;
  const zdrEndpointList = options.zdrEndpointsByModelId?.get(id) || [];
  const zdrProviderSet = options.zdrProvidersByModelId ? options.zdrProvidersByModelId.get(id) : undefined;
  const zdrProviders = zdrProviderSet
    ? Array.from(zdrProviderSet)
    : Array.from(
        new Set(
          zdrEndpointList
            .map((ep) => String(ep?.provider_name || ep?.tag || 'zdr-endpoint').trim())
            .filter(Boolean)
        )
      );

  const healthyZdrEndpoints = zdrEndpointList.filter(
    (ep) => ep && (ep.status === undefined || ep.status === null || Number(ep.status) >= 0)
  );
  const effectiveZdrEndpoints = healthyZdrEndpoints.length > 0 ? healthyZdrEndpoints : zdrEndpointList;
  const zdrHealthyProviders = Array.from(
    new Set(
      effectiveZdrEndpoints
        .map((ep) => String(ep?.provider_name || ep?.tag || 'zdr-endpoint').trim())
        .filter(Boolean)
    )
  );

  const strictZdrEndpoints = effectiveZdrEndpoints.filter((ep) => ep?.safety_retention !== true);
  const safetyRetentionZdrEndpoints = effectiveZdrEndpoints.filter((ep) => ep?.safety_retention === true);

  let strictZdrProviders;
  let safetyRetentionProviders;
  if (zdrEndpointList.length === 0 && zdrProviders.length > 0) {
    strictZdrProviders = zdrProviders;
    safetyRetentionProviders = [];
  } else {
    strictZdrProviders = Array.from(
      new Set(
        strictZdrEndpoints
          .map((ep) => String(ep?.provider_name || ep?.tag || 'zdr-endpoint').trim())
          .filter(Boolean)
      )
    );
    safetyRetentionProviders = Array.from(
      new Set(
        safetyRetentionZdrEndpoints
          .map((ep) => String(ep?.provider_name || ep?.tag || 'zdr-endpoint').trim())
          .filter(Boolean)
      )
    );
  }

  const maxPrivacyCompatible = options.hasZdrIndex ? strictZdrProviders.length > 0 : null;
  const zdrCompatible = options.hasZdrIndex ? strictZdrProviders.length > 0 : null;
  const safetyRetentionOnly = Boolean(
    options.hasZdrIndex && !maxPrivacyCompatible && safetyRetentionProviders.length > 0
  );
  const safetyRetentionCompatible = options.hasZdrIndex
    ? Boolean(maxPrivacyCompatible || safetyRetentionProviders.length > 0)
    : null;
  const nonTrainingProven = Boolean(
    options.hasZdrIndex && (maxPrivacyCompatible || safetyRetentionProviders.length > 0)
  );
  const requiresZdrForSafetyRetention = Boolean(safetyRetentionProviders.length > 0);
  const privacyTier = !options.hasZdrIndex
    ? 'incompatible'
    : maxPrivacyCompatible
    ? 'max_privacy'
    : safetyRetentionOnly
    ? 'safety_retention'
    : 'incompatible';

  const hasExplicitZdrEndpointParams =
    effectiveZdrEndpoints.length > 0 &&
    effectiveZdrEndpoints.some((ep) => Array.isArray(ep?.supported_parameters));

  const modelLevelTools = modelLevelParameters.includes('tools');
  let supportsTools = modelLevelTools;
  let zdrToolsSupported = modelLevelTools;
  let maxPrivacyToolsSupported = modelLevelTools;
  let safetyRetentionToolsSupported = modelLevelTools;
  let toolsRestrictedToNonZdr = false;
  let supportedParameters = [...modelLevelParameters];

  if (options.hasZdrIndex && !maxPrivacyCompatible && !safetyRetentionOnly) {
    zdrToolsSupported = false;
    maxPrivacyToolsSupported = false;
    safetyRetentionToolsSupported = false;
    supportsTools = modelLevelTools;
  } else if (hasExplicitZdrEndpointParams) {
    const strictParamUnion = new Set();
    for (const ep of strictZdrEndpoints) {
      if (Array.isArray(ep?.supported_parameters)) {
        for (const p of ep.supported_parameters) {
          strictParamUnion.add(String(p));
        }
      }
    }
    const allZdrParamUnion = new Set();
    for (const ep of effectiveZdrEndpoints) {
      if (Array.isArray(ep?.supported_parameters)) {
        for (const p of ep.supported_parameters) {
          allZdrParamUnion.add(String(p));
        }
      }
    }

    maxPrivacyToolsSupported = strictZdrEndpoints.length > 0 ? strictParamUnion.has('tools') : false;
    safetyRetentionToolsSupported = allZdrParamUnion.has('tools');
    zdrToolsSupported = maxPrivacyToolsSupported;

    const activeTierTools = maxPrivacyCompatible
      ? maxPrivacyToolsSupported
      : safetyRetentionToolsSupported;
    supportsTools = activeTierTools;
    toolsRestrictedToNonZdr = modelLevelTools && !activeTierTools;

    if (!activeTierTools) {
      supportedParameters = modelLevelParameters.filter((p) => p !== 'tools' && p !== 'tool_choice');
    } else if (!supportedParameters.includes('tools')) {
      supportedParameters = Array.from(new Set([...supportedParameters, 'tools']));
    }
  } else if (options.hasZdrIndex && !maxPrivacyCompatible && safetyRetentionOnly) {
    maxPrivacyToolsSupported = false;
    zdrToolsSupported = false;
    safetyRetentionToolsSupported = modelLevelTools;
    supportsTools = modelLevelTools;
  }

  const supportsStructuredOutputs = hasExplicitZdrEndpointParams
    ? effectiveZdrEndpoints.some(
        (ep) =>
          Array.isArray(ep?.supported_parameters) &&
          (ep.supported_parameters.includes('structured_outputs') ||
            ep.supported_parameters.includes('response_format'))
      )
    : modelLevelParameters.includes('structured_outputs') ||
      modelLevelParameters.includes('response_format');

  const supportsReasoning = hasExplicitZdrEndpointParams
    ? effectiveZdrEndpoints.some(
        (ep) =>
          Array.isArray(ep?.supported_parameters) &&
          (ep.supported_parameters.includes('reasoning') ||
            ep.supported_parameters.includes('include_reasoning'))
      )
    : modelLevelParameters.includes('reasoning') ||
      modelLevelParameters.includes('include_reasoning');

  const contextLengthRaw = Number(raw.context_length ?? topProvider.context_length);
  const contextLength = Number.isFinite(contextLengthRaw) && contextLengthRaw > 0 ? contextLengthRaw : null;

  const maxTokensRaw = Number(topProvider.max_completion_tokens);
  const maxCompletionTokens = Number.isFinite(maxTokensRaw) && maxTokensRaw > 0 ? maxTokensRaw : null;

  const inputPerMillionUsd = parsePerMillionPrice(pricing.prompt);
  const outputPerMillionUsd = parsePerMillionPrice(pricing.completion);
  const requestNum = pricing.request !== undefined && pricing.request !== null && pricing.request !== ''
    ? Number(pricing.request)
    : 0;
  const isFree =
    id.toLowerCase().endsWith(':free') ||
    (inputPerMillionUsd === 0 && outputPerMillionUsd === 0 && (!Number.isFinite(requestNum) || requestNum === 0));
  const supportsPdfInput = inputModalities.includes('file');

  return {
    id,
    canonicalSlug: raw.canonical_slug ? String(raw.canonical_slug) : null,
    name: String(raw.name || id),
    developer: extractDeveloperFromId(id),
    description: typeof raw.description === 'string' ? raw.description : '',
    created: typeof raw.created === 'number' && Number.isFinite(raw.created) ? raw.created : null,
    contextLength,
    maxCompletionTokens,
    isModerated: typeof topProvider.is_moderated === 'boolean' ? topProvider.is_moderated : null,
    pricing: {
      prompt: pricing.prompt !== undefined ? String(pricing.prompt) : null,
      completion: pricing.completion !== undefined ? String(pricing.completion) : null,
      request: pricing.request !== undefined ? String(pricing.request) : null,
      image: pricing.image !== undefined ? String(pricing.image) : null,
      inputPerMillionUsd,
      outputPerMillionUsd,
    },
    architecture: {
      modality: typeof arch.modality === 'string' ? arch.modality : null,
      inputModalities,
      outputModalities,
      tokenizer: typeof arch.tokenizer === 'string' ? arch.tokenizer : null,
      instructType: typeof arch.instruct_type === 'string' ? arch.instruct_type : null,
    },
    inputModalities,
    outputModalities,
    supportedParameters,
    supportsTools,
    zdrToolsSupported,
    toolsRestrictedToNonZdr,
    supportsStructuredOutputs,
    supportsReasoning,
    supportsPdfInput,
    isFree,
    eligibleForAccount,
    zdrCompatible,
    zdrProviders,
    zdrHealthyProviders,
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
    privacyCompatible: eligibleForAccount && maxPrivacyCompatible !== false,
  };
}

function extractZdrModelIdFromEndpoint(ep) {
  if (!ep || typeof ep !== 'object') return null;
  if (typeof ep.model_id === 'string' && ep.model_id.includes('/')) {
    return ep.model_id.trim();
  }
  if (typeof ep.id === 'string' && ep.id.includes('/')) {
    return ep.id.trim();
  }
  if (typeof ep.name === 'string') {
    const firstPart = ep.name.split('|')[0].trim();
    if (firstPart.includes('/')) return firstPart;
  }
  if (typeof ep.model_name === 'string' && ep.model_name.includes('/')) {
    return ep.model_name.trim();
  }
  return null;
}

async function safeFetchJson(url, init = {}) {
  const timeoutMs = init.timeoutMs || 20000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = { rawText: text.slice(0, 500) };
    }

    if (!res.ok) {
      const errMsg =
        parsed?.error?.message ||
        parsed?.message ||
        `HTTP ${res.status} ao consultar ${url}`;
      return { ok: false, status: res.status, data: parsed, error: String(errMsg) };
    }

    return { ok: true, status: res.status, data: parsed };
  } catch (err) {
    const isAbort = err?.name === 'AbortError';
    return {
      ok: false,
      status: null,
      data: null,
      error: isAbort ? `Timeout (${timeoutMs}ms) ao consultar OpenRouter` : (err?.message || 'Erro de rede'),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchOpenRouterModelEndpoints(modelId, options = {}) {
  const cleanId = String(modelId || '').trim();
  const slashIdx = cleanId.indexOf('/');
  if (slashIdx <= 0) return [];
  const author = cleanId.slice(0, slashIdx);
  const slug = cleanId.slice(slashIdx + 1).split(':')[0];
  if (!author || !slug) return [];

  const apiKey = getOpenRouterApiKey();
  const headers = buildAuthHeaders(apiKey || undefined);
  const res = await safeFetchJson(
    `${OPENROUTER_BASE_URL}/models/${encodeURIComponent(author)}/${encodeURIComponent(slug)}/endpoints`,
    { method: 'GET', headers, timeoutMs: options.timeoutMs || 4000 }
  );
  if (!res.ok || !Array.isArray(res.data?.data?.endpoints)) return [];
  return res.data.data.endpoints;
}

function buildFreeModelsBreakdown(models) {
  const nonRouterFree = models.filter((m) => m.isFree && !isOpenRouterRouterModel(m.id));
  const totalFreeInCatalog = nonRouterFree.length;
  const eligibleInAccount = nonRouterFree.filter((m) => m.eligibleForAccount).length;
  const zdrCompatible = nonRouterFree.filter((m) => m.zdrCompatible === true).length;
  const zdrAndTools = nonRouterFree.filter(
    (m) => m.eligibleForAccount && m.zdrCompatible === true && m.supportsTools
  ).length;
  const excludedNonZdr = nonRouterFree.filter((m) => m.zdrCompatible !== true).length;
  const excludedNotInAccount = nonRouterFree.filter(
    (m) => m.zdrCompatible === true && !m.eligibleForAccount
  ).length;
  const excludedNoTools = nonRouterFree.filter(
    (m) => m.eligibleForAccount && m.zdrCompatible === true && !m.supportsTools
  ).length;

  let explanation = '';
  if (totalFreeInCatalog === 0) {
    explanation = 'Nenhum modelo gratuito disponível no catálogo atual.';
  } else {
    const parts = [];
    if (excludedNonZdr > 0) parts.push(`${excludedNonZdr} sem privacidade zero-retenção (ZDR)`);
    if (excludedNotInAccount > 0) parts.push(`${excludedNotInAccount} bloqueado(s) pelas políticas da conta`);
    if (excludedNoTools > 0) parts.push(`${excludedNoTools} sem suporte a consulta de dados/ferramentas`);
    explanation =
      parts.length > 0
        ? `De ${totalFreeInCatalog} modelo(s) gratuito(s), ${zdrAndTools} atende(m) privacidade e ferramentas (${parts.join('; ')}).`
        : `${zdrAndTools} de ${totalFreeInCatalog} modelo(s) gratuito(s) atende(m) privacidade e ferramentas.`;
  }

  return {
    totalFreeInCatalog,
    eligibleInAccount,
    zdrCompatible,
    zdrAndTools,
    excludedNonZdr,
    excludedNotInAccount,
    excludedNoTools,
    explanation,
  };
}

export async function fetchOpenRouterCatalog(options = {}) {
  const apiKey = getOpenRouterApiKey();
  const fetchedAt = new Date().toISOString();
  const timeoutMs = options.timeoutMs || 20000;
  const privacyPolicy = getOpenRouterPrivacyPolicy();

  if (!apiKey) {
    return {
      ok: false,
      fetchedAt,
      keyConfigured: false,
      keyRecognized: false,
      generalCount: 0,
      eligibleUserCount: 0,
      zdrEndpointsCount: 0,
      zdrCompatibleModelsCount: 0,
      models: [],
      eligibleModels: [],
      privacyPolicy,
      endpointsChecked: {
        generalModels: { ok: false, status: null, count: 0, error: 'Não consultado (OPENROUTER_API_KEY ausente)' },
        userModels: { ok: false, status: null, count: 0, error: 'OPENROUTER_API_KEY ausente no servidor' },
        zdrEndpoints: { ok: false, status: null, count: 0, error: 'Não consultado' },
      },
      error: 'OPENROUTER_API_KEY não configurada no servidor.',
    };
  }

  const headers = buildAuthHeaders(apiKey);

  const [generalRes, userRes, zdrRes] = await Promise.all([
    safeFetchJson(`${OPENROUTER_BASE_URL}/models`, { method: 'GET', headers, timeoutMs }),
    safeFetchJson(`${OPENROUTER_BASE_URL}/models/user`, { method: 'GET', headers, timeoutMs }),
    safeFetchJson(`${OPENROUTER_BASE_URL}/endpoints/zdr`, { method: 'GET', headers, timeoutMs }),
  ]);

  const generalRawList = Array.isArray(generalRes.data?.data) ? generalRes.data.data : [];
  const userRawList = Array.isArray(userRes.data?.data) ? userRes.data.data : [];
  const zdrRawList = Array.isArray(zdrRes.data?.data) ? zdrRes.data.data : [];

  const eligibleUserIds = new Set();
  for (const item of userRawList) {
    if (item && item.id) {
      eligibleUserIds.add(String(item.id).trim());
    }
  }

  const nameToIdMap = new Map();
  for (const item of generalRawList) {
    if (item?.id && item?.name) {
      nameToIdMap.set(String(item.name).trim().toLowerCase(), String(item.id).trim());
    }
  }
  for (const item of userRawList) {
    if (item?.id && item?.name) {
      nameToIdMap.set(String(item.name).trim().toLowerCase(), String(item.id).trim());
    }
  }

  const zdrProvidersByModelId = new Map();
  const zdrEndpointsByModelId = new Map();
  for (const ep of zdrRawList) {
    let modelId = extractZdrModelIdFromEndpoint(ep);
    if (!modelId && typeof ep?.model_name === 'string') {
      modelId = nameToIdMap.get(ep.model_name.trim().toLowerCase()) || null;
    }
    if (!modelId && typeof ep?.name === 'string') {
      const parts = ep.name.split('|').map((s) => s.trim());
      for (const p of parts) {
        const matched = nameToIdMap.get(p.toLowerCase());
        if (matched) {
          modelId = matched;
          break;
        }
      }
    }
    if (modelId) {
      if (!zdrProvidersByModelId.has(modelId)) {
        zdrProvidersByModelId.set(modelId, new Set());
      }
      if (!zdrEndpointsByModelId.has(modelId)) {
        zdrEndpointsByModelId.set(modelId, []);
      }
      const provName = String(ep.provider_name || ep.tag || 'zdr-endpoint').trim();
      zdrProvidersByModelId.get(modelId).add(provName);
      zdrEndpointsByModelId.get(modelId).push(ep);
    }
  }

  const hasZdrIndex = zdrRes.ok && zdrRawList.length > 0;
  const mergedRawById = new Map();
  for (const item of generalRawList) {
    if (item?.id) mergedRawById.set(String(item.id).trim(), item);
  }
  for (const item of userRawList) {
    if (item?.id && !mergedRawById.has(String(item.id).trim())) {
      mergedRawById.set(String(item.id).trim(), item);
    }
  }

  if (hasZdrIndex && options.verifyDiscrepantEndpoints !== false) {
    const discrepantIds = [];
    for (const [id, rawItem] of mergedRawById.entries()) {
      const modelTools = Array.isArray(rawItem?.supported_parameters) && rawItem.supported_parameters.includes('tools');
      if (!modelTools) continue;
      const eps = zdrEndpointsByModelId.get(id) || [];
      const hasParams = eps.some((ep) => Array.isArray(ep?.supported_parameters));
      if (!hasParams) continue;
      const activeEps = eps.filter((ep) => ep?.status === undefined || ep?.status === null || Number(ep.status) >= 0);
      const targetEps = activeEps.length > 0 ? activeEps : eps;
      const anyZdrTools = targetEps.some((ep) => Array.isArray(ep?.supported_parameters) && ep.supported_parameters.includes('tools'));
      if (!anyZdrTools) {
        discrepantIds.push(id);
        if (discrepantIds.length >= 5) break;
      }
    }

    if (discrepantIds.length > 0) {
      await Promise.all(
        discrepantIds.map(async (id) => {
          try {
            const perModelEps = await fetchOpenRouterModelEndpoints(id, { timeoutMs: 3500 });
            if (perModelEps.length === 0) return;
            const currentZdrEps = zdrEndpointsByModelId.get(id) || [];
            const zdrTags = new Set(
              currentZdrEps.map((e) => String(e?.tag || e?.provider_name || '').toLowerCase()).filter(Boolean)
            );
            for (const pEp of perModelEps) {
              const pTag = String(pEp?.tag || pEp?.provider_name || '').toLowerCase();
              if (!zdrTags.has(pTag)) continue;
              const match = currentZdrEps.find(
                (z) => String(z?.tag || z?.provider_name || '').toLowerCase() === pTag
              );
              if (match && Array.isArray(pEp?.supported_parameters)) {
                match.supported_parameters = pEp.supported_parameters;
                if (pEp.status !== undefined) match.status = pEp.status;
              }
            }
          } catch {}
        })
      );
    }
  }

  const models = [];
  for (const rawItem of mergedRawById.values()) {
    const normalized = normalizeOpenRouterModel(rawItem, {
      eligibleUserIds,
      zdrProvidersByModelId,
      zdrEndpointsByModelId,
      hasZdrIndex,
    });
    if (normalized) {
      models.push(normalized);
    }
  }

  const eligibleModels = models.filter((m) => m.eligibleForAccount);
  const freeModelsBreakdown = buildFreeModelsBreakdown(models);
  const keyRecognized = userRes.ok && userRes.status === 200;
  const overallOk = generalRes.ok || userRes.ok;

  const errorMessages = [];
  if (!userRes.ok && userRes.error) errorMessages.push(`/models/user: ${userRes.error}`);
  if (!generalRes.ok && generalRes.error) errorMessages.push(`/models: ${generalRes.error}`);

  const catalogResult = {
    ok: overallOk && keyRecognized,
    fetchedAt,
    keyConfigured: true,
    keyRecognized,
    generalCount: generalRawList.length,
    eligibleUserCount: eligibleModels.length,
    zdrEndpointsCount: zdrRawList.length,
    zdrCompatibleModelsCount: models.filter((m) => m.zdrCompatible === true).length,
    models,
    eligibleModels,
    freeModelsBreakdown,
    privacyPolicy,
    endpointsChecked: {
      generalModels: {
        ok: generalRes.ok,
        status: generalRes.status,
        count: generalRawList.length,
        error: generalRes.error,
      },
      userModels: {
        ok: userRes.ok,
        status: userRes.status,
        count: userRawList.length,
        error: userRes.error,
      },
      zdrEndpoints: {
        ok: zdrRes.ok,
        status: zdrRes.status,
        count: zdrRawList.length,
        error: zdrRes.error,
      },
    },
    error: errorMessages.length > 0 ? errorMessages.join(' | ') : undefined,
  };

  if (catalogResult.ok) {
    cachedCatalogSnapshot = { result: catalogResult, cachedAt: Date.now() };
  }

  return catalogResult;
}

const USAGE_CACHE_TTL_MS = 60 * 1000;
const OPENROUTER_BILLING_URL = 'https://openrouter.ai/settings/credits';

function toFiniteNumOrNull(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

export async function fetchOpenRouterAccountUsage(options = {}) {
  if (
    !options.forceRefresh &&
    cachedUsageSnapshot &&
    Date.now() - cachedUsageSnapshot.cachedAt <= USAGE_CACHE_TTL_MS
  ) {
    return {
      ...cachedUsageSnapshot.result,
      cached: true,
    };
  }

  const fetchedAt = new Date().toISOString();
  const apiKey = getOpenRouterApiKey();
  const managementKey = getOpenRouterManagementKey();
  const timeoutMs = options.timeoutMs || 10000;

  if (!apiKey) {
    return {
      ok: false,
      fetchedAt,
      cached: false,
      keyConfigured: false,
      keyUsage: null,
      credits: null,
      billingUrl: OPENROUTER_BILLING_URL,
      error: 'OPENROUTER_API_KEY não configurada no servidor.',
    };
  }

  const keyRes = await safeFetchJson(`${OPENROUTER_BASE_URL}/key`, {
    method: 'GET',
    headers: buildAuthHeaders(apiKey),
    timeoutMs,
  });

  if (!keyRes.ok || !keyRes.data?.data) {
    return {
      ok: false,
      fetchedAt,
      cached: false,
      keyConfigured: true,
      keyUsage: null,
      credits: null,
      billingUrl: OPENROUTER_BILLING_URL,
      error: keyRes.error || 'Não foi possível consultar o consumo da chave na OpenRouter.',
    };
  }

  const d = keyRes.data.data;
  const keyUsage = {
    label: typeof d.label === 'string' && d.label.trim() ? d.label.trim() : null,
    usageMonthlyUsd: toFiniteNumOrNull(d.usage_monthly),
    usageDailyUsd: toFiniteNumOrNull(d.usage_daily),
    usageWeeklyUsd: toFiniteNumOrNull(d.usage_weekly),
    usageTotalUsd: toFiniteNumOrNull(d.usage),
    limitUsd: toFiniteNumOrNull(d.limit),
    limitRemainingUsd: toFiniteNumOrNull(d.limit_remaining),
    limitReset: typeof d.limit_reset === 'string' && d.limit_reset.trim() ? d.limit_reset.trim() : null,
    isFreeTier: typeof d.is_free_tier === 'boolean' ? d.is_free_tier : null,
  };

  let credits = {
    available: false,
    totalCreditsUsd: null,
    totalUsageUsd: null,
    remainingCreditsUsd: null,
    reason: 'management_key_not_configured',
  };

  if (managementKey) {
    const creditsRes = await safeFetchJson(`${OPENROUTER_BASE_URL}/credits`, {
      method: 'GET',
      headers: buildAuthHeaders(managementKey),
      timeoutMs,
    });
    if (creditsRes.ok && creditsRes.data?.data) {
      const totalCredits = toFiniteNumOrNull(creditsRes.data.data.total_credits);
      const totalUsage = toFiniteNumOrNull(creditsRes.data.data.total_usage);
      const remaining =
        totalCredits !== null && totalUsage !== null
          ? Number((totalCredits - totalUsage).toFixed(6))
          : null;
      credits = {
        available: true,
        totalCreditsUsd: totalCredits,
        totalUsageUsd: totalUsage,
        remainingCreditsUsd: remaining,
      };
    } else {
      credits = {
        available: false,
        totalCreditsUsd: null,
        totalUsageUsd: null,
        remainingCreditsUsd: null,
        reason: creditsRes.error || 'Falha ao consultar créditos totais da conta.',
      };
    }
  }

  const result = {
    ok: true,
    fetchedAt,
    cached: false,
    keyConfigured: true,
    keyUsage,
    credits,
    billingUrl: OPENROUTER_BILLING_URL,
  };

  cachedUsageSnapshot = { result, cachedAt: Date.now() };
  return result;
}

export async function getOrFetchOpenRouterCatalog(maxAgeMs = 5 * 60 * 1000) {
  if (cachedCatalogSnapshot && Date.now() - cachedCatalogSnapshot.cachedAt <= maxAgeMs) {
    return cachedCatalogSnapshot.result;
  }
  return fetchOpenRouterCatalog();
}

export async function createOpenRouterChatCompletion(options) {
  const startMs = Date.now();
  const modelRequested = String(options?.model || '').trim();
  const requestedPolicy = normalizeDataPrivacyPolicy(options?.privacy?.policy);
  const privacyValidation = validateOpenRouterPrivacyExecution(options?.privacy);
  const privacyEnforced = {
    policy: requestedPolicy,
    zdr: privacyValidation.requiresZdr,
    data_collection: 'deny',
    allow_fallbacks: false,
    externalPluginsBlocked: true,
    ...(requestedPolicy === 'safety_retention'
      ? { safetyRetentionAcknowledged: options?.privacy?.acknowledged === true }
      : {}),
  };

  if (!privacyValidation.ok) {
    return {
      ok: false,
      httpStatus: 403,
      id: null,
      modelRequested,
      modelUsed: null,
      providerUsed: null,
      content: '',
      finishReason: null,
      toolCalls: [],
      usage: null,
      latencyMs: Date.now() - startMs,
      privacyEnforced,
      error: {
        code: privacyValidation.code || 'PRIVACY_POLICY_SAFETY_RETENTION_BLOCKED',
        type: 'privacy_policy_violation',
        message: privacyValidation.message || SAFETY_RETENTION_UNAVAILABLE_MESSAGE,
      },
    };
  }

  const apiKey = getOpenRouterApiKey();
  if (!apiKey) {
    return {
      ok: false,
      httpStatus: 500,
      id: null,
      modelRequested,
      modelUsed: null,
      providerUsed: null,
      content: '',
      finishReason: null,
      toolCalls: [],
      usage: null,
      latencyMs: Date.now() - startMs,
      privacyEnforced,
      error: {
        code: 'missing_api_key',
        type: 'configuration_error',
        message: 'OPENROUTER_API_KEY não configurada no servidor.',
      },
    };
  }

  if (!modelRequested) {
    return {
      ok: false,
      httpStatus: 400,
      id: null,
      modelRequested: '',
      modelUsed: null,
      providerUsed: null,
      content: '',
      finishReason: null,
      toolCalls: [],
      usage: null,
      latencyMs: Date.now() - startMs,
      privacyEnforced,
      error: {
        code: 'missing_model',
        type: 'validation_error',
        message: 'O ID canônico do modelo OpenRouter é obrigatório.',
      },
    };
  }

  if (isOpenRouterRouterModel(modelRequested)) {
    return {
      ok: false,
      httpStatus: 403,
      id: null,
      modelRequested,
      modelUsed: null,
      providerUsed: null,
      content: '',
      finishReason: null,
      toolCalls: [],
      usage: null,
      latencyMs: Date.now() - startMs,
      privacyEnforced,
      error: {
        code: 'OPENROUTER_ROUTER_FORBIDDEN',
        type: 'validation_error',
        message: `O modelo "${modelRequested}" é um roteador automático e não pode ser usado na Triverus. Selecione um modelo explícito.`,
      },
    };
  }

  if (Array.isArray(options?.plugins) && options.plugins.length > 0) {
    return {
      ok: false,
      httpStatus: 403,
      id: null,
      modelRequested,
      modelUsed: null,
      providerUsed: null,
      content: '',
      finishReason: null,
      toolCalls: [],
      usage: null,
      latencyMs: Date.now() - startMs,
      privacyEnforced,
      error: {
        code: 'OPENROUTER_EXTERNAL_PLUGINS_FORBIDDEN',
        type: 'privacy_policy_violation',
        message: 'Plugins externos e OCR terceirizado na OpenRouter estão bloqueados pela política de privacidade da Triverus.',
      },
    };
  }

  const enforcedProvider = buildEnforcedProviderPreferences(options?.provider, options?.privacy);

  const payload = {
    model: modelRequested,
    messages: options?.messages || [],
    provider: enforcedProvider,
  };

  if (options?.lowReasoning === true) payload.reasoning = { effort: 'low' };
  if (typeof options?.temperature === 'number') payload.temperature = options.temperature;
  if (typeof options?.max_tokens === 'number') payload.max_tokens = options.max_tokens;
  if (typeof options?.top_p === 'number') payload.top_p = options.top_p;
  if (Array.isArray(options?.tools) && options.tools.length > 0) payload.tools = options.tools;
  if (options?.tool_choice !== undefined) payload.tool_choice = options.tool_choice;
  if (options?.response_format !== undefined) payload.response_format = options.response_format;
  if (options?.user) payload.user = options.user;

  const timeoutMs = options?.timeoutMs || 30000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: buildAuthHeaders(apiKey),
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    const rawText = await res.text();
    let data = null;
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch {
      data = { rawText: rawText.slice(0, 500) };
    }

    const latencyMs = Date.now() - startMs;

    if (!res.ok || data?.error) {
      const errObj = data?.error && typeof data.error === 'object' ? data.error : {};
      const errMessage = String(errObj.message || data?.message || `Erro HTTP ${res.status} da OpenRouter`);
      const errCode = errObj.code ?? res.status;

      let errType = 'openrouter_api_error';
      if (res.status === 401) errType = 'authentication_error';
      else if (res.status === 402) errType = 'insufficient_credits';
      else if (res.status === 403) errType = 'policy_or_permission_denied';
      else if (res.status === 404) errType = 'model_or_zdr_endpoint_unavailable';
      else if (res.status === 429) errType = 'rate_limit_exceeded';

      return {
        ok: false,
        httpStatus: res.status,
        id: data?.id || null,
        modelRequested,
        modelUsed: data?.model ? String(data.model) : null,
        providerUsed: data?.provider ? String(data.provider) : null,
        content: '',
        finishReason: null,
        toolCalls: [],
        usage: null,
        latencyMs,
        privacyEnforced,
        error: {
          code: errCode,
          type: errType,
          message: errMessage,
          metadata: errObj.metadata,
        },
      };
    }

    const firstChoice = Array.isArray(data?.choices) ? data.choices[0] : null;
    const message = firstChoice?.message || {};
    const content = assistantText(message.content);
    const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];

    const usage =
      data?.usage && typeof data.usage === 'object'
        ? {
            ...data.usage,
            prompt_tokens: Number(data.usage.prompt_tokens || 0),
            completion_tokens: Number(data.usage.completion_tokens || 0),
            total_tokens: Number(data.usage.total_tokens || 0),
            ...(typeof data.usage.cost === 'number' ? { cost: data.usage.cost } : {}),
          }
        : null;

    const modelUsed = data?.model ? String(data.model) : null;
    const providerUsed = data?.provider ? String(data.provider) : null;

    console.log('[OpenRouter Inference]', {
      modelRequested,
      modelUsed: modelUsed || modelRequested,
      providerUsed,
      promptTokens: usage?.prompt_tokens ?? null,
      completionTokens: usage?.completion_tokens ?? null,
      totalTokens: usage?.total_tokens ?? null,
      costUsd: usage?.cost ?? null,
      latencyMs,
      policy: requestedPolicy,
      zdr: privacyEnforced.zdr,
    });

    return {
      ok: true,
      httpStatus: res.status,
      id: data?.id ? String(data.id) : null,
      modelRequested,
      modelUsed,
      providerUsed,
      content,
      finishReason: firstChoice?.finish_reason ? String(firstChoice.finish_reason) : null,
      toolCalls,
      usage,
      latencyMs,
      privacyEnforced,
    };
  } catch (err) {
    const isAbort = err?.name === 'AbortError';
    return {
      ok: false,
      httpStatus: isAbort ? 504 : 502,
      id: null,
      modelRequested,
      modelUsed: null,
      providerUsed: null,
      content: '',
      finishReason: null,
      toolCalls: [],
      usage: null,
      latencyMs: Date.now() - startMs,
      privacyEnforced,
      error: {
        code: isAbort ? 'timeout' : 'network_error',
        type: isAbort ? 'timeout_error' : 'network_error',
        message: isAbort
          ? `Timeout (${timeoutMs}ms) ao aguardar resposta da OpenRouter.`
          : String(err?.message || 'Falha de comunicação de rede com a OpenRouter.'),
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

function selectPreferredTestModel(catalog, explicitModel) {
  if (explicitModel && explicitModel.trim()) {
    return explicitModel.trim();
  }

  const eligibleTextModels = catalog.eligibleModels.filter((m) => {
    const inputs = m.inputModalities || [];
    const outputs = m.outputModalities || [];
    const isTextCapable =
      (inputs.length === 0 || inputs.includes('text')) &&
      (outputs.length === 0 || outputs.includes('text'));
    return isTextCapable && !m.id.includes(':free');
  });

  const zdrEligible = eligibleTextModels.filter((m) => m.zdrCompatible === true);
  const pool = zdrEligible.length > 0 ? zdrEligible : eligibleTextModels;

  if (pool.length === 0) {
    return catalog.eligibleModels[0]?.id || null;
  }

  const sorted = [...pool].sort((a, b) => {
    const aCost = (a.pricing.inputPerMillionUsd ?? 9999) + (a.pricing.outputPerMillionUsd ?? 9999);
    const bCost = (b.pricing.inputPerMillionUsd ?? 9999) + (b.pricing.outputPerMillionUsd ?? 9999);
    return aCost - bCost;
  });

  const preferredOrder = [
    'openai/gpt-4o-mini',
    'openai/gpt-4.1-mini',
    'google/gemini-2.5-flash',
    'anthropic/claude-3.5-haiku',
    'anthropic/claude-3-haiku',
  ];
  for (const pref of preferredOrder) {
    const found = pool.find((m) => m.id === pref);
    if (found) return found.id;
  }

  return sorted[0]?.id || null;
}

export async function testOpenRouterConnection(options = {}) {
  const testedAt = new Date().toISOString();
  const catalog = await fetchOpenRouterCatalog();

  const catalogSummary = {
    generalCount: catalog.generalCount,
    eligibleUserCount: catalog.eligibleUserCount,
    zdrEndpointsCount: catalog.zdrEndpointsCount,
    zdrCompatibleModelsCount: catalog.zdrCompatibleModelsCount,
    sampleEligibleIds: catalog.eligibleModels.slice(0, 15).map((m) => m.id),
    error: catalog.error,
  };

  if (!catalog.keyConfigured || !catalog.keyRecognized) {
    return {
      ok: false,
      testedAt,
      keyConfigured: catalog.keyConfigured,
      keyRecognized: catalog.keyRecognized,
      catalog: catalogSummary,
      completion: {
        executed: false,
        ok: false,
        httpStatus: catalog.endpointsChecked.userModels.status,
        modelRequested: options.model || null,
        modelUsed: null,
        providerUsed: null,
        responseText: null,
        finishReason: null,
        usage: null,
        latencyMs: null,
        privacyEnforced: {
          zdr: true,
          data_collection: 'deny',
          allow_fallbacks: false,
          externalPluginsBlocked: true,
        },
        error: {
          code: 'key_not_recognized',
          type: 'authentication_error',
          message: catalog.error || 'Chave OPENROUTER_API_KEY não reconhecida.',
        },
      },
    };
  }

  const chosenModel = selectPreferredTestModel(catalog, options.model);
  if (!chosenModel) {
    return {
      ok: false,
      testedAt,
      keyConfigured: true,
      keyRecognized: true,
      catalog: catalogSummary,
      completion: {
        executed: false,
        ok: false,
        httpStatus: null,
        modelRequested: null,
        modelUsed: null,
        providerUsed: null,
        responseText: null,
        finishReason: null,
        usage: null,
        latencyMs: null,
        privacyEnforced: {
          zdr: true,
          data_collection: 'deny',
          allow_fallbacks: false,
          externalPluginsBlocked: true,
        },
        error: {
          code: 'no_eligible_model',
          type: 'catalog_error',
          message: 'Nenhum modelo elegível encontrado em /api/v1/models/user para as políticas atuais da conta.',
        },
      },
    };
  }

  const completionResult = await createOpenRouterChatCompletion({
    model: chosenModel,
    messages: [
      {
        role: 'system',
        content: 'Você está respondendo a um teste técnico automatizado sem dados reais de clientes. Responda de forma objetiva.',
      },
      {
        role: 'user',
        content: 'Teste de conexão Triverus (dados fictícios: Condomínio Exemplo Alpha). Responda apenas: OK_TRIVERUS',
      },
    ],
    max_tokens: 20,
    temperature: 0,
  });

  let errorHandlingCheck;
  if (options.verifyErrorHandling) {
    const errRes = await createOpenRouterChatCompletion({
      model: 'triverus-nonexistent/invalid-model-check',
      messages: [{ role: 'user', content: 'Test error handling' }],
      max_tokens: 5,
    });
    errorHandlingCheck = {
      testedInvalidModel: true,
      handledCleanly: !errRes.ok && Boolean(errRes.error?.message),
      httpStatus: errRes.httpStatus,
      errorType: errRes.error?.type || null,
      errorMessage: errRes.error?.message || null,
    };
  }

  return {
    ok: catalog.keyRecognized && completionResult.ok,
    testedAt,
    keyConfigured: true,
    keyRecognized: true,
    catalog: catalogSummary,
    completion: {
      executed: true,
      ok: completionResult.ok,
      httpStatus: completionResult.httpStatus,
      modelRequested: completionResult.modelRequested,
      modelUsed: completionResult.modelUsed,
      providerUsed: completionResult.providerUsed,
      responseText: completionResult.content || null,
      finishReason: completionResult.finishReason,
      usage: completionResult.usage,
      latencyMs: completionResult.latencyMs,
      privacyEnforced: completionResult.privacyEnforced,
      error: completionResult.error,
    },
    errorHandlingCheck,
  };
}
