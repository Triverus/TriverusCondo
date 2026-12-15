import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  executeAgentChat,
  resolveModelInfo,
} from '../agentExecutionEngine.js';
import {
  registerOpenRouterModelsForTesting,
  clearOpenRouterModelsForTesting,
  checkModelCapabilityForAgent,
} from '../modelCatalogService.js';
import { ToolRegistry } from '../src/tools/registry.js';
import '../auditoriaIndexService.js';

function createFictionalSupabaseAdmin() {
  const stages = [
    { id: 'stg_won', name: 'Contrato Assinado', slug: 'won', is_won: true, is_lost: false },
    { id: 'stg_open', name: 'Proposta Enviada', slug: 'proposta', is_won: false, is_lost: false },
  ];
  const leads = [
    {
      id: '11111111-1111-4111-8111-111111111101',
      name: 'Condomínio Teste Solaris',
      cnpj: '11111111000101',
      condominium_type: 'Residencial Vertical',
      administrator: 'Administradora Fictícia Alpha',
      unit_count: 120,
      address: 'Rua Fictícia das Palmeiras, 100',
      city: 'Campinas',
      lead_source: 'Teste OpenRouter Definitivo',
      current_stage_id: 'stg_won',
      responsible_user_id: 'test_user_or_1',
      created_at: '2026-10-01T12:00:00Z',
    },
  ];
  const profiles = [
    { id: 'test_user_or_1', is_active: true, role: 'colaborador', deleted_at: null },
    { id: 'test_user_inactive', is_active: false, role: 'colaborador', deleted_at: null },
  ];

  const buildQuery = (table) => {
    const state = { eq: [], inFilters: [], orClause: null, limitCount: null };
    const exec = () => {
      let rows = [];
      if (table === 'pipeline_stages' || table === 'stages') rows = [...stages];
      else if (table === 'leads') rows = [...leads];
      else if (table === 'profiles') rows = [...profiles];
      else if (table === 'user_permissions') rows = [{ user_id: 'test_user_or_1', can_manage_leads: false }];

      for (const [col, val] of state.eq) {
        rows = rows.filter((r) => String(r[col] ?? '') === String(val ?? ''));
      }
      for (const [col, vals] of state.inFilters) {
        const s = new Set((vals || []).map((v) => String(v)));
        rows = rows.filter((r) => s.has(String(r[col] ?? '')));
      }
      if (state.orClause) {
        const m = state.orClause.match(/%([^%]+)%/);
        const term = (m?.[1] || '').toLowerCase();
        if (term) {
          rows = rows.filter((r) =>
            String(r.name || '').toLowerCase().includes(term) ||
            String(r.city || '').toLowerCase().includes(term)
          );
        }
      }
      const total = rows.length;
      if (typeof state.limitCount === 'number') rows = rows.slice(0, state.limitCount);
      return { data: rows, count: total, error: null };
    };

    const chain = {
      select: () => chain,
      eq: (c, v) => { state.eq.push([c, v]); return chain; },
      in: (c, v) => { state.inFilters.push([c, v || []]); return chain; },
      ilike: (c, p) => {
        const term = String(p || '').replace(/%/g, '').toLowerCase();
        if (term) state.orClause = `${c}.ilike.%${term}%`;
        return chain;
      },
      or: (cl) => { state.orClause = cl; return chain; },
      order: () => chain,
      limit: (n) => { state.limitCount = n; return chain; },
      maybeSingle: async () => {
        const r = exec();
        return { data: r.data[0] || null, error: null };
      },
      then: (resolve, reject) => Promise.resolve(exec()).then(resolve, reject),
    };
    return chain;
  };

  return { from: (t) => buildQuery(t) };
}

