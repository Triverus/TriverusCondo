import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Desabilitar listen automático ao importar server.js real para testes HTTP reais em porta efêmera
process.env.TRIVERUS_DISABLE_LISTEN = '1';

const { app, setSupabaseTestHooks } = await import('../server.js');
const { ToolRegistry } = await import('../src/tools/registry.js');
const {
  runSearchAuditoriaMemorias,
  runReadAuditoriaDocumento,
} = await import('../auditoriaTools.js');
const {
  searchDocumentContent,
  readDocumentSection,
  getInMemoryIndexState,
} = await import('../auditoriaIndexService.js');
const {
  registerOpenRouterModelsForTesting,
  clearOpenRouterModelsForTesting,
} = await import('../modelCatalogService.js');

const STRICT_TABLE_COLUMNS = {
  leads: new Set(['id', 'name', 'responsible_user_id', 'stage_id', 'created_at']),
  auditoria_documentos: new Set([
    'id',
    'condo_id',
    'category',
    'drive_file_id',
    'drive_file_name',
    'drive_file_size',
    'drive_file_modified_at',
    'linked_by_user_id',
    'created_at',
    'updated_at',
  ]),
  profiles: new Set(['id', 'role', 'is_active', 'deleted_at', 'full_name', 'email']),
};

function createQueryChain(rowsRef, tableName, stateMutations, options = {}) {
  const filters = [];
  let orderSpec = null;
  let limitVal = null;
  let singleMode = null; // 'single' | 'maybeSingle'
  let pendingOp = 'select';
  let writePayload = null;
  let selectedColsRaw = '*';

  const applyFilters = (items) => {
    return items.filter((row) => {
      for (const f of filters) {
        if (f.op === 'eq' && String(row[f.col]) !== String(f.val)) return false;
        if (f.op === 'neq' && String(row[f.col]) === String(f.val)) return false;
        if (f.op === 'gte' && Number(row[f.col]) < Number(f.val)) return false;
        if (f.op === 'lte' && Number(row[f.col]) > Number(f.val)) return false;
        if (f.op === 'is' && f.val === null && row[f.col] !== null && row[f.col] !== undefined) return false;
        if (f.op === 'in' && (!Array.isArray(f.val) || !f.val.includes(row[f.col]))) return false;
        if (f.op === 'ilike') {
          const needle = String(f.val || '').replace(/%/g, '').toLowerCase();
          if (!String(row[f.col] || '').toLowerCase().includes(needle)) return false;
        }
      }
      return true;
    });
  };

  const execute = async () => {
    if (typeof options.injectError === 'function') {
      const injected = options.injectError(tableName, pendingOp, selectedColsRaw);
      if (injected) return { data: null, error: injected };
    }

    const allowedCols = STRICT_TABLE_COLUMNS[tableName];
    if (allowedCols && pendingOp === 'select' && selectedColsRaw && selectedColsRaw.trim() !== '*') {
      const cols = selectedColsRaw
        .split(',')
        .map((c) => c.trim().split(/\s+/)[0])
        .filter(Boolean);
      for (const col of cols) {
        if (!allowedCols.has(col)) {
          return {
            data: null,
            error: {
              code: '42703',
              message: `column ${tableName}.${col} does not exist`,
            },
          };
        }
      }
    }

    const list = rowsRef();
    if (pendingOp === 'delete') {
      const toKeep = list.filter((row) => {
        for (const f of filters) {
          if (f.op === 'eq' && String(row[f.col]) !== String(f.val)) return true;
        }
        return false;
      });
      stateMutations.replaceTable(tableName, toKeep);
      return { data: [], error: null };
    }

    if (pendingOp === 'insert') {
      const toAdd = Array.isArray(writePayload) ? writePayload : [writePayload];
      const next = [...list, ...toAdd];
      stateMutations.replaceTable(tableName, next);
      const resultData = singleMode === 'single' || singleMode === 'maybeSingle' ? toAdd[0] : toAdd;
      return { data: resultData, error: null };
    }

    let result = applyFilters([...list]);
    if (orderSpec) {
      result.sort((a, b) => {
        const av = a[orderSpec.col] ?? '';
        const bv = b[orderSpec.col] ?? '';
        if (av === bv) return 0;
        return orderSpec.ascending ? (av > bv ? 1 : -1) : av < bv ? 1 : -1;
      });
    }
    if (typeof limitVal === 'number') {
      result = result.slice(0, limitVal);
    }

    if (singleMode === 'single' || singleMode === 'maybeSingle') {
      return { data: result[0] || null, error: null };
    }
    return { data: result, error: null };
  };

  const chain = {
    select: (cols = '*') => {
      selectedColsRaw = String(cols || '*');
      return chain;
    },
    eq: (col, val) => {
      filters.push({ op: 'eq', col, val });
      return chain;
    },
    neq: (col, val) => {
      filters.push({ op: 'neq', col, val });
      return chain;
    },
    gte: (col, val) => {
      filters.push({ op: 'gte', col, val });
      return chain;
    },
    lte: (col, val) => {
      filters.push({ op: 'lte', col, val });
      return chain;
    },
    is: (col, val) => {
      filters.push({ op: 'is', col, val });
      return chain;
    },
    in: (col, val) => {
      filters.push({ op: 'in', col, val });
      return chain;
    },
    ilike: (col, val) => {
      filters.push({ op: 'ilike', col, val });
      return chain;
    },
    order: (col, opts = {}) => {
      orderSpec = { col, ascending: opts.ascending !== false };
      return chain;
    },
    limit: (n) => {
      limitVal = n;
      return chain;
    },
    insert: (payload) => {
      pendingOp = 'insert';
      writePayload = payload;
      return chain;
    },
    delete: () => {
      pendingOp = 'delete';
      return chain;
    },
    single: () => {
      singleMode = 'single';
      return execute();
    },
    maybeSingle: () => {
      singleMode = 'maybeSingle';
      return execute();
    },
    then: (resolve, reject) => execute().then(resolve, reject),
  };
  return chain;
}

