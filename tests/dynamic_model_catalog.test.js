import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {
  getModelCatalog,
  refreshModelCatalog,
  resolveModelCapability,
  checkModelCapabilityForAgent,
  setCatalogStateForTesting,
  registerOpenRouterModelsForTesting,
  clearOpenRouterModelsForTesting,
  mapOpenRouterMetadataToCapability,
  sortCatalogModels,
  markModelAsOperational,
  isModelOperational,
  isOpenRouterCanonicalId,
  isOpenRouterRouterId,
  formatDeveloperDisplayName,
} from '../modelCatalogService.js';
import { executeAgentChat, resolveModelInfo } from '../agentExecutionEngine.js';

describe('Triverus Dynamic OpenRouter Model Catalog & Capability Tests', () => {
  let originalFetch;
  let originalOrKey;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    originalOrKey = process.env.OPENROUTER_API_KEY;
    clearOpenRouterModelsForTesting();
    setCatalogStateForTesting({
      models: [
        {
          id: 'google/gemini-2.5-pro',
          name: 'Google: Gemini 2.5 Pro',
          created: 1745000000,
          context_length: 1000000,
          pricing: { prompt: '0.00000125', completion: '0.00001' },
          supported_parameters: ['tools', 'reasoning', 'temperature', 'structured_outputs'],
          architecture: { input_modalities: ['text', 'image', 'file'], output_modalities: ['text'] },
          zdrCompatible: true,
          eligibleForAccount: true,
        },
        {
          id: 'openai/gpt-4o-mini',
          name: 'OpenAI: GPT-4o Mini',
          created: 1721172741,
          context_length: 128000,
          pricing: { prompt: '0.00000015', completion: '0.0000006' },
          supported_parameters: ['tools', 'temperature', 'structured_outputs'],
          architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
          zdrCompatible: true,
          eligibleForAccount: true,
        },
      ],
      lastFetchedAt: Date.now(),
      isStale: false,
      lastError: undefined,
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalOrKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalOrKey;
    clearOpenRouterModelsForTesting();
  });

  test('1. Inclusão dinâmica de novos modelos descobertos via catálogo OpenRouter', async () => {
    setCatalogStateForTesting({
      models: [
        {
          id: 'anthropic/claude-sonnet-4',
          name: 'Anthropic: Claude Sonnet 4',
          created: 1748000000,
          context_length: 200000,
          pricing: { prompt: '0.000003', completion: '0.000015' },
          supported_parameters: ['tools', 'reasoning', 'temperature'],
          architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
          zdrCompatible: true,
          eligibleForAccount: true,
        },
        {
          id: 'meta-llama/llama-3.3-70b-instruct:free',
          name: 'Meta: Llama 3.3 70B Instruct (free)',
          created: 1733500000,
          context_length: 131072,
          pricing: { prompt: '0', completion: '0' },
          supported_parameters: ['tools', 'temperature'],
          architecture: { input_modalities: ['text'], output_modalities: ['text'] },
          zdrCompatible: true,
          eligibleForAccount: true,
        },
      ],
      lastFetchedAt: Date.now(),
      isStale: false,
    });

    const catalog = await getModelCatalog(false);
    assert.ok(catalog.models.some((m) => m.id === 'anthropic/claude-sonnet-4' && m.developer === 'Anthropic' && !m.isFree));
    assert.ok(catalog.models.some((m) => m.id === 'meta-llama/llama-3.3-70b-instruct:free' && m.developer === 'Meta' && m.isFree));
  });

  test('2. Bloqueio de roteadores automáticos (openrouter/auto, openrouter/free, openrouter/*)', () => {
    assert.equal(isOpenRouterRouterId('openrouter/auto'), true);
    assert.equal(isOpenRouterRouterId('openrouter/free'), true);
    assert.equal(isOpenRouterRouterId('openrouter/bodybuilder'), true);
    assert.equal(isOpenRouterCanonicalId('openrouter/auto'), false);
    assert.equal(isOpenRouterCanonicalId('openai/gpt-4o-mini'), true);

    assert.equal(mapOpenRouterMetadataToCapability({ id: 'openrouter/auto', name: 'Auto Router' }), null);
    assert.equal(resolveModelCapability('openrouter/auto').isValid, false);
    assert.equal(checkModelCapabilityForAgent('openrouter/free', { crm: true }).isCompatible, false);
  });

  test('3. Preservação do ID salvo anteriormente sem substituição silenciosa e rejeição de IDs legados sem prefixo', () => {
    const unlistedOrId = 'vendor/custom-archived-model';
    const resolvedOr = resolveModelCapability(unlistedOrId);
    assert.equal(resolvedOr.isValid, false);
    assert.equal(resolvedOr.canonicalModel, unlistedOrId);
    assert.equal(resolvedOr.provider, 'openrouter');

    const legacyRes = resolveModelCapability('gpt-4o');
    assert.equal(legacyRes.isValid, false);
    assert.equal(legacyRes.canonicalModel, 'gpt-4o');
    assert.equal(legacyRes.provider, null);
  });

  test('4. Cache de 24 horas e atualização manual pelo Administrador com API mockada OpenRouter', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-test-key';
    globalThis.fetch = async (url) => {
      const sUrl = String(url);
      if (sUrl.endsWith('/endpoints/zdr')) {
        return new Response(
          JSON.stringify({ data: [{ model_id: 'openai/gpt-4o-mini', provider_name: 'OpenAI' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'openai/gpt-4o-mini',
              name: 'OpenAI: GPT-4o Mini',
              created: 1721172741,
              context_length: 128000,
              pricing: { prompt: '0.00000015', completion: '0.0000006' },
              supported_parameters: ['tools', 'temperature'],
              architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const oldTimestamp = Date.now() - 25 * 60 * 60 * 1000;
    setCatalogStateForTesting({ lastFetchedAt: oldTimestamp });

    const state = await getModelCatalog(false);
    assert.ok(state.lastFetchedAt > oldTimestamp);
    assert.equal(state.openrouterStatus.ok, true);
    assert.ok(state.models.some((m) => m.id === 'openai/gpt-4o-mini'));

    const refreshed = await refreshModelCatalog();
    assert.ok(refreshed.lastFetchedAt >= state.lastFetchedAt);
    assert.equal(refreshed.openrouterStatus.source, 'live_api');
  });

  test('5. Sem OPENROUTER_API_KEY não inventa modelos estáticos ao atualizar catálogo vazio', async () => {
    delete process.env.OPENROUTER_API_KEY;
    setCatalogStateForTesting({
      models: [],
      lastFetchedAt: 0,
      isStale: false,
    });

    const catalog = await refreshModelCatalog();
    assert.equal(catalog.openrouterStatus.state, 'missing_key');
    assert.equal(catalog.openrouterStatus.source, 'not_configured');
    assert.equal(catalog.models.length, 0);
  });

  test('6. Preservação de capacidades reais da OpenRouter (tools, reasoning, pricing, free vs paid, ZDR)', () => {
    const capPaid = mapOpenRouterMetadataToCapability({
      id: 'openai/o3-mini',
      name: 'OpenAI: o3 Mini',
      pricing: { prompt: '0.0000011', completion: '0.0000044' },
      supported_parameters: ['reasoning'],
      architecture: { input_modalities: ['text'], output_modalities: ['text'] },
      zdrCompatible: true,
      eligibleForAccount: true,
    });

    assert.ok(capPaid);
    assert.equal(capPaid.developer, 'OpenAI');
    assert.equal(capPaid.isFree, false);
    assert.equal(capPaid.pricing.inputPerMillionUsd, 1.1);
    assert.equal(capPaid.pricing.outputPerMillionUsd, 4.4);
    assert.equal(capPaid.supportsTools, false);
    assert.equal(capPaid.supportsThinking, true);
    assert.equal(capPaid.supportsTemperature, false);
    assert.equal(capPaid.auditoriaCompatible, false);
    assert.equal(capPaid.compatibleForSelection, true);

    const capFree = mapOpenRouterMetadataToCapability({
      id: 'deepseek/deepseek-chat-v3-0324:free',
      name: 'DeepSeek: DeepSeek V3 (free)',
      pricing: { prompt: '0', completion: '0' },
      supported_parameters: ['tools', 'temperature'],
      architecture: { input_modalities: ['text'], output_modalities: ['text'] },
      zdrCompatible: true,
      eligibleForAccount: true,
    });

    assert.ok(capFree);
    assert.equal(capFree.developer, 'DeepSeek');
    assert.equal(capFree.isFree, true);
    assert.equal(capFree.pricing.inputPerMillionUsd, 0);
    assert.equal(capFree.supportsTools, true);
    assert.equal(capFree.auditoriaCompatible, true);
  });

  test('7. Execução bloqueia agente sem modelo configurado sem auto-substituição', async () => {
    const result = await executeAgentChat({
      agent: {
        id: 'agent_no_model',
        name: 'Agente Sem Modelo',
        role: 'Especialista Não Configurado',
        prompt: '',
        modelId: '',
      },
      messages: [{ role: 'user', content: 'Olá' }],
    });

    assert.equal(result.ok, false);
    assert.equal(result.error, 'unsupported_or_missing_model');
    assert.ok(result.text.includes('ainda não possui um modelo de inteligência configurado'));
  });

  test('8. HTTP GET /api/agents/models e POST /api/agents/models/refresh com openrouterStatus e RBAC', async () => {
    const TEST_PORT = 3897;
    const app = express();
    app.use(express.json());

    const authenticate = (req) => {
      const authHeader = req.headers.authorization;
      const token = authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
      if (token === 'token_admin') return { id: 'admin1', role: 'admin', is_active: true };
      if (token === 'token_collaborator') return { id: 'colab1', role: 'colaborador', is_active: true };
      return null;
    };

    app.get('/api/agents/models', async (req, res) => {
      const user = authenticate(req);
      if (!user) return res.status(401).json({ error: 'Não autenticado' });
      const catalog = await getModelCatalog(false);
      return res.json({ ok: true, catalog: catalog.models, isStale: catalog.isStale, openrouterStatus: catalog.openrouterStatus });
    });

    app.post('/api/agents/models/refresh', async (req, res) => {
      const user = authenticate(req);
      if (!user) return res.status(401).json({ error: 'Não autenticado' });
      if (user.role !== 'admin') {
        return res.status(403).json({ ok: false, error: 'forbidden', message: 'Apenas admin pode atualizar.' });
      }
      const refreshed = await refreshModelCatalog();
      return res.json({ ok: true, catalog: refreshed.models, openrouterStatus: refreshed.openrouterStatus });
    });

    const server = app.listen(TEST_PORT, '127.0.0.1');

    try {
      const resGet = await fetch(`http://127.0.0.1:${TEST_PORT}/api/agents/models`, {
        headers: { Authorization: 'Bearer token_collaborator' },
      });
      assert.equal(resGet.status, 200);
      const bodyGet = await resGet.json();
      assert.equal(bodyGet.ok, true);
      assert.ok(Array.isArray(bodyGet.catalog));
      assert.ok(bodyGet.openrouterStatus);
      assert.equal(bodyGet.openrouterStatus.provider, 'openrouter');

      const resColabRefresh = await fetch(`http://127.0.0.1:${TEST_PORT}/api/agents/models/refresh`, {
        method: 'POST',
        headers: { Authorization: 'Bearer token_collaborator' },
      });
      assert.equal(resColabRefresh.status, 403);

      const resAdminRefresh = await fetch(`http://127.0.0.1:${TEST_PORT}/api/agents/models/refresh`, {
        method: 'POST',
        headers: { Authorization: 'Bearer token_admin' },
      });
      assert.equal(resAdminRefresh.status, 200);
      const bodyRefresh = await resAdminRefresh.json();
      assert.equal(bodyRefresh.ok, true);
      assert.ok(bodyRefresh.openrouterStatus);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('9. Graduação de status compatible -> operational apenas após execução real comprovada', () => {
    const freshId = 'vendor/untested-zdr-model';
    assert.equal(isModelOperational(freshId), false);

    registerOpenRouterModelsForTesting([
      { id: freshId, displayName: 'Vendor: Untested', supportsTools: true, zdrCompatible: true, eligibleForAccount: true },
    ]);
    assert.equal(resolveModelCapability(freshId).model?.status, 'compatible');

    markModelAsOperational(freshId);
    assert.equal(isModelOperational(freshId), true);
    assert.equal(resolveModelCapability(freshId).model?.status, 'operational');
  });

  test('10. Ordenação (newest, oldest, alphabetical) prioriza modelos elegíveis ZDR no topo', () => {
    const sample = [
      { id: 'vendor/b', displayName: 'Beta Model', createdAt: 200, compatibleForSelection: true },
      { id: 'vendor/a', displayName: 'Alpha Model', createdAt: 100, compatibleForSelection: true },
      { id: 'vendor/c', displayName: 'Gamma Model', createdAt: 300, compatibleForSelection: true },
      { id: 'vendor/incomp', displayName: 'AAA Incompatible', createdAt: 999, compatibleForSelection: false },
    ];

    const newest = sortCatalogModels(sample, 'newest');
    assert.equal(newest[0].id, 'vendor/c');
    assert.equal(newest[1].id, 'vendor/b');
    assert.equal(newest[2].id, 'vendor/a');
    assert.equal(newest[3].id, 'vendor/incomp');

    const oldest = sortCatalogModels(sample, 'oldest');
    assert.equal(oldest[0].id, 'vendor/a');
    assert.equal(oldest[1].id, 'vendor/b');
    assert.equal(oldest[2].id, 'vendor/c');

    const alpha = sortCatalogModels(sample, 'alphabetical');
    assert.equal(alpha[0].displayName, 'Alpha Model');
    assert.equal(alpha[1].displayName, 'Beta Model');
    assert.equal(alpha[2].displayName, 'Gamma Model');
  });

  test('11. Proteção contra entradas nulas/inválidas em resolveModelCapability e mapOpenRouterMetadataToCapability', () => {
    assert.equal(resolveModelCapability(undefined).isValid, false);
    assert.equal(resolveModelCapability(null).isValid, false);
    assert.equal(resolveModelCapability('').isValid, false);
    assert.equal(resolveModelInfo('').isValid, false);
    assert.equal(mapOpenRouterMetadataToCapability(null), null);
    assert.equal(mapOpenRouterMetadataToCapability({}), null);
    assert.equal(formatDeveloperDisplayName('meta-llama/llama-3.3').name, 'Meta');
    assert.equal(formatDeveloperDisplayName('anthropic/claude-sonnet-4').name, 'Anthropic');
  });
});