function makeTestModel(overrides = {}) {
  return {
    id: 'openai/gpt-4o-mini',
    provider: 'openrouter',
    displayName: 'OpenAI: GPT-4o Mini',
    category: 'recommended',
    supportsTools: true,
    supportsThinking: false,
    supportsTemperature: true,
    supportsVision: true,
    supportsPdfReading: false,
    supportsStructuredOutput: true,
    contextWindow: 128000,
    maxFileSizeMb: 30,
    status: 'compatible',
    lastVerifiedAt: new Date().toISOString(),
    hasKnownDate: true,
    dateFormatted: '01/01/2026',
    versionScore: 100,
    zdrCompatible: true,
    eligibleForAccount: true,
    supportedParameters: ['tools', 'tool_choice', 'temperature'],
    ...overrides,
  };
}

describe('Triverus — OpenRouter Exclusive Universal Agent Engine Tests', () => {
  let originalFetch;
  let originalOrKey;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    originalOrKey = process.env.OPENROUTER_API_KEY;
    clearOpenRouterModelsForTesting();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalOrKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalOrKey;
    clearOpenRouterModelsForTesting();
  });

  test('1. OpenRouter é o motor único e padrão sem flag OPENROUTER_ENGINE_ENABLED e bloqueia modelos legados sem fallback', async () => {
    delete process.env.OPENROUTER_ENGINE_ENABLED;
    delete process.env.OPENROUTER_API_KEY;

    registerOpenRouterModelsForTesting([makeTestModel()]);

    // Modelos legados sem prefixo OpenRouter são rejeitados imediatamente
    const legacyGem = resolveModelInfo('gemini-2.5-pro');
    const legacyOai = resolveModelInfo('gpt-4o');
    assert.equal(legacyGem.isValid, false);
    assert.equal(legacyOai.isValid, false);

    const resLegacy = await executeAgentChat({
      agent: {
        id: 'ag_legacy_blocked',
        name: 'Agente Legado',
        role: 'Consultor CRM',
        prompt: '',
        brainProfile: 'equilibrado',
        modelId: 'gpt-4o',
        capabilities: { crm: true },
      },
      skipLiveCatalogSync: true,
      messages: [{ role: 'user', content: 'Olá' }],
    });
    assert.equal(resLegacy.ok, false);
    assert.equal(resLegacy.error, 'model_capability_incompatible');
    assert.equal(resLegacy.providerUsed, 'none');

    // Modelo OpenRouter válido sem OPENROUTER_API_KEY falha explicitamente na OpenRouter sem depender de flag
    const resNoKey = await executeAgentChat({
      agent: {
        id: 'ag_no_key',
        name: 'Agente OpenRouter',
        role: 'Consultor CRM',
        prompt: '',
        brainProfile: 'equilibrado',
        modelId: 'openai/gpt-4o-mini',
        capabilities: { crm: true },
      },
      skipLiveCatalogSync: true,
      messages: [{ role: 'user', content: 'Olá' }],
    });
    assert.equal(resNoKey.ok, false);
    assert.equal(resNoKey.error, 'openrouter_api_key_missing');
    assert.equal(resNoKey.providerUsed, 'none');
  });

  test('2. Roteadores automáticos (openrouter/auto, openrouter/free) são estritamente bloqueados', async () => {
    const agent = {
      id: 'ag_test_router',
      name: 'Agente Teste Router',
      role: 'Consultor',
      prompt: '',
      brainProfile: 'equilibrado',
      modelId: 'openrouter/auto',
      capabilities: { crm: true },
    };

    const resAuto = await executeAgentChat({
      agent,
      skipLiveCatalogSync: true,
      messages: [{ role: 'user', content: 'Olá' }],
    });
    assert.equal(resAuto.ok, false);
    assert.equal(resAuto.error, 'openrouter_router_forbidden');

    const resFree = await executeAgentChat({
      agent: { ...agent, modelId: 'openrouter/free' },
      skipLiveCatalogSync: true,
      messages: [{ role: 'user', content: 'Olá' }],
    });
    assert.equal(resFree.ok, false);
    assert.equal(resFree.error, 'openrouter_router_forbidden');
  });

  test('3. Tool calling multi-turno com OpenRouter, ZDR obrigatório, data_collection deny, usage/cost e ToolRegistry real', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-test-mock-key';
    registerOpenRouterModelsForTesting([makeTestModel()]);

    const capturedPayloads = [];
    let turn = 0;

    globalThis.fetch = async (url, init) => {
      assert.equal(String(url), 'https://openrouter.ai/api/v1/chat/completions');
      const body = JSON.parse(init.body);
      capturedPayloads.push(body);
      turn++;

      if (turn === 1) {
        return new Response(
          JSON.stringify({
            id: 'gen-turn-1',
            model: 'openai/gpt-4o-mini',
            provider: 'OpenAI',
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_crm_1',
                      type: 'function',
                      function: {
                        name: 'search_condominios',
                        arguments: JSON.stringify({ query: 'Solaris' }),
                      },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost: 0.00012 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(
        JSON.stringify({
          id: 'gen-turn-2',
          model: 'openai/gpt-4o-mini',
          provider: 'OpenAI',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: 'O Condomínio Teste Solaris possui 120 unidades e está localizado em Campinas.',
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 180, completion_tokens: 30, total_tokens: 210, cost: 0.00021 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const mockSupabaseAdmin = createFictionalSupabaseAdmin();
    const agent = {
      id: 'ag_crm_1',
      name: 'Consultor CRM Triverus',
      role: 'Analista Comercial',
      prompt: 'Sempre consulte os dados no CRM.',
      brainProfile: 'equilibrado',
      modelId: 'openai/gpt-4o-mini',
      capabilities: { crm: true, auditoria: false, google_drive: false, memorias: false, agenda: false },
    };

    const res = await executeAgentChat({
      agent,
      skipLiveCatalogSync: true,
      messages: [{ role: 'user', content: 'Quantas unidades tem o Condomínio Teste Solaris?' }],
      toolContext: {
        userId: 'test_user_or_1',
        isAdmin: false,
        isActive: true,
        userRole: 'colaborador',
        userPermissions: {},
        supabaseAdmin: mockSupabaseAdmin,
      },
    });

    assert.equal(res.ok, true);
    assert.equal(res.providerUsed, 'openrouter');
    assert.equal(res.modelRequested, 'openai/gpt-4o-mini');
    assert.equal(res.modelUsed, 'openai/gpt-4o-mini');
    assert.equal(res.openrouterUpstreamProvider, 'OpenAI');
    assert.equal(res.privacyEnforced?.zdr, true);
    assert.equal(res.privacyEnforced?.data_collection, 'deny');
    assert.equal(res.privacyEnforced?.externalPluginsBlocked, true);
    assert.equal(res.usage?.total_tokens, 330);
    assert.ok(Math.abs((res.usage?.cost || 0) - 0.00033) < 1e-8);
    assert.ok(res.text.includes('120 unidades'));
    assert.ok(res.toolsExecuted?.some((t) => t.name === 'search_condominios' && t.ok === true));

    assert.equal(capturedPayloads.length, 2);
    for (const p of capturedPayloads) {
      assert.equal(p.model, 'openai/gpt-4o-mini');
      assert.equal(p.provider?.zdr, true);
      assert.equal(p.provider?.data_collection, 'deny');
      assert.equal(p.plugins, undefined);
    }

    const toolMsg = capturedPayloads[1].messages.find((m) => m.role === 'tool');
    assert.ok(toolMsg);
    assert.equal(toolMsg.name, 'search_condominios');
    assert.ok(toolMsg.content.includes('Condomínio Teste Solaris'));
    assert.ok(toolMsg.content.includes('120'));
  });

  test('4. Bloqueio de modelo incompatível (sem tool calling, não-ZDR ou inelegível) sem fallback silencioso', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-test-mock-key';

    registerOpenRouterModelsForTesting([
      makeTestModel({ id: 'vendor/no-tools', supportsTools: false, supportedParameters: ['temperature'] }),
      makeTestModel({ id: 'vendor/no-zdr', zdrCompatible: false }),
      makeTestModel({ id: 'vendor/ineligible', eligibleForAccount: false }),
    ]);

    let llmCalled = false;
    globalThis.fetch = async () => {
      llmCalled = true;
      throw new Error('LLM não deveria ser chamada para modelos incompatíveis');
    };

    const baseAgent = {
      id: 'ag_incomp',
      name: 'Agente Teste',
      role: 'Auditor',
      prompt: '',
      brainProfile: 'equilibrado',
      capabilities: { crm: true },
    };

    const rNoTools = await executeAgentChat({
      agent: { ...baseAgent, modelId: 'vendor/no-tools' },
      skipLiveCatalogSync: true,
      messages: [{ role: 'user', content: 'Oi' }],
    });
    assert.equal(rNoTools.ok, false);
    assert.equal(rNoTools.error, 'model_capability_incompatible');

    const rNoZdr = await executeAgentChat({
      agent: { ...baseAgent, modelId: 'vendor/no-zdr' },
      skipLiveCatalogSync: true,
      messages: [{ role: 'user', content: 'Oi' }],
    });
    assert.equal(rNoZdr.ok, false);
    assert.equal(rNoZdr.error, 'model_capability_incompatible');

    const rIneligible = await executeAgentChat({
      agent: { ...baseAgent, modelId: 'vendor/ineligible' },
      skipLiveCatalogSync: true,
      messages: [{ role: 'user', content: 'Oi' }],
    });
    assert.equal(rIneligible.ok, false);
    assert.equal(rIneligible.error, 'model_capability_incompatible');

    assert.equal(llmCalled, false);
  });

  test('5. Modelo não encontrado ou falha da API OpenRouter retorna erro explícito sem fallback silencioso', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-test-mock-key';
    registerOpenRouterModelsForTesting([makeTestModel({ id: 'vendor/flaky-model' })]);

    const resUnlisted = await executeAgentChat({
      agent: {
        id: 'ag_unlisted',
        name: 'Agente',
        role: 'Analista',
        prompt: '',
        brainProfile: 'equilibrado',
        modelId: 'vendor/does-not-exist',
        capabilities: { crm: false },
      },
      skipLiveCatalogSync: true,
      messages: [{ role: 'user', content: 'Oi' }],
    });
    assert.equal(resUnlisted.ok, false);
    assert.equal(resUnlisted.providerUsed, 'none');
    assert.equal(resUnlisted.modelUsed, 'vendor/does-not-exist');

    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: { message: 'Model temporarily unavailable', code: 503 } }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      });

    const resApiFail = await executeAgentChat({
      agent: {
        id: 'ag_flaky',
        name: 'Agente Flaky',
        role: 'Analista',
        prompt: '',
        brainProfile: 'equilibrado',
        modelId: 'vendor/flaky-model',
        capabilities: { crm: false },
      },
      skipLiveCatalogSync: true,
      messages: [{ role: 'user', content: 'Oi' }],
    });

    assert.equal(resApiFail.ok, false);
    assert.equal(resApiFail.providerUsed, 'none');
    assert.equal(resApiFail.modelUsed, 'vendor/flaky-model');
    assert.ok(resApiFail.text.includes('Nenhuma substituição silenciosa foi aplicada'));
  });

  test('6. Auditoria Documental via OpenRouter mantém ferramentas indexadas + extração ZDR e bloqueia plugins OCR externos', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-test-mock-key';
    registerOpenRouterModelsForTesting([makeTestModel({ supportsPdfReading: false })]);

    if (!ToolRegistry.getTool('search_document_content')) {
      ToolRegistry.registerTool({
        id: 'search_document_content',
        name: 'search_document_content',
        description: 'Indexed search over Auditoria documents',
        module: 'auditoria',
        capabilityKey: 'auditoria',
        operationType: 'read',
        requiredAuth: 'active_user',
        parameters: { type: 'object', properties: { query: { type: 'string', description: 'query' } }, required: ['query'] },
        execute: async () => ({ ok: true, resultados: [] }),
      });
    }
    if (!ToolRegistry.getTool('read_document_section')) {
      ToolRegistry.registerTool({
        id: 'read_document_section',
        name: 'read_document_section',
        description: 'Indexed page reader over Auditoria documents',
        module: 'auditoria',
        capabilityKey: 'auditoria',
        operationType: 'read',
        requiredAuth: 'active_user',
        parameters: { type: 'object', properties: { pageNumber: { type: 'integer', description: 'page' } }, required: ['pageNumber'] },
        execute: async () => ({ ok: true }),
      });
    }

    const capRes = checkModelCapabilityForAgent('openai/gpt-4o-mini', { auditoria: true });
    assert.equal(capRes.isCompatible, true);

    let capturedTools = [];
    let capturedSystem = '';
    let capturedPlugins;
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      capturedTools = (body.tools || []).map((t) => t.function.name);
      capturedSystem = body.messages[0]?.content || '';
      capturedPlugins = body.plugins;
      return new Response(
        JSON.stringify({
          id: 'gen-audit',
          model: 'openai/gpt-4o-mini',
          provider: 'OpenAI',
          choices: [{ index: 0, message: { role: 'assistant', content: 'Consulta indexada concluída.' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const res = await executeAgentChat({
      agent: {
        id: 'ag_aud',
        name: 'Auditor Condominial',
        role: 'Especialista em Convenções',
        prompt: 'Consulte documentos indexados.',
        brainProfile: 'equilibrado',
        modelId: 'openai/gpt-4o-mini',
        capabilities: { auditoria: true },
      },
      skipLiveCatalogSync: true,
      messages: [{ role: 'user', content: 'Qual o horário de silêncio na convenção?' }],
    });

    assert.equal(res.ok, true);
    assert.equal(capturedPlugins, undefined);
    assert.ok(capturedTools.includes('search_document_content'), 'search_document_content deve permanecer disponível');
    assert.ok(capturedTools.includes('read_document_section'), 'read_document_section deve permanecer disponível');
    assert.ok(capturedSystem.includes('DIRETRIZ DE AUDITORIA DOCUMENTAL VIA OPENROUTER'));
  });

  test('Auditoria de planilha preserva rascunho, bloqueia citação falsa e lê blocos públicos', async t => {
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-test-mock-key';
    registerOpenRouterModelsForTesting([makeTestModel()]);
    t.mock.method(ToolRegistry, 'executeTool', async () => ({
      ok: true, paginas_contexto: [{documento_id:'x', arquivo:'teste.xlsx', pagina:3, texto:'D63: 20'}],
    }));
    async function simulate(outputs) {
      let calls = 0;
      globalThis.fetch = async () => {
        const message = calls++ === 0 ? {content:null, tool_calls:[{id:'a', type:'function',
          function:{name:'search_document_content',arguments:'{"query":"totais"}'}}]} : {content:outputs.shift()};
        return Response.json({model:'openai/gpt-4o-mini', choices:[{message:{role:'assistant', ...message}}]});
      };
      const result = await executeAgentChat({
        agent:{id:'a', name:'Auditoria', role:'Auditor', prompt:'Audite.', brainProfile:'equilibrado',
          modelId:'openai/gpt-4o-mini', capabilities:{auditoria:true}},
        skipLiveCatalogSync:true, clientContext:{mode:'auditoria',verifiedByServer:true,condoId:'c',category:'orcamento'},
        toolContext:{userId:'u',isActive:true,isAdmin:true},
        messages:[{role:'user',content:'1. Totais\n2. Cota'}],
      });
      return {result,calls};
    }
    const draft = '1. Totais D63 = 20 [[E1]]';
    const bad = 'D63 = 40 [[E99]]';
    for (const revision of [bad, null]) {
      const {result,calls} = await simulate([draft,revision]);
      assert.equal(result.error,'audit_review_incomplete');
      assert.match(result.text,/D63 = 20 \(teste.xlsx, Aba 3\)/);
      assert.doesNotMatch(result.text,/40|E99/);
      assert.equal(calls,3);
    }
    const blocked = await simulate([bad,bad]);
    assert.equal(blocked.result.ok,false);
    assert.equal(blocked.result.error,'audit_citation_invalid');
    assert.doesNotMatch(blocked.result.text,/40|E99/);
    const empty = await simulate([null,null]);
    assert.equal(empty.result.error,'empty_final_content');
    const valid = await simulate([null,[{type:'reasoning',text:'interno'},{type:'text',text:draft},
      {type:'text',text:'\n2. Cota pendente.'}]]);
    assert.equal(valid.result.ok,true);
    assert.doesNotMatch(valid.result.text,/interno/);
    assert.match(valid.result.text,/Cota pendente/);
  });

  test('Haiku na auditoria respeita o catálogo e não repete síntese após limite de saída', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-test-mock-key';
    const id = 'anthropic/claude-haiku-5.5';
    for (const [cap, thinking, expected] of [[10000,true,6144],[3000,false,3000]]) {
      registerOpenRouterModelsForTesting([makeTestModel({id,maxOutputTokens:cap,supportsThinking:thinking,
        supportedParameters:thinking ? ['tools','reasoning'] : ['tools']})]);
      const calls = [];
      globalThis.fetch = async (_, init) => {
        calls.push(JSON.parse(init.body));
        return Response.json({model:id,choices:[{finish_reason:'length',message:{role:'assistant',content:null}}]});
      };
      const result = await executeAgentChat({
        agent:{id:'a', name:'Auditoria', role:'Auditor', prompt:'Audite.', brainProfile:'equilibrado',
          modelId:id, capabilities:{auditoria:true}},
        skipLiveCatalogSync:true, clientContext:{mode:'auditoria',verifiedByServer:true,condoId:'c',category:'orcamento'},
        toolContext:{userId:'u',isActive:true,isAdmin:true},
        messages:[{role:'user',content:'Confira os totais.'}],
      });
      assert.equal(calls.length,1);
      assert.equal(calls[0].max_tokens,expected);
      assert.deepEqual(calls[0].reasoning,thinking ? {effort:'low'} : undefined);
      assert.equal(result.error,'audit_output_limit');
      assert.equal(result.ok,false);
    }
  });

  test('7. Modelos gratuitos (:free) seguem as mesmas regras de ZDR, elegibilidade e tools sem atalhos', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-test-mock-key';
    registerOpenRouterModelsForTesting([
      makeTestModel({
        id: 'vendor/free-valid:free',
        displayName: 'Vendor: Free Model',
        isFree: true,
        supportsTools: true,
        zdrCompatible: true,
        eligibleForAccount: true,
        pricing: { prompt: '0', completion: '0', inputPerMillionUsd: 0, outputPerMillionUsd: 0 },
      }),
      makeTestModel({
        id: 'vendor/free-no-zdr:free',
        displayName: 'Vendor: Free Without ZDR',
        isFree: true,
        supportsTools: true,
        zdrCompatible: false,
        eligibleForAccount: true,
      }),
    ]);

    const okFree = checkModelCapabilityForAgent('vendor/free-valid:free', { crm: true });
    assert.equal(okFree.isCompatible, true);

    const blockedFree = checkModelCapabilityForAgent('vendor/free-no-zdr:free', { crm: true });
    assert.equal(blockedFree.isCompatible, false);
    assert.ok(blockedFree.reason?.includes('ZDR'));

    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      assert.equal(body.model, 'vendor/free-valid:free');
      assert.equal(body.provider?.zdr, true);
      assert.equal(body.provider?.data_collection, 'deny');
      assert.equal(body.provider?.allow_fallbacks, false);
      return new Response(
        JSON.stringify({
          id: 'gen-free-1',
          model: 'vendor/free-valid:free',
          provider: 'VendorHost',
          choices: [{ index: 0, message: { role: 'assistant', content: 'Resposta via modelo gratuito ZDR.' } }],
          usage: { prompt_tokens: 15, completion_tokens: 8, total_tokens: 23, cost: 0 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const res = await executeAgentChat({
      agent: {
        id: 'ag_free',
        name: 'Agente Free',
        role: 'Assistente',
        prompt: '',
        brainProfile: 'economico',
        modelId: 'vendor/free-valid:free',
        capabilities: { crm: true },
      },
      skipLiveCatalogSync: true,
      messages: [{ role: 'user', content: 'Olá' }],
    });

    assert.equal(res.ok, true);
    assert.equal(res.modelUsed, 'vendor/free-valid:free');
    assert.equal(res.providerUsed, 'openrouter');
  });
});
