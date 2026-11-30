import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeAuditoriaDocument,
  executeMemoryExtraction,
  executeBatchMemoryExtraction,
  resolveAuditoriaCategoryModel,
  AuditoriaAiError,
} from '../auditoriaAiService.js';
import { saveGlobalAgent } from '../agentService.js';
import {
  registerOpenRouterModelsForTesting,
  clearOpenRouterModelsForTesting,
} from '../modelCatalogService.js';

function makeCatalogModel(overrides = {}) {
  return {
    id: 'openai/gpt-4o-mini',
    displayName: 'OpenAI: GPT-4o Mini',
    developer: 'OpenAI',
    developerSlug: 'openai',
    supportsTools: true,
    supportsThinking: false,
    supportsTemperature: true,
    supportsVision: true,
    supportsPdfInput: false,
    supportsPdfReading: false,
    supportsStructuredOutput: true,
    auditoriaCompatible: true,
    compatibleForSelection: true,
    contextWindow: 128000,
    maxFileSizeMb: 0,
    status: 'compatible',
    lastVerifiedAt: new Date().toISOString(),
    hasKnownDate: true,
    dateFormatted: '01/01/2025',
    versionScore: 100,
    zdrCompatible: true,
    zdrProviders: ['OpenAI'],
    eligibleForAccount: true,
    supportedParameters: ['tools', 'temperature', 'structured_outputs', 'response_format'],
    inputModalities: ['text', 'image'],
    outputModalities: ['text'],
    ...overrides,
  };
}

function createMockSupabase({ agents = [], assignments = [], capabilities = [], admins = ['admin-1'] } = {}) {
  const store = {
    custom_agents: [...agents],
    agent_assignments: [...assignments],
    agent_capabilities: [...capabilities],
  };

  return {
    store,
    from(table) {
      const filters = [];
      let pendingUpsert = null;

      const executeSelect = () => {
        let rows = [];
        if (table === 'profiles') {
          rows = admins.map((id) => ({ id, role: 'admin', is_active: true, deleted_at: null }));
        } else if (store[table]) {
          rows = [...store[table]];
        }
        for (const [k, v] of filters) {
          rows = rows.filter((r) => String(r[k] ?? '') === String(v ?? ''));
        }
        return { data: rows, error: null };
      };

      const chain = {
        select() { return chain; },
        eq(k, v) { filters.push([k, v]); return chain; },
        order() { return chain; },
        limit() { return chain; },
        upsert(payload, opts) {
          const rows = Array.isArray(payload) ? payload : [payload];
          for (const row of rows) {
            if (table === 'custom_agents') {
              const idx = store.custom_agents.findIndex(
                (a) => a.id === row.id || (opts?.onConflict === 'slot_number' && a.slot_number === row.slot_number)
              );
              if (idx >= 0) store.custom_agents[idx] = { ...store.custom_agents[idx], ...row };
              else store.custom_agents.push(row);
            } else if (table === 'agent_capabilities') {
              const idx = store.agent_capabilities.findIndex(
                (c) => c.agent_id === row.agent_id && c.capability_key === row.capability_key
              );
              if (idx >= 0) store.agent_capabilities[idx] = { ...store.agent_capabilities[idx], ...row };
              else store.agent_capabilities.push(row);
            }
          }
          pendingUpsert = { data: rows, error: null };
          return chain;
        },
        async maybeSingle() {
          const res = executeSelect();
          return { data: res.data[0] || null, error: null };
        },
        then(resolve, reject) {
          return Promise.resolve(pendingUpsert || executeSelect()).then(resolve, reject);
        },
      };
      return chain;
    },
  };
}

