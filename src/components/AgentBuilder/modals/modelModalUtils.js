const KNOWN_LEGACY_ALIASES = {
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

const DEVELOPER_KEY_ALIASES = {
  openai: { key: 'openai', label: 'OpenAI', shortLabel: 'OpenAI', priority: 100 },
  google: { key: 'google', label: 'Google (Gemini)', shortLabel: 'Google', priority: 95 },
  anthropic: { key: 'anthropic', label: 'Anthropic', shortLabel: 'Anthropic', priority: 90 },
  'meta-llama': { key: 'meta', label: 'Meta', shortLabel: 'Meta', priority: 85 },
  meta: { key: 'meta', label: 'Meta', shortLabel: 'Meta', priority: 85 },
  deepseek: { key: 'deepseek', label: 'DeepSeek', shortLabel: 'DeepSeek', priority: 80 },
  mistralai: { key: 'mistral', label: 'Mistral AI', shortLabel: 'Mistral AI', priority: 75 },
  mistral: { key: 'mistral', label: 'Mistral AI', shortLabel: 'Mistral AI', priority: 75 },
  qwen: { key: 'qwen', label: 'Qwen', shortLabel: 'Qwen', priority: 70 },
  'x-ai': { key: 'xai', label: 'xAI', shortLabel: 'xAI', priority: 65 },
  xai: { key: 'xai', label: 'xAI', shortLabel: 'xAI', priority: 65 },
};

const SUPPORTED_LOGO_KEYS = new Set([
  'openai',
  'google',
  'anthropic',
  'meta',
  'deepseek',
  'mistral',
  'qwen',
  'xai',
]);

export const COST_SPEC_TOOLTIPS = {
  developer: {
    title: 'Desenvolvedora',
    content: 'Empresa ou laboratório responsável por criar e treinar este modelo de inteligência artificial (como OpenAI, Google, Anthropic ou Meta).',
  },
  tokens: {
    title: 'O que são tokens?',
    content: 'Tokens são pequenas partes de palavras usadas para medir o tamanho dos textos enviados e das respostas geradas. Em média, 1 milhão de tokens equivale a cerca de 750 mil palavras.',
    secondaryText: 'Os valores exibidos representam o custo estimado para processar 1 milhão de tokens.',
  },
  inputPrice: {
    title: 'Preço de entrada (leitura)',
    content: 'Valor cobrado por cada 1 milhão de tokens que você envia ao agente, incluindo instruções, mensagens da conversa e trechos de documentos consultados.',
  },
  outputPrice: {
    title: 'Preço de saída (resposta)',
    content: 'Valor cobrado por cada 1 milhão de tokens gerados pelo agente na resposta entregue ao usuário.',
  },
  contextWindow: {
    title: 'Janela de contexto',
    content: 'Limite máximo de informação que o modelo consegue analisar ao mesmo tempo em uma conversa, somando instruções, histórico e dados consultados.',
  },
  dataTools: {
    title: 'Consulta de dados e ações',
    content: 'Indica se o modelo consegue consultar o CRM, agenda, memórias e buscar documentos da Auditoria usando ferramentas internas da Triverus.',
    secondaryText: 'Agentes com CRM ou Auditoria ativos exigem um modelo com essa capacidade garantida nos provedores privados.',
  },
  auditoriaDocs: {
    title: 'Leitura na Auditoria e PDFs',
    content: 'A Auditoria lê documentos em texto indexados para qualquer modelo com consulta de dados. Modelos com leitura visual direta também analisam páginas enviadas como imagem/PDF nativo.',
    secondaryText: 'PDFs digitalizados sem texto selecionável dependem de modelos com visão ou OCR prévio.',
  },
  privacyZdr: {
    title: 'Privacidade dos dados',
    content: 'A Triverus separa os modelos entre "Privacidade máxima" (zero retenção rotineira) e "Permitir retenção de segurança" (apenas armazenamento temporário anti-abuso, nunca treinamento).',
    secondaryText: 'Nenhum modelo autorizado na Triverus permite uso dos dados para treinamento de IA.',
  },
  availability: {
    title: 'Disponibilidade na conta',
    content: 'Informa se este modelo está liberado para seleção imediata de acordo com o nível de privacidade configurado no agente e as validações ativas da conta.',
  },
};

export function normalizeDeveloperInfo(developerSlug, developerName, modelId) {
  const idPrefix = typeof modelId === 'string' && modelId.includes('/')
    ? modelId.slice(0, modelId.indexOf('/')).toLowerCase().trim().replace(/^~+/, '')
    : '';
  const slugLower = String(developerSlug || idPrefix || '')
    .toLowerCase()
    .trim()
    .replace(/^~+/, '');
  const nameClean = String(developerName || '').trim().replace(/^~+/, '');

  if (slugLower && DEVELOPER_KEY_ALIASES[slugLower]) {
    const info = DEVELOPER_KEY_ALIASES[slugLower];
    return {
      key: info.key,
      label: info.label,
      shortLabel: info.shortLabel,
      priority: info.priority,
    };
  }

  const nameLower = nameClean.toLowerCase();
  for (const [alias, info] of Object.entries(DEVELOPER_KEY_ALIASES)) {
    if (nameLower === alias || nameLower === info.label.toLowerCase() || nameLower === info.shortLabel.toLowerCase()) {
      return {
        key: info.key,
        label: info.label,
        shortLabel: info.shortLabel,
        priority: info.priority,
      };
    }
  }

  const fallbackKey = slugLower || nameLower.replace(/[^a-z0-9]+/g, '-') || 'other';
  const fallbackLabel = nameClean || (slugLower ? slugLower.charAt(0).toUpperCase() + slugLower.slice(1) : 'Outras');
  return {
    key: fallbackKey,
    label: fallbackLabel,
    shortLabel: fallbackLabel,
    priority: 10,
  };
}

export function getDeveloperLogoKey(developerSlug, developerName, modelId) {
  const info = normalizeDeveloperInfo(developerSlug, developerName, modelId);
  return SUPPORTED_LOGO_KEYS.has(info.key) ? info.key : 'fallback';
}

export function getDeveloperMonogram(developer) {
  const clean = String(developer || 'IA').trim();
  const words = clean.split(/[\s\-/]+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase() || 'IA';
}

export function getModelPrivacyTier(model) {
  if (!model || typeof model !== 'object' || model.eligibleForAccount === false) {
    return 'incompatible';
  }
  const maxPrivacyOk =
    model.maxPrivacyCompatible === true ||
    (model.maxPrivacyCompatible == null && model.zdrCompatible === true && model.safetyRetentionOnly !== true);
  if (maxPrivacyOk) {
    return 'max_privacy_compatible';
  }
  const safetyRetentionOk =
    model.nonTrainingProven !== false &&
    (model.safetyRetentionCompatible === true || model.safetyRetentionOnly === true);
  if (safetyRetentionOk) {
    return 'safety_retention_required';
  }
  return 'incompatible';
}

export function evaluateModelCompatibility(
  model,
  agentCapabilities = {},
  privacyOptions = {}
) {
  const privacyPolicy = privacyOptions?.privacyPolicy === 'safety_retention' ? 'safety_retention' : 'max_privacy';
  const safetyRetentionValidated = Boolean(privacyOptions?.safetyRetentionValidated);
  const dataPrivacyAcknowledged = Boolean(privacyOptions?.dataPrivacyAcknowledged);

  if (!model || typeof model !== 'object') {
    return {
      isCompatible: false,
      tier: 'incompatible',
      requiresSafetyRetention: false,
      reason: 'Modelo inválido ou indisponível.',
    };
  }

  if (model.eligibleForAccount === false) {
    return {
      isCompatible: false,
      tier: 'incompatible',
      requiresSafetyRetention: false,
      reason: model.ineligibilityReason || 'Indisponível pelas regras desta conta.',
    };
  }

  const tier = getModelPrivacyTier(model);
  const caps = agentCapabilities || {};
  const reqTools = Boolean(
    caps.crm || caps.auditoria || caps.google_drive || caps.memorias || caps.agenda
  );

  if (privacyPolicy === 'max_privacy') {
    if (tier === 'safety_retention_required') {
      return {
        isCompatible: false,
        tier,
        requiresSafetyRetention: true,
        reason: safetyRetentionValidated
          ? 'Requer "Permitir retenção de segurança". O provedor aplica retenção temporária anti-abuso (sem treinamento).'
          : 'Requer "Permitir retenção de segurança" (Aguardando configuração de privacidade na OpenRouter).',
      };
    }

    if (tier !== 'max_privacy_compatible') {
      return {
        isCompatible: false,
        tier,
        requiresSafetyRetention: false,
        reason: 'Sem privacidade zero retenção (ZDR) exigida pela Triverus.',
      };
    }

    const toolsOk =
      model.maxPrivacyToolsSupported !== undefined
        ? Boolean(model.maxPrivacyToolsSupported)
        : Boolean(model.supportsTools);

    if (reqTools && !toolsOk) {
      return {
        isCompatible: false,
        tier,
        requiresSafetyRetention: false,
        reason: model.toolsRestrictedToNonZdr
          ? 'Nos provedores com privacidade (ZDR), este modelo não suporta consulta de dados/ferramentas.'
          : 'Este modelo não suporta consulta de dados/ferramentas exigidas por este agente.',
      };
    }

    return {
      isCompatible: true,
      tier,
      requiresSafetyRetention: false,
    };
  }

  // privacyPolicy === 'safety_retention'
  if (tier === 'incompatible') {
    return {
      isCompatible: false,
      tier,
      requiresSafetyRetention: false,
      reason: 'Incompatível: modelo não comprova ausência de treinamento com os dados enviados.',
    };
  }

  if (tier === 'safety_retention_required') {
    if (!safetyRetentionValidated) {
      return {
        isCompatible: false,
        tier,
        requiresSafetyRetention: true,
        reason: 'Aguardando configuração de privacidade na OpenRouter.',
      };
    }
    if (!dataPrivacyAcknowledged) {
      return {
        isCompatible: false,
        tier,
        requiresSafetyRetention: true,
        reason: 'Confirme a autorização administrativa para usar modelos com retenção de segurança.',
      };
    }
    if (reqTools) {
      const safetyToolsOk =
        model.safetyRetentionToolsSupported !== undefined
          ? Boolean(model.safetyRetentionToolsSupported)
          : Boolean(model.supportsTools);
      if (!safetyToolsOk) {
        return {
          isCompatible: false,
          tier,
          requiresSafetyRetention: true,
          reason: 'Este modelo não suporta consulta de dados/ferramentas exigidas por este agente.',
        };
      }
    }
    return {
      isCompatible: true,
      tier,
      requiresSafetyRetention: true,
    };
  }

  // tier === 'max_privacy_compatible' also works under safety_retention when tools are supported
  const maxPrivToolsOk =
    model.maxPrivacyToolsSupported !== undefined
      ? Boolean(model.maxPrivacyToolsSupported)
      : Boolean(model.supportsTools);
  if (reqTools && !maxPrivToolsOk) {
    return {
      isCompatible: false,
      tier,
      requiresSafetyRetention: false,
      reason: model.toolsRestrictedToNonZdr
        ? 'Nos provedores com privacidade (ZDR), este modelo não suporta consulta de dados/ferramentas.'
        : 'Este modelo não suporta consulta de dados/ferramentas exigidas por este agente.',
    };
  }

  return {
    isCompatible: true,
    tier,
    requiresSafetyRetention: false,
  };
}

export function buildDeveloperDropdownOptions(
  models,
  agentCapabilities = {},
  privacyOptions = {}
) {
  const list = Array.isArray(models) ? models.filter((m) => m && m.id) : [];
  const statsByKey = new Map();

  let totalCompatible = 0;
  for (const model of list) {
    const info = normalizeDeveloperInfo(model.developerSlug, model.developer, model.id);
    const compat = evaluateModelCompatibility(model, agentCapabilities, privacyOptions);
    const isCompat = compat.isCompatible;
    if (isCompat) totalCompatible += 1;

    const prev = statsByKey.get(info.key);
    if (prev) {
      prev.count += 1;
      if (isCompat) prev.compatibleCount += 1;
      if (compat.tier === 'safety_retention_required') prev.safetyRetentionCount += 1;
    } else {
      statsByKey.set(info.key, {
        key: info.key,
        label: info.label,
        shortLabel: info.shortLabel,
        priority: info.priority,
        count: 1,
        compatibleCount: isCompat ? 1 : 0,
        safetyRetentionCount: compat.tier === 'safety_retention_required' ? 1 : 0,
        unavailableReason: null,
      });
    }
  }

  // Garantir presença de Google (Gemini) no seletor com diagnóstico honesto e distinção Gemma vs Gemini
  if (!statsByKey.has('google')) {
    statsByKey.set('google', {
      key: 'google',
      label: 'Google (Gemini)',
      shortLabel: 'Google',
      priority: 95,
      count: 0,
      compatibleCount: 0,
      safetyRetentionCount: 0,
      unavailableReason:
        'Nenhum modelo Google (Gemini) está liberado nas políticas de privacidade (ZDR) e permissões atuais desta conta.',
    });
  } else {
    const gEntry = statsByKey.get('google');
    if (gEntry.compatibleCount === 0) {
      gEntry.unavailableReason =
        gEntry.safetyRetentionCount > 0
          ? 'Os modelos Google (Gemini) listados requerem "Permitir retenção de segurança" e estão incompatíveis com a política atual.'
          : 'Os modelos Google (Gemini) listados estão temporariamente incompatíveis com a política de privacidade (ZDR) ou ferramentas exigidas por este agente.';
    }
  }

  const entries = Array.from(statsByKey.values()).sort((a, b) => {
    const aMajor = a.priority >= 50 ? 1 : 0;
    const bMajor = b.priority >= 50 ? 1 : 0;
    if (aMajor !== bMajor) return bMajor - aMajor;
    if (b.priority !== a.priority) return b.priority - a.priority;
    if (b.count !== a.count) return b.count - a.count;
    return a.label.localeCompare(b.label);
  });

  return [
    {
      key: '__all__',
      label: 'Todas as desenvolvedoras',
      shortLabel: 'Todas',
      count: list.length,
      compatibleCount: totalCompatible,
      unavailableReason: null,
    },
    ...entries.map((e) => ({
      key: e.key,
      label: e.label,
      shortLabel: e.shortLabel,
      count: e.count,
      compatibleCount: e.compatibleCount,
      unavailableReason: e.unavailableReason,
    })),
  ];
}

// Mantido como alias para compatibilidade retroativa com testes que importavam o nome anterior
export function buildDynamicDeveloperFilters(models, agentCapabilities = {}, privacyOptions = {}) {
  const options = buildDeveloperDropdownOptions(models, agentCapabilities, privacyOptions);
  return {
    filters: options,
    primaryKeys: options.filter((o) => o.key !== '__all__').map((o) => o.key),
  };
}

export function filterCatalogModels(models, options = {}) {
  const list = Array.isArray(models) ? models.filter((m) => m && typeof m === 'object' && m.id) : [];
  const tierFilter = options.tierFilter || 'all';
  const developerFilter = options.developerFilter || '__all__';
  const onlyCompatible = Boolean(options.onlyCompatible);
  const searchQuery = String(options.searchQuery || '').trim().toLowerCase();
  const capabilities = options.capabilities || {};
  const privacyOptions = {
    privacyPolicy: options.privacyPolicy || 'max_privacy',
    safetyRetentionValidated: Boolean(options.safetyRetentionValidated),
    dataPrivacyAcknowledged: Boolean(options.dataPrivacyAcknowledged),
  };

  const developerOptions = buildDeveloperDropdownOptions(list, capabilities, privacyOptions);

  // Primeiro aplica filtros sem compatibilidade (desenvolvedora + gratuito/pago + busca)
  const baseFiltered = list.filter((m) => {
    if (tierFilter === 'free' && !m.isFree) return false;
    if (tierFilter === 'paid' && m.isFree) return false;

    if (developerFilter && developerFilter !== '__all__') {
      const devInfo = normalizeDeveloperInfo(m.developerSlug, m.developer, m.id);
      if (devInfo.key !== developerFilter) {
        return false;
      }
    }

    if (searchQuery) {
      const matchesName = String(m.displayName || '').toLowerCase().includes(searchQuery);
      const matchesId = String(m.id || '').toLowerCase().includes(searchQuery);
      const matchesDev = String(m.developer || '').toLowerCase().includes(searchQuery);
      const matchesSlug = String(m.developerSlug || '').toLowerCase().includes(searchQuery);
      const matchesDesc = String(m.description || '').toLowerCase().includes(searchQuery);
      if (!matchesName && !matchesId && !matchesDev && !matchesSlug && !matchesDesc) {
        return false;
      }
    }

    return true;
  });

  const compatibleInBase = baseFiltered.filter(
    (m) => evaluateModelCompatibility(m, capabilities, privacyOptions).isCompatible
  );
  const filtered = onlyCompatible ? compatibleInBase : baseFiltered;

  return {
    filtered,
    totalCatalogCount: list.length,
    baseMatchCount: baseFiltered.length,
    compatibleCountInBase: compatibleInBase.length,
    excludedByCompatCount: baseFiltered.length - compatibleInBase.length,
    developerOptions,
    developerFilters: developerOptions,
  };
}

export function resolveLegacyModelForModal(
  rawModelId,
  catalogModels = [],
  capabilities = {},
  privacyOptions = {}
) {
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
  const list = Array.isArray(catalogModels) ? catalogModels.filter((m) => m && m.id) : [];

  let matched = null;
  const aliasTarget = KNOWN_LEGACY_ALIASES[lower];
  if (aliasTarget) {
    matched = list.find((m) => m.id.toLowerCase() === aliasTarget.toLowerCase()) || null;
  }

  if (!matched) {
    const suffixMatches = list.filter((m) => {
      const id = m.id.toLowerCase();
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
      guidance: `Modelo legado "${cleanId}" sem equivalente ativo. Selecione manualmente abaixo.`,
    };
  }

  const compat = evaluateModelCompatibility(matched, capabilities, privacyOptions);
  return {
    isLegacy: true,
    legacyId: cleanId,
    matchedModel: matched,
    matchedModelId: matched.id,
    isCompatibleWithAgent: compat.isCompatible,
    incompatibilityReason: compat.isCompatible ? null : (compat.reason || 'Incompatível com este agente.'),
    guidance: compat.isCompatible
      ? `Modelo legado "${cleanId}" → equivalente compatível: ${matched.displayName || matched.id}.`
      : `Modelo legado "${cleanId}" (${matched.id}) é incompatível com este agente (${compat.reason}) Selecione outro modelo abaixo.`,
  };
}