function createStage2AMockDb() {
  const tables = {
    profiles: [
      { id: 'admin-1', role: 'admin', is_active: true, deleted_at: null },
      { id: 'colab-owner', role: 'colaborador', is_active: true, deleted_at: null },
      { id: 'colab-other', role: 'colaborador', is_active: true, deleted_at: null },
      { id: 'colab-noperm', role: 'colaborador', is_active: true, deleted_at: null },
      { id: 'colab-deleted', role: 'colaborador', is_active: true, deleted_at: '2026-04-10T10:00:00Z' },
    ],
    user_permissions: [
      { user_id: 'colab-owner', can_access_auditoria: true, can_manage_auditoria: false },
      { user_id: 'colab-other', can_access_auditoria: true, can_manage_auditoria: false },
      { user_id: 'colab-noperm', can_access_auditoria: false, can_manage_auditoria: false },
      { user_id: 'colab-deleted', can_access_auditoria: true, can_manage_auditoria: false },
    ],
    leads: [
      { id: 'condo-a', name: 'Condomínio Solar das Flores', responsible_user_id: 'colab-owner' },
      { id: 'condo-b', name: 'Condomínio Parque Imperial', responsible_user_id: 'other-user' },
      { id: '25010000-0000-4000-8000-000000000025', name: 'Condomínio 25 de Janeiro', responsible_user_id: 'colab-owner' },
    ],
    custom_agents: [
      {
        id: 'agent-auditor-1',
        slot_number: 1,
        name: 'Auditor Convencional',
        role: 'Auditor Documental',
        prompt: 'Consulte documentos indexados com citações exatas.',
        brain_profile: 'balanced',
        model_id: 'google/gemini-2.5-flash',
        data_privacy_policy: 'max_privacy',
        data_privacy_acknowledged: false,
      },
      {
        id: 'agent-sem-cap-2',
        slot_number: 2,
        name: 'Agente Conversacional',
        role: 'Atendimento Geral',
        prompt: 'Converse normalmente sem acessar documentos.',
        brain_profile: 'balanced',
        model_id: 'google/gemini-2.5-flash',
        data_privacy_policy: 'max_privacy',
        data_privacy_acknowledged: false,
      },
    ],
    agent_capabilities: [
      { agent_id: 'agent-auditor-1', capability_key: 'crm', enabled: false },
      { agent_id: 'agent-auditor-1', capability_key: 'auditoria', enabled: true },
      { agent_id: 'agent-sem-cap-2', capability_key: 'crm', enabled: false },
      { agent_id: 'agent-sem-cap-2', capability_key: 'auditoria', enabled: false },
    ],
    agent_assignments: [
      {
        id: 'assign_init_conv',
        agent_id: 'agent-auditor-1',
        target: 'auditoria',
        category_key: 'convencao',
        category_label: 'Convenção',
        assigned_by: 'admin-1',
        assigned_at: '2026-04-01T10:00:00Z',
      },
      {
        id: 'assign_init_atas',
        agent_id: 'agent-sem-cap-2',
        target: 'auditoria',
        category_key: 'atas_assembleias',
        category_label: 'Atas',
        assigned_by: 'admin-1',
        assigned_at: '2026-04-01T10:00:00Z',
      },
      {
        id: 'assign_init_reg',
        agent_id: 'agent-auditor-1',
        target: 'auditoria',
        category_key: 'regimento_interno',
        category_label: 'Regimento Interno',
        assigned_by: 'admin-1',
        assigned_at: '2026-04-01T10:00:00Z',
      },
    ],
    auditoria_documentos: [
      {
        id: 'doc-conv-a',
        condo_id: 'condo-a',
        category: 'convencao',
        drive_file_id: 'drive-conv-a',
        drive_file_name: 'Convencao_Solar_2025.pdf',
        drive_file_size: 1024000,
        created_at: '2026-04-01T09:00:00Z',
      },
      {
        id: 'doc-reg-a',
        condo_id: 'condo-a',
        category: 'regimento_interno',
        drive_file_id: 'drive-reg-a',
        drive_file_name: 'Regimento_Scan_Solar.pdf',
        drive_file_size: 2048000,
        created_at: '2026-04-01T09:05:00Z',
      },
      {
        id: 'doc-conv-b',
        condo_id: 'condo-b',
        category: 'convencao',
        drive_file_id: 'drive-conv-b',
        drive_file_name: 'Convencao_Imperial.pdf',
        drive_file_size: 1500000,
        created_at: '2026-04-01T09:10:00Z',
      },
      {
        id: 'doc-conv-25',
        condo_id: '25010000-0000-4000-8000-000000000025',
        category: 'convencao',
        drive_file_id: 'drive-conv-25',
        drive_file_name: 'Convencao_25_de_Janeiro.pdf',
        drive_file_size: 980000,
        created_at: '2026-04-02T09:00:00Z',
      },
      {
        id: 'doc-reg-25',
        condo_id: '25010000-0000-4000-8000-000000000025',
        category: 'regimento_interno',
        drive_file_id: 'drive-reg-25',
        drive_file_name: 'Regimento_25_de_Janeiro.pdf',
        drive_file_size: 740000,
        created_at: '2026-04-02T09:05:00Z',
      },
    ],
    auditoria_documentos_status: [
      {
        document_id: 'doc-conv-a',
        condo_id: 'condo-a',
        drive_file_id: 'drive-conv-a',
        drive_file_name: 'Convencao_Solar_2025.pdf',
        category: 'convencao',
        indexing_status: 'indexed',
        total_pages: 20,
        total_chunks: 1,
        last_error: null,
      },
      {
        document_id: 'doc-reg-a',
        condo_id: 'condo-a',
        drive_file_id: 'drive-reg-a',
        drive_file_name: 'Regimento_Scan_Solar.pdf',
        category: 'regimento_interno',
        indexing_status: 'sem_camada_texto',
        total_pages: 0,
        total_chunks: 0,
        last_error: 'PDF escaneado sem camada de texto pesquisável.',
      },
    ],
    auditoria_documentos_index: [
      {
        id: 'chunk-conv-a-p14',
        condo_id: 'condo-a',
        document_id: 'doc-conv-a',
        drive_file_id: 'drive-conv-a',
        drive_file_name: 'Convencao_Solar_2025.pdf',
        category: 'convencao',
        page_number: 14,
        chunk_index: 0,
        content: 'Cláusula 18: É proibida a locação por temporada inferior a 90 dias nas unidades residenciais.',
        content_clean: 'clausula 18 e proibida a locacao por temporada inferior a 90 dias nas unidades residenciais',
        indexing_status: 'indexed',
        indexing_version: 1,
        char_count: 93,
        word_count: 15,
      },
      {
        id: 'chunk-conv-b-p3',
        condo_id: 'condo-b',
        document_id: 'doc-conv-b',
        drive_file_id: 'drive-conv-b',
        drive_file_name: 'Convencao_Imperial.pdf',
        category: 'convencao',
        page_number: 3,
        chunk_index: 0,
        content: 'Cláusula secreta do Imperial: Multa de 5 salários mínimos.',
        content_clean: 'clausula secreta do imperial multa de 5 salarios minimos',
        indexing_status: 'indexed',
        indexing_version: 1,
        char_count: 58,
        word_count: 10,
      },
    ],
    auditoria_memorias: [
      {
        id: 'mem-a-conv',
        condo_id: 'condo-a',
        category: 'convencao',
        label: 'Quórum de assembleia',
        fill_mode: 'manual',
        manual_value: '2/3 dos condôminos',
        status: 'completed',
        created_at: '2026-04-01T10:00:00Z',
        updated_at: '2026-04-01T10:00:00Z',
      },
      {
        id: 'mem-a-reg',
        condo_id: 'condo-a',
        category: 'regimento_interno',
        label: 'Horário de silêncio',
        fill_mode: 'manual',
        manual_value: '22h às 7h',
        status: 'completed',
        created_at: '2026-04-01T10:00:00Z',
        updated_at: '2026-04-01T10:00:00Z',
      },
    ],
  };

  const stateMutations = {
    replaceTable: (name, next) => {
      tables[name] = next;
    },
  };

  let errorInjector = null;
  const createClient = (token) => ({
    auth: {
      async getUser(t) {
        const effectiveToken = t || token;
        if (effectiveToken === 'tok-admin') return { data: { user: { id: 'admin-1' } }, error: null };
        if (effectiveToken === 'tok-colab-owner') return { data: { user: { id: 'colab-owner' } }, error: null };
        if (effectiveToken === 'tok-colab-other') return { data: { user: { id: 'colab-other' } }, error: null };
        if (effectiveToken === 'tok-colab-noperm') return { data: { user: { id: 'colab-noperm' } }, error: null };
        if (effectiveToken === 'tok-colab-deleted') return { data: { user: { id: 'colab-deleted' } }, error: null };
        return { data: { user: null }, error: { message: 'Invalid token' } };
      },
    },
    from: (tableName) =>
      createQueryChain(() => tables[tableName] || [], tableName, stateMutations, {
        injectError: (...args) => (errorInjector ? errorInjector(...args) : null),
      }),
  });

  return {
    tables,
    adminClient: createClient('tok-admin'),
    getScopedClient: (token) => createClient(token),
    setErrorInjector: (fn) => {
      errorInjector = fn;
    },
  };
}

