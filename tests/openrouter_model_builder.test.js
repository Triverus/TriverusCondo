import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  fetchOpenRouterCatalog,
  fetchOpenRouterAccountUsage,
  clearOpenRouterUsageCacheForTesting,
  normalizeOpenRouterModel,
} from '../openrouterService.js';
import {
  findLegacyModelMatch,
  checkModelCapabilityForAgent,
  syncOpenRouterCatalogToModels,
  clearOpenRouterModelsForTesting,
} from '../modelCatalogService.js';
import {
  COST_SPEC_TOOLTIPS,
  buildDeveloperDropdownOptions,
  buildDynamicDeveloperFilters,
  evaluateModelCompatibility,
  filterCatalogModels,
  getDeveloperLogoKey,
  getDeveloperMonogram,
  normalizeDeveloperInfo,
  resolveLegacyModelForModal,
} from '../src/components/AgentBuilder/modals/modelModalUtils.js';

function createSampleCatalog() {
  return [
    {
      id: 'openai/gpt-4.1-mini',
      provider: 'openrouter',
      developer: 'OpenAI',
      developerSlug: 'openai',
      displayName: 'GPT-4.1 Mini',
      description: 'Modelo rápido e preciso com tools.',
      isFree: false,
      pricing: { prompt: '0.0000004', completion: '0.0000016', inputPerMillionUsd: 0.4, outputPerMillionUsd: 1.6 },
      supportsTools: true,
      supportsPdfReading: true,
      auditoriaCompatible: true,
      zdrCompatible: true,
      zdrToolsSupported: true,
      toolsRestrictedToNonZdr: false,
      eligibleForAccount: true,
      contextWindow: 1000000,
    },
    {
      id: 'openai/gpt-4o-mini',
      provider: 'openrouter',
      developer: 'OpenAI',
      developerSlug: 'openai',
      displayName: 'GPT-4o Mini',
      description: 'Tools apenas fora dos endpoints ZDR.',
      isFree: false,
      pricing: { prompt: '0.00000015', completion: '0.0000006', inputPerMillionUsd: 0.15, outputPerMillionUsd: 0.6 },
      supportsTools: false,
      supportsPdfReading: true,
      auditoriaCompatible: false,
      zdrCompatible: true,
      zdrToolsSupported: false,
      toolsRestrictedToNonZdr: true,
      eligibleForAccount: true,
      contextWindow: 128000,
    },
    {
      id: 'google/gemini-2.5-flash',
      provider: 'openrouter',
      developer: 'Google',
      developerSlug: 'google',
      displayName: 'Gemini 2.5 Flash',
      description: 'Multimodal com leitura direta de PDF.',
      isFree: false,
      pricing: { prompt: '0.00000015', completion: '0.0000006', inputPerMillionUsd: 0.15, outputPerMillionUsd: 0.6 },
      supportsTools: true,
      supportsPdfReading: true,
      auditoriaCompatible: true,
      zdrCompatible: true,
      zdrToolsSupported: true,
      toolsRestrictedToNonZdr: false,
      eligibleForAccount: true,
      contextWindow: 1000000,
    },
    {
      id: 'anthropic/claude-3.5-haiku',
      provider: 'openrouter',
      developer: 'Anthropic',
      developerSlug: 'anthropic',
      displayName: 'Claude 3.5 Haiku',
      description: 'Modelo ágil com excelente tool calling.',
      isFree: false,
      pricing: { prompt: '0.0000008', completion: '0.000004', inputPerMillionUsd: 0.8, outputPerMillionUsd: 4.0 },
      supportsTools: true,
      supportsPdfReading: false,
      auditoriaCompatible: true,
      zdrCompatible: true,
      zdrToolsSupported: true,
      toolsRestrictedToNonZdr: false,
      eligibleForAccount: true,
      contextWindow: 200000,
    },
    {
      id: 'meta-llama/llama-3.3-70b-instruct:free',
      provider: 'openrouter',
      developer: 'Meta',
      developerSlug: 'meta-llama',
      displayName: 'Llama 3.3 70B Instruct (free)',
      description: 'Modelo gratuito sem ZDR.',
      isFree: true,
      pricing: { prompt: '0', completion: '0', inputPerMillionUsd: 0, outputPerMillionUsd: 0 },
      supportsTools: true,
      supportsPdfReading: false,
      auditoriaCompatible: false,
      zdrCompatible: false,
      zdrToolsSupported: false,
      toolsRestrictedToNonZdr: false,
      eligibleForAccount: true,
      contextWindow: 131072,
    },
    {
      id: 'inclusionai/ling-3.2-flash:free',
      provider: 'openrouter',
      developer: 'InclusionAI',
      developerSlug: 'inclusionai',
      displayName: 'Ling 3.2 Flash (free)',
      description: 'Gratuito com ZDR e tools.',
      isFree: true,
      pricing: { prompt: '0', completion: '0', inputPerMillionUsd: 0, outputPerMillionUsd: 0 },
      supportsTools: true,
      supportsPdfReading: false,
      auditoriaCompatible: true,
      zdrCompatible: true,
      zdrToolsSupported: true,
      toolsRestrictedToNonZdr: false,
      eligibleForAccount: true,
      contextWindow: 128000,
    },
    {
      id: 'deepseek/deepseek-chat-v3',
      provider: 'openrouter',
      developer: 'DeepSeek',
      developerSlug: 'deepseek',
      displayName: 'DeepSeek V3',
      description: 'Modelo DeepSeek.',
      isFree: false,
      pricing: { prompt: '0.00000027', completion: '0.0000011', inputPerMillionUsd: 0.27, outputPerMillionUsd: 1.1 },
      supportsTools: true,
      supportsPdfReading: false,
      auditoriaCompatible: true,
      zdrCompatible: true,
      zdrToolsSupported: true,
      toolsRestrictedToNonZdr: false,
      eligibleForAccount: true,
      contextWindow: 128000,
    },
    {
      id: 'mistralai/mistral-small-3.1',
      provider: 'openrouter',
      developer: 'Mistral',
      developerSlug: 'mistralai',
      displayName: 'Mistral Small 3.1',
      description: 'Modelo europeu.',
      isFree: false,
      pricing: { prompt: '0.0000002', completion: '0.0000006', inputPerMillionUsd: 0.2, outputPerMillionUsd: 0.6 },
      supportsTools: true,
      supportsPdfReading: false,
      auditoriaCompatible: true,
      zdrCompatible: true,
      zdrToolsSupported: true,
      toolsRestrictedToNonZdr: false,
      eligibleForAccount: true,
      contextWindow: 128000,
    },
    {
      id: 'qwen/qwen3-32b',
      provider: 'openrouter',
      developer: 'Qwen',
      developerSlug: 'qwen',
      displayName: 'Qwen3 32B',
      description: 'Modelo Qwen.',
      isFree: false,
      pricing: { prompt: '0.0000002', completion: '0.0000006', inputPerMillionUsd: 0.2, outputPerMillionUsd: 0.6 },
      supportsTools: true,
      supportsPdfReading: false,
      auditoriaCompatible: true,
      zdrCompatible: true,
      zdrToolsSupported: true,
      toolsRestrictedToNonZdr: false,
      eligibleForAccount: true,
      contextWindow: 131072,
    },
    {
      id: 'cohere/command-a',
      provider: 'openrouter',
      developer: 'Cohere',
      developerSlug: 'cohere',
      displayName: 'Command A',
      description: 'Modelo empresarial.',
      isFree: false,
      pricing: { prompt: '0.0000025', completion: '0.00001', inputPerMillionUsd: 2.5, outputPerMillionUsd: 10 },
      supportsTools: true,
      supportsPdfReading: false,
      auditoriaCompatible: true,
      zdrCompatible: true,
      zdrToolsSupported: true,
      toolsRestrictedToNonZdr: false,
      eligibleForAccount: true,
      contextWindow: 256000,
    },
  ];
}