describe('Triverus OpenRouter Auditoria AI & Hardening Tests', () => {
  const originalFetch = globalThis.fetch;
  const originalOpenRouterKey = process.env.OPENROUTER_API_KEY;

  beforeEach(() => {
    clearOpenRouterModelsForTesting();
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-test-auditoria-key';
    registerOpenRouterModelsForTesting([
      makeCatalogModel({ id: 'openai/gpt-4o-mini', displayName: 'OpenAI: GPT-4o Mini' }),
      makeCatalogModel({ id: 'anthropic/claude-3.5-haiku', displayName: 'Anthropic: Claude 3.5 Haiku' }),
      makeCatalogModel({
        id: 'vendor/non-zdr-model',
        displayName: 'Vendor: Non-ZDR',
        zdrCompatible: false,
        zdrProviders: [],
      }),
    ]);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalOpenRouterKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalOpenRouterKey;
    clearOpenRouterModelsForTesting();
  });

  test('1. Auditoria exige agente atribuído à categoria e falha explicitamente sem fallback se ausente ou incompatível', async () => {
    const emptySupabase = createMockSupabase();

    await assert.rejects(
      () =>
        resolveAuditoriaCategoryModel({
          category: 'convencao',
          supabaseAdmin: emptySupabase,
        }),
      (err) => err instanceof AuditoriaAiError && err.statusCode === 422 && err.code === 'auditoria_agent_not_assigned'
    );

    const legacySupabase = createMockSupabase({
      agents: [
        {
          id: 'ag-legacy-aud',
          slot_number: 2,
          name: 'Auditor Legado',
          role: 'Auditor',
          prompt: '',
          brain_profile: 'equilibrado',
          model_id: 'gemini-2.5-flash',
        },
      ],
      assignments: [
        {
          id: 'as-1',
          agent_id: 'ag-legacy-aud',
          target: 'auditoria',
          category_key: 'convencao',
        },
      ],
      capabilities: [{ agent_id: 'ag-legacy-aud', auditoria: true }],
    });

    await assert.rejects(
      () =>
        resolveAuditoriaCategoryModel({
          category: 'convencao',
          supabaseAdmin: legacySupabase,
        }),
      (err) => err instanceof AuditoriaAiError && err.statusCode === 422 && err.code === 'auditoria_model_incompatible'
    );

    const nonZdrSupabase = createMockSupabase({
      agents: [
        {
          id: 'ag-nonzdr',
          slot_number: 3,
          name: 'Auditor NonZDR',
          role: 'Auditor',
          prompt: '',
          brain_profile: 'equilibrado',
          model_id: 'vendor/non-zdr-model',
        },
      ],
      assignments: [
        {
          id: 'as-2',
          agent_id: 'ag-nonzdr',
          target: 'auditoria',
          category_key: 'atas_assembleias',
        },
      ],
      capabilities: [{ agent_id: 'ag-nonzdr', auditoria: true }],
    });

    await assert.rejects(
      () =>
        resolveAuditoriaCategoryModel({
          category: 'atas',
          supabaseAdmin: nonZdrSupabase,
        }),
      (err) => err instanceof AuditoriaAiError && err.statusCode === 422 && err.message.includes('Zero Data Retention')
    );
  });

  test('2. Auditoria rejeita PDF escaneado sem camada de texto (sem_camada_texto) sem plugins externos nem chamada à OpenRouter', async () => {
    let fetchCalled = false;
    globalThis.fetch = async () => {
      fetchCalled = true;
      throw new Error('OpenRouter não deveria ser chamado para PDF escaneado');
    };

    const supabaseAdmin = createMockSupabase({
      agents: [
        {
          id: 'ag-aud-ok',
          slot_number: 2,
          name: 'Auditor ZDR',
          role: 'Auditor',
          prompt: 'Analise com rigor.',
          brain_profile: 'equilibrado',
          model_id: 'anthropic/claude-3.5-haiku',
        },
      ],
      assignments: [
        {
          id: 'as-conv',
          agent_id: 'ag-aud-ok',
          target: 'auditoria',
          category_key: 'convencao',
        },
      ],
      capabilities: [{ agent_id: 'ag-aud-ok', auditoria: true }],
    });

    const objects = [
      '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj',
      '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj',
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj',
    ];
    let pdf = '%PDF-1.4\n';
    const xref = [0];
    for (const obj of objects) {
      xref.push(pdf.length);
      pdf += obj + '\n';
    }
    const xrefStart = pdf.length;
    pdf += 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
    for (let i = 1; i <= objects.length; i++) {
      pdf += String(xref[i]).padStart(10, '0') + ' 00000 n \n';
    }
    pdf += 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xrefStart + '\n%%EOF';
    const scannedPdfBuffer = Buffer.from(pdf, 'utf8');

    await assert.rejects(
      () =>
        analyzeAuditoriaDocument({
          pdfBuffer: scannedPdfBuffer,
          fileName: 'convencao_escaneada.pdf',
          category: 'convencao',
          condoName: 'Condomínio Teste Solaris',
          supabaseAdmin,
        }),
      (err) => err instanceof AuditoriaAiError && err.statusCode === 422 && err.code === 'pdf_sem_camada_texto'
    );

    assert.equal(fetchCalled, false);
  });

  test('3. analyzeAuditoriaDocument, executeMemoryExtraction e executeBatchMemoryExtraction usam exclusivamente OpenRouter com modelo do agente da categoria e ZDR estrito', async () => {
    const capturedBodies = [];

    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      capturedBodies.push(body);

      if (body.messages[0].content.includes('LISTA DE MEMÓRIAS PARA EXTRAIR')) {
        return new Response(
          JSON.stringify({
            id: 'or-batch-1',
            model: body.model,
            provider: 'Anthropic',
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    results: [
                      {
                        id: 'mem-1',
                        value: 'Horário de silêncio das 22h às 07h.',
                        found: true,
                        page_reference: 'Pág. 1',
                        quoted_excerpt: 'Das 22h às 07h.',
                        confidence: 'alta',
                      },
                    ],
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (body.messages[0].content.includes('CAMPO / RÓTULO:')) {
        return new Response(
          JSON.stringify({
            id: 'or-mem-1',
            model: body.model,
            provider: 'Anthropic',
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    value: 'Fundo de reserva fixado em 10%.',
                    found: true,
                    page_reference: 'Pág. 2',
                    confidence: 'alta',
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(
        JSON.stringify({
          id: 'or-doc-1',
          model: body.model,
          provider: 'Anthropic',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  document_identification: {
                    title: 'Convenção Solaris',
                    detected_type: 'Convenção de Condomínio',
                    is_convention: true,
                    compatibility_status: 'compatible',
                    compatibility_notes: 'Compatível.',
                    total_pages_detected: 2,
                  },
                  executive_summary: {
                    summary: 'Documento condominial válido.',
                    main_purpose: 'Reger o condomínio.',
                    overall_structure: 'Capítulos gerais.',
                  },
                  relevant_clauses: [],
                  points_of_attention: [],
                  preliminary_checklist: [],
                  analysis_limitations: {
                    reading_quality: 'alta',
                    limitations_notes: 'Sem limitações.',
                    confidence_level: 'alta',
                    legal_disclaimer: 'Triagem técnica.',
                  },
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const supabaseAdmin = createMockSupabase({
      agents: [
        {
          id: 'ag-aud-categoria',
          slot_number: 2,
          name: 'Auditor Especialista',
          role: 'Auditor Jurídico',
          prompt: 'Verifique quóruns e multas.',
          brain_profile: 'equilibrado',
          model_id: 'anthropic/claude-3.5-haiku',
        },
      ],
      assignments: [
        {
          id: 'as-prest',
          agent_id: 'ag-aud-categoria',
          target: 'auditoria',
          category_key: 'pastas_prestacao_contas',
        },
      ],
      capabilities: [{ agent_id: 'ag-aud-categoria', auditoria: true }],
    });

    const samplePdf = Buffer.from('%PDF-1.4\nplaceholder');
    const testPages = [
      { pageNumber: 1, text: 'Art. 10 - O horário de silêncio será das 22h às 07h em todas as torres.' },
      { pageNumber: 2, text: 'Art. 11 - O fundo de reserva corresponde a 10% da taxa ordinária.' },
    ];

    const docRes = await analyzeAuditoriaDocument({
      pdfBuffer: samplePdf,
      fileName: 'prestacao.pdf',
      category: 'prestacao_contas',
      condoName: 'Condomínio Teste Solaris',
      supabaseAdmin,
      _testPages: testPages,
    });
    assert.equal(docRes.document_identification.title, 'Convenção Solaris');

    const memRes = await executeMemoryExtraction({
      pdfBuffer: samplePdf,
      fileName: 'prestacao.pdf',
      category: 'pastas_prestacao_contas',
      condoName: 'Condomínio Teste Solaris',
      memoryLabel: 'Fundo de Reserva',
      instruction: 'Qual o percentual do fundo de reserva?',
      supabaseAdmin,
      _testPages: testPages,
    });
    assert.equal(memRes.found, true);
    assert.equal(memRes.value, 'Fundo de reserva fixado em 10%.');

    const batchRes = await executeBatchMemoryExtraction({
      pdfBuffer: samplePdf,
      fileName: 'prestacao.pdf',
      category: 'pastas_prestacao_contas',
      condoName: 'Condomínio Teste Solaris',
      items: [{ id: 'mem-1', label: 'Horário de Silêncio', instruction: 'Qual o horário de silêncio?' }],
      supabaseAdmin,
      _testPages: testPages,
    });
    assert.equal(batchRes.length, 1);
    assert.equal(batchRes[0].found, true);
    assert.equal(batchRes[0].page_reference, 'Pág. 1');

    assert.equal(capturedBodies.length, 3);
    for (const body of capturedBodies) {
      assert.equal(body.model, 'anthropic/claude-3.5-haiku');
      assert.equal(body.provider?.zdr, true);
      assert.equal(body.provider?.data_collection, 'deny');
      assert.equal(body.provider?.allow_fallbacks, false);
      assert.equal(body.plugins, undefined);
    }
  });

  test('4. Atualização de agente legado (ex: Condo gpt-4o-mini -> openai/gpt-4o-mini) preserva demais configurações no Builder', async () => {
    const supabaseAdmin = createMockSupabase({
      agents: [
        {
          id: 'agent-1793646039036',
          slot_number: 1,
          name: 'Condo',
          role: 'Consultor do CRM',
          prompt: 'Prompt personalizado preservado.',
          brain_profile: 'balanced',
          model_id: 'gpt-4o-mini',
          avatar_id: 'avatar-1',
          avatar_url: 'https://example.com/a1.png',
        },
      ],
      capabilities: [
        { agent_id: 'agent-1793646039036', capability_key: 'crm', enabled: true },
        { agent_id: 'agent-1793646039036', capability_key: 'auditoria', enabled: false },
      ],
    });

    const updated = await saveGlobalAgent(
      {
        id: 'agent-1793646039036',
        slotNumber: 1,
        name: 'Condo',
        role: 'Consultor do CRM',
        prompt: 'Prompt personalizado preservado.',
        brainProfile: 'balanced',
        modelId: 'openai/gpt-4o-mini',
        avatarId: 'avatar-1',
        avatarUrl: 'https://example.com/a1.png',
        capabilities: { crm: true, auditoria: false, google_drive: false, memorias: false, agenda: false },
      },
      'admin-1',
      supabaseAdmin
    );

    assert.equal(updated.id, 'agent-1793646039036');
    assert.equal(updated.slotNumber, 1);
    assert.equal(updated.name, 'Condo');
    assert.equal(updated.prompt, 'Prompt personalizado preservado.');
    assert.equal(updated.modelId, 'openai/gpt-4o-mini');
    assert.equal(updated.capabilities.crm, true);
  });
});