describe('TRIVERUS Etapa 2A — Integração Real dos Agentes à Auditoria (Cenários A a J)', () => {
  let httpServer;
  let baseUrl;
  let originalFetch;
  let originalOpenRouterKey;
  let originalSafetyRetention;
  let mockDb;
  let openRouterCapturedRequests = [];
  let openRouterHandler = null;

  before(async () => {
    originalFetch = globalThis.fetch;
    originalOpenRouterKey = process.env.OPENROUTER_API_KEY;
    originalSafetyRetention = process.env.OPENROUTER_SAFETY_RETENTION_VALIDATED;

    await new Promise((resolve) => {
      httpServer = app.listen(0, '127.0.0.1', () => {
        const addr = httpServer.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    setSupabaseTestHooks(null);
    clearOpenRouterModelsForTesting();
    const indexState = getInMemoryIndexState();
    indexState.indexMap.clear();
    indexState.statusMap.clear();
    globalThis.fetch = originalFetch;
    if (originalOpenRouterKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalOpenRouterKey;
    if (originalSafetyRetention === undefined) delete process.env.OPENROUTER_SAFETY_RETENTION_VALIDATED;
    else process.env.OPENROUTER_SAFETY_RETENTION_VALIDATED = originalSafetyRetention;

    if (httpServer) {
      httpServer.closeAllConnections?.();
      await new Promise((resolve) => httpServer.close(resolve));
    }
  });

  beforeEach(() => {
    mockDb = createStage2AMockDb();
    setSupabaseTestHooks({
      getScopedSupabaseClient: (token) => mockDb.getScopedClient(token),
      getAdminSupabaseClient: () => mockDb.adminClient,
    });

    process.env.OPENROUTER_API_KEY = 'sk-or-test-stage2a';
    delete process.env.OPENROUTER_SAFETY_RETENTION_VALIDATED;
    clearOpenRouterModelsForTesting();
    const indexState = getInMemoryIndexState();
    indexState.indexMap.clear();
    indexState.statusMap.clear();
    registerOpenRouterModelsForTesting([
      {
        id: 'google/gemini-2.5-flash',
        displayName: 'Google: Gemini 2.5 Flash',
        supportsTools: true,
        maxPrivacyToolsSupported: true,
        safetyRetentionToolsSupported: true,
        supportsThinking: true,
        zdrCompatible: true,
        maxPrivacyCompatible: true,
        safetyRetentionCompatible: true,
        privacyTier: 'max_privacy',
        eligibleForAccount: true,
      },
      {
        id: 'safety/only-retention-model',
        displayName: 'Safety Only Model',
        supportsTools: true,
        maxPrivacyToolsSupported: false,
        safetyRetentionToolsSupported: true,
        supportsThinking: false,
        zdrCompatible: false,
        maxPrivacyCompatible: false,
        safetyRetentionOnly: true,
        safetyRetentionCompatible: true,
        privacyTier: 'safety_retention',
        eligibleForAccount: true,
      },
    ]);

    openRouterCapturedRequests = [];
    openRouterHandler = async () => ({
      choices: [{ message: { content: 'Resposta padrão mockada' } }],
      model: 'google/gemini-2.5-flash',
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    });

    globalThis.fetch = async (url, options = {}) => {
      const urlStr = String(url);
      if (urlStr.startsWith('https://openrouter.ai/api/v1/chat/completions')) {
        const body = options.body ? JSON.parse(options.body) : {};
        openRouterCapturedRequests.push(body);
        const jsonPayload = await openRouterHandler(body, openRouterCapturedRequests.length);
        return new Response(JSON.stringify(jsonPayload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return originalFetch(url, options);
    };
  });

  test('Cenários I & J — server.js boot real registra todas ferramentas da Auditoria e /api/agents/assignments responde antes de :id', async () => {
    const registeredToolNames = ToolRegistry.getAllTools().map((t) => t.name);
    for (const expectedTool of [
      'search_auditoria_memorias',
      'read_auditoria_documento',
      'search_document_content',
      'read_document_section',
      'search_auditoria_documentos',
    ]) {
      assert.ok(
        registeredToolNames.includes(expectedTool),
        `server.js precisa registrar a ferramenta ${expectedTool}`
      );
    }

    const res = await fetch(`${baseUrl}/api/agents/assignments`, {
      headers: { Authorization: 'Bearer tok-colab-owner' },
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.ok(Array.isArray(data.assignments));
    assert.ok(data.assignments.length >= 3);

    // Conferir ordem declarada nos arquivos server.ts e server.js
    for (const fileName of ['server.ts', 'server.js']) {
      const code = fs.readFileSync(path.join(process.cwd(), fileName), 'utf8');
      const idxAssignments = code.indexOf("app.get('/api/agents/assignments'");
      const idxById = code.indexOf("app.get('/api/agents/:id'");
      assert.ok(idxAssignments > 0 && idxById > 0, `${fileName} deve conter ambas as rotas`);
      assert.ok(idxAssignments < idxById, `${fileName}: /api/agents/assignments deve vir ANTES de /api/agents/:id`);
    }
  });

  test('Revisa omissões uma única vez com o mesmo modelo e sem novas ferramentas', async () => {
    const rows = mockDb.tables.auditoria_documentos_index;
    rows.push({ ...rows[0], id: 'next', page_number: 15, content: 'Locação por temporada implica multa.', content_clean: 'locacao por temporada implica multa.' });
    openRouterHandler = async (body, n) => {
      const message = n === 1 ? {
        content: null,
        tool_calls: [{ id: 'lookup', type: 'function', function: { name: 'search_document_content', arguments: '{"query":"temporada"}' } }],
      } : { content: n === 2 ? 'Prazo de 90 dias (p. 14).' : 'Prazo de 90 dias [[E1]] e multa [[E2]].' };
      return { choices: [{ message }], model: 'google/gemini-2.5-flash' };
    };
    const res = await fetch(baseUrl + '/api/condo/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-colab-owner' },
      body: JSON.stringify({
        agentId: 'agent-auditor-1',
        messages: [{ role: 'user', content: 'Quais as regras para locação por temporada?' }],
        client_context: { mode: 'auditoria', condoId: 'condo-a', category: 'convencao', stage: 'Convenção' },
      }),
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(openRouterCapturedRequests.length, 3);
    const review = openRouterCapturedRequests[2];
    assert.match(review.messages.at(-1).content, /sanções/);
    assert.equal(review.tools, undefined);
    assert.equal(review.model, openRouterCapturedRequests[0].model);
    assert.match(data.text, /multa/);
  });

  test('Cenário A — Chat contextual da Auditoria envia agentId + contexto real e backend resolve agente, capacidades e política no Supabase', async () => {
    openRouterHandler = async (body, callNum) => {
      if (callNum === 1) {
        return {
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: 'call_1',
                    type: 'function',
                    function: {
                      name: 'search_document_content',
                      arguments: JSON.stringify({ query: 'temporada' }),
                    },
                  },
                ],
              },
            },
          ],
          model: 'google/gemini-2.5-flash',
        };
      }
      return {
        choices: [
          {
            message: {
              content:
                'Conforme [[E1]], é proibida a locação por temporada inferior a 90 dias.',
            },
          },
        ],
        model: 'google/gemini-2.5-flash',
      };
    };

    const res = await fetch(`${baseUrl}/api/condo/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok-colab-owner',
      },
      body: JSON.stringify({
        agentId: 'agent-auditor-1',
        messages: [{ role: 'user', content: 'Qual a regra sobre locação por temporada?' }],
        client_context: {
          mode: 'auditoria',
          condoId: 'condo-a',
          category: 'convencao',
          stage: 'Convenção',
        },
      }),
    });

    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.agent.id, 'agent-auditor-1');
    assert.equal(data.agent.name, 'Auditor Convencional');
    assert.ok(openRouterCapturedRequests.length >= 2);
    const sysPrompt = openRouterCapturedRequests[0].messages[0].content;
    assert.match(sysPrompt, /Condomínio Solar das Flores/);
    assert.match(sysPrompt, /condo-a/);
    assert.match(sysPrompt, /Convencao_Solar_2025\.pdf/);
    assert.ok(data.tools_executed.some((t) => t.name === 'search_document_content' && t.ok));
    assert.match(data.text, /Página 14/);

    // Se agente não corresponder ao agente atribuído à categoria -> 403
    const mismatchRes = await fetch(`${baseUrl}/api/condo/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok-colab-owner',
      },
      body: JSON.stringify({
        agentId: 'agent-sem-cap-2',
        messages: [{ role: 'user', content: 'Teste' }],
        client_context: {
          mode: 'auditoria',
          condoId: 'condo-a',
          category: 'convencao',
        },
      }),
    });
    assert.equal(mismatchRes.status, 403);
    const mismatchData = await mismatchRes.json();
    assert.equal(mismatchData.error_type, 'agent_assignment_mismatch');

    // Categoria sem agente atribuído -> não auto-atribui, retorna auditoria_agent_not_assigned
    const unassignedRes = await fetch(`${baseUrl}/api/condo/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok-colab-owner',
      },
      body: JSON.stringify({
        messages: [{ role: 'user', content: 'Tem algo aqui?' }],
        client_context: {
          mode: 'auditoria',
          condoId: 'condo-a',
          category: 'inadimplencia',
        },
      }),
    });
    assert.equal(unassignedRes.status, 200);
    const unassignedData = await unassignedRes.json();
    assert.equal(unassignedData.ok, false);
    assert.equal(unassignedData.error_type, 'auditoria_agent_not_assigned');
  });

  test('Cenário B — Persistência de atribuições: Admin grava/remove via POST /api/agents/assignments, Colaborador lê mas é bloqueado na escrita', async () => {
    // Colaborador tenta atribuir -> 403
    const colabPost = await fetch(`${baseUrl}/api/agents/assignments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok-colab-owner',
      },
      body: JSON.stringify({
        agentId: 'agent-auditor-1',
        target: 'auditoria',
        categoryKey: 'inadimplencia',
        categoryLabel: 'Inadimplência',
      }),
    });
    assert.equal(colabPost.status, 403);

    // Admin atribui -> 200
    const adminPost = await fetch(`${baseUrl}/api/agents/assignments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok-admin',
      },
      body: JSON.stringify({
        agentId: 'agent-auditor-1',
        target: 'auditoria',
        categoryKey: 'inadimplencia',
        categoryLabel: 'Inadimplência',
      }),
    });
    assert.equal(adminPost.status, 200);
    const savedData = await adminPost.json();
    assert.equal(savedData.ok, true);
    assert.equal(savedData.assignment.agentId, 'agent-auditor-1');
    assert.equal(savedData.assignment.categoryKey, 'inadimplencia');

    // Simular recarregamento: colaborador consulta GET /api/agents/assignments
    const reloadRes = await fetch(`${baseUrl}/api/agents/assignments`, {
      headers: { Authorization: 'Bearer tok-colab-owner' },
    });
    assert.equal(reloadRes.status, 200);
    const reloadData = await reloadRes.json();
    assert.ok(
      reloadData.assignments.some(
        (a) => a.target === 'auditoria' && a.categoryKey === 'inadimplencia' && a.agentId === 'agent-auditor-1'
      )
    );

    // Admin remove atribuição -> 200 e some na consulta seguinte
    const removeRes = await fetch(`${baseUrl}/api/agents/assignments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok-admin',
      },
      body: JSON.stringify({
        action: 'delete',
        target: 'auditoria',
        categoryKey: 'inadimplencia',
      }),
    });
    assert.equal(removeRes.status, 200);

    const afterRemoveRes = await fetch(`${baseUrl}/api/agents/assignments`, {
      headers: { Authorization: 'Bearer tok-colab-owner' },
    });
    const afterRemoveData = await afterRemoveRes.json();
    assert.equal(
      afterRemoveData.assignments.some((a) => a.target === 'auditoria' && a.categoryKey === 'inadimplencia'),
      false
    );
  });

  test('Cenário C — Segurança: usuário sem permissão de Auditoria ou de outro condomínio é bloqueado em HTTP e ferramentas', async () => {
    // 1. Sem permissão can_access_auditoria -> 403
    const noPermRes = await fetch(`${baseUrl}/api/condo/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok-colab-noperm',
      },
      body: JSON.stringify({
        agentId: 'agent-auditor-1',
        messages: [{ role: 'user', content: 'Quero ver a convenção' }],
        client_context: { mode: 'auditoria', condoId: 'condo-a', category: 'convencao' },
      }),
    });
    assert.equal(noPermRes.status, 403);
    const noPermData = await noPermRes.json();
    assert.equal(noPermData.error_type, 'permission_denied');

    // 2. Com permissão, mas condomínio de outro responsável -> 403
    const crossCondoRes = await fetch(`${baseUrl}/api/condo/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok-colab-owner',
      },
      body: JSON.stringify({
        agentId: 'agent-auditor-1',
        messages: [{ role: 'user', content: 'Quero ver o Parque Imperial' }],
        client_context: { mode: 'auditoria', condoId: 'condo-b', category: 'convencao' },
      }),
    });
    assert.equal(crossCondoRes.status, 403);
    const crossCondoData = await crossCondoRes.json();
    assert.equal(crossCondoData.error_type, 'forbidden');

    // 3. ToolRegistry direto bloqueia usuário sem permissão ou condomínio de terceiro
    const toolNoPerm = await ToolRegistry.executeTool(
      'search_document_content',
      { condoId: 'condo-a', category: 'convencao', query: 'locação' },
      {
        userId: 'colab-noperm',
        isAdmin: false,
        isActive: true,
        userPermissions: { can_access_auditoria: false, can_manage_auditoria: false },
        agentCapabilities: { auditoria: true },
        supabaseAdmin: mockDb.adminClient,
      }
    );
    assert.equal(toolNoPerm.ok, false);
    assert.equal(toolNoPerm.error, 'permission_denied');

    const toolOtherOwner = await ToolRegistry.executeTool(
      'search_auditoria_memorias',
      { condoId: 'condo-b', category: 'convencao', query: 'quórum' },
      {
        userId: 'colab-owner',
        isAdmin: false,
        isActive: true,
        userPermissions: { can_access_auditoria: true },
        agentCapabilities: { auditoria: true },
        supabaseAdmin: mockDb.adminClient,
      }
    );
    assert.equal(toolOtherOwner.ok, false);
    assert.equal(toolOtherOwner.error, 'permission_denied');
  });

  test('Cenário D — Agente autorizado com auditoria=true lê página exata e cita fonte real', async () => {
    const pageRes = await readDocumentSection(
      {
        condoId: 'condo-a',
        driveFileId: 'drive-conv-a',
        category: 'convencao',
        pageNumber: 14,
      },
      {
        userId: 'colab-owner',
        isAdmin: false,
        isActive: true,
        userPermissions: { can_access_auditoria: true },
        scopedCondoId: 'condo-a',
        scopedCategory: 'convencao',
      },
      mockDb.adminClient
    );
    assert.equal(pageRes.ok, true);
    assert.equal(pageRes.nome_arquivo, 'Convencao_Solar_2025.pdf');
    assert.equal(pageRes.pagina, 14);
    assert.match(pageRes.conteudo_pagina, /90 dias/);
  });

  test('Cenário E — Agente com auditoria=false na Auditoria não recebe ferramentas documentais e backend bloqueia execução', async () => {
    openRouterHandler = async (body) => {
      // Mesmo se o modelo tentasse chamar uma ferramenta, não há tools no payload e o engine bloqueia!
      return {
        choices: [
          {
            message: {
              content: 'Posso conversar normalmente, mas não possuo acesso a ferramentas documentais da Auditoria.',
              tool_calls: [
                {
                  id: 'call_forbidden',
                  type: 'function',
                  function: { name: 'search_document_content', arguments: '{"query":"ata"}' },
                },
              ],
            },
          },
        ],
        model: 'google/gemini-2.5-flash',
      };
    };

    const res = await fetch(`${baseUrl}/api/condo/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok-colab-owner',
      },
      body: JSON.stringify({
        agentId: 'agent-sem-cap-2',
        messages: [{ role: 'user', content: 'Leia a ata de assembleia.' }],
        client_context: {
          mode: 'auditoria',
          condoId: 'condo-a',
          category: 'atas_assembleias',
          stage: 'Atas',
        },
      }),
    });

    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.deepEqual(data.execution_trace.toolsExposed, []);
    assert.equal(openRouterCapturedRequests[0].tools, undefined);
    assert.equal(data.tools_executed[0].ok, false);
    assert.equal(data.tools_executed[0].error, 'capability_disabled');
  });

  test('Cenário F — Documentos ausentes ou não indexados (sem_camada_texto) são reportados com transparência sem invenção', async () => {
    // 1. Documento sem camada de texto
    const scanSearch = await searchDocumentContent(
      { condoId: 'condo-a', category: 'regimento_interno', query: 'silêncio' },
      {
        userId: 'colab-owner',
        isAdmin: false,
        isActive: true,
        userPermissions: { can_access_auditoria: true },
        scopedCondoId: 'condo-a',
        scopedCategory: 'regimento_interno',
      },
      mockDb.adminClient
    );
    assert.equal(scanSearch.ok, true);
    assert.equal(scanSearch.total, 0);
    assert.equal(scanSearch.index_state, 'pending_or_unindexed');
    assert.equal(scanSearch.unindexed_documents_count, 1);
    assert.equal(scanSearch.unindexed_documents[0].indexing_status, 'sem_camada_texto');
    assert.match(scanSearch.message, /sem camada de texto/i);

    // 2. Informação inexistente em documento já indexado
    const missingClause = await searchDocumentContent(
      { condoId: 'condo-a', category: 'convencao', query: 'piscina_aquecida_inexistente' },
      {
        userId: 'colab-owner',
        isAdmin: false,
        isActive: true,
        userPermissions: { can_access_auditoria: true },
        scopedCondoId: 'condo-a',
        scopedCategory: 'convencao',
      },
      mockDb.adminClient
    );
    assert.equal(missingClause.ok, true);
    assert.equal(missingClause.index_state, 'indexed_no_match');
    assert.equal(missingClause.total, 0);

    // 3. read_auditoria_documento identifica PDF escaneado sem camada de texto sem inventar conteúdo
    const readScan = await runReadAuditoriaDocumento(
      { condoId: 'condo-a', driveFileId: 'drive-reg-a', category: 'regimento_interno', query: 'Qual o horário?' },
      {
        userId: 'colab-owner',
        isAdmin: false,
        isActive: true,
        userPermissions: { can_access_auditoria: true },
        agentCapabilities: { auditoria: true },
        agentModelId: 'google/gemini-2.5-flash',
        supabaseAdmin: mockDb.adminClient,
        scopedCondoId: 'condo-a',
        scopedCategory: 'regimento_interno',
      }
    );
    assert.equal(readScan.ok, true);
    assert.equal(readScan.reading_quality, 'sem_camada_texto');
    assert.deepEqual(readScan.evidencias_encontradas, []);
    assert.match(readScan.resposta_sintetizada, /sem camada de texto/i);

    // 4. Sem documentos vinculados na categoria
    const noDocs = await searchDocumentContent(
      { condoId: 'condo-a', category: 'inadimplencia', query: 'taxa' },
      {
        userId: 'colab-owner',
        isAdmin: false,
        isActive: true,
        userPermissions: { can_access_auditoria: true },
        scopedCondoId: 'condo-a',
        scopedCategory: 'inadimplencia',
      },
      mockDb.adminClient
    );
    assert.equal(noDocs.ok, true);
    assert.equal(noDocs.index_state, 'no_documents');
  });

  test('Cenário G — Isolamento estrito por categoria e por condomínio (inclusive com aliases canônicos e reset no frontend)', async () => {
    const scopedCtx = {
      userId: 'admin-1',
      isAdmin: true,
      isActive: true,
      userPermissions: {},
      agentCapabilities: { auditoria: true },
      supabaseAdmin: mockDb.adminClient,
      scopedCondoId: 'condo-a',
      scopedCategory: 'convencao',
    };

    // Tentativa de consultar outro condomínio no chat contextual -> bloqueado
    const crossCondoTool = await ToolRegistry.executeTool(
      'search_auditoria_documentos',
      { condoId: 'condo-b', category: 'convencao' },
      scopedCtx
    );
    assert.equal(crossCondoTool.ok, false);
    assert.equal(crossCondoTool.error, 'permission_denied');

    // Tentativa de consultar outra categoria no chat contextual -> bloqueado
    const crossCatTool = await runSearchAuditoriaMemorias(
      { condoId: 'condo-a', category: 'regimento_interno' },
      scopedCtx
    );
    assert.equal(crossCatTool.ok, false);
    assert.equal(crossCatTool.error, 'permission_denied');

    // Mesmo sem filtro explícito, alias "regulamento_interno" dentro de regimento_interno respeita o escopo
    const aliasDocs = await ToolRegistry.executeTool(
      'search_auditoria_documentos',
      { category: 'regulamento_interno' },
      { ...scopedCtx, scopedCategory: 'regimento_interno' }
    );
    assert.equal(aliasDocs.ok, true);
    assert.equal(aliasDocs.documentos.length, 1);
    assert.equal(aliasDocs.documentos[0].drive_file_id, 'drive-reg-a');
    assert.equal(aliasDocs.documentos[0].indexing_status, 'sem_camada_texto');

    // Verificação estrutural do frontend AuditoriaModule.tsx (reset ao trocar condoId + envio de mode/condoId/category/agentId + persistência)
    const frontendSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/AuditoriaModule.tsx'), 'utf8');
    assert.match(frontendSrc, /setChatMessagesByStage\(\{\}\)/);
    assert.match(frontendSrc, /mode:\s*'auditoria'/);
    assert.match(frontendSrc, /agentId:\s*assignedAgent\.id/);
    assert.match(frontendSrc, /persistAssignmentToBackend/);
    assert.match(frontendSrc, /removeAssignmentFromBackend/);
  });

  test('Auditoria geral: reúne categorias, usa atribuição explícita e bloqueia outro condomínio', async () => {
    const general = { ...mockDb.tables.agent_assignments[0], id: 'assign-general', category_key: 'auditoria_geral', category_label: 'Auditoria geral' };
    const send = (token, agentId = 'agent-auditor-1') => fetch(baseUrl + '/api/condo/chat', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ agentId, messages: [{role:'user',content:'Compare as regras de temporada'}],
        client_context:{mode:'auditoria',condoId:'condo-a',category:'auditoria_geral'} }),
    });
    const unassigned = await (await send('tok-colab-owner')).json();
    assert.equal(unassigned.error_type, 'auditoria_agent_not_assigned');
    mockDb.tables.agent_assignments.push(general);
    assert.equal((await send('tok-colab-other')).status, 403);
    assert.equal((await send('tok-colab-owner','agent-sem-cap-2')).status, 403);
    const regStatus = mockDb.tables.auditoria_documentos_status.find(s=>s.document_id==='doc-reg-a');
    Object.assign(regStatus,{indexing_status:'indexed',total_chunks:1,total_pages:2,active_version:1});
    mockDb.tables.auditoria_documentos_index.push({
      ...mockDb.tables.auditoria_documentos_index[0], id:'reg-general', document_id:'doc-reg-a',
      drive_file_id:'drive-reg-a', drive_file_name:'Regimento_Scan_Solar.pdf', category:'regimento_interno',
      page_number:2,content:'Locação por temporada exige cadastro.',content_clean:'locacao por temporada exige cadastro',
    });
    openRouterHandler = async (body,n) => ({
      model:'google/gemini-2.5-flash',
      choices:[{message:n===1?{content:null,tool_calls:[
        {id:'both',type:'function',function:{name:'search_document_content',arguments:JSON.stringify({query:'temporada'})}},
        {id:'other',type:'function',function:{name:'search_document_content',arguments:JSON.stringify({query:'multa',condoId:'condo-b'})}},
      ]}:{content:'As regras constam na convenção [[E1]] e no regimento [[E2]].'}}],
    });
    const res = await send('tok-colab-owner');
    const data = await res.json();
    assert.equal(res.status,200);
    assert.equal(data.ok,true);
    const system = openRouterCapturedRequests[0].messages[0].content;
    assert.match(system,/todas as categorias documentais vinculadas/);
    assert.match(system,/Convencao_Solar_2025\.pdf/);
    assert.match(system,/Regimento_Scan_Solar\.pdf/);
    assert.doesNotMatch(system,/Convencao_Imperial\.pdf/);
    const toolMessages = openRouterCapturedRequests[1].messages.filter(m=>m.role==='tool');
    const both = JSON.parse(toolMessages.find(m=>m.tool_call_id==='both').content);
    assert.deepEqual(new Set(both.paginas_contexto.map(p=>p.documento_id)),new Set(['doc-conv-a','doc-reg-a']));
    assert.equal(JSON.parse(toolMessages.find(m=>m.tool_call_id==='other').content).error,'permission_denied');
  });

  test('Auditoria geral gera inventário exato sem gastar tokens e sem expor outro condomínio', async () => {
    mockDb.tables.agent_assignments.push({...mockDb.tables.agent_assignments[0],id:'general-inv',category_key:'auditoria_geral'});
    const res=await fetch(baseUrl+'/api/condo/chat',{
      method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer tok-colab-owner'},
      body:JSON.stringify({agentId:'agent-auditor-1',client_context:{mode:'auditoria',condoId:'condo-a',category:'auditoria_geral'},
        messages:[{role:'user',content:'Apresente um inventário dos documentos por categoria e indique quais análises cruzadas são possíveis.'}]}),
    });
    const data=await res.json();
    assert.equal(data.ok,true);
    assert.match(data.text,/Total de vínculos: \*\*2\*\*/);
    assert.match(data.text,/Convencao_Solar_2025\.pdf/);
    assert.match(data.text,/Regimento_Scan_Solar\.pdf/);
    assert.doesNotMatch(data.text,/Imperial/);
    assert.equal(openRouterCapturedRequests.length,0);
    assert.equal(data.provider_used,'none');
  });

  test('Auditoria normativa parcial bloqueia certificação inventada e informa cobertura real', async () => {
    mockDb.tables.agent_assignments.push({...mockDb.tables.agent_assignments[0],id:'general-norm',category_key:'auditoria_geral'});
    mockDb.tables.auditoria_documentos.push({id:'ata-norm',condo_id:'condo-a',category:'atas_assembleias',drive_file_id:'fa-norm',drive_file_name:'Ata_normativa.pdf'});
    mockDb.tables.auditoria_documentos_status.push({document_id:'ata-norm',condo_id:'condo-a',category:'atas_assembleias',drive_file_id:'fa-norm',indexing_status:'indexed',active_version:1,total_pages:3,total_chunks:1});
    mockDb.tables.auditoria_documentos_index.push({...mockDb.tables.auditoria_documentos_index[0],id:'ata-chunk',document_id:'ata-norm',category:'atas_assembleias',drive_file_id:'fa-norm',drive_file_name:'Ata_normativa.pdf',page_number:2,content:'A assembleia deliberou sobre locação por temporada.'});
    openRouterHandler=async()=>({model:'google/gemini-2.5-flash',choices:[{message:{content:'Não foram identificadas divergências [[E1]]. Todos os documentos foram analisados integralmente.'}}]});
    const res=await fetch(baseUrl+'/api/condo/chat',{
      method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer tok-colab-owner'},
      body:JSON.stringify({agentId:'agent-auditor-1',client_context:{mode:'auditoria',condoId:'condo-a',category:'auditoria_geral'},
        messages:[{role:'user',content:'Analise a convenção, o regimento interno e as atas e identifique divergências.'}]}),
    });
    const data=await res.json();
    assert.equal(data.ok,false);
    assert.equal(data.error_type,'audit_coverage_inconclusive');
    assert.match(data.text,/Cobertura textual parcial/);
    assert.match(data.text,/Ata_normativa\.pdf \| 2 \| 3/);
    assert.doesNotMatch(data.text,/Todos os documentos foram analisados integralmente/);
    const first=openRouterCapturedRequests[0].messages.map(m=>m.content).join(' ');
    assert.match(first,/A assembleia deliberou sobre locação por temporada/);
    assert.match(first,/proibida a locação por temporada/);
    assert.doesNotMatch(first,/Cláusula secreta do Imperial/);
  });

  test('Auditoria geral executa leitura em lotes pelo mesmo modelo e preserva evidências quando a síntese cita manualmente', async () => {
    mockDb.tables.agent_assignments.push({...mockDb.tables.agent_assignments[0],id:'general-batch',category_key:'auditoria_geral'});
    const template = mockDb.tables.auditoria_documentos_index[0];
    const relevant = [
      ['doc-conv-a','convencao',18], ['doc-reg-a','regimento_interno',14],
      ['ata-batch1','atas_assembleias',27], ['ata-batch2','atas_assembleias',17],
      ['ata-batch3','atas_assembleias',14], ['ata-batch4','atas_assembleias',6], ['ata-batch5','atas_assembleias',14],
    ];
    for (const [id,category,total] of relevant) {
      let doc = mockDb.tables.auditoria_documentos.find(d=>d.id===id);
      if (!doc) {
        doc={id,condo_id:'condo-a',category,drive_file_id:'file-'+id,drive_file_name:id+'.pdf'};
        mockDb.tables.auditoria_documentos.push(doc);
      }
      let status=mockDb.tables.auditoria_documentos_status.find(d=>d.document_id===id);
      if (!status) {
        status={document_id:id,condo_id:'condo-a',category:doc.category,drive_file_id:doc.drive_file_id};
        mockDb.tables.auditoria_documentos_status.push(status);
      }
      Object.assign(status,{indexing_status:'indexed',active_version:1,total_pages:total,total_chunks:total});
      mockDb.tables.auditoria_documentos_index=mockDb.tables.auditoria_documentos_index.filter(d=>d.document_id!==id);
      for(let page=1;page<=total;page++) mockDb.tables.auditoria_documentos_index.push({
        ...template,id:id+'-'+page,document_id:id,condo_id:'condo-a',category:doc.category,drive_file_id:doc.drive_file_id,
        drive_file_name:doc.drive_file_name,page_number:page,chunk_index:0,indexing_version:1,
        content:'Texto literal verificável '+id+' '+page+'. '+('Texto de exemplo para auditoria. '.repeat(60)),
      });
    }
    let extracted=0;
    openRouterHandler=async body=>{
      const isExtraction=body.messages[0].content.includes('Você extrai evidências');
      if(isExtraction) {
        const batch=JSON.parse(body.messages[1].content);
        extracted+=batch.length;
        assert.equal(body.tools,undefined);
        return {model:'google/gemini-2.5-flash',choices:[{message:{content:JSON.stringify({pages:batch.map(p=>({page:p.page,quotes:[p.text.split('. ')[0]+'.']}))})}}],usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120}};
      }
      assert.equal(body.tools,undefined);
      return {model:'google/gemini-2.5-flash',choices:[{message:{content:'Conclusão sem evidência (Ata.pdf, Página 3).'}}],usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120}};
    };
    const res=await fetch(baseUrl+'/api/condo/chat',{
      method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer tok-colab-owner'},
      body:JSON.stringify({agentId:'agent-auditor-1',client_context:{mode:'auditoria',condoId:'condo-a',category:'auditoria_geral'},
        messages:[{role:'user',content:'Analise a convenção, o regimento interno e as atas e identifique divergências.'}]}),
    });
    const data=await res.json();
    assert.equal(extracted,110);
    assert.equal(data.ok,false);
    assert.match(data.text,/não achados confirmados/);
    assert.match(data.text,/Cobertura textual completa/);
    assert.match(data.text,/110 trechos literais recuperados/);
    assert.match(data.text,/Texto literal verificável/);
    assert.doesNotMatch(data.text,/Conclusão sem evidência/);
    assert.ok(openRouterCapturedRequests.every(r=>r.model==='google/gemini-2.5-flash'));
    assert.ok(openRouterCapturedRequests.every(r=>r.provider.zdr===true && r.provider.allow_fallbacks===false));
  });

  test('Cenário H — read_auditoria_documento aplica política de privacidade (max_privacy vs safety_retention), sem plugins externos', async () => {
    const page1 = 'BT /F1 12 Tf 72 720 Td (Convencao Condominio Solar - Clausula 9: Fundo de reserva 10%.) Tj ET';
    const objects = [
      '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj',
      '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj',
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj',
      `4 0 obj\n<< /Length ${page1.length} >>\nstream\n${page1}\nendstream\nendobj`,
      '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj',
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
    const samplePdfBytes = Buffer.from(pdf, 'utf8');

    // 1. Modelo safety_retention_only bloqueado sob política max_privacy
    const blockedMaxPrivacy = await runReadAuditoriaDocumento(
      {
        condoId: 'condo-a',
        driveFileId: 'drive-conv-a',
        query: 'Qual o percentual do fundo de reserva?',
      },
      {
        userId: 'colab-owner',
        isAdmin: false,
        isActive: true,
        userPermissions: { can_access_auditoria: true },
        agentCapabilities: { auditoria: true },
        agentModelId: 'safety/only-retention-model',
        agent: {
          id: 'agent-priv-test',
          modelId: 'safety/only-retention-model',
          dataPrivacyPolicy: 'max_privacy',
          dataPrivacyAcknowledged: false,
        },
        supabaseAdmin: mockDb.adminClient,
        scopedCondoId: 'condo-a',
        scopedCategory: 'convencao',
        _testPdfBuffer: samplePdfBytes,
      }
    );
    assert.equal(blockedMaxPrivacy.ok, false);
    assert.equal(blockedMaxPrivacy.error, 'model_capability_incompatible');
    assert.match(blockedMaxPrivacy.message, /Privacidade Máxima|retenção temporária/i);

    // 2. Modelo safety_retention_only bloqueado se sem confirmação do admin mesmo com env ativo
    process.env.OPENROUTER_SAFETY_RETENTION_VALIDATED = 'true';
    const blockedNoAck = await runReadAuditoriaDocumento(
      {
        condoId: 'condo-a',
        driveFileId: 'drive-conv-a',
        query: 'Qual o percentual do fundo de reserva?',
      },
      {
        userId: 'colab-owner',
        isAdmin: false,
        isActive: true,
        userPermissions: { can_access_auditoria: true },
        agentCapabilities: { auditoria: true },
        agentModelId: 'safety/only-retention-model',
        agent: {
          id: 'agent-priv-test',
          modelId: 'safety/only-retention-model',
          dataPrivacyPolicy: 'safety_retention',
          dataPrivacyAcknowledged: false,
        },
        supabaseAdmin: mockDb.adminClient,
        scopedCondoId: 'condo-a',
        scopedCategory: 'convencao',
        _testPdfBuffer: samplePdfBytes,
      }
    );
    assert.equal(blockedNoAck.ok, false);
    assert.equal(blockedNoAck.error, 'model_capability_incompatible');
    assert.match(blockedNoAck.message, /Confirmação explícita|retenção temporária/i);

    // 3. Com safety_retention + ack + validado, injeta privacy context correto e sem plugins externos
    let capturedOrParams = null;
    const allowedSafety = await runReadAuditoriaDocumento(
      {
        condoId: 'condo-a',
        driveFileId: 'drive-conv-a',
        query: 'Qual o percentual do fundo de reserva?',
      },
      {
        userId: 'colab-owner',
        isAdmin: false,
        isActive: true,
        userPermissions: { can_access_auditoria: true },
        agentCapabilities: { auditoria: true },
        agentModelId: 'safety/only-retention-model',
        agent: {
          id: 'agent-priv-test',
          modelId: 'safety/only-retention-model',
          dataPrivacyPolicy: 'safety_retention',
          dataPrivacyAcknowledged: true,
        },
        supabaseAdmin: mockDb.adminClient,
        scopedCondoId: 'condo-a',
        scopedCategory: 'convencao',
        _testPdfBuffer: samplePdfBytes,
        _testOpenRouterCompletionOverride: async (params) => {
          capturedOrParams = params;
          return {
            ok: true,
            content: JSON.stringify({
              evidencias_encontradas: [
                {
                  topic: 'Fundo de reserva',
                  page_reference: 'Página 1',
                  quoted_excerpt: 'Fundo de reserva 10%',
                  summary: 'O fundo de reserva é de 10%.',
                  type: 'explicit_fact',
                },
              ],
              informacoes_nao_encontradas: [],
              resposta_sintetizada: 'Fundo de reserva fixado em 10% na Página 1.',
            }),
          };
        },
      }
    );
    assert.equal(allowedSafety.ok, true);
    assert.ok(capturedOrParams);
    assert.equal(capturedOrParams.privacy.policy, 'safety_retention');
    assert.equal(capturedOrParams.privacy.acknowledged, true);
    assert.equal(capturedOrParams.plugins, undefined);
    assert.match(allowedSafety.resposta_sintetizada, /10%/);
  });

  test('Cenário K — Regressão Schema Real (leads sem deleted_at e auditoria_documentos sem sync_status): Condomínio 25 de Janeiro, Teste Gemini, isolamento 403 e falha fechada', async () => {
    // Seed do cenário real: Condomínio 25 de Janeiro + Teste Gemini atribuído em convencao e regimento_interno
    mockDb.tables.custom_agents.push({
      id: 'agent-teste-gemini',
      slot_number: 3,
      name: 'Teste Gemini',
      role: 'Auditor Documental',
      prompt: 'Responda com base nos documentos vinculados da auditoria.',
      brain_profile: 'balanced',
      model_id: 'google/gemini-2.5-flash',
      data_privacy_policy: 'max_privacy',
      data_privacy_acknowledged: false,
    });
    mockDb.tables.agent_capabilities.push(
      { agent_id: 'agent-teste-gemini', capability_key: 'crm', enabled: false },
      { agent_id: 'agent-teste-gemini', capability_key: 'auditoria', enabled: true }
    );
    mockDb.tables.agent_assignments = mockDb.tables.agent_assignments.filter(
      (a) => a.category_key !== 'convencao' && a.category_key !== 'regimento_interno'
    );
    mockDb.tables.agent_assignments.push(
      {
        id: 'assign_25_conv',
        agent_id: 'agent-teste-gemini',
        target: 'auditoria',
        category_key: 'convencao',
        category_label: 'Convenção',
        assigned_by: 'admin-1',
        assigned_at: '2026-04-02T10:00:00Z',
      },
      {
        id: 'assign_25_reg',
        agent_id: 'agent-teste-gemini',
        target: 'auditoria',
        category_key: 'regimento_interno',
        category_label: 'Regimento Interno',
        assigned_by: 'admin-1',
        assigned_at: '2026-04-02T10:00:00Z',
      }
    );
    mockDb.tables.auditoria_documentos_status.push({
      document_id: 'doc-conv-25',
      condo_id: '25010000-0000-4000-8000-000000000025',
      drive_file_id: 'drive-conv-25',
      drive_file_name: 'Convencao_25_de_Janeiro.pdf',
      category: 'convencao',
      indexing_status: 'indexed',
      total_pages: 12,
      total_chunks: 1,
      last_error: null,
    });
    mockDb.tables.auditoria_documentos_index.push({
      id: 'chunk-conv-25-p4',
      condo_id: '25010000-0000-4000-8000-000000000025',
      document_id: 'doc-conv-25',
      drive_file_id: 'drive-conv-25',
      drive_file_name: 'Convencao_25_de_Janeiro.pdf',
      category: 'convencao',
      page_number: 4,
      chunk_index: 0,
      content: 'Art. 15: A assembleia geral ordinária do Condomínio 25 de Janeiro ocorrerá em março.',
      content_clean: 'art 15 a assembleia geral ordinaria do condominio 25 de janeiro ocorrera em marco',
      indexing_status: 'indexed',
      indexing_version: 1,
      char_count: 85,
      word_count: 14,
    });

    // Mock OpenRouter respondendo com chamada de ferramenta + resposta final
    let step = 0;
    openRouterHandler = async () => {
      step++;
      if (step === 1) {
        return {
          model: 'google/gemini-2.5-flash',
          choices: [
            {
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'call_25jan_docs',
                    type: 'function',
                    function: {
                      name: 'search_auditoria_documentos',
                      arguments: JSON.stringify({}),
                    },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 180, completion_tokens: 20, total_tokens: 200 },
        };
      }
      return {
        model: 'google/gemini-2.5-flash',
        choices: [
          {
            message: {
              role: 'assistant',
              content: 'O Condomínio 25 de Janeiro possui a Convenção vinculada (Convencao_25_de_Janeiro.pdf).',
            },
          },
        ],
        usage: { prompt_tokens: 220, completion_tokens: 30, total_tokens: 250 },
      };
    };

    // 1. Colaborador responsável autorizado consegue conversar na Auditoria do Condomínio 25 de Janeiro sem erro de leads.deleted_at
    const ownerChatRes = await fetch(`${baseUrl}/api/condo/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok-colab-owner',
      },
      body: JSON.stringify({
        agentId: 'agent-teste-gemini',
        client_context: { mode: 'auditoria', condoId: '25010000-0000-4000-8000-000000000025', category: 'convencao' },
        messages: [{ role: 'user', content: 'Quais documentos existem na convenção?' }],
      }),
    });
    const ownerChatData = await ownerChatRes.json();
    assert.equal(ownerChatRes.status, 200, `Esperava 200, recebeu ${ownerChatRes.status}: ${ownerChatData.message}`);
    assert.equal(ownerChatData.ok, true);
    assert.match(ownerChatData.text, /Convencao_25_de_Janeiro\.pdf/);

    // 2. Também funciona na categoria regimento_interno para usuário autorizado e para admin
    step = 0;
    const adminChatRes = await fetch(`${baseUrl}/api/condo/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok-admin',
      },
      body: JSON.stringify({
        agentId: 'agent-teste-gemini',
        client_context: { mode: 'auditoria', condoId: '25010000-0000-4000-8000-000000000025', category: 'regimento_interno' },
        messages: [{ role: 'user', content: 'Existe regimento vinculado?' }],
      }),
    });
    const adminChatData = await adminChatRes.json();
    assert.equal(adminChatRes.status, 200);
    assert.equal(adminChatData.ok, true);

    // 3. Colaborador sem permissão de auditoria continua bloqueado com 403
    const noPermChatRes = await fetch(`${baseUrl}/api/condo/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok-colab-noperm',
      },
      body: JSON.stringify({
        agentId: 'agent-teste-gemini',
        client_context: { mode: 'auditoria', condoId: '25010000-0000-4000-8000-000000000025', category: 'convencao' },
        messages: [{ role: 'user', content: 'Listar documentos' }],
      }),
    });
    assert.equal(noPermChatRes.status, 403);

    // 4. Colaborador com permissão de auditoria MAS de outro condomínio (não responsável pelo 25 de Janeiro) recebe 403
    const otherOwnerChatRes = await fetch(`${baseUrl}/api/condo/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok-colab-other',
      },
      body: JSON.stringify({
        agentId: 'agent-teste-gemini',
        client_context: { mode: 'auditoria', condoId: '25010000-0000-4000-8000-000000000025', category: 'convencao' },
        messages: [{ role: 'user', content: 'Listar documentos' }],
      }),
    });
    assert.equal(otherOwnerChatRes.status, 403);

    // 5. Usuário com profiles.deleted_at preenchido continua bloqueado com 403 (profiles.deleted_at preservado)
    const deletedProfileChatRes = await fetch(`${baseUrl}/api/condo/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok-colab-deleted',
      },
      body: JSON.stringify({
        agentId: 'agent-teste-gemini',
        client_context: { mode: 'auditoria', condoId: '25010000-0000-4000-8000-000000000025', category: 'convencao' },
        messages: [{ role: 'user', content: 'Listar documentos' }],
      }),
    });
    assert.equal(deletedProfileChatRes.status, 403);

    // 6. Rota de streaming valida leads sem deleted_at: outro usuário recebe 403, dono passa pela validação de lead (não retorna erro leads.deleted_at)
    const streamDeniedRes = await fetch(`${baseUrl}/api/auditoria/documents/file/drive-conv-25/stream?condoId=25010000-0000-4000-8000-000000000025`, {
      headers: { Authorization: 'Bearer tok-colab-other' },
    });
    assert.equal(streamDeniedRes.status, 403);

    const streamOwnerRes = await fetch(`${baseUrl}/api/auditoria/documents/file/drive-conv-25/stream?condoId=25010000-0000-4000-8000-000000000025`, {
      headers: { Authorization: 'Bearer tok-colab-owner' },
    });
    assert.notEqual(streamOwnerRes.status, 403);
    const streamOwnerBody = await streamOwnerRes.text();
    assert.doesNotMatch(streamOwnerBody, /deleted_at/);

    // 7. Ferramentas de Auditoria funcionam com schema real de leads (sem deleted_at) para autorizado e bloqueiam não autorizado
    const authorizedAuth = {
      userId: 'colab-owner',
      isAdmin: false,
      isActive: true,
      userPermissions: { can_access_auditoria: true },
      agentCapabilities: { auditoria: true },
      supabaseAdmin: mockDb.adminClient,
      scopedCondoId: '25010000-0000-4000-8000-000000000025',
      scopedCategory: 'convencao',
    };
    const unauthorizedAuth = {
      ...authorizedAuth,
      userId: 'colab-other',
    };

    const docsOk = await ToolRegistry.executeTool('search_auditoria_documentos', { condoId: '25010000-0000-4000-8000-000000000025' }, authorizedAuth);
    assert.equal(docsOk.ok, true);
    assert.equal(docsOk.count, 1);
    assert.equal(docsOk.documentos[0].drive_file_name, 'Convencao_25_de_Janeiro.pdf');

    const docsDenied = await ToolRegistry.executeTool('search_auditoria_documentos', { condoId: '25010000-0000-4000-8000-000000000025' }, unauthorizedAuth);
    assert.equal(docsDenied.ok, false);
    assert.equal(docsDenied.error, 'permission_denied');

    const contentOk = await searchDocumentContent({ condoId: '25010000-0000-4000-8000-000000000025', query: 'assembleia' }, authorizedAuth, mockDb.adminClient);
    assert.equal(contentOk.ok, true);
    assert.equal(contentOk.total, 1);

    const contentDenied = await searchDocumentContent({ condoId: '25010000-0000-4000-8000-000000000025', query: 'assembleia' }, unauthorizedAuth, mockDb.adminClient);
    assert.equal(contentDenied.ok, false);
    assert.equal(contentDenied.error, 'permission_denied');

    const sectionOk = await readDocumentSection({ condoId: '25010000-0000-4000-8000-000000000025', pageNumber: 4 }, authorizedAuth, mockDb.adminClient);
    assert.equal(sectionOk.ok, true);
    assert.match(sectionOk.conteudo_pagina, /25 de Janeiro/);

    const sectionDenied = await readDocumentSection({ condoId: '25010000-0000-4000-8000-000000000025', pageNumber: 4 }, unauthorizedAuth, mockDb.adminClient);
    assert.equal(sectionDenied.ok, false);
    assert.equal(sectionDenied.error, 'permission_denied');

    const memOk = await runSearchAuditoriaMemorias({ condoId: '25010000-0000-4000-8000-000000000025' }, authorizedAuth);
    assert.equal(memOk.ok, true);

    const memDenied = await runSearchAuditoriaMemorias({ condoId: '25010000-0000-4000-8000-000000000025' }, unauthorizedAuth);
    assert.equal(memDenied.ok, false);
    assert.equal(memDenied.error, 'permission_denied');

    // 8. Falha fechada (fail-closed) quando consulta a leads ou auditoria_documentos falha: nunca retorna acesso ou sucesso permissivo
    mockDb.setErrorInjector((table) => (table === 'leads' ? { code: 'XX000', message: 'simulated leads db failure' } : null));
    const failClosedChat = await fetch(`${baseUrl}/api/condo/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok-colab-owner',
      },
      body: JSON.stringify({
        agentId: 'agent-teste-gemini',
        client_context: { mode: 'auditoria', condoId: '25010000-0000-4000-8000-000000000025', category: 'convencao' },
        messages: [{ role: 'user', content: 'Teste falha' }],
      }),
    });
    assert.equal(failClosedChat.status, 500);
    const failClosedChatBody = await failClosedChat.json();
    assert.equal(failClosedChatBody.ok, false);
    assert.equal(failClosedChatBody.error_type, 'database_error');

    const failClosedTool = await ToolRegistry.executeTool('search_auditoria_documentos', { condoId: '25010000-0000-4000-8000-000000000025' }, authorizedAuth);
    assert.equal(failClosedTool.ok, false);
    assert.equal(failClosedTool.error, 'database_error');

    const failClosedSearch = await searchDocumentContent({ condoId: '25010000-0000-4000-8000-000000000025', query: 'assembleia' }, authorizedAuth, mockDb.adminClient);
    assert.equal(failClosedSearch.ok, false);
    assert.equal(failClosedSearch.error, 'database_error');

    mockDb.setErrorInjector((table) => (table === 'auditoria_documentos' ? { code: 'XX000', message: 'simulated docs db failure' } : null));
    const failClosedDocsChat = await fetch(`${baseUrl}/api/condo/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok-colab-owner',
      },
      body: JSON.stringify({
        agentId: 'agent-teste-gemini',
        client_context: { mode: 'auditoria', condoId: '25010000-0000-4000-8000-000000000025', category: 'convencao' },
        messages: [{ role: 'user', content: 'Teste falha docs' }],
      }),
    });
    assert.equal(failClosedDocsChat.status, 500);

    mockDb.setErrorInjector(null);
  });
});

