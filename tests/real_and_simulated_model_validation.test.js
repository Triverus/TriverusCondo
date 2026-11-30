import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import {
  mapOpenRouterMetadataToCapability,
  checkModelCapabilityForAgent,
  resolveModelCapability,
  registerOpenRouterModelsForTesting,
  clearOpenRouterModelsForTesting,
  isOpenRouterRouterId,
} from '../modelCatalogService.ts';
import { runReadAuditoriaDocumento } from '../auditoriaTools.ts';
import { executeAgentChat } from '../agentExecutionEngine.ts';
import { buildControlledPdf } from './controlled_multiprovider_pdf_integration.test.js';

function createMockSupabaseWithDoc() {
  const dummyDocs = [
    {
      id: 'doc_convencao_lagoinha',
      condo_id: 'condo_lagoinha',
      condo_name: 'Condomínio Lagoinha',
      drive_file_id: 'drive_pdf_lagoinha',
      drive_file_name: 'Convencao_Condominio_Lagoinha.pdf',
      category: 'convenção',
      created_at: '2026-03-01T10:00:00Z',
    },
  ];

  const dummyProfiles = [
    { id: 'usr_admin', email: 'admin@triverus.com', role: 'admin', is_active: true },
    { id: 'usr_collab', email: 'collab@triverus.com', role: 'collaborator', is_active: true },
  ];

  const dummyPermissions = [
    { user_id: 'usr_admin', can_access_auditoria: true, can_manage_auditoria: true, can_access_crm: true },
    { user_id: 'usr_collab', can_access_auditoria: true, can_access_crm: true },
  ];

  const dummyLeads = [
    { id: 'condo_lagoinha', name: 'Condomínio Lagoinha' },
  ];

  const makeChain = (dataPromise) => {
    return {
      eq: (field, val) => makeChain(dataPromise.then((rows) => rows.filter((r) => r && r[field] === val))),
      ilike: (field, val) => makeChain(dataPromise.then((rows) => {
        const normVal = String(val).replace(/%/g, '').toLowerCase();
        return rows.filter((r) => r && String(r[field] || '').toLowerCase().includes(normVal));
      })),
      order: () => makeChain(dataPromise),
      limit: (n) => makeChain(dataPromise.then((rows) => rows.slice(0, n))),
      single: () => dataPromise.then((rows) => ({ data: rows[0] || null, error: rows[0] ? null : { message: 'Not found' } })),
      maybeSingle: () => dataPromise.then((rows) => ({ data: rows[0] || null, error: null })),
      then: (resolve, reject) => dataPromise.then((rows) => resolve({ data: rows, error: null })).catch(reject),
    };
  };

  return {
    from: (table) => {
      let initialRows = [];
      if (table === 'profiles') initialRows = dummyProfiles;
      else if (table === 'user_permissions') initialRows = dummyPermissions;
      else if (table === 'auditoria_documentos') initialRows = dummyDocs;
      else if (table === 'crm_leads' || table === 'leads') initialRows = dummyLeads;

      return {
        select: () => makeChain(Promise.resolve([...initialRows])),
      };
    },
  };
}