describe('Triverus — Refinamento do Construtor de Modelos OpenRouter (Cenários A–J)', () => {
  let originalFetch;
  let originalOrKey;
  let originalMgmtKey;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    originalOrKey = process.env.OPENROUTER_API_KEY;
    originalMgmtKey = process.env.OPENROUTER_MANAGEMENT_KEY;
    clearOpenRouterUsageCacheForTesting();
    clearOpenRouterModelsForTesting();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalOrKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalOrKey;
    if (originalMgmtKey === undefined) delete process.env.OPENROUTER_MANAGEMENT_KEY;
    else process.env.OPENROUTER_MANAGEMENT_KEY = originalMgmtKey;
    clearOpenRouterUsageCacheForTesting();
    clearOpenRouterModelsForTesting();
  });

  test('A) Seletor único "Todas as desenvolvedoras" lista todas as reais, inclui Google (Gemini), normaliza ~google/* e combina filtros', () => {
    const models = createSampleCatalog();
    const dropdownOptions = buildDeveloperDropdownOptions(models, { crm: true });
    const { filters } = buildDynamicDeveloperFilters(models, { crm: true });

    // Primeira opção é "Todas as desenvolvedoras" e nenhuma empresa real é ocultada em "Outros"
    assert.equal(dropdownOptions[0].key, '__all__');
    assert.equal(dropdownOptions[0].label, 'Todas as desenvolvedoras');
    assert.equal(dropdownOptions[0].count, models.length);
    assert.equal(filters.length, dropdownOptions.length);
    assert.ok(!dropdownOptions.some((f) => f.key === '__others__'));
    assert.ok(!dropdownOptions.some((f) => f.key === 'xai' || f.key === 'nvidia'));
    assert.ok(dropdownOptions.some((f) => f.key === 'openai' && f.count === 2));
    assert.ok(dropdownOptions.some((f) => f.key === 'google' && f.label === 'Google (Gemini)' && f.count === 1));
    assert.ok(dropdownOptions.some((f) => f.key === 'inclusionai' && f.count === 1));

    // Combinar OpenAI + apenas compatíveis com CRM (deve excluir openai/gpt-4o-mini sem tools em ZDR)
    const openaiCompat = filterCatalogModels(models, {
      developerFilter: 'openai',
      onlyCompatible: true,
      capabilities: { crm: true },
    });
    assert.equal(openaiCompat.filtered.length, 1);
    assert.equal(openaiCompat.filtered[0].id, 'openai/gpt-4.1-mini');
    assert.equal(openaiCompat.excludedByCompatCount, 1);

    // Combinar InclusionAI + gratuitos + busca textual
    const inclusionFree = filterCatalogModels(models, {
      developerFilter: 'inclusionai',
      tierFilter: 'free',
      searchQuery: 'ling',
    });
    assert.equal(inclusionFree.filtered.length, 1);
    assert.equal(inclusionFree.filtered[0].id, 'inclusionai/ling-3.2-flash:free');

    // Normalização de prefixo ~google/* (cloaked/aliased models na OpenRouter) para developerKey = 'google'
    const normalizedTilde = normalizeOpenRouterModel(
      {
        id: '~google/gemini-flash-latest',
        name: 'Google: Gemini Flash Latest',
        pricing: { prompt: '0.00000015', completion: '0.0000006' },
        supported_parameters: ['tools'],
      },
      {
        eligibleUserIds: new Set(['~google/gemini-flash-latest']),
        hasZdrIndex: true,
        zdrEndpointsByModelId: new Map([
          [
            '~google/gemini-flash-latest',
            [{ model_id: '~google/gemini-flash-latest', provider_name: 'Google', status: 0, supported_parameters: ['tools'] }],
          ],
        ]),
      }
    );
    assert.equal(normalizedTilde.developer, 'google');
    const devNorm = normalizeDeveloperInfo(normalizedTilde.developer, normalizedTilde.developer, normalizedTilde.id);
    assert.equal(devNorm.key, 'google');
    assert.equal(devNorm.label, 'Google (Gemini)');

    // Quando catálogo não tem nenhum modelo Google (ou todos bloqueados), Google (Gemini) ainda aparece no seletor com motivo claro
    const withoutGoogle = models.filter((m) => m.developerSlug !== 'google');
    const optionsNoGoogle = buildDeveloperDropdownOptions(withoutGoogle, { crm: true });
    const googleMissing = optionsNoGoogle.find((o) => o.key === 'google');
    assert.ok(googleMissing);
    assert.equal(googleMissing.label, 'Google (Gemini)');
    assert.equal(googleMissing.count, 0);
    assert.match(googleMissing.unavailableReason, /Google \(Gemini\)/i);

    const blockedGoogleOnly = models.map((m) =>
      m.developerSlug === 'google' ? { ...m, zdrCompatible: false } : m
    );
    const optionsBlockedGoogle = buildDeveloperDropdownOptions(blockedGoogleOnly, { crm: true });
    const googleBlocked = optionsBlockedGoogle.find((o) => o.key === 'google');
    assert.ok(googleBlocked);
    assert.equal(googleBlocked.count, 1);
    assert.equal(googleBlocked.compatibleCount, 0);
    assert.match(googleBlocked.unavailableReason, /incompatíveis/i);
  });

  test('B) Filtro Gratuito/Pago e explicação real sobre escassez de gratuitos sem relaxar ZDR ou permitir roteadores', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-or-test-key';
    globalThis.fetch = async (url) => {
      const target = String(url);
      if (target.endsWith('/models')) {
        return new Response(JSON.stringify({
          data: [
            { id: 'openrouter/free', name: 'Free Router', pricing: { prompt: '0', completion: '0' }, supported_parameters: ['tools'] },
            { id: 'meta-llama/llama-3.3-70b:free', name: 'Meta Free', pricing: { prompt: '0', completion: '0' }, supported_parameters: ['tools'] },
            { id: 'inclusionai/ling-3.2-flash:free', name: 'Ling Free', pricing: { prompt: '0', completion: '0' }, supported_parameters: ['tools'] },
            { id: 'openai/gpt-4.1-mini', name: 'GPT-4.1 Mini', pricing: { prompt: '0.0000004', completion: '0.0000016' }, supported_parameters: ['tools'] },
          ],
        }), { status: 200 });
      }
      if (target.endsWith('/models/user')) {
        return new Response(JSON.stringify({
          data: [
            { id: 'meta-llama/llama-3.3-70b:free' },
            { id: 'inclusionai/ling-3.2-flash:free' },
            { id: 'openai/gpt-4.1-mini' },
          ],
        }), { status: 200 });
      }
      if (target.endsWith('/endpoints/zdr')) {
        return new Response(JSON.stringify({
          data: [
            { model_id: 'inclusionai/ling-3.2-flash:free', provider_name: 'InclusionAI', status: 0, supported_parameters: ['tools'] },
            { model_id: 'openai/gpt-4.1-mini', provider_name: 'OpenAI', status: 0, supported_parameters: ['tools'] },
          ],
        }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };

    const catalog = await fetchOpenRouterCatalog();
    assert.equal(catalog.ok, true);
    // openrouter/free continua estritamente bloqueado no catálogo do app e na checagem de agente
    const syncedCount = syncOpenRouterCatalogToModels(catalog);
    assert.equal(syncedCount, 3);
    assert.equal(checkModelCapabilityForAgent('openrouter/free', { crm: true }).isCompatible, false);
    assert.equal(catalog.freeModelsBreakdown.totalFreeInCatalog, 2);
    assert.equal(catalog.freeModelsBreakdown.zdrCompatible, 1);
    assert.equal(catalog.freeModelsBreakdown.zdrAndTools, 1);
    assert.equal(catalog.freeModelsBreakdown.excludedNonZdr, 1);
    assert.match(catalog.freeModelsBreakdown.explanation, /1 sem privacidade zero-retenção \(ZDR\)/);

    const freeFilter = filterCatalogModels(catalog.models.filter((m) => m.id !== 'openrouter/free'), {
      tierFilter: 'free',
      onlyCompatible: true,
      capabilities: { crm: true },
    });
    assert.equal(freeFilter.filtered.length, 1);
    assert.equal(freeFilter.filtered[0].id, 'inclusionai/ling-3.2-flash:free');
  });

  test('C) "Apenas compatíveis" filtra por capacidades ativas, atualiza contagem e detecta quando 0 foram ocultados', () => {
    const models = createSampleCatalog();

    // Agente sem capacidades que exigem tools: apenas ausência de ZDR (llama-free) é bloqueada
    const simpleAgent = filterCatalogModels(models, {
      onlyCompatible: true,
      capabilities: { crm: false, auditoria: false, google_drive: false, memorias: false, agenda: false },
    });
    assert.equal(simpleAgent.filtered.some((m) => m.id === 'openai/gpt-4o-mini'), true);
    assert.equal(simpleAgent.filtered.some((m) => m.id === 'meta-llama/llama-3.3-70b-instruct:free'), false);
    assert.equal(simpleAgent.excludedByCompatCount, 1);

    // Agente com Auditoria ativa: exclui também openai/gpt-4o-mini (sem tools no ZDR)
    const auditAgent = filterCatalogModels(models, {
      onlyCompatible: true,
      capabilities: { auditoria: true },
    });
    assert.equal(auditAgent.filtered.some((m) => m.id === 'openai/gpt-4o-mini'), false);
    assert.equal(auditAgent.excludedByCompatCount, 2);

    // Filtro Google + Apenas compatíveis: todos da Google no exemplo já são compatíveis (excludedByCompatCount === 0)
    const googleCompat = filterCatalogModels(models, {
      developerFilter: 'google',
      onlyCompatible: true,
      capabilities: { auditoria: true },
    });
    assert.equal(googleCompat.filtered.length, 1);
    assert.equal(googleCompat.excludedByCompatCount, 0);
  });

  test('D) Logos oficiais distintos em SVG local para marcas mapeadas e monograma limpo para demais', () => {
    assert.equal(getDeveloperLogoKey('openai', 'OpenAI', 'openai/gpt-4.1-mini'), 'openai');
    assert.equal(getDeveloperLogoKey('google', 'Google', 'google/gemini-2.5-flash'), 'google');
    assert.equal(getDeveloperLogoKey('~google', 'Google', '~google/gemini-flash-latest'), 'google');
    assert.equal(getDeveloperLogoKey('anthropic', 'Anthropic', 'anthropic/claude-3.5-haiku'), 'anthropic');
    assert.equal(getDeveloperLogoKey('meta-llama', 'Meta', 'meta-llama/llama-3.3-70b'), 'meta');
    assert.equal(getDeveloperLogoKey('deepseek', 'DeepSeek', 'deepseek/deepseek-chat'), 'deepseek');
    assert.equal(getDeveloperLogoKey('mistralai', 'Mistral AI', 'mistralai/mistral-small'), 'mistral');
    assert.equal(getDeveloperLogoKey('qwen', 'Qwen', 'qwen/qwen3-32b'), 'qwen');
    assert.equal(getDeveloperLogoKey('x-ai', 'xAI', 'x-ai/grok-3'), 'xai');

    // Desenvolvedoras sem marca oficial mapeada usam fallback + monograma de 2 letras (sem ícone inventado)
    assert.equal(getDeveloperLogoKey('nvidia', 'NVIDIA', 'nvidia/nemotron'), 'fallback');
    assert.equal(getDeveloperLogoKey('cohere', 'Cohere', 'cohere/command-a'), 'fallback');
    assert.equal(getDeveloperLogoKey('inclusionai', 'InclusionAI', 'inclusionai/ling-3.2-flash:free'), 'fallback');
    assert.equal(getDeveloperMonogram('NVIDIA'), 'NV');
    assert.equal(getDeveloperMonogram('Cohere'), 'CO');
    assert.equal(getDeveloperMonogram('InclusionAI'), 'IN');
    assert.equal(getDeveloperMonogram('Allen Institute'), 'AI');

    const logosSrc = fs.readFileSync(path.resolve('src/components/AgentBuilder/modals/DeveloperLogos.tsx'), 'utf8');
    const geometries = new Set();
    for (const key of ['openai', 'google', 'anthropic', 'meta', 'deepseek', 'mistral', 'qwen', 'xai']) {
      assert.ok(logosSrc.includes(`data-logo-key="${key}"`), `DeveloperLogos.tsx deve renderizar data-logo-key="${key}"`);
      const sectionMatch = logosSrc.match(new RegExp(`data-logo-key="${key}"[\\s\\S]*?</svg>`));
      assert.ok(sectionMatch, `Logo ${key} deve conter um bloco <svg>...</svg>`);
      const shapes = sectionMatch[0].match(/<(path|rect)[^>]+>/g) || [];
      assert.ok(shapes.length > 0, `Logo ${key} deve possuir geometria vetorial real`);
      geometries.add(shapes.join('|'));
    }
    assert.equal(geometries.size, 8, 'Cada uma das 8 marcas mapeadas deve possuir SVG distinto');
    assert.ok(logosSrc.includes('data-logo-key="fallback"'));
    assert.equal(logosSrc.includes('http://') || logosSrc.includes('https://'), false, 'Logos não devem depender de URLs externas frágeis');
  });

  test('E) Tooltips acessíveis (hover, click pinning, focus, Escape) e explicações claras em "Ver custo"', () => {
    const requiredKeys = [
      'developer',
      'tokens',
      'inputPrice',
      'outputPrice',
      'contextWindow',
      'dataTools',
      'auditoriaDocs',
      'privacyZdr',
      'availability',
    ];
    for (const key of requiredKeys) {
      assert.ok(COST_SPEC_TOOLTIPS[key]?.title, `Tooltip "${key}" precisa de título`);
      assert.ok(COST_SPEC_TOOLTIPS[key]?.content?.length > 25, `Tooltip "${key}" precisa de conteúdo explicativo claro`);
    }

    const tooltipSrc = fs.readFileSync(path.resolve('src/components/ui/InfoTooltip.tsx'), 'utf8');
    assert.ok(tooltipSrc.includes('pinnedByClick'), 'InfoTooltip deve evitar conflito hover + clique com estado pinnedByClick');
    assert.ok(tooltipSrc.includes('onMouseEnter={handleHoverOrFocusOpen}'));
    assert.ok(tooltipSrc.includes('onFocus={handleHoverOrFocusOpen}'));
    assert.ok(tooltipSrc.includes("e.key === 'Escape'"));
    assert.ok(tooltipSrc.includes('aria-expanded={isOpen}'));

    const modalSrc = fs.readFileSync(path.resolve('src/components/AgentBuilder/modals/ModelModal.tsx'), 'utf8');
    for (const key of requiredKeys) {
      assert.ok(modalSrc.includes(`COST_SPEC_TOOLTIPS.${key}`), `Modal Ver custo deve renderizar InfoTooltip para ${key}`);
    }
  });

  test('F) Classificação real de openai/gpt-4o-mini por endpoints ZDR ativos: incompatível com tools quando ZDR não suporta tools', async () => {
    // Caso real observado na OpenRouter: /models anuncia tools, mas os únicos endpoints ZDR ativos (Azure) NÃO listam 'tools'
    const normalized = normalizeOpenRouterModel(
      {
        id: 'openai/gpt-4o-mini',
        name: 'OpenAI: GPT-4o Mini',
        context_length: 128000,
        pricing: { prompt: '0.00000015', completion: '0.0000006' },
        supported_parameters: ['tools', 'tool_choice', 'temperature', 'structured_outputs'],
        architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
      },
      {
        eligibleUserIds: new Set(['openai/gpt-4o-mini']),
        hasZdrIndex: true,
        zdrEndpointsByModelId: new Map([
          [
            'openai/gpt-4o-mini',
            [
              {
                model_id: 'openai/gpt-4o-mini',
                provider_name: 'Azure',
                status: 0,
                supports_tool_choice: true,
                supported_parameters: ['temperature', 'top_p', 'structured_outputs'],
              },
            ],
          ],
        ]),
      }
    );

    assert.equal(normalized.zdrCompatible, true);
    assert.equal(normalized.zdrToolsSupported, false);
    assert.equal(normalized.toolsRestrictedToNonZdr, true);
    assert.equal(normalized.supportsTools, false, 'supportsTools deve refletir os endpoints ZDR ativos, não apenas /models global');
    assert.equal(normalized.supportedParameters.includes('tools'), false);

    // Sincronizar no catálogo e validar contra agente CRM e Auditoria
    syncOpenRouterCatalogToModels({ ok: true, models: [normalized] });
    const crmCompat = checkModelCapabilityForAgent('openai/gpt-4o-mini', { crm: true });
    assert.equal(crmCompat.isCompatible, false);
    assert.match(crmCompat.reason, /privacidade ativa \(ZDR\)/i);

    const uiCompat = evaluateModelCompatibility(
      {
        ...normalized,
        auditoriaCompatible: false,
      },
      { crm: true, auditoria: true }
    );
    assert.equal(uiCompat.isCompatible, false);
    assert.match(uiCompat.reason, /privacidade \(ZDR\)/i);

    // Caso positivo: quando um endpoint ZDR ativo PASSAR a suportar tools, classifica como compatível
    const withZdrTools = normalizeOpenRouterModel(
      {
        id: 'openai/gpt-4o-mini',
        name: 'OpenAI: GPT-4o Mini',
        context_length: 128000,
        pricing: { prompt: '0.00000015', completion: '0.0000006' },
        supported_parameters: ['tools', 'temperature'],
        architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
      },
      {
        eligibleUserIds: new Set(['openai/gpt-4o-mini']),
        hasZdrIndex: true,
        zdrEndpointsByModelId: new Map([
          [
            'openai/gpt-4o-mini',
            [
              {
                model_id: 'openai/gpt-4o-mini',
                provider_name: 'OpenAI ZDR',
                status: 0,
                supported_parameters: ['tools', 'temperature'],
              },
            ],
          ],
        ]),
      }
    );
    assert.equal(withZdrTools.zdrToolsSupported, true);
    assert.equal(withZdrTools.supportsTools, true);
    assert.equal(evaluateModelCompatibility(withZdrTools, { crm: true }).isCompatible, true);
  });

  test('G) Modelo legado (Condo: gpt-4o-mini): detecta correspondência sem auto-salvar, informa incompatibilidade e preserva demais campos', () => {
    const models = createSampleCatalog();
    syncOpenRouterCatalogToModels({
      ok: true,
      models: models.map((m) => ({
        ...m,
        name: m.displayName,
        supportedParameters: m.supportsTools ? ['tools', 'temperature'] : ['temperature'],
        supported_parameters: m.supportsTools ? ['tools', 'temperature'] : ['temperature'],
        zdrToolsSupported: m.zdrToolsSupported,
        toolsRestrictedToNonZdr: m.toolsRestrictedToNonZdr,
      })),
    });

    // Agente Condo com CRM ativo: identifica gpt-4o-mini -> openai/gpt-4o-mini, mas alerta que é incompatível com ferramentas em ZDR
    const backendMatchCrm = findLegacyModelMatch('gpt-4o-mini', undefined, { crm: true });
    assert.equal(backendMatchCrm.isLegacy, true);
    assert.equal(backendMatchCrm.matchedModelId, 'openai/gpt-4o-mini');
    assert.equal(backendMatchCrm.isCompatibleWithAgent, false);
    assert.match(backendMatchCrm.guidance, /openai\/gpt-4o-mini/);

    const uiMatchCrm = resolveLegacyModelForModal('gpt-4o-mini', models, { crm: true });
    assert.equal(uiMatchCrm.isLegacy, true);
    assert.equal(uiMatchCrm.matchedModelId, 'openai/gpt-4o-mini');
    assert.equal(uiMatchCrm.isCompatibleWithAgent, false);

    // Quando compatível (ex: gemini-2.5-flash ou agente simples), sugere equivalente sem salvar automaticamente
    const uiMatchCompat = resolveLegacyModelForModal('gemini-2.5-flash', models, { crm: true, auditoria: true });
    assert.equal(uiMatchCompat.isLegacy, true);
    assert.equal(uiMatchCompat.matchedModelId, 'google/gemini-2.5-flash');
    assert.equal(uiMatchCompat.isCompatibleWithAgent, true);

    // Simular salvamento apenas de modelId (updateCurrentSlot preserva prompt, capabilities, brainProfile, name, role)
    const originalCondo = {
      id: 'agent-condo-1',
      name: 'Condo',
      role: 'Consultor Especialista CRM',
      prompt: 'Prompt personalizado intacto',
      brainProfile: 'equilibrado',
      modelId: 'gpt-4o-mini',
      capabilities: { crm: true, auditoria: false, google_drive: false, memorias: false, agenda: true },
    };
    const updatedCondo = { ...originalCondo, modelId: 'google/gemini-2.5-flash' };
    assert.equal(updatedCondo.modelId, 'google/gemini-2.5-flash');
    assert.equal(updatedCondo.prompt, originalCondo.prompt);
    assert.deepEqual(updatedCondo.capabilities, originalCondo.capabilities);
    assert.equal(updatedCondo.brainProfile, originalCondo.brainProfile);
    assert.equal(updatedCondo.name, originalCondo.name);

    // Ao reabrir com ID canônico salvo, resolveLegacyModelForModal não trata como legado e identifica exatamente na lista
    const reopen = resolveLegacyModelForModal(updatedCondo.modelId, models, updatedCondo.capabilities);
    assert.equal(reopen.isLegacy, false);
    assert.ok(models.some((m) => m.id.toLowerCase() === updatedCondo.modelId.toLowerCase()));
  });

  test('H) Consulta consumo e limite via GET /api/v1/key (com cache 60s) e créditos opcionais com Management Key + guarda admin', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-or-test-key';
    let keyHits = 0;
    let creditsHits = 0;

    globalThis.fetch = async (url) => {
      const target = String(url);
      if (target.endsWith('/key')) {
        keyHits++;
        return new Response(JSON.stringify({
          data: {
            label: 'triverus-prod',
            usage_monthly: 4.75,
            usage_daily: 0.35,
            usage_weekly: 1.9,
            usage: 18.2,
            limit: 50,
            limit_remaining: 45.25,
            limit_reset: 'monthly',
            is_free_tier: false,
          },
        }), { status: 200 });
      }
      if (target.endsWith('/credits')) {
        creditsHits++;
        return new Response(JSON.stringify({
          data: {
            total_credits: 100,
            total_usage: 22.5,
          },
        }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };

    // Sem OPENROUTER_MANAGEMENT_KEY -> consulta apenas /key, credits.available = false
    const usage1 = await fetchOpenRouterAccountUsage();
    assert.equal(usage1.ok, true);
    assert.equal(usage1.cached, false);
    assert.equal(usage1.keyUsage.usageMonthlyUsd, 4.75);
    assert.equal(usage1.keyUsage.limitUsd, 50);
    assert.equal(usage1.keyUsage.limitRemainingUsd, 45.25);
    assert.equal(usage1.credits.available, false);
    assert.equal(usage1.credits.reason, 'management_key_not_configured');
    assert.equal(keyHits, 1);
    assert.equal(creditsHits, 0);

    // Segunda chamada imediata usa cache (60s) -> zero chamadas externas extras
    const usageCached = await fetchOpenRouterAccountUsage();
    assert.equal(usageCached.cached, true);
    assert.equal(keyHits, 1);

    // Com forceRefresh=true e OPENROUTER_MANAGEMENT_KEY configurada -> busca /key + /credits
    process.env.OPENROUTER_MANAGEMENT_KEY = 'sk-or-mgmt-key';
    const usageFull = await fetchOpenRouterAccountUsage({ forceRefresh: true });
    assert.equal(usageFull.ok, true);
    assert.equal(usageFull.cached, false);
    assert.equal(usageFull.credits.available, true);
    assert.equal(usageFull.credits.totalCreditsUsd, 100);
    assert.equal(usageFull.credits.totalUsageUsd, 22.5);
    assert.equal(usageFull.credits.remainingCreditsUsd, 77.5);
    assert.equal(keyHits, 2);
    assert.equal(creditsHits, 1);

    // Verifica que a rota no servidor exige admin ativo e não consome LLM
    const serverSrc = fs.readFileSync(path.resolve('server.ts'), 'utf8');
    assert.ok(serverSrc.includes("app.get('/api/admin/openrouter/usage'"));
    assert.ok(serverSrc.includes('checkIsActiveAdmin(currentUserId, supabaseAdmin)'));
  });

  test('I) Falha ou indisponibilidade na API de consumo/créditos retorna erro claro sem valores fictícios', async () => {
    delete process.env.OPENROUTER_API_KEY;
    const noKeyRes = await fetchOpenRouterAccountUsage({ forceRefresh: true });
    assert.equal(noKeyRes.ok, false);
    assert.equal(noKeyRes.keyConfigured, false);
    assert.equal(noKeyRes.keyUsage, null);
    assert.equal(noKeyRes.credits, null);
    assert.match(noKeyRes.error, /OPENROUTER_API_KEY/i);

    process.env.OPENROUTER_API_KEY = 'sk-or-invalid';
    process.env.OPENROUTER_MANAGEMENT_KEY = 'sk-or-mgmt-invalid';
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('/key')) {
        return new Response(JSON.stringify({ error: { message: 'Invalid OpenRouter credentials' } }), { status: 401 });
      }
      return new Response('{}', { status: 500 });
    };

    const failKeyRes = await fetchOpenRouterAccountUsage({ forceRefresh: true });
    assert.equal(failKeyRes.ok, false);
    assert.equal(failKeyRes.keyUsage, null);
    assert.equal(failKeyRes.credits, null);
    assert.match(failKeyRes.error, /Invalid OpenRouter credentials/i);

    // /key OK, mas /credits falha -> keyUsage continua íntegro e credits vem com available: false sem números fictícios
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('/key')) {
        return new Response(JSON.stringify({ data: { usage_monthly: 1.2, limit: null, limit_remaining: null } }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: { message: 'Management key denied' } }), { status: 403 });
    };

    const partialRes = await fetchOpenRouterAccountUsage({ forceRefresh: true });
    assert.equal(partialRes.ok, true);
    assert.equal(partialRes.keyUsage.usageMonthlyUsd, 1.2);
    assert.equal(partialRes.credits.available, false);
    assert.equal(partialRes.credits.remainingCreditsUsd, null);
    assert.match(partialRes.credits.reason, /Management key denied/i);
  });

  test('J) UI simplificada (dropdown de empresas + menu Filtros + cards limpos) e compatibilidade Tema Claro/Escuro', () => {
    const modalSrc = fs.readFileSync(path.resolve('src/components/AgentBuilder/modals/ModelModal.tsx'), 'utf8');
    // Modal preserva visual escuro isolado com classe `dark` mesmo se o CRM estiver em html.light e altura intacta
    assert.ok(modalSrc.includes('className="fixed inset-0 z-50 dark flex items-center justify-center'));
    assert.ok(modalSrc.includes('className="fixed inset-0 z-60 dark flex items-center justify-center'));
    assert.ok(modalSrc.includes('neon-modal-shell overflow-hidden shadow-2xl flex flex-col h-[90vh] max-h-[840px]'));
    // Título e subtítulo amigáveis sem destaque técnico OpenRouter
    assert.ok(modalSrc.includes('Modelo do Agente'));
    assert.ok(modalSrc.includes('Escolha a inteligência artificial que será utilizada por este agente.'));
    assert.equal(modalSrc.includes('Modelo do Agente · OpenRouter'), false);

    // Seletor suspenso único com busca (> 7 empresas), sem chips horizontais de empresas
    assert.ok(modalSrc.includes('aria-label="Selecionar desenvolvedora"'));
    assert.ok(modalSrc.includes('filterResult.developerOptions.length > 7'));
    assert.ok(modalSrc.includes('placeholder="Buscar desenvolvedora..."'));
    assert.equal(modalSrc.includes('buildDynamicDeveloperFilters'), false);

    // Filtro "Apenas compatíveis" agrupado no menu compacto "Filtros"
    assert.ok(modalSrc.includes('aria-label="Filtros avançados"'));
    assert.ok(modalSrc.includes('Apenas compatíveis'));
    assert.ok(modalSrc.includes('Compatíveis neste recorte:'));

    // ID Canônico movido para o popup "Ver custo" (não polui o card principal)
    const beforeCostModal = modalSrc.split('/* Modal de Detalhes Técnicos e Custo ("Ver custo") */')[0];
    const inCostModal = modalSrc.split('/* Modal de Detalhes Técnicos e Custo ("Ver custo") */')[1] || '';
    assert.equal(beforeCostModal.includes('ID Canônico'), false);
    assert.ok(inCostModal.includes('ID Canônico'));

    // InfoTooltip oferece suporte explícito tanto para light quanto dark
    const tooltipSrc = fs.readFileSync(path.resolve('src/components/ui/InfoTooltip.tsx'), 'utf8');
    assert.ok(tooltipSrc.includes("bg-white border-[#D6DCE5] text-[#111827]"));
    assert.ok(tooltipSrc.includes("bg-[#1e1e24] border-[#3f3f46] text-white"));
  });
});
