import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import '../crmTools.js';
import { computeCrmPipelineSummary } from '../crmTools.js';
import {
  buildAgentSystemPrompt,
  executeAgentChat,
} from '../agentExecutionEngine.js';
import {
  registerOpenRouterModelsForTesting,
  clearOpenRouterModelsForTesting,
} from '../modelCatalogService.js';
import { ToolRegistry } from '../src/tools/registry.js';

function makeGeminiFlashLiteModel(overrides = {}) {
  return {
    id: 'google/gemini-3.1-flash-lite',
    provider: 'openrouter',
    displayName: 'Google: Gemini 3.1 Flash Lite',
    category: 'recommended',
    supportsTools: true,
    maxPrivacyToolsSupported: true,
    safetyRetentionToolsSupported: true,
    supportsThinking: false,
    supportsTemperature: true,
    supportsVision: true,
    supportsPdfReading: false,
    supportsStructuredOutput: true,
    contextWindow: 1000000,
    maxFileSizeMb: 30,
    status: 'compatible',
    lastVerifiedAt: new Date().toISOString(),
    hasKnownDate: true,
    dateFormatted: '01/03/2026',
    versionScore: 100,
    zdrCompatible: true,
    maxPrivacySupported: true,
    safetyRetentionSupported: true,
    verifiedNonTrainingProviders: ['Google Vertex'],
    eligibleForAccount: true,
    supportedParameters: ['tools', 'tool_choice', 'temperature'],
    ...overrides,
  };
}

function buildOfficialStagesDataset() {
  return [
    { id: 'stg-inicio', name: 'Início', slug: 'inicio', position: 1, is_won: false, is_lost: false },
    { id: 'stg-reuniao', name: 'Reunião', slug: 'reuniao', position: 2, is_won: false, is_lost: false },
    { id: 'stg-proposta', name: 'Proposta', slug: 'proposta', position: 3, is_won: false, is_lost: false },
    { id: 'stg-negociacao', name: 'Negociação', slug: 'negociacao', position: 4, is_won: false, is_lost: false },
    { id: 'stg-contrato', name: 'Contrato', slug: 'contrato', position: 5, is_won: false, is_lost: false },
    { id: 'stg-cliente', name: 'Cliente', slug: 'cliente', position: 6, is_won: true, is_lost: false },
    { id: 'stg-perdido', name: 'Perdido', slug: 'perdido', position: 7, is_won: false, is_lost: true },
  ];
}

function build41LeadsDataset() {
  // Distribuição realista: 11 Cliente (is_won), 4 Perdido (is_lost), 26 Aberto (incl. 3 em Contrato) = 41 total
  const distribution = [
    { stageId: 'stg-inicio', count: 8, prefix: 'Condomínio Início' },
    { stageId: 'stg-reuniao', count: 6, prefix: 'Condomínio Reunião' },
    { stageId: 'stg-proposta', count: 5, prefix: 'Condomínio Proposta' },
    { stageId: 'stg-negociacao', count: 4, prefix: 'Condomínio Negociação' },
    { stageId: 'stg-contrato', count: 3, prefix: 'Condomínio Contrato' },
    { stageId: 'stg-cliente', count: 11, prefix: 'Condomínio Cliente' },
    { stageId: 'stg-perdido', count: 4, prefix: 'Condomínio Perdido' },
  ];

  const leads = [];
  let seq = 1;
  for (const item of distribution) {
    for (let i = 1; i <= item.count; i++) {
      const idx = String(seq).padStart(2, '0');
      leads.push({
        id: `lead-${idx}`,
        name: `${item.prefix} ${i}`,
        cnpj: `123456780001${idx}`,
        condominium_type: 'Residencial Vertical',
        administrator: 'Administradora Triverus Mock',
        unit_count: 80 + seq,
        address: `Av. Paulista, ${100 + seq}`,
        city: 'São Paulo',
        lead_source: 'Indicação',
        current_stage_id: item.stageId,
        responsible_user_id: 'user-ativo-1',
        created_at: `2026-10-${String((seq % 28) + 1).padStart(2, '0')}T10:00:00Z`,
      });
      seq++;
    }
  }
  return leads;
}