describe('TRIVERUS — Validar Modelos Reais e Compatibilidade Operacional (OpenRouter)', () => {
  const CONTROLLED_PDF = buildControlledPdf();

  beforeEach(() => {
    clearOpenRouterModelsForTesting();
    registerOpenRouterModelsForTesting([
      {
        id: 'openai/gpt-4o',
        displayName: 'OpenAI: GPT-4o',
        supportsTools: true,
        supportsStructuredOutput: true,
        zdrCompatible: true,
        eligibleForAccount: true,
      },
      {
        id: 'google/gemini-2.5-flash',
        displayName: 'Google: Gemini 2.5 Flash',
        supportsTools: true,
        supportsThinking: true,
        supportsStructuredOutput: true,
        contextWindow: 1000000,
        zdrCompatible: true,
        eligibleForAccount: true,
      },
      {
        id: 'openai/o1-preview',
        displayName: 'OpenAI: o1-preview',
        supportsTools: false,
        supportsThinking: true,
        zdrCompatible: true,
        eligibleForAccount: true,
      },
      {
        id: 'vendor/no-zdr-model',
        displayName: 'Vendor: Non-ZDR',
        supportsTools: true,
        zdrCompatible: false,
        eligibleForAccount: true,
      },
    ]);
  });

  afterEach(() => {
    clearOpenRouterModelsForTesting();
  });

  describe('1. Catálogo Dinâmico OpenRouter e Bloqueio de Roteadores', () => {
    it('1.1 Rejeita roteadores automáticos (openrouter/auto, openrouter/free)', () => {
      assert.strictEqual(isOpenRouterRouterId('openrouter/auto'), true);
      assert.strictEqual(isOpenRouterRouterId('openrouter/free'), true);
      assert.strictEqual(mapOpenRouterMetadataToCapability({ id: 'openrouter/auto', name: 'Auto' }), null);
      assert.strictEqual(mapOpenRouterMetadataToCapability({ id: 'openrouter/free', name: 'Free' }), null);
    });

    it('1.2 Rejeita identificadores legados sem prefixo de provedor na OpenRouter', () => {
      for (const legacyId of ['gpt-4o', 'gpt-3.5-turbo', 'gemini-1.5-pro', 'gemini-2.5-flash']) {
        const res = checkModelCapabilityForAgent(legacyId, { crm: true });
        assert.strictEqual(res.isCompatible, false, `ID legado ${legacyId} deve ser rejeitado`);
      }
    });

    it('1.3 Mapeia corretamente metadados reais de modelos pagos e gratuitos (:free) da OpenRouter', () => {
      const freeCap = mapOpenRouterMetadataToCapability({
        id: 'qwen/qwen3-coder:free',
        name: 'Qwen: Qwen3 Coder (free)',
        pricing: { prompt: '0', completion: '0' },
        supported_parameters: ['tools', 'temperature'],
        architecture: { input_modalities: ['text'], output_modalities: ['text'] },
        zdrCompatible: true,
        eligibleForAccount: true,
      });

      assert.ok(freeCap);
      assert.strictEqual(freeCap.developer, 'Qwen');
      assert.strictEqual(freeCap.isFree, true);
      assert.strictEqual(freeCap.supportsTools, true);
      assert.strictEqual(freeCap.auditoriaCompatible, true);
    });
  });

  describe('2. Verificação de Compatibilidade Estrita (Sem Permissividade)', () => {
    it('2.1 Rejeita modelos sem tool calling (supportsTools === false) para CRM e Auditoria', () => {
      const checkO1 = checkModelCapabilityForAgent('openai/o1-preview', { crm: true });
      assert.strictEqual(checkO1.isCompatible, false);
      assert.strictEqual(checkO1.reason?.includes('chamadas de ferramentas'), true);

      const checkUnknown = checkModelCapabilityForAgent('vendor/desconhecido-ai', { crm: true });
      assert.strictEqual(checkUnknown.isCompatible, false);
    });

    it('2.2 Rejeita modelos sem ZDR confirmado para qualquer capacidade', () => {
      const checkNoZdr = checkModelCapabilityForAgent('vendor/no-zdr-model', { auditoria: true });
      assert.strictEqual(checkNoZdr.isCompatible, false);
      assert.strictEqual(checkNoZdr.reason?.includes('Zero Data Retention'), true);
    });

    it('2.3 Trata o limite de 30MB explicitamente como limite operacional da Triverus', () => {
      const gpt4oResolved = resolveModelCapability('openai/gpt-4o');
      assert.strictEqual(gpt4oResolved.model?.maxFileSizeMb, 30);

      const geminiResolved = resolveModelCapability('google/gemini-2.5-flash');
      assert.strictEqual(geminiResolved.model?.maxFileSizeMb, 30);
    });
  });

  describe('3. Leitura Documental via OpenRouter ZDR e Factualidade', () => {
    it('3.1 Ausência de OPENROUTER_API_KEY reporta erro explícito sem fallback para OpenAI/Gemini direto', async () => {
      const mockDb = createMockSupabaseWithDoc();
      const context = {
        userId: 'usr_admin',
        supabaseAdmin: mockDb,
        agentModelId: 'openai/gpt-4o',
        agent: { modelId: 'openai/gpt-4o', capabilities: { auditoria: true } },
        _testPdfBuffer: CONTROLLED_PDF,
      };

      const originalKey = process.env.OPENROUTER_API_KEY;
      delete process.env.OPENROUTER_API_KEY;

      try {
        const res = await runReadAuditoriaDocumento(
          { condoId: 'condo_lagoinha', driveFileId: 'drive_pdf_lagoinha', query: 'Qual o quórum do artigo 47?' },
          context
        );

        assert.strictEqual(res.ok, false);
        assert.strictEqual(res.error, 'openrouter_not_configured');
        assert.strictEqual(res.message?.includes('OPENROUTER_API_KEY'), true);
      } finally {
        if (originalKey !== undefined) process.env.OPENROUTER_API_KEY = originalKey;
      }
    });

    it('3.2 Bloqueia execução no backend se o agente configurado com Auditoria possuir modelo incompatível', async () => {
      const mockDb = createMockSupabaseWithDoc();
      const res = await executeAgentChat({
        skipLiveCatalogSync: true,
        messages: [{ role: 'user', content: 'Qual o quórum de eleição na convenção?' }],
        agent: {
          id: 'agent_auditor_incompativel',
          name: 'Auditor Incompatível',
          modelId: 'vendor/no-zdr-model',
          capabilities: { auditoria: true },
        },
        toolContext: {
          activeProfile: { id: 'usr_admin', email: 'admin@triverus.com', role: 'admin' },
          supabaseAdmin: mockDb,
        },
      });

      assert.strictEqual(res.ok, false);
      assert.strictEqual(res.error, 'model_capability_incompatible');
      assert.strictEqual(res.text?.includes('Incompatibilidade de Modelo'), true);
    });

    it('3.3 Valida factualidade de extração local + síntese OpenRouter ZDR com citação de página', async () => {
      const mockDb = createMockSupabaseWithDoc();
      const res = await runReadAuditoriaDocumento(
        { condoId: 'condo_lagoinha', driveFileId: 'drive_pdf_lagoinha', query: 'Qual o quórum do artigo 47?' },
        {
          userId: 'usr_admin',
          supabaseAdmin: mockDb,
          agentModelId: 'google/gemini-2.5-flash',
          agent: { modelId: 'google/gemini-2.5-flash', capabilities: { auditoria: true } },
          _testPdfBuffer: CONTROLLED_PDF,
          _testOpenRouterCompletionOverride: async ({ model, promptText }) => {
            assert.strictEqual(model, 'google/gemini-2.5-flash');
            assert.ok(promptText.includes('Artigo 47'));
            return {
              ok: true,
              content: JSON.stringify({
                total_pages_detected: 3,
                reading_quality: 'alta',
                evidencias_encontradas: [
                  {
                    topic: 'Quórum de eleição de síndico',
                    page_reference: 'Pág. 3 - Art. 47',
                    quoted_excerpt: 'O quorum para eleicao de sindico e de 2/3 dos condominos presentes na 1a convocacao.',
                    summary: 'Quórum de 2/3 em 1ª convocação.',
                    type: 'explicit_fact',
                  },
                ],
                informacoes_nao_encontradas: [],
                resposta_sintetizada: 'Segundo o Artigo 47 (Pág. 3), o quórum em 1ª convocação é de 2/3.',
              }),
            };
          },
        }
      );

      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.condominio_name, 'Condomínio Lagoinha');
      assert.strictEqual(res.metodo_leitura, 'extracao_textual_openrouter');
      assert.strictEqual(res.total_pages_detected, 3);
      assert.strictEqual(res.evidencias_encontradas?.[0]?.page_reference, 'Pág. 3 - Art. 47');
    });
  });

  describe('4. Auditoria de Configuração OpenRouter', () => {
    it('4.1 Modelos ativos openai/gpt-4o e google/gemini-2.5-flash permanecem compatíveis com Auditoria', () => {
      const checkOpenAI = checkModelCapabilityForAgent('openai/gpt-4o', { auditoria: true });
      assert.strictEqual(checkOpenAI.isCompatible, true);
      assert.strictEqual(checkOpenAI.provider, 'openrouter');

      const checkGemini = checkModelCapabilityForAgent('google/gemini-2.5-flash', { auditoria: true });
      assert.strictEqual(checkGemini.isCompatible, true);
      assert.strictEqual(checkGemini.provider, 'openrouter');
      assert.strictEqual(checkGemini.model?.contextWindow, 1000000);
    });
  });
});
