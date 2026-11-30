import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import {
  checkModelCapabilityForAgent,
  resolveModelCapability,
  registerOpenRouterModelsForTesting,
  clearOpenRouterModelsForTesting,
} from '../modelCatalogService.ts';
import { runReadAuditoriaDocumento } from '../auditoriaTools.ts';
import { executeAgentChat } from '../agentExecutionEngine.ts';
import { saveGlobalAgent } from '../agentService.ts';

function createMockSupabase() {
  const dummyDocs = [
    {
      id: 'doc_01',
      condo_id: 'condo_123',
      condo_name: 'Condomínio Lagoinha',
      drive_file_id: 'drive_pdf_01',
      drive_file_name: 'Convenção_Lagoinha_2024.pdf',
      category: 'convenção',
      created_at: '2026-03-01T10:00:00Z',
    },
  ];

  const dummyProfiles = [
    { id: 'usr_admin', email: 'admin@triverus.com', role: 'admin', is_active: true },
    { id: 'usr_user', email: 'user@triverus.com', role: 'collaborator', is_active: true },
  ];

  const dummyPermissions = [
    { user_id: 'usr_admin', can_access_auditoria: true, can_manage_auditoria: true, can_access_crm: true },
    { user_id: 'usr_user', can_access_auditoria: true, can_access_crm: true },
  ];

  const dummyLeads = [
    { id: 'condo_123', name: 'Condomínio Lagoinha' },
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
        upsert: (record) => Promise.resolve({ data: record, error: null }),
      };
    },
  };
}

describe('TRIVERUS — Model Capabilities & Document Reading Unit Tests (OpenRouter)', () => {
  beforeEach(() => {
    clearOpenRouterModelsForTesting();
    registerOpenRouterModelsForTesting([
      {
        id: 'openai/gpt-4o',
        displayName: 'OpenAI: GPT-4o',
        supportsTools: true,
        supportsThinking: false,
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
        id: 'vendor/no-zdr-chat',
        displayName: 'Vendor: Non-ZDR Chat Model',
        supportsTools: true,
        zdrCompatible: false,
        eligibleForAccount: true,
      },
    ]);
  });

  afterEach(() => {
    clearOpenRouterModelsForTesting();
  });

  it('Scenário A: checkModelCapabilityForAgent identifies openai/gpt-4o on OpenRouter as compatible with Auditoria and CRM', () => {
    const check = checkModelCapabilityForAgent('openai/gpt-4o', { auditoria: true, crm: true });
    assert.strictEqual(check.isCompatible, true);
    assert.strictEqual(check.provider, 'openrouter');
    assert.strictEqual(check.canonicalModel, 'openai/gpt-4o');
    assert.strictEqual(check.model?.zdrCompatible, true);
    assert.strictEqual(check.model?.supportsTools, true);
  });

  it('Scenário B: checkModelCapabilityForAgent identifies google/gemini-2.5-flash on OpenRouter as compatible with Auditoria', () => {
    const check = checkModelCapabilityForAgent('google/gemini-2.5-flash', { auditoria: true });
    assert.strictEqual(check.isCompatible, true);
    assert.strictEqual(check.provider, 'openrouter');
    assert.strictEqual(check.canonicalModel, 'google/gemini-2.5-flash');
    assert.strictEqual(check.model?.auditoriaCompatible, true);
  });

  it('Scenário C: checkModelCapabilityForAgent rejects openai/o1-preview for CRM/Auditoria due to missing tools support', () => {
    const check = checkModelCapabilityForAgent('openai/o1-preview', { auditoria: true });
    assert.strictEqual(check.isCompatible, false);
    assert.strictEqual(check.reason?.includes('chamadas de ferramentas'), true);
  });

  it('Scenário D: checkModelCapabilityForAgent rejects non-ZDR and legacy unprefixed models', () => {
    const checkNoZdr = checkModelCapabilityForAgent('vendor/no-zdr-chat', { auditoria: true });
    assert.strictEqual(checkNoZdr.isCompatible, false);
    assert.strictEqual(checkNoZdr.reason?.includes('Zero Data Retention'), true);

    const checkLegacy = checkModelCapabilityForAgent('gpt-4o', { auditoria: true });
    assert.strictEqual(checkLegacy.isCompatible, false);
    assert.strictEqual(checkLegacy.reason?.includes('OpenRouter'), true);
  });

  it('Scenário E: executeAgentChat rejects execution if model is incompatible with agent capabilities without fallback', async () => {
    const mockDb = createMockSupabase();
    const result = await executeAgentChat({
      skipLiveCatalogSync: true,
      messages: [{ role: 'user', content: 'Leia a convenção do condomínio' }],
      agent: {
        id: 'agent_test_incompatible',
        name: 'Agente Incompatível',
        modelId: 'openai/o1-preview',
        capabilities: { auditoria: true },
      },
      toolContext: {
        activeProfile: { id: 'usr_admin', email: 'admin@triverus.com', role: 'admin' },
        supabaseAdmin: mockDb,
      },
    });

    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.error, 'model_capability_incompatible');
    assert.strictEqual(result.text?.includes('Incompatibilidade de Modelo'), true);
  });

  it('Scenário F: saveGlobalAgent rejects saving an agent with non-ZDR or incompatible OpenRouter model', async () => {
    const mockDb = createMockSupabase();
    await assert.rejects(
      async () => {
        await saveGlobalAgent(
          {
            id: 'agent_invalid',
            name: 'Agente Inválido',
            role: 'Auditor',
            modelId: 'vendor/no-zdr-chat',
            capabilities: { auditoria: true },
          },
          'usr_admin',
          mockDb
        );
      },
      (err) => {
        assert.strictEqual(err.message.includes('Incompatibilidade de Modelo'), true);
        assert.strictEqual(err.message.includes('Zero Data Retention'), true);
        return true;
      }
    );
  });

  it('Scenário G: runReadAuditoriaDocumento verifies agent OpenRouter compatibility strictly', async () => {
    const mockDb = createMockSupabase();
    const contextIncompatible = {
      userId: 'usr_admin',
      supabaseAdmin: mockDb,
      activeProfile: { id: 'usr_admin', is_active: true },
      agentModelId: 'vendor/no-zdr-chat',
      agent: { modelId: 'vendor/no-zdr-chat', capabilities: { auditoria: true } },
    };

    const res = await runReadAuditoriaDocumento(
      { condoId: 'Lagoinha', driveFileId: 'drive_pdf_01', query: 'Qual o quórum de eleição?' },
      contextIncompatible
    );

    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.error, 'model_capability_incompatible');
    assert.strictEqual(res.message?.includes('Incompatibilidade de modelo'), true);
  });

  it('Scenário H: resolveModelCapability preserves canonical OpenRouter IDs without silent replacement', () => {
    const resolved = resolveModelCapability('openai/gpt-4o');
    assert.strictEqual(resolved.isValid, true);
    assert.strictEqual(resolved.canonicalModel, 'openai/gpt-4o');
    assert.strictEqual(resolved.provider, 'openrouter');

    const resolvedGemini = resolveModelCapability('google/gemini-2.5-flash');
    assert.strictEqual(resolvedGemini.isValid, true);
    assert.strictEqual(resolvedGemini.canonicalModel, 'google/gemini-2.5-flash');
    assert.strictEqual(resolvedGemini.provider, 'openrouter');
  });
});