function createSupabaseMock({
  stages = buildOfficialStagesDataset(),
  leads = build41LeadsDataset(),
  stagesError = null,
  profiles = [{ id: 'user-ativo-1', is_active: true, role: 'colaborador', deleted_at: null }],
} = {}) {
  const buildQuery = (table) => {
    const state = {
      eq: [],
      inFilters: [],
      orClause: null,
      limitCount: null,
      rangeStart: null,
      rangeEnd: null,
    };

    const exec = () => {
      if (table === 'pipeline_stages') {
        if (stagesError) {
          return { data: null, count: null, error: stagesError };
        }
        return { data: [...stages], count: stages.length, error: null };
      }

      let rows = [];
      if (table === 'leads') rows = [...leads];
      else if (table === 'profiles') rows = [...profiles];
      else if (table === 'user_permissions') rows = [{ user_id: 'user-ativo-1', can_manage_leads: false }];

      for (const [col, val] of state.eq) {
        rows = rows.filter((r) => String(r[col] ?? '') === String(val ?? ''));
      }
      for (const [col, vals] of state.inFilters) {
        const s = new Set((vals || []).map((v) => String(v)));
        rows = rows.filter((r) => s.has(String(r[col] ?? '')));
      }
      if (state.orClause) {
        const matches = [...state.orClause.matchAll(/%([^%]+)%/g)].map((m) => m[1].toLowerCase());
        if (matches.length > 0) {
          rows = rows.filter((r) =>
            matches.some(
              (term) =>
                String(r.name || '').toLowerCase().includes(term) ||
                String(r.city || '').toLowerCase().includes(term) ||
                String(r.administrator || '').toLowerCase().includes(term) ||
                String(r.cnpj || '').toLowerCase().includes(term)
            )
          );
        }
      }

      const total = rows.length;
      if (state.rangeStart !== null && state.rangeEnd !== null) {
        rows = rows.slice(state.rangeStart, state.rangeEnd + 1);
      } else if (typeof state.limitCount === 'number') {
        rows = rows.slice(0, state.limitCount);
      }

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
      range: (from, to) => { state.rangeStart = from; state.rangeEnd = to; return chain; },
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

describe('Triverus — Etapa 1: Confiabilidade Real do Agente CRM', () => {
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

  test('1. Contagem determinística reflete pipeline_stages (41 leads = 11 Cliente / 26 Abertas incl. 3 Contrato / 4 Perdidas)', async () => {
    const db = createSupabaseMock();
    const summary = await computeCrmPipelineSummary(db, { dbClientMode: 'context_supabase_admin' });

    assert.equal(summary.ok, true);
    assert.equal(summary.total_leads_no_crm, 41);
    assert.equal(summary.clientes_count, 11);
    assert.equal(summary.oportunidades_abertas_count, 26);
    assert.equal(summary.oportunidades_perdidas_count, 4);
    assert.equal(summary.etapas_sem_vinculo_count, 0);
    assert.equal(summary.distribuicao_por_etapa.length, 7);

    const contratoStage = summary.distribuicao_por_etapa.find((s) => s.slug === 'contrato');
    assert.equal(contratoStage?.stage_name, 'Contrato');
    assert.equal(contratoStage?.is_won, false);
    assert.equal(contratoStage?.is_lost, false);
    assert.equal(contratoStage?.category, 'aberto');
    assert.equal(contratoStage?.count, 3);

    const clienteStage = summary.distribuicao_por_etapa.find((s) => s.slug === 'cliente');
    assert.equal(clienteStage?.is_won, true);
    assert.equal(clienteStage?.category, 'cliente');
    assert.equal(clienteStage?.count, 11);

    // Verifica também via ToolRegistry (get_crm_pipeline_summary e search_condominios)
    const context = {
      userId: 'user-ativo-1',
      supabaseAdmin: db,
      agentCapabilities: { crm: true, auditoria: false },
    };

    const resSummaryTool = await ToolRegistry.executeTool('get_crm_pipeline_summary', {}, context);
    assert.equal(resSummaryTool.ok, true);
    assert.equal(resSummaryTool.total_leads_no_crm, 41);
    assert.equal(resSummaryTool.clientes_count, 11);
    assert.equal(resSummaryTool.oportunidades_abertas_count, 26);
    assert.equal(resSummaryTool.oportunidades_perdidas_count, 4);

    // Filtrando pela etapa "Contrato" deve trazer exatamente os 3 abertos (nunca como clientes)
    const resContrato = await ToolRegistry.executeTool('search_condominios', { stage: 'Contrato' }, context);
    assert.equal(resContrato.ok, true);
    assert.equal(resContrato.count, 3);
    assert.ok(resContrato.condominios.every((c) => c.stage_name === 'Contrato' && c.is_won === false && c.is_client === false));
    assert.equal(resContrato.clientes_count, 11);
    assert.equal(resContrato.oportunidades_abertas_count, 26);
    assert.equal(resContrato.oportunidades_perdidas_count, 4);
  });

  test('2. Fail-closed: erro ou retorno vazio de pipeline_stages bloqueia contagem em vez de devolver 0 / 41 / 0', async () => {
    const dbWithError = createSupabaseMock({
      stagesError: { message: 'permission denied for table pipeline_stages', code: '42501' },
    });
    const contextErr = {
      userId: 'user-ativo-1',
      supabaseAdmin: dbWithError,
      agentCapabilities: { crm: true, auditoria: false },
    };

    const resSummaryErr = await ToolRegistry.executeTool('get_crm_pipeline_summary', {}, contextErr);
    assert.equal(resSummaryErr.ok, false);
    assert.equal(resSummaryErr.error, 'pipeline_stages_unavailable');

    const resSearchErr = await ToolRegistry.executeTool('search_condominios', {}, contextErr);
    assert.equal(resSearchErr.ok, false);
    assert.equal(resSearchErr.error, 'pipeline_stages_unavailable');
    assert.equal(resSearchErr.condominios.length, 0);

    const dbWithEmptyStages = createSupabaseMock({ stages: [] });
    const contextEmpty = {
      userId: 'user-ativo-1',
      supabaseAdmin: dbWithEmptyStages,
      agentCapabilities: { crm: true, auditoria: false },
    };
    const resEmpty = await ToolRegistry.executeTool('get_crm_pipeline_summary', {}, contextEmpty);
    assert.equal(resEmpty.ok, false);
    assert.equal(resEmpty.error, 'pipeline_stages_unavailable');
  });

  test('3. Filtro onlyClients=true ou stageCategory="cliente" com 0 clientes não vaza leads abertos ou perdidos', async () => {
    const leadsWithoutClients = build41LeadsDataset().filter((l) => l.current_stage_id !== 'stg-cliente');
    const dbNoClients = createSupabaseMock({ leads: leadsWithoutClients });
    const context = {
      userId: 'user-ativo-1',
      supabaseAdmin: dbNoClients,
      agentCapabilities: { crm: true, auditoria: false },
    };

    const resOnlyClients = await ToolRegistry.executeTool('search_condominios', { onlyClients: true }, context);
    assert.equal(resOnlyClients.ok, true);
    assert.equal(resOnlyClients.clientes_count, 0);
    assert.equal(resOnlyClients.condominios.length, 0);
    assert.equal(resOnlyClients.count, 0);

    const resStageCat = await ToolRegistry.executeTool('search_condominios', { stageCategory: 'cliente' }, context);
    assert.equal(resStageCat.ok, true);
    assert.equal(resStageCat.condominios.length, 0);
  });

  test('4. Paginação automática supera limites de 100 e 1000 leads sem truncamento', async () => {
    const manyLeads = [];
    for (let i = 1; i <= 1250; i++) {
      let stageId = 'stg-proposta';
      if (i <= 250) stageId = 'stg-cliente';
      else if (i <= 400) stageId = 'stg-perdido';
      manyLeads.push({
        id: `lead-big-${String(i).padStart(4, '0')}`,
        name: `Condomínio Lote ${i}`,
        current_stage_id: stageId,
      });
    }

    const dbBig = createSupabaseMock({ leads: manyLeads });
    const summary = await computeCrmPipelineSummary(dbBig, { dbClientMode: 'context_supabase_admin' });

    assert.equal(summary.ok, true);
    assert.equal(summary.total_leads_no_crm, 1250);
    assert.equal(summary.clientes_count, 250);
    assert.equal(summary.oportunidades_perdidas_count, 150);
    assert.equal(summary.oportunidades_abertas_count, 850);
    assert.equal(summary._diagnostics.pagesFetched, 2);
    assert.equal(summary._diagnostics.leadsFetchedCount, 1250);
  });

  test('5. Fallback autenticado para scopedSupabase funciona quando supabaseAdmin é null e registra dbClientMode correto', async () => {
    const dbScoped = createSupabaseMock();
    const context = {
      userId: 'user-ativo-1',
      supabaseAdmin: null,
      scopedSupabase: dbScoped,
      agentCapabilities: { crm: true, auditoria: false },
    };

    const res = await ToolRegistry.executeTool('get_crm_pipeline_summary', {}, context);
    assert.equal(res.ok, true);
    assert.equal(res.total_leads_no_crm, 41);
    assert.equal(res.clientes_count, 11);
    assert.equal(res._diagnostics.dbClientMode, 'context_scoped_user');
  });

  test('6. Prompt CRM atualizado respeita regras oficiais e Teste Gemini executa fluxo com executionTrace sem PII/segredos', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-secret-must-not-leak';
    registerOpenRouterModelsForTesting([makeGeminiFlashLiteModel()]);

    const testeGeminiCrmAgent = {
      id: 'agent_teste_gemini',
      name: 'Teste Gemini',
      role: 'Analista Comercial CRM',
      prompt: 'Responda com precisão usando exclusivamente dados reais consultados.',
      brainProfile: 'balanced',
      modelId: 'google/gemini-3.1-flash-lite',
      capabilities: {
        crm: true,
        auditoria: false,
        google_drive: false,
        memorias: false,
        agenda: false,
      },
    };

    const promptWithCrm = buildAgentSystemPrompt(
      testeGeminiCrmAgent,
      'Google: Gemini 3.1 Flash Lite',
      'Equilibrado',
      'OpenRouter (ZDR)',
      testeGeminiCrmAgent.capabilities
    );

    assert.ok(promptWithCrm.includes('Início'));
    assert.ok(promptWithCrm.includes('Contrato'));
    assert.ok(promptWithCrm.includes('NÃO um cliente convertido'));
    assert.ok(promptWithCrm.includes('Auditoria Detectiva'));
    assert.ok(promptWithCrm.includes('Triverus Academy'));
    assert.ok(promptWithCrm.includes('temperature'));
    assert.ok(promptWithCrm.includes('get_crm_pipeline_summary'));
    assert.ok(promptWithCrm.includes('não invente SLAs'));

    const db = createSupabaseMock();
    let callTurn = 0;

    globalThis.fetch = async (url) => {
      if (String(url).includes('/chat/completions')) {
        callTurn++;
        if (callTurn === 1) {
          return new Response(
            JSON.stringify({
              id: 'or_turn_1',
              model: 'google/gemini-3.1-flash-lite',
              provider: 'Google Vertex',
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                      {
                        id: 'call_summary_1',
                        type: 'function',
                        function: { name: 'get_crm_pipeline_summary', arguments: '{}' },
                      },
                      {
                        id: 'call_search_1',
                        type: 'function',
                        function: { name: 'search_condominios', arguments: JSON.stringify({ limit: 3 }) },
                      },
                    ],
                  },
                },
              ],
              usage: { prompt_tokens: 180, completion_tokens: 40, total_tokens: 220 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }

        return new Response(
          JSON.stringify({
            id: 'or_turn_2',
            model: 'google/gemini-3.1-flash-lite',
            provider: 'Google Vertex',
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content:
                    'No CRM constam 41 condomínios no total: 11 clientes convertidos, 26 oportunidades em aberto e 4 oportunidades perdidas. Exemplos reais da carteira: Condomínio Início 1, Condomínio Início 2 e Condomínio Início 3.',
                },
              },
            ],
            usage: { prompt_tokens: 420, completion_tokens: 65, total_tokens: 485 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    const result = await executeAgentChat({
      agent: testeGeminiCrmAgent,
      skipLiveCatalogSync: true,
      messages: [
        {
          role: 'user',
          content:
            'Quantos condomínios existem no CRM? Quantos são clientes, quantos estão em aberto e quantos estão perdidos? Cite três nomes reais.',
        },
      ],
      toolContext: {
        userId: 'user-ativo-1',
        supabaseAdmin: db,
      },
      clientContext: {
        requestId: 'req_stage1_test',
      },
    });

    assert.equal(result.ok, true);
    assert.equal(result.modelUsed, 'google/gemini-3.1-flash-lite');
    assert.ok(result.text.includes('41 condomínios'));
    assert.ok(result.text.includes('11 clientes'));
    assert.ok(result.text.includes('26 oportunidades em aberto'));
    assert.ok(result.text.includes('4 oportunidades perdidas'));

    // Verifica executionTrace completo e seguro (sem PII nem chave OpenRouter)
    assert.ok(result.executionTrace);
    assert.equal(result.executionTrace.requestId, 'req_stage1_test');
    assert.ok(result.executionTrace.toolsExposed.includes('get_crm_pipeline_summary'));
    assert.ok(result.executionTrace.toolsExposed.includes('search_condominios'));
    assert.equal(result.executionTrace.steps.length, 2);

    const firstStepExecutions = result.executionTrace.steps[0].toolExecutions;
    assert.equal(firstStepExecutions.length, 2);
    assert.equal(firstStepExecutions[0].name, 'get_crm_pipeline_summary');
    assert.equal(firstStepExecutions[0].ok, true);
    assert.equal(firstStepExecutions[0].summaryCounts.total_leads_no_crm, 41);
    assert.equal(firstStepExecutions[0].summaryCounts.clientes_count, 11);
    assert.equal(firstStepExecutions[0].summaryCounts.oportunidades_abertas_count, 26);
    assert.equal(firstStepExecutions[0].summaryCounts.oportunidades_perdidas_count, 4);
    assert.equal(firstStepExecutions[0].diagnostics.stagesSource, 'pipeline_stages');

    const serializedTrace = JSON.stringify(result.executionTrace);
    assert.ok(!serializedTrace.includes('sk-or-v1'));
    assert.ok(!serializedTrace.includes('123456780001'));
    assert.ok(!serializedTrace.includes('Av. Paulista'));
  });

  test('7. Regressão: quando supabaseAdmin retorna permission denied em pipeline_stages, faz fallback automático para scopedSupabase sem falhar', async () => {
    const dbAdminPermDenied = createSupabaseMock({
      stagesError: { message: 'permission denied for table pipeline_stages', code: '42501' },
    });
    const dbScopedWorking = createSupabaseMock();

    const context = {
      userId: 'user-ativo-1',
      supabaseAdmin: dbAdminPermDenied,
      scopedSupabase: dbScopedWorking,
      agentCapabilities: { crm: true, auditoria: false },
    };

    const resSummary = await ToolRegistry.executeTool('get_crm_pipeline_summary', {}, context);
    assert.equal(resSummary.ok, true);
    assert.equal(resSummary.total_leads_no_crm, 41);
    assert.equal(resSummary.clientes_count, 11);
    assert.equal(resSummary.oportunidades_abertas_count, 26);
    assert.equal(resSummary.oportunidades_perdidas_count, 4);
    assert.equal(resSummary._diagnostics.dbClientMode, 'context_scoped_user_fallback');
    assert.equal(resSummary._diagnostics.fallbackApplied, true);
    assert.equal(resSummary._diagnostics.fallbackCode, '42501');

    const resSearch = await ToolRegistry.executeTool('search_condominios', { stage: 'Contrato' }, context);
    assert.equal(resSearch.ok, true);
    assert.equal(resSearch.count, 3);
    assert.equal(resSearch._diagnostics.dbClientMode, 'context_scoped_user_fallback');

    // Se ambos falharem com permission denied, continua fail-closed
    const resBothDenied = await ToolRegistry.executeTool('get_crm_pipeline_summary', {}, {
      userId: 'user-ativo-1',
      supabaseAdmin: dbAdminPermDenied,
      scopedSupabase: dbAdminPermDenied,
      agentCapabilities: { crm: true, auditoria: false },
    });
    assert.equal(resBothDenied.ok, false);
    assert.equal(resBothDenied.error, 'pipeline_stages_unavailable');
  });
});
