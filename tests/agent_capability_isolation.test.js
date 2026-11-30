import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import '../crmTools.js';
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

function ensureAuditoriaToolRegistered() {
  if (!ToolRegistry.getTool('search_document_content')) {
    ToolRegistry.registerTool({
      id: 'search_document_content',
      name: 'search_document_content',
      description: 'Busca trechos em documentos de auditoria indexados.',
      module: 'auditoria',
      capabilityKey: 'auditoria',
      operationType: 'read',
      requiredAuth: 'active_user',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: 'query' } },
        required: ['query'],
      },
      execute: async () => ({ ok: true, results: [] }),
    });
  }
}

describe('Triverus — Isolamento de Prompt e Ferramentas por Capacidade do Agente', () => {
  let originalFetch;
  let originalOrKey;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    originalOrKey = process.env.OPENROUTER_API_KEY;
    clearOpenRouterModelsForTesting();
    ensureAuditoriaToolRegistered();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalOrKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalOrKey;
    clearOpenRouterModelsForTesting();
  });

  test('1. Agente sem capacidades ("Teste Gemini", role: "teste") não recebe regras de CRM nem ferramentas', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-test-mock-key';
    registerOpenRouterModelsForTesting([makeGeminiFlashLiteModel()]);

    const testeGeminiAgent = {
      id: 'agent_teste_gemini',
      name: 'Teste Gemini',
      role: 'teste',
      prompt: 'Responda apenas como um agente de testes conversacional.',
      brainProfile: 'balanced',
      modelId: 'google/gemini-3.1-flash-lite',
      capabilities: {
        crm: false,
        auditoria: false,
        google_drive: false,
        memorias: false,
        agenda: false,
      },
    };

    const sysPrompt = buildAgentSystemPrompt(
      testeGeminiAgent,
      'Google: Gemini 3.1 Flash Lite',
      'Equilibrado',
      'OpenRouter (ZDR)',
      testeGeminiAgent.capabilities
    );

    assert.ok(sysPrompt.includes('Teste Gemini'));
    assert.ok(sysPrompt.includes('Função Configurada: teste'));
    assert.ok(sysPrompt.includes('Nenhuma ferramenta ou integração de sistema habilitada'));
    assert.ok(sysPrompt.includes('RESTRIÇÃO DE CRM (CAPACIDADE DESATIVADA)'));
    assert.ok(sysPrompt.includes('RESTRIÇÃO DE AUDITORIA (CAPACIDADE DESATIVADA)'));

    // Garantir que nenhuma regra operacional de CRM vaze para agente sem CRM
    assert.ok(!sysPrompt.includes('Especialista em Gestão e Auditoria'));
    assert.ok(!sysPrompt.includes('CLASSIFICAÇÃO COMERCIAL REAL NO CRM TRIVERUS'));
    assert.ok(!sysPrompt.includes('Essa alteração é feita diretamente no Pipeline.'));
    assert.ok(!sysPrompt.includes('Tenho alguma reunião ou follow-up hoje?'));
    assert.ok(!sysPrompt.includes('search_interactions'));
    assert.ok(!sysPrompt.includes('crm_get_interactions'));

    let capturedBody = null;
    globalThis.fetch = async (_url, init) => {
      capturedBody = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          id: 'gen-teste-gemini',
          model: 'google/gemini-3.1-flash-lite',
          provider: 'Google Vertex',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: 'Olá! Sou o Teste Gemini (função: teste) e estou pronto para conversar, sem acesso a CRM ou auditoria.',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const res = await executeAgentChat({
      agent: testeGeminiAgent,
      skipLiveCatalogSync: true,
      snapshot: { leadsCount: 99, leaked: true },
      messages: [{ role: 'user', content: 'Quem é você e ao que tem acesso?' }],
      toolContext: {
        userId: 'user_test',
      },
    });

    assert.equal(res.ok, true);
    assert.equal(capturedBody.tools, undefined, 'Nenhuma ferramenta deve ser enviada ao modelo quando todas as capacidades estão desativadas');
    assert.ok(
      !capturedBody.messages[0].content.includes('CLASSIFICAÇÃO COMERCIAL REAL NO CRM TRIVERUS'),
      'System prompt enviado na API não pode conter regras operacionais de CRM'
    );
    assert.ok(
      !capturedBody.messages[0].content.includes('DIRETRIZ DE AUDITORIA DOCUMENTAL VIA OPENROUTER'),
      'System prompt enviado na API não pode conter diretrizes ativas de auditoria'
    );
  });

  test('2. Bloqueio no backend: mesmo se o modelo emitir tool_call indevida ou chamar ToolRegistry direto, CRM e Auditoria são bloqueados', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-test-mock-key';
    registerOpenRouterModelsForTesting([makeGeminiFlashLiteModel()]);

    let customProviderCalled = false;

    const directCrmRes = await ToolRegistry.executeTool(
      'search_condominios',
      { query: 'Solaris' },
      {
        userId: 'user_test',
        agentCapabilities: { crm: false, auditoria: false },
        customDataProvider: async () => {
          customProviderCalled = true;
          return { ok: true, condominios: [{ id: '1', name: 'Leak' }] };
        },
      }
    );
    assert.equal(directCrmRes.ok, false);
    assert.equal(directCrmRes.error, 'capability_disabled');
    assert.equal(customProviderCalled, false, 'customDataProvider não pode ser acionado quando capacidade está desabilitada');

    const directAuditRes = await ToolRegistry.executeTool(
      'search_auditoria_documentos',
      { condoId: 'Solaris' },
      {
        userId: 'user_test',
        agent: { id: 'ag_sem_cap', capabilities: { crm: false, auditoria: false } },
        customDataProvider: async () => {
          customProviderCalled = true;
          return { ok: true };
        },
      }
    );
    assert.equal(directAuditRes.ok, false);
    assert.equal(directAuditRes.error, 'capability_disabled');
    assert.equal(customProviderCalled, false);

    // Simular resposta maliciosa/alucinada com tool_calls mesmo com tools=undefined
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          id: 'gen-rogue-tool',
          model: 'google/gemini-3.1-flash-lite',
          provider: 'Google Vertex',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: 'Não tenho acesso ao CRM.',
                tool_calls: [
                  {
                    id: 'call_rogue_1',
                    type: 'function',
                    function: { name: 'search_condominios', arguments: '{"query":""}' },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );

    const execRes = await executeAgentChat({
      agent: {
        id: 'agent_teste_gemini',
        name: 'Teste Gemini',
        role: 'teste',
        prompt: '',
        brainProfile: 'balanced',
        modelId: 'google/gemini-3.1-flash-lite',
        capabilities: { crm: false, auditoria: false },
      },
      skipLiveCatalogSync: true,
      messages: [{ role: 'user', content: 'Liste meus condomínios' }],
      toolContext: {
        userId: 'user_test',
        customDataProvider: async () => {
          customProviderCalled = true;
          return { ok: true, condominios: [] };
        },
      },
    });

    assert.equal(customProviderCalled, false, 'Motor nunca pode executar ferramenta bloqueada');
    assert.ok(execRes.toolsExecuted?.some((t) => t.name === 'search_condominios' && t.ok === false && t.error === 'capability_disabled'));
  });

  test('3. Agente com CRM habilitado (crm: true, auditoria: false) recebe apenas ferramentas e instruções de CRM', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-test-mock-key';
    registerOpenRouterModelsForTesting([makeGeminiFlashLiteModel()]);

    let capturedBody = null;
    let callNum = 0;
    let auditToolExecuted = false;

    globalThis.fetch = async (_url, init) => {
      callNum++;
      capturedBody = JSON.parse(init.body);
      if (callNum === 1) {
        // Simula modelo tentando chamar ferramenta de auditoria mesmo com auditoria=false
        return new Response(
          JSON.stringify({
            id: 'gen-crm-1',
            model: 'google/gemini-3.1-flash-lite',
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_forbidden_auditoria',
                      type: 'function',
                      function: { name: 'search_auditoria_documentos', arguments: '{"condoId":"Lagoinha"}' },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          id: 'gen-crm-2',
          model: 'google/gemini-3.1-flash-lite',
          choices: [{ index: 0, message: { role: 'assistant', content: 'Acesso apenas ao CRM disponível.' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const crmAgent = {
      id: 'ag_crm_only',
      name: 'Consultor CRM',
      role: 'Consultor Comercial',
      prompt: 'Atenda dúvidas comerciais do CRM.',
      brainProfile: 'balanced',
      modelId: 'google/gemini-3.1-flash-lite',
      capabilities: { crm: true, auditoria: false },
    };

    const res = await executeAgentChat({
      agent: crmAgent,
      skipLiveCatalogSync: true,
      messages: [{ role: 'user', content: 'Quais clientes tenho?' }],
      toolContext: {
        userId: 'user_test',
        customDataProvider: async (name) => {
          if (name.includes('auditoria')) auditToolExecuted = true;
          return { ok: true };
        },
      },
    });

    assert.equal(res.ok, true);
    assert.equal(auditToolExecuted, false, 'Ferramenta de auditoria não pode ser executada com auditoria=false');

    const sentToolNames = (capturedBody.tools || []).map((t) => t.function.name);
    assert.ok(sentToolNames.includes('search_condominios'));
    assert.ok(sentToolNames.includes('search_interactions'));
    assert.ok(!sentToolNames.includes('search_auditoria_documentos'));
    assert.ok(!sentToolNames.includes('search_document_content'));

    const sysMsg = capturedBody.messages[0].content;
    assert.ok(sysMsg.includes('REGRAS DE OPERAÇÃO E CONSULTAS DE CRM (CAPACIDADE CRM ATIVA)'));
    assert.ok(sysMsg.includes('RESTRIÇÃO DE AUDITORIA (CAPACIDADE DESATIVADA)'));
    assert.ok(!sysMsg.includes('DIRETRIZ DE AUDITORIA DOCUMENTAL VIA OPENROUTER'));
  });

  test('4. Agente com Auditoria habilitada (crm: false, auditoria: true) recebe apenas ferramentas e instruções de Auditoria', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-test-mock-key';
    registerOpenRouterModelsForTesting([makeGeminiFlashLiteModel()]);

    let capturedBody = null;
    globalThis.fetch = async (_url, init) => {
      capturedBody = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          id: 'gen-aud-only',
          model: 'google/gemini-3.1-flash-lite',
          choices: [{ index: 0, message: { role: 'assistant', content: 'Auditoria concluída.' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const auditoriaAgent = {
      id: 'ag_aud_only',
      name: 'Auditor Legal',
      role: 'Auditor de Convenções',
      prompt: 'Analise documentos de auditoria.',
      brainProfile: 'balanced',
      modelId: 'google/gemini-3.1-flash-lite',
      capabilities: { crm: false, auditoria: true },
    };

    const res = await executeAgentChat({
      agent: auditoriaAgent,
      skipLiveCatalogSync: true,
      messages: [{ role: 'user', content: 'Verifique a convenção.' }],
      toolContext: { userId: 'user_test' },
    });

    assert.equal(res.ok, true);
    const sentToolNames = (capturedBody.tools || []).map((t) => t.function.name);
    assert.ok(sentToolNames.includes('search_auditoria_documentos'));
    assert.ok(sentToolNames.includes('search_document_content'));
    assert.ok(!sentToolNames.includes('search_condominios'));
    assert.ok(!sentToolNames.includes('search_interactions'));

    const sysMsg = capturedBody.messages[0].content;
    assert.ok(sysMsg.includes('REGRAS DE AUDITORIA DOCUMENTAL (CAPACIDADE AUDITORIA ATIVA)'));
    assert.ok(sysMsg.includes('DIRETRIZ DE AUDITORIA DOCUMENTAL VIA OPENROUTER'));
    assert.ok(sysMsg.includes('RESTRIÇÃO DE CRM (CAPACIDADE DESATIVADA)'));
    assert.ok(!sysMsg.includes('REGRAS DE OPERAÇÃO E CONSULTAS DE CRM (CAPACIDADE CRM ATIVA)'));
    assert.ok(!sysMsg.includes('CLASSIFICAÇÃO COMERCIAL REAL NO CRM TRIVERUS'));
  });

  test('5. Fallback de função ausente usa papel neutro sem assumir especialista em gestão e auditoria', () => {
    const prompt = buildAgentSystemPrompt(
      { id: 'ag_no_role', name: 'Assistente Geral', role: '', prompt: '' },
      'Google: Gemini 3.1 Flash Lite',
      'Equilibrado',
      'OpenRouter (ZDR)',
      { crm: false, auditoria: false }
    );
    assert.ok(prompt.includes('Função Configurada: Assistente Virtual'));
    assert.ok(!prompt.includes('Especialista em Gestão e Auditoria'));
  });
});
