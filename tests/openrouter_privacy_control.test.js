import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  DEFAULT_AGENT_DATA_PRIVACY_POLICY,
  SAFETY_RETENTION_ACK_REQUIRED_MESSAGE,
  SAFETY_RETENTION_ACKNOWLEDGMENT_TEXT,
  SAFETY_RETENTION_UNAVAILABLE_MESSAGE,
  buildEnforcedProviderPreferences,
  createOpenRouterChatCompletion,
  getOpenRouterPrivacyCapabilities,
  isOpenRouterSafetyRetentionValidated,
  normalizeDataPrivacyPolicy,
  normalizeOpenRouterModel,
} from '../openrouterService.js';
import {
  checkModelCapabilityForAgent,
  clearOpenRouterModelsForTesting,
  syncOpenRouterCatalogToModels,
} from '../modelCatalogService.js';
import * as agentServiceModule from '../agentService.js';
import {
  deleteGlobalAgent,
  getAgentPrivacyAuditLog,
  getGlobalAgentById,
  saveGlobalAgent,
} from '../agentService.js';
import { executeAgentChat } from '../agentExecutionEngine.js';
import {
  analyzeAuditoriaDocument,
  executeBatchMemoryExtraction,
  executeMemoryExtraction,
} from '../auditoriaAiService.js';
import {
  buildDeveloperDropdownOptions,
  evaluateModelCompatibility,
  filterCatalogModels,
  getModelPrivacyTier,
} from '../src/components/AgentBuilder/modals/modelModalUtils.js';

const LOCAL_STORE_FILES = [
  'custom_agents_store.json',
  'custom_agent_assignments_store.json',
  'agent_privacy_store.json',
  'agent_privacy_audit_store.json',
];

function createInMemorySupabaseAdmin({ adminIds = ['admin-1'], agents = [], assignments = [] } = {}) {
  const customAgents = new Map(agents.map((a) => [a.id, { ...a }]));
  const agentAssignments = [...assignments];
  const agentCapabilities = new Map();
  const privacyAudit = [];

  function findBySlot(slotNumber) {
    for (const row of customAgents.values()) {
      if (Number(row.slot_number) === Number(slotNumber)) return row;
    }
    return null;
  }

  function appendAuditRow(entry) {
    privacyAudit.unshift({
      id: `audit_${privacyAudit.length + 1}`,
      ...entry,
      changed_at: new Date().toISOString(),
    });
  }

  return {
    _audit: privacyAudit,
    _agents: customAgents,
    _rpcCalls: [],
    async rpc(fnName, params) {
      this._rpcCalls.push({ fnName, params });
      if (fnName === 'delete_custom_agent_as_service_role') {
        const { p_agent_id, p_admin_user_id, p_reason } = params || {};
        if (!p_admin_user_id || !adminIds.includes(p_admin_user_id)) {
          return { data: null, error: { message: 'Acesso negado: apenas administradores ativos podem excluir agentes globais.' } };
        }
        const existing = customAgents.get(p_agent_id);
        if (!existing) {
          return { data: false, error: null };
        }
        customAgents.delete(p_agent_id);
        appendAuditRow({
          agent_id: existing.id,
          agent_name: existing.name,
          slot_number: existing.slot_number,
          event_type: 'DELETED',
          previous_policy: existing.data_privacy_policy || 'max_privacy',
          new_policy: null,
          acknowledged: Boolean(existing.data_privacy_acknowledged),
          changed_by: p_admin_user_id,
          changed_by_email: `${p_admin_user_id}@triverus.test`,
          reason: p_reason || 'Agente excluído pelo administrador',
        });
        return { data: true, error: null };
      }
      if (fnName === 'delete_custom_agent_with_audit') {
        return {
          data: null,
          error: { message: 'Função exclusiva para contexto authenticated com auth.uid().' },
        };
      }
      return { data: null, error: { code: '42883', message: `function ${fnName} does not exist` } };
    },
    createScopedClient(authUid) {
      const rpcCalls = this._rpcCalls;
      return {
        async rpc(fnName, params) {
          rpcCalls.push({ fnName, params, authUid });
          if (fnName === 'delete_custom_agent_with_audit') {
            if (!authUid) {
              return { data: null, error: { message: 'Acesso negado: autenticação Supabase obrigatória (auth.uid ausente).' } };
            }
            if (!adminIds.includes(authUid)) {
              return { data: null, error: { message: 'Acesso negado: apenas administradores ativos podem excluir agentes globais.' } };
            }
            if (params && 'p_admin_user_id' in params) {
              return { data: null, error: { message: 'Assinatura inválida: p_admin_user_id não é aceito.' } };
            }
            const { p_agent_id, p_reason } = params || {};
            const existing = customAgents.get(p_agent_id);
            if (!existing) {
              return { data: false, error: null };
            }
            customAgents.delete(p_agent_id);
            appendAuditRow({
              agent_id: existing.id,
              agent_name: existing.name,
              slot_number: existing.slot_number,
              event_type: 'DELETED',
              previous_policy: existing.data_privacy_policy || 'max_privacy',
              new_policy: null,
              acknowledged: Boolean(existing.data_privacy_acknowledged),
              changed_by: authUid,
              changed_by_email: `${authUid}@triverus.test`,
              reason: p_reason || 'Agente excluído pelo administrador',
            });
            return { data: true, error: null };
          }
          return { data: null, error: { code: '42883', message: `function ${fnName} does not exist` } };
        },
      };
    },
    from(table) {
      if (table === 'profiles') {
        let eqFilters = {};
        const chain = {
          select() {
            return chain;
          },
          eq(col, val) {
            eqFilters[col] = val;
            return chain;
          },
          is() {
            return chain;
          },
          async maybeSingle() {
            const id = eqFilters.id;
            const isAdmin = adminIds.includes(id);
            return {
              data: isAdmin
                ? { id, role: 'admin', is_active: true, deleted_at: null }
                : { id, role: 'user', is_active: true, deleted_at: null },
              error: null,
            };
          },
        };
        return chain;
      }

      if (table === 'custom_agents') {
        let eqFilters = {};
        const chain = {
          select() {
            return chain;
          },
          eq(col, val) {
            eqFilters[col] = val;
            return chain;
          },
          order() {
            const rows = Array.from(customAgents.values()).sort(
              (a, b) => Number(a.slot_number || 0) - Number(b.slot_number || 0)
            );
            const fullResult = { data: rows, error: null };
            return {
              async limit(n) {
                return { data: rows.slice(0, n), error: null };
              },
              then(resolve, reject) {
                return Promise.resolve(fullResult).then(resolve, reject);
              },
            };
          },
          async maybeSingle() {
            const row = customAgents.get(eqFilters.id) || null;
            return { data: row ? { ...row } : null, error: null };
          },
          upsert(payload, opts) {
            const conflictRow =
              opts?.onConflict === 'slot_number'
                ? findBySlot(payload.slot_number)
                : customAgents.get(payload.id) || null;

            const reason = payload.data_privacy_change_reason || null;
            const cleanRow = { ...payload };
            delete cleanRow.data_privacy_change_reason;

            if (!conflictRow) {
              customAgents.set(cleanRow.id, cleanRow);
              appendAuditRow({
                agent_id: cleanRow.id,
                agent_name: cleanRow.name,
                slot_number: cleanRow.slot_number,
                event_type: 'CREATED',
                previous_policy: null,
                new_policy: cleanRow.data_privacy_policy || 'max_privacy',
                acknowledged: Boolean(cleanRow.data_privacy_acknowledged),
                changed_by: cleanRow.data_privacy_updated_by || cleanRow.updated_by || null,
                reason: reason || `Agente criado com política "${cleanRow.data_privacy_policy || 'max_privacy'}"`,
              });
            } else {
              if (conflictRow.id !== cleanRow.id) {
                customAgents.delete(conflictRow.id);
                appendAuditRow({
                  agent_id: conflictRow.id,
                  agent_name: conflictRow.name,
                  slot_number: conflictRow.slot_number,
                  event_type: 'DELETED',
                  previous_policy: conflictRow.data_privacy_policy || 'max_privacy',
                  new_policy: null,
                  acknowledged: Boolean(conflictRow.data_privacy_acknowledged),
                  changed_by: cleanRow.data_privacy_updated_by || cleanRow.updated_by || null,
                  reason: 'Agente substituído na reutilização do slot',
                });
                customAgents.set(cleanRow.id, cleanRow);
                appendAuditRow({
                  agent_id: cleanRow.id,
                  agent_name: cleanRow.name,
                  slot_number: cleanRow.slot_number,
                  event_type: 'CREATED',
                  previous_policy: null,
                  new_policy: cleanRow.data_privacy_policy || 'max_privacy',
                  acknowledged: Boolean(cleanRow.data_privacy_acknowledged),
                  changed_by: cleanRow.data_privacy_updated_by || cleanRow.updated_by || null,
                  reason: reason || `Agente criado no slot ${cleanRow.slot_number} com política "${cleanRow.data_privacy_policy}"`,
                });
              } else {
                const prevPolicy = conflictRow.data_privacy_policy || 'max_privacy';
                const nextPolicy = cleanRow.data_privacy_policy || 'max_privacy';
                const prevAck = Boolean(conflictRow.data_privacy_acknowledged);
                const nextAck = Boolean(cleanRow.data_privacy_acknowledged);
                customAgents.set(cleanRow.id, cleanRow);
                if (prevPolicy !== nextPolicy || prevAck !== nextAck) {
                  appendAuditRow({
                    agent_id: cleanRow.id,
                    agent_name: cleanRow.name,
                    slot_number: cleanRow.slot_number,
                    event_type: 'POLICY_CHANGED',
                    previous_policy: prevPolicy,
                    new_policy: nextPolicy,
                    acknowledged: nextAck,
                    changed_by: cleanRow.data_privacy_updated_by || cleanRow.updated_by || null,
                    reason: reason || `Alteração administrativa para política "${nextPolicy}"`,
                  });
                }
              }
            }

            return {
              error: null,
              select() {
                return {
                  async single() {
                    return { data: { ...cleanRow }, error: null };
                  },
                };
              },
            };
          },
          delete() {
            return {
              async eq(col, val) {
                if (col === 'id') {
                  const oldRow = customAgents.get(val);
                  if (oldRow) {
                    customAgents.delete(val);
                    appendAuditRow({
                      agent_id: oldRow.id,
                      agent_name: oldRow.name,
                      slot_number: oldRow.slot_number,
                      event_type: 'DELETED',
                      previous_policy: oldRow.data_privacy_policy || 'max_privacy',
                      new_policy: null,
                      acknowledged: Boolean(oldRow.data_privacy_acknowledged),
                      changed_by: oldRow.data_privacy_updated_by || oldRow.updated_by || null,
                      reason: 'Agente excluído (histórico de privacidade preservado)',
                    });
                  }
                }
                return { error: null };
              },
            };
          },
        };
        return chain;
      }

      if (table === 'agent_assignments') {
        return {
          select() {
            return {
              async order() {
                return { data: [...agentAssignments], error: null };
              },
            };
          },
        };
      }

      if (table === 'agent_privacy_audit_log') {
        let filterAgentId = null;
        const chain = {
          async insert() {
            return {
              data: null,
              error: {
                code: '42501',
                message: 'Inserção direta em agent_privacy_audit_log não é permitida.',
              },
            };
          },
          select() {
            return chain;
          },
          eq(col, val) {
            if (col === 'agent_id') filterAgentId = val;
            return chain;
          },
          order() {
            const rows = filterAgentId
              ? privacyAudit.filter((r) => r.agent_id === filterAgentId)
              : [...privacyAudit];
            return {
              async limit(n) {
                return { data: rows.slice(0, n), error: null };
              },
            };
          },
        };
        return chain;
      }

      if (table === 'agent_capabilities') {
        let filterAgentId = null;
        return {
          select() {
            return {
              async eq(col, val) {
                if (col === 'agent_id') filterAgentId = val;
                const rows = Array.from(agentCapabilities.values()).filter(
                  (r) => !filterAgentId || r.agent_id === filterAgentId
                );
                return { data: rows, error: null };
              },
            };
          },
          async upsert(payload) {
            const key = `${payload.agent_id}:${payload.capability_key}`;
            agentCapabilities.set(key, { ...payload });
            return { data: payload, error: null };
          },
          delete() {
            return {
              async eq(col, val) {
                if (col === 'agent_id') {
                  for (const [k, v] of agentCapabilities.entries()) {
                    if (v.agent_id === val) agentCapabilities.delete(k);
                  }
                }
                return { error: null };
              },
            };
          },
        };
      }

      throw new Error(`Unexpected mock table: ${table}`);
    },
  };
}

function buildTestModels() {
  const gemmaMaxPrivacy = normalizeOpenRouterModel(
    {
      id: 'google/gemma-3-27b-it',
      name: 'Google: Gemma 3 27B IT',
      pricing: { prompt: '0.0000001', completion: '0.0000002' },
      context_length: 131072,
      supported_parameters: ['tools', 'temperature'],
    },
    {
      eligibleUserIds: new Set(['google/gemma-3-27b-it']),
      hasZdrIndex: true,
      zdrEndpointsByModelId: new Map([
        [
          'google/gemma-3-27b-it',
          [
            {
              model_id: 'google/gemma-3-27b-it',
              provider_name: 'DeepInfra',
              status: 0,
              safety_retention: false,
              supported_parameters: ['tools', 'temperature'],
            },
          ],
        ],
      ]),
    }
  );

  const geminiSafetyRetention = normalizeOpenRouterModel(
    {
      id: 'google/gemini-2.5-flash',
      name: 'Google: Gemini 2.5 Flash',
      pricing: { prompt: '0.00000015', completion: '0.0000006' },
      context_length: 1000000,
      supported_parameters: ['tools', 'temperature', 'structured_outputs'],
    },
    {
      eligibleUserIds: new Set(['google/gemini-2.5-flash']),
      hasZdrIndex: true,
      zdrEndpointsByModelId: new Map([
        [
          'google/gemini-2.5-flash',
          [
            {
              model_id: 'google/gemini-2.5-flash',
              provider_name: 'Google',
              status: 0,
              safety_retention: true,
              supported_parameters: ['tools', 'temperature', 'structured_outputs'],
            },
          ],
        ],
      ]),
    }
  );

  const gptStrictZdr = normalizeOpenRouterModel(
    {
      id: 'openai/gpt-4.1-mini',
      name: 'OpenAI: GPT-4.1 Mini',
      pricing: { prompt: '0.0000004', completion: '0.0000016' },
      context_length: 1000000,
      supported_parameters: ['tools', 'temperature', 'structured_outputs'],
    },
    {
      eligibleUserIds: new Set(['openai/gpt-4.1-mini']),
      hasZdrIndex: true,
      zdrEndpointsByModelId: new Map([
        [
          'openai/gpt-4.1-mini',
          [
            {
              model_id: 'openai/gpt-4.1-mini',
              provider_name: 'OpenAI',
              status: 0,
              safety_retention: false,
              supported_parameters: ['tools', 'temperature', 'structured_outputs'],
            },
          ],
        ],
      ]),
    }
  );

  const unverifiedRetentionModel = normalizeOpenRouterModel(
    {
      id: 'unknown/unverified-training-model',
      name: 'Unknown: Unverified Model',
      pricing: { prompt: '0.0000005', completion: '0.0000015' },
      context_length: 64000,
      supported_parameters: ['tools', 'temperature'],
    },
    {
      eligibleUserIds: new Set(['unknown/unverified-training-model']),
      hasZdrIndex: true,
      zdrEndpointsByModelId: new Map(),
    }
  );

  return {
    gemmaMaxPrivacy,
    geminiSafetyRetention,
    gptStrictZdr,
    unverifiedRetentionModel,
    all: [gemmaMaxPrivacy, geminiSafetyRetention, gptStrictZdr, unverifiedRetentionModel],
  };
}

describe('Triverus — Controle de Privacidade dos Modelos OpenRouter (Cenários 1–10)', () => {
  let originalFetch;
  let originalOrKey;
  let originalSafetyValidated;
  const storeBackups = new Map();

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    originalOrKey = process.env.OPENROUTER_API_KEY;
    originalSafetyValidated = process.env.OPENROUTER_SAFETY_RETENTION_VALIDATED;
    clearOpenRouterModelsForTesting();
    for (const file of LOCAL_STORE_FILES) {
      const fullPath = path.resolve(file);
      storeBackups.set(
        fullPath,
        fs.existsSync(fullPath) ? fs.readFileSync(fullPath, 'utf8') : null
      );
    }
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalOrKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalOrKey;
    if (originalSafetyValidated === undefined) {
      delete process.env.OPENROUTER_SAFETY_RETENTION_VALIDATED;
    } else {
      process.env.OPENROUTER_SAFETY_RETENTION_VALIDATED = originalSafetyValidated;
    }
    clearOpenRouterModelsForTesting();

    for (const [fullPath, prevContent] of storeBackups.entries()) {
      if (prevContent === null) {
        if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
      } else {
        fs.writeFileSync(fullPath, prevContent, 'utf8');
      }
    }
    storeBackups.clear();
  });

  test('1) Padrão é "Privacidade máxima" e Etapa 1 (OPENROUTER_SAFETY_RETENTION_VALIDATED != true) bloqueia retenção de segurança em todas as camadas', async () => {
    delete process.env.OPENROUTER_SAFETY_RETENTION_VALIDATED;
    process.env.OPENROUTER_API_KEY = 'sk-or-test-key';

    assert.equal(DEFAULT_AGENT_DATA_PRIVACY_POLICY, 'max_privacy');
    assert.equal(normalizeDataPrivacyPolicy(undefined), 'max_privacy');
    assert.equal(isOpenRouterSafetyRetentionValidated(), false);

    const caps = getOpenRouterPrivacyCapabilities();
    assert.equal(caps.safetyRetentionValidated, false);
    assert.equal(caps.defaultPolicy, 'max_privacy');
    assert.equal(caps.options.max_privacy.available, true);
    assert.equal(caps.options.safety_retention.available, false);
    assert.equal(caps.options.safety_retention.unavailableReason, SAFETY_RETENTION_UNAVAILABLE_MESSAGE);
    assert.equal(caps.options.safety_retention.allowsTraining, false);
    assert.equal(caps.options.safety_retention.acknowledgmentText, SAFETY_RETENTION_ACKNOWLEDGMENT_TEXT);

    const { all } = buildTestModels();
    syncOpenRouterCatalogToModels({ ok: true, models: all });

    // Backend catalog gate bloqueia safety_retention na Etapa 1 mesmo se acknowledged=true for forjado
    const blockedCap = checkModelCapabilityForAgent(
      'google/gemini-2.5-flash',
      { crm: true },
      { dataPrivacyPolicy: 'safety_retention', dataPrivacyAcknowledged: true }
    );
    assert.equal(blockedCap.isCompatible, false);
    assert.equal(blockedCap.reason, SAFETY_RETENTION_UNAVAILABLE_MESSAGE);

    // Inference gate bloqueia sem disparar fetch
    let fetchCalled = false;
    globalThis.fetch = async () => {
      fetchCalled = true;
      return new Response('{}', { status: 200 });
    };

    const completion = await createOpenRouterChatCompletion({
      model: 'google/gemini-2.5-flash',
      messages: [{ role: 'user', content: 'Oi' }],
      privacy: { policy: 'safety_retention', acknowledged: true },
    });
    assert.equal(completion.ok, false);
    assert.equal(completion.httpStatus, 403);
    assert.equal(completion.error.code, 'PRIVACY_POLICY_SAFETY_RETENTION_BLOCKED');
    assert.equal(fetchCalled, false, 'Não pode enviar requisição à OpenRouter na Etapa 1');

    // saveGlobalAgent rejeita safety_retention na Etapa 1
    const mockDb = createInMemorySupabaseAdmin();
    await assert.rejects(
      saveGlobalAgent(
        {
          id: 'agent-1',
          name: 'Consultor CRM',
          role: 'Consultor',
          modelId: 'google/gemini-2.5-flash',
          dataPrivacyPolicy: 'safety_retention',
          dataPrivacyAcknowledged: true,
        },
        'admin-1',
        mockDb
      ),
      /Aguardando configuração de privacidade na OpenRouter/i
    );

    // SQL migration existe para auditoria/controle e contém somente max_privacy | safety_retention
    const migrationSql = fs.readFileSync(
      path.resolve('supabase/migrations/20261118000000_agent_data_privacy_control.sql'),
      'utf8'
    );
    assert.ok(migrationSql.includes("('max_privacy', 'safety_retention')"));
    assert.ok(migrationSql.includes('agent_privacy_audit_log'));
  });

  test('2) "Privacidade máxima" impõe zdr: true, data_collection: deny, allow_fallbacks: false, ignora provedores de retenção e bloqueia Gemini', async () => {
    delete process.env.OPENROUTER_SAFETY_RETENTION_VALIDATED;
    process.env.OPENROUTER_API_KEY = 'sk-or-test-key';

    const { gemmaMaxPrivacy, geminiSafetyRetention, gptStrictZdr, all } = buildTestModels();
    syncOpenRouterCatalogToModels({ ok: true, models: all });

    // Gemini é safety_retention_only; Gemma em DeepInfra ZDR é max_privacy_compatible
    assert.equal(geminiSafetyRetention.safetyRetentionOnly, true);
    assert.equal(geminiSafetyRetention.maxPrivacyCompatible, false);
    assert.equal(gemmaMaxPrivacy.maxPrivacyCompatible, true);
    assert.equal(gemmaMaxPrivacy.safetyRetentionOnly, false);

    assert.equal(checkModelCapabilityForAgent('google/gemini-2.5-flash', { crm: true }).isCompatible, false);
    assert.equal(checkModelCapabilityForAgent('google/gemma-3-27b-it', { crm: true }).isCompatible, true);
    assert.equal(checkModelCapabilityForAgent('openai/gpt-4.1-mini', { crm: true }).isCompatible, true);

    // buildEnforcedProviderPreferences em max_privacy garante ZDR + ignore de provedores safety_retention
    const prefs = buildEnforcedProviderPreferences(
      { order: ['OpenAI'], ignore: ['SomeOther'] },
      { policy: 'max_privacy', excludedSafetyRetentionProviders: ['Google'] }
    );
    assert.equal(prefs.zdr, true);
    assert.equal(prefs.data_collection, 'deny');
    assert.equal(prefs.allow_fallbacks, false);
    assert.ok(prefs.ignore.includes('Google'));
    assert.ok(prefs.ignore.includes('SomeOther'));

    // Payload enviado no executeAgentChat impõe provider.zdr = true e data_collection = 'deny'
    let capturedBody = null;
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('/chat/completions')) {
        capturedBody = JSON.parse(init.body);
        return new Response(
          JSON.stringify({
            id: 'chatcmpl-privacy-test',
            model: gptStrictZdr.id,
            provider: 'OpenAI',
            choices: [{ message: { role: 'assistant', content: 'Resposta segura.' } }],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    };

    const execRes = await executeAgentChat({
      agent: {
        id: 'ag-max',
        name: 'Agente Privacidade Máxima',
        role: 'Consultor',
        prompt: 'Seja objetivo',
        brainProfile: 'equilibrado',
        modelId: 'openai/gpt-4.1-mini',
        isConfigured: true,
        capabilities: { crm: false, auditoria: false },
        dataPrivacyPolicy: 'max_privacy',
        dataPrivacyAcknowledged: false,
      },
      messages: [{ role: 'user', content: 'Olá' }],
      skipLiveCatalogSync: true,
    });

    assert.equal(execRes.ok, true);
    assert.equal(capturedBody.provider.zdr, true);
    assert.equal(capturedBody.provider.data_collection, 'deny');
    assert.equal(capturedBody.provider.allow_fallbacks, false);
    assert.equal(execRes.privacyEnforced.policy, 'max_privacy');
    assert.equal(execRes.privacyEnforced.zdr, true);
  });

  test('3) Apenas administradores ativos podem alterar privacidade ou consultar auditoria de privacidade', async () => {
    process.env.OPENROUTER_SAFETY_RETENTION_VALIDATED = 'true';
    const { all } = buildTestModels();
    syncOpenRouterCatalogToModels({ ok: true, models: all });

    const mockDb = createInMemorySupabaseAdmin({ adminIds: ['admin-1'] });
    await assert.rejects(
      saveGlobalAgent(
        {
          id: 'agent-1',
          name: 'Agente Teste',
          role: 'Consultor',
          modelId: 'openai/gpt-4.1-mini',
          dataPrivacyPolicy: 'max_privacy',
        },
        'collaborator-user',
        mockDb
      ),
      /Acesso negado/i
    );

    const serverSrc = fs.readFileSync(path.resolve('server.ts'), 'utf8');
    assert.ok(serverSrc.includes("app.get('/api/agents/:id/privacy-audit'"));
    assert.ok(serverSrc.includes('checkIsActiveAdmin(currentUserId, supabaseAdmin)'));
  });

  test('4) Rejeita qualquer terceira opção que permita treinamento (backend e UI contêm exclusivamente 2 opções)', async () => {
    process.env.OPENROUTER_SAFETY_RETENTION_VALIDATED = 'true';
    const { all } = buildTestModels();
    syncOpenRouterCatalogToModels({ ok: true, models: all });
    const mockDb = createInMemorySupabaseAdmin({ adminIds: ['admin-1'] });

    for (const invalidPolicy of ['allow_training', 'training', 'relaxed', 'no_zdr']) {
      await assert.rejects(
        saveGlobalAgent(
          {
            id: 'agent-1',
            name: 'Agente',
            role: 'Consultor',
            modelId: 'openai/gpt-4.1-mini',
            dataPrivacyPolicy: invalidPolicy,
          },
          'admin-1',
          mockDb
        ),
        /Política de privacidade inválida/i
      );
    }

    const circuitSrc = fs.readFileSync(
      path.resolve('src/components/AgentBuilder/AgentCenterCircuit.tsx'),
      'utf8'
    );
    const radios = circuitSrc.match(/role="radio"/g) || [];
    assert.equal(radios.length, 2, 'UI deve exibir exclusivamente 2 opções de privacidade');
    assert.equal(circuitSrc.includes('Permitir treinamento'), false);
  });

  test('5) Exige confirmação explícita de administrador mesmo quando OPENROUTER_SAFETY_RETENTION_VALIDATED=true', async () => {
    process.env.OPENROUTER_SAFETY_RETENTION_VALIDATED = 'true';
    process.env.OPENROUTER_API_KEY = 'sk-or-test-key';

    const { all } = buildTestModels();
    syncOpenRouterCatalogToModels({ ok: true, models: all });
    const mockDb = createInMemorySupabaseAdmin({ adminIds: ['admin-1'] });

    const checkNoAck = checkModelCapabilityForAgent(
      'google/gemini-2.5-flash',
      { crm: true },
      { dataPrivacyPolicy: 'safety_retention', dataPrivacyAcknowledged: false }
    );
    assert.equal(checkNoAck.isCompatible, false);
    assert.equal(checkNoAck.reason, SAFETY_RETENTION_ACK_REQUIRED_MESSAGE);

    await assert.rejects(
      saveGlobalAgent(
        {
          id: 'agent-1',
          name: 'Agente',
          role: 'Consultor',
          modelId: 'google/gemini-2.5-flash',
          dataPrivacyPolicy: 'safety_retention',
          dataPrivacyAcknowledged: false,
        },
        'admin-1',
        mockDb
      ),
      /Confirmação explícita de administrador ativo é obrigatória/i
    );

    const completion = await createOpenRouterChatCompletion({
      model: 'google/gemini-2.5-flash',
      messages: [{ role: 'user', content: 'Oi' }],
      privacy: {
        policy: 'safety_retention',
        acknowledged: false,
        verifiedNonTrainingProviders: ['Google'],
      },
    });
    assert.equal(completion.ok, false);
    assert.equal(completion.httpStatus, 403);
    assert.equal(completion.error.code, 'PRIVACY_POLICY_ACK_REQUIRED');
  });

  test('6) Etapa 2 simulada (validado + admin + confirmação): salva safety_retention, registra auditoria, aplica data_collection: deny e executa Gemini', async () => {
    process.env.OPENROUTER_SAFETY_RETENTION_VALIDATED = 'true';
    process.env.OPENROUTER_API_KEY = 'sk-or-test-key';

    const { all } = buildTestModels();
    syncOpenRouterCatalogToModels({ ok: true, models: all });
    const mockDb = createInMemorySupabaseAdmin({ adminIds: ['admin-1'] });

    const saved = await saveGlobalAgent(
      {
        id: 'agent-gemini',
        name: 'Agente Gemini',
        role: 'Consultor CRM',
        prompt: 'Ajude o usuário',
        brainProfile: 'equilibrado',
        modelId: 'google/gemini-2.5-flash',
        capabilities: { crm: true, auditoria: true },
        dataPrivacyPolicy: 'safety_retention',
        dataPrivacyAcknowledged: true,
        dataPrivacyChangeReason: 'Habilitação para testes com Gemini',
      },
      'admin-1',
      mockDb
    );

    assert.equal(saved.dataPrivacyPolicy, 'safety_retention');
    assert.equal(saved.dataPrivacyAcknowledged, true);
    assert.equal(saved.dataPrivacyAcknowledgedBy, 'admin-1');

    const auditLogs = await getAgentPrivacyAuditLog('agent-gemini', mockDb);
    assert.equal(auditLogs.length, 1);
    assert.equal(auditLogs[0].eventType, 'CREATED');
    assert.equal(auditLogs[0].previousPolicy, null);
    assert.equal(auditLogs[0].newPolicy, 'safety_retention');
    assert.equal(auditLogs[0].acknowledged, true);
    assert.equal(auditLogs[0].changedBy, 'admin-1');

    let capturedBody = null;
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('/chat/completions')) {
        capturedBody = JSON.parse(init.body);
        return new Response(
          JSON.stringify({
            id: 'chatcmpl-gemini-ok',
            model: 'google/gemini-2.5-flash',
            provider: 'Google',
            choices: [{ message: { role: 'assistant', content: 'Gemini em retenção de segurança.' } }],
            usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 },
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    };

    const execRes = await executeAgentChat({
      agent: saved,
      messages: [{ role: 'user', content: 'Teste' }],
      skipLiveCatalogSync: true,
    });

    assert.equal(execRes.ok, true);
    assert.equal(execRes.modelUsed, 'google/gemini-2.5-flash');
    assert.equal(capturedBody.provider.data_collection, 'deny');
    assert.equal(capturedBody.provider.allow_fallbacks, false);
    assert.deepEqual(capturedBody.provider.only, ['Google']);
    assert.equal(capturedBody.provider.zdr, true);
    assert.equal(execRes.privacyEnforced.policy, 'safety_retention');
    assert.equal(execRes.privacyEnforced.data_collection, 'deny');
    assert.equal(execRes.privacyEnforced.safetyRetentionAcknowledged, true);

    const nonZdrSafetyPref = buildEnforcedProviderPreferences(
      {},
      {
        policy: 'safety_retention',
        acknowledged: true,
        requiresZdr: false,
        verifiedNonTrainingProviders: ['Google'],
      }
    );
    assert.equal(nonZdrSafetyPref.zdr, undefined);
    assert.equal(nonZdrSafetyPref.data_collection, 'deny');
    assert.equal(nonZdrSafetyPref.allow_fallbacks, false);
    assert.deepEqual(nonZdrSafetyPref.only, ['Google']);
  });

  test('7) Mesmo com "Permitir retenção de segurança", modelos sem comprovação anti-treinamento (nonTrainingProven=false) continuam bloqueados', async () => {
    process.env.OPENROUTER_SAFETY_RETENTION_VALIDATED = 'true';
    process.env.OPENROUTER_API_KEY = 'sk-or-test-key';

    const { unverifiedRetentionModel, all } = buildTestModels();
    syncOpenRouterCatalogToModels({ ok: true, models: all });

    assert.equal(unverifiedRetentionModel.nonTrainingProven, false);

    const check = checkModelCapabilityForAgent(
      'unknown/unverified-training-model',
      { crm: true },
      { dataPrivacyPolicy: 'safety_retention', dataPrivacyAcknowledged: true }
    );
    assert.equal(check.isCompatible, false);
    assert.match(check.reason, /treinamento/i);

    const completion = await createOpenRouterChatCompletion({
      model: 'unknown/unverified-training-model',
      messages: [{ role: 'user', content: 'Oi' }],
      privacy: {
        policy: 'safety_retention',
        acknowledged: true,
        verifiedNonTrainingProviders: [],
      },
    });
    assert.equal(completion.ok, false);
    assert.equal(completion.httpStatus, 403);
    assert.equal(completion.error.code, 'PRIVACY_POLICY_TRAINING_NOT_EXCLUDED');
  });

  test('8) Reverter para "Privacidade máxima" zera dataPrivacyAcknowledged, registra auditoria e bloqueia Gemini imediatamente', async () => {
    process.env.OPENROUTER_SAFETY_RETENTION_VALIDATED = 'true';
    process.env.OPENROUTER_API_KEY = 'sk-or-test-key';

    const { all } = buildTestModels();
    syncOpenRouterCatalogToModels({ ok: true, models: all });
    const mockDb = createInMemorySupabaseAdmin({ adminIds: ['admin-1'] });

    // Começa autorizado com Gemini + safety_retention
    await saveGlobalAgent(
      {
        id: 'agent-revert',
        name: 'Agente Reversível',
        role: 'Consultor',
        modelId: 'google/gemini-2.5-flash',
        dataPrivacyPolicy: 'safety_retention',
        dataPrivacyAcknowledged: true,
      },
      'admin-1',
      mockDb
    );

    // Reverte para max_privacy usando modelo compatível (ex.: openai/gpt-4.1-mini)
    const reverted = await saveGlobalAgent(
      {
        id: 'agent-revert',
        name: 'Agente Reversível',
        role: 'Consultor',
        modelId: 'openai/gpt-4.1-mini',
        dataPrivacyPolicy: 'max_privacy',
        dataPrivacyAcknowledged: true, // mesmo se payload tentar manter true, servidor deve zerar
      },
      'admin-1',
      mockDb
    );

    assert.equal(reverted.dataPrivacyPolicy, 'max_privacy');
    assert.equal(reverted.dataPrivacyAcknowledged, false);

    const persisted = await getGlobalAgentById('agent-revert', mockDb);
    assert.equal(persisted.dataPrivacyPolicy, 'max_privacy');
    assert.equal(persisted.dataPrivacyAcknowledged, false);

    const logs = await getAgentPrivacyAuditLog('agent-revert', mockDb);
    assert.equal(logs.length, 2);
    assert.equal(logs[0].previousPolicy, 'safety_retention');
    assert.equal(logs[0].newPolicy, 'max_privacy');
    assert.equal(logs[0].acknowledged, false);

    // Execução forçando Gemini sob agente revertido é bloqueada
    const blockedExec = await executeAgentChat({
      agent: { ...persisted, modelId: 'google/gemini-2.5-flash' },
      messages: [{ role: 'user', content: 'Oi' }],
      skipLiveCatalogSync: true,
    });
    assert.equal(blockedExec.ok, false);
    assert.equal(blockedExec.error, 'model_capability_incompatible');
  });

  test('9) UI e utilitários: 3 classificações claras, distinção Gemma vs Gemini, texto exato e checkbox nunca pré-marcado', () => {
    const { gemmaMaxPrivacy, geminiSafetyRetention, unverifiedRetentionModel, all } = buildTestModels();

    assert.equal(getModelPrivacyTier(gemmaMaxPrivacy), 'max_privacy_compatible');
    assert.equal(getModelPrivacyTier(geminiSafetyRetention), 'safety_retention_required');
    assert.equal(getModelPrivacyTier(unverifiedRetentionModel), 'incompatible');

    // Sob max_privacy, catálogo mantém Gemini visível quando onlyCompatible=false (sinalizado como Requer retenção de segurança)
    const unfiltered = filterCatalogModels(all, {
      onlyCompatible: false,
      privacyPolicy: 'max_privacy',
      safetyRetentionValidated: false,
    });
    assert.equal(unfiltered.filtered.length, 4);

    // Quando onlyCompatible=true em max_privacy, Gemma entra e Gemini não
    const maxOnly = filterCatalogModels(all, {
      onlyCompatible: true,
      privacyPolicy: 'max_privacy',
      safetyRetentionValidated: false,
    });
    assert.equal(maxOnly.filtered.some((m) => m.id === 'google/gemma-3-27b-it'), true);
    assert.equal(maxOnly.filtered.some((m) => m.id === 'google/gemini-2.5-flash'), false);

    const gemmaCompatMax = evaluateModelCompatibility(gemmaMaxPrivacy, { crm: true }, {
      privacyPolicy: 'max_privacy',
      safetyRetentionValidated: false,
    });
    assert.equal(gemmaCompatMax.isCompatible, true);
    assert.equal(gemmaCompatMax.tier, 'max_privacy_compatible');

    const geminiCompatMax = evaluateModelCompatibility(geminiSafetyRetention, { crm: true }, {
      privacyPolicy: 'max_privacy',
      safetyRetentionValidated: false,
    });
    assert.equal(geminiCompatMax.isCompatible, false);
    assert.equal(geminiCompatMax.requiresSafetyRetention, true);

    // Em Etapa 2 com ack, Gemini passa a ser compatível e Gemma permanece compatível, mas unverified permanece bloqueado
    const stage2Compat = filterCatalogModels(all, {
      onlyCompatible: true,
      privacyPolicy: 'safety_retention',
      safetyRetentionValidated: true,
      dataPrivacyAcknowledged: true,
    });
    assert.equal(stage2Compat.filtered.some((m) => m.id === 'google/gemini-2.5-flash'), true);
    assert.equal(stage2Compat.filtered.some((m) => m.id === 'google/gemma-3-27b-it'), true);
    assert.equal(stage2Compat.filtered.some((m) => m.id === 'unknown/unverified-training-model'), false);

    // Dropdown informa claramente quando Gemini requer retenção de segurança
    const devOpts = buildDeveloperDropdownOptions([geminiSafetyRetention], { crm: true }, {
      privacyPolicy: 'max_privacy',
    });
    const googleOpt = devOpts.find((o) => o.key === 'google');
    assert.match(googleOpt.unavailableReason, /Permitir retenção de segurança/i);

    // Verificação dos textos exatos exigidos nos componentes UI
    const typesSrc = fs.readFileSync(path.resolve('src/types/agentBuilder.ts'), 'utf8');
    const circuitSrc = fs.readFileSync(
      path.resolve('src/components/AgentBuilder/AgentCenterCircuit.tsx'),
      'utf8'
    );
    const modalSrc = fs.readFileSync(
      path.resolve('src/components/AgentBuilder/modals/ModelModal.tsx'),
      'utf8'
    );

    assert.ok(typesSrc.includes('Seus dados não ficam armazenados rotineiramente após o processamento.'));
    assert.ok(typesSrc.includes('O provedor poderá armazenar temporariamente solicitações e respostas para prevenção de abusos, sem utilizá-las para treinamento.'));
    assert.ok(typesSrc.includes('Aguardando configuração de privacidade na OpenRouter.'));
    assert.ok(typesSrc.includes('Este modelo pode armazenar temporariamente informações enviadas pela Triverus para fins de segurança. Isso pode incluir documentos e dados financeiros de condomínios. Confirme que sua organização autoriza esse tratamento.'));

    assert.ok(circuitSrc.includes('SAFETY_RETENTION_UNAVAILABLE_TEXT'));
    assert.ok(circuitSrc.includes('SAFETY_RETENTION_CONFIRMATION_TEXT'));
    // Checkbox inicia desmarcado (false) por padrão
    assert.ok(circuitSrc.includes('useState(false)'));
    assert.ok(modalSrc.includes('Retenção temporária de segurança (sem treinamento)'));
  });

  test('10) Auditoria AiService aplica política de privacidade, bloqueio da Etapa 1 e liberação da Etapa 2 para documentos e memórias', async () => {
    delete process.env.OPENROUTER_SAFETY_RETENTION_VALIDATED;
    process.env.OPENROUTER_API_KEY = 'sk-or-test-key';

    const { all } = buildTestModels();
    syncOpenRouterCatalogToModels({ ok: true, models: all });

    const fakePdfBuffer = Buffer.from('%PDF-1.4\nTeste de auditoria com texto.');
    const testPages = [{ pageNumber: 1, text: 'Art. 14 - O fundo de reserva é de 10% sobre a cota ordinária.' }];

    const auditoriaAgentGemini = {
      id: 'agent-aud-1',
      name: 'Auditor Convencao',
      role: 'Auditor',
      prompt: 'Audite fatos.',
      brain_profile: 'equilibrado',
      model_id: 'google/gemini-2.5-flash',
      capabilities: { auditoria: true },
      data_privacy_policy: 'safety_retention',
      data_privacy_acknowledged: true,
    };

    const mockSupabaseWithAssignment = {
      from(table) {
        if (table === 'agent_assignments') {
          return {
            select() {
              return {
                async order() {
                  return {
                    data: [
                      {
                        id: 'as-conv',
                        agent_id: 'agent-aud-1',
                        target: 'auditoria',
                        category_key: 'convencao',
                        category_label: 'Convenção',
                      },
                    ],
                    error: null,
                  };
                },
              };
            },
          };
        }
        if (table === 'custom_agents') {
          return {
            select() {
              return {
                eq() {
                  return {
                    async maybeSingle() {
                      return { data: { ...auditoriaAgentGemini }, error: null };
                    },
                  };
                },
              };
            },
          };
        }
        return createInMemorySupabaseAdmin().from(table);
      },
    };

    // Etapa 1: bloqueado tanto em analyzeAuditoriaDocument quanto em extração de memórias
    await assert.rejects(
      analyzeAuditoriaDocument({
        pdfBuffer: fakePdfBuffer,
        fileName: 'convencao.pdf',
        category: 'convencao',
        condoName: 'Condomínio Solaris',
        supabaseAdmin: mockSupabaseWithAssignment,
        _testPages: testPages,
      }),
      /Aguardando configuração de privacidade na OpenRouter/i
    );

    await assert.rejects(
      executeMemoryExtraction({
        pdfBuffer: fakePdfBuffer,
        fileName: 'convencao.pdf',
        category: 'convencao',
        condoName: 'Condomínio Solaris',
        memoryLabel: 'Fundo de reserva',
        instruction: 'Qual o percentual do fundo de reserva?',
        supabaseAdmin: mockSupabaseWithAssignment,
        _testPages: testPages,
      }),
      /Aguardando configuração de privacidade na OpenRouter/i
    );

    // Etapa 2 simulada: libera e envia data_collection='deny' + only=['Google'] sem zdt=true conflitante
    process.env.OPENROUTER_SAFETY_RETENTION_VALIDATED = 'true';
    const capturedRequests = [];
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('/chat/completions')) {
        const body = JSON.parse(init.body);
        capturedRequests.push(body);
        const isBatch = body.messages?.[0]?.content?.includes('"results"');
        const payloadContent = isBatch
          ? JSON.stringify({
              results: [
                {
                  id: 'mem-1',
                  value: '10% sobre a cota ordinária.',
                  found: true,
                  page_reference: 'Pág. 1, Art. 14',
                  confidence: 'alta',
                },
              ],
            })
          : JSON.stringify({
              value: '10% sobre a cota ordinária.',
              found: true,
              page_reference: 'Pág. 1, Art. 14',
              confidence: 'alta',
            });
        return new Response(
          JSON.stringify({
            id: 'chatcmpl-aud-ok',
            model: 'google/gemini-2.5-flash',
            provider: 'Google',
            choices: [{ message: { role: 'assistant', content: payloadContent } }],
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    };

    const memRes = await executeMemoryExtraction({
      pdfBuffer: fakePdfBuffer,
      fileName: 'convencao.pdf',
      category: 'convencao',
      condoName: 'Condomínio Solaris',
      memoryLabel: 'Fundo de reserva',
      instruction: 'Qual o percentual?',
      supabaseAdmin: mockSupabaseWithAssignment,
      _testPages: testPages,
    });
    assert.equal(memRes.found, true);

    const batchRes = await executeBatchMemoryExtraction({
      pdfBuffer: fakePdfBuffer,
      fileName: 'convencao.pdf',
      category: 'convencao',
      condoName: 'Condomínio Solaris',
      items: [{ id: 'mem-1', label: 'Fundo', instruction: 'Qual o percentual?' }],
      supabaseAdmin: mockSupabaseWithAssignment,
      _testPages: testPages,
    });
    assert.equal(batchRes.length, 1);
    assert.equal(batchRes[0].found, true);

    assert.equal(capturedRequests.length, 2);
    for (const reqBody of capturedRequests) {
      assert.equal(reqBody.provider.data_collection, 'deny');
      assert.equal(reqBody.provider.allow_fallbacks, false);
      assert.deepEqual(reqBody.provider.only, ['Google']);
    }
  });

  test('11) Migração SQL hardened: revoga TRUNCATE/TRIGGER, protege RPCs contra impersonação, valida ordem de triggers e preserva histórico permanente', async () => {
    process.env.OPENROUTER_SAFETY_RETENTION_VALIDATED = 'true';
    process.env.OPENROUTER_API_KEY = 'sk-or-test-key';

    // A) Verificação estática rigorosa do arquivo SQL corrigido
    const sqlSrc = fs.readFileSync(
      path.resolve('supabase/migrations/20261118000000_agent_data_privacy_control.sql'),
      'utf8'
    );
    const sqlWithoutComments = sqlSrc
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');

    assert.equal(/ON DELETE CASCADE/i.test(sqlWithoutComments), false, 'Audit log não pode usar ON DELETE CASCADE');
    assert.equal(/CREATE\s+POLICY\s+"?agent_privacy_audit_insert_admin"?/i.test(sqlWithoutComments), false, 'Não pode haver policy de INSERT direto para usuários');

    // Permissões em custom_agents e agent_privacy_audit_log
    assert.match(sqlSrc, /REVOKE TRUNCATE, TRIGGER, REFERENCES ON public\.custom_agents FROM PUBLIC, anon, authenticated, service_role;/i);
    assert.match(sqlSrc, /GRANT SELECT, INSERT, UPDATE, DELETE ON public\.custom_agents TO authenticated, service_role;/i);
    assert.match(sqlSrc, /REVOKE ALL ON public\.agent_privacy_audit_log FROM PUBLIC, anon, authenticated, service_role;/i);
    assert.match(sqlSrc, /GRANT SELECT ON public\.agent_privacy_audit_log TO authenticated, service_role;/i);
    assert.match(sqlSrc, /CREATE TRIGGER trg_custom_agents_prevent_truncate/i);
    assert.match(sqlSrc, /BEFORE TRUNCATE ON public\.custom_agents/i);
    assert.match(sqlSrc, /CREATE TRIGGER trg_agent_privacy_audit_log_prevent_truncate/i);
    assert.match(sqlSrc, /BEFORE TRUNCATE ON public\.agent_privacy_audit_log/i);

    // Triggers de guarda e auditoria sem sobrescrever/dropar triggers preexistentes (created_by / updated_at)
    assert.match(sqlSrc, /CREATE TRIGGER trg_agent_privacy_audit_log_guard/i);
    assert.match(sqlSrc, /CREATE TRIGGER trg_custom_agents_privacy_guard/i);
    assert.match(sqlSrc, /CREATE TRIGGER trg_custom_agents_privacy_audit/i);
    assert.equal(/DROP TRIGGER IF EXISTS trg_custom_agents_created_by/i.test(sqlWithoutComments), false);
    assert.equal(/DROP TRIGGER IF EXISTS trg_custom_agents_updated_at/i.test(sqlWithoutComments), false);

    // Ordem alfabética BEFORE garantida: created_by < privacy_guard < updated_at
    assert.ok('trg_custom_agents_created_by' < 'trg_custom_agents_privacy_guard');
    assert.ok('trg_custom_agents_privacy_guard' < 'trg_custom_agents_updated_at');

    // RPCs protegidas contra falsificação de administrador quando auth.uid() é NULL
    assert.match(sqlSrc, /DROP FUNCTION IF EXISTS public\.delete_custom_agent_with_audit\(TEXT, UUID, TEXT\);/i);
    assert.match(sqlSrc, /CREATE OR REPLACE FUNCTION public\.delete_custom_agent_with_audit\(\s*p_agent_id TEXT,\s*p_reason TEXT DEFAULT NULL\s*\)/i);
    assert.match(sqlSrc, /REVOKE ALL ON FUNCTION public\.delete_custom_agent_with_audit\(TEXT, TEXT\) FROM PUBLIC, anon, service_role;/i);
    assert.match(sqlSrc, /GRANT EXECUTE ON FUNCTION public\.delete_custom_agent_with_audit\(TEXT, TEXT\) TO authenticated;/i);
    assert.match(sqlSrc, /CREATE OR REPLACE FUNCTION public\.delete_custom_agent_as_service_role\(\s*p_agent_id TEXT,\s*p_admin_user_id UUID,\s*p_reason TEXT DEFAULT NULL\s*\)/i);
    assert.match(sqlSrc, /REVOKE ALL ON FUNCTION public\.delete_custom_agent_as_service_role\(TEXT, UUID, TEXT\) FROM PUBLIC, anon, authenticated;/i);
    assert.match(sqlSrc, /GRANT EXECUTE ON FUNCTION public\.delete_custom_agent_as_service_role\(TEXT, UUID, TEXT\) TO service_role;/i);
    assert.match(sqlSrc, /v_jwt_role = 'service_role'/i);

    // B) Fluxo completo com exclusão via scopedSupabase (auth.uid) e service_role + reutilização de slot
    const { all } = buildTestModels();
    syncOpenRouterCatalogToModels({ ok: true, models: all });
    const mockDb = createInMemorySupabaseAdmin({ adminIds: ['admin-1'] });
    const scopedAdmin = mockDb.createScopedClient('admin-1');

    // Cria agente no slot 1 em max_privacy e depois altera para safety_retention
    await saveGlobalAgent(
      {
        id: 'agent-slot1-old',
        slotNumber: 1,
        name: 'Agente Slot 1 Antigo',
        role: 'Consultor',
        modelId: 'openai/gpt-4.1-mini',
        dataPrivacyPolicy: 'max_privacy',
      },
      'admin-1',
      mockDb
    );

    await saveGlobalAgent(
      {
        id: 'agent-slot1-old',
        slotNumber: 1,
        name: 'Agente Slot 1 Antigo',
        role: 'Consultor',
        modelId: 'google/gemini-2.5-flash',
        dataPrivacyPolicy: 'safety_retention',
        dataPrivacyAcknowledged: true,
        dataPrivacyChangeReason: 'Teste de auditoria permanente',
      },
      'admin-1',
      mockDb
    );

    // Exclui o agente usando scopedSupabase (delete_custom_agent_with_audit sem p_admin_user_id)
    const deleted = await deleteGlobalAgent('agent-slot1-old', 'admin-1', mockDb, scopedAdmin);
    assert.equal(deleted, true);
    const lastRpc = mockDb._rpcCalls[mockDb._rpcCalls.length - 1];
    assert.equal(lastRpc.fnName, 'delete_custom_agent_with_audit');
    assert.equal('p_admin_user_id' in (lastRpc.params || {}), false);

    // Reutiliza o mesmo slot 1 e exclui novamente via service_role RPC
    await saveGlobalAgent(
      {
        id: 'agent-slot1-new',
        slotNumber: 1,
        name: 'Agente Slot 1 Novo',
        role: 'Consultor',
        modelId: 'openai/gpt-4.1-mini',
        dataPrivacyPolicy: 'max_privacy',
      },
      'admin-1',
      mockDb
    );

    const deletedServiceRole = await deleteGlobalAgent('agent-slot1-new', 'admin-1', mockDb);
    assert.equal(deletedServiceRole, true);
    const serviceRpc = mockDb._rpcCalls[mockDb._rpcCalls.length - 1];
    assert.equal(serviceRpc.fnName, 'delete_custom_agent_as_service_role');

    // Histórico do agente antigo permanece 100% preservado (CREATED + POLICY_CHANGED + DELETED)
    const oldLogs = await getAgentPrivacyAuditLog('agent-slot1-old', mockDb);
    assert.equal(oldLogs.length, 3);
    assert.equal(oldLogs[0].eventType, 'DELETED');
    assert.equal(oldLogs[0].previousPolicy, 'safety_retention');
    assert.equal(oldLogs[0].newPolicy, null);
    assert.equal(oldLogs[0].changedBy, 'admin-1');
    assert.equal(oldLogs[1].eventType, 'POLICY_CHANGED');
    assert.equal(oldLogs[1].previousPolicy, 'max_privacy');
    assert.equal(oldLogs[1].newPolicy, 'safety_retention');
    assert.equal(oldLogs[2].eventType, 'CREATED');

    // Novo agente no slot 1 preservou CREATED e DELETED sem apagar o histórico do anterior
    const newLogs = await getAgentPrivacyAuditLog('agent-slot1-new', mockDb);
    assert.equal(newLogs.length, 2);
    assert.equal(newLogs[0].eventType, 'DELETED');
    assert.equal(newLogs[1].eventType, 'CREATED');
  });

  test('12) Sem fallback JSON para privacidade/auditoria: Supabase indisponível ou com erro retorna erro controlado', async () => {
    process.env.OPENROUTER_SAFETY_RETENTION_VALIDATED = 'true';
    process.env.OPENROUTER_API_KEY = 'sk-or-test-key';
    const { all } = buildTestModels();
    syncOpenRouterCatalogToModels({ ok: true, models: all });

    // Garante que recordAgentPrivacyAuditLog não existe mais
    assert.equal('recordAgentPrivacyAuditLog' in agentServiceModule, false);

    // Sem Supabase, getAgentPrivacyAuditLog falha explicitamente sem ler JSON local
    await assert.rejects(
      getAgentPrivacyAuditLog('agent-1', null),
      /Supabase indisponível/i
    );

    // Sem Supabase, alteração/persistência de privacidade falha explicitamente sem gravar JSON local
    await assert.rejects(
      saveGlobalAgent(
        {
          id: 'agent-no-db',
          name: 'Agente Sem DB',
          role: 'Consultor',
          modelId: 'openai/gpt-4.1-mini',
          dataPrivacyPolicy: 'max_privacy',
        },
        'admin-1',
        null
      ),
      /Supabase indisponível/i
    );

    // Com erro do Supabase ao consultar auditoria, propaga erro controlado em vez de retornar []
    const failingAuditDb = {
      from(table) {
        if (table === 'agent_privacy_audit_log') {
          const chain = {
            select() { return chain; },
            eq() { return chain; },
            order() { return chain; },
            async limit() {
              return { data: null, error: { code: '42P01', message: 'relation "public.agent_privacy_audit_log" does not exist' } };
            },
          };
          return chain;
        }
        throw new Error(`Unexpected table: ${table}`);
      },
    };
    await assert.rejects(
      getAgentPrivacyAuditLog('agent-1', failingAuditDb),
      /Falha ao consultar histórico de privacidade no Supabase/i
    );

    // Com colunas de privacidade ausentes no Supabase, falha com erro controlado sem fallback para JSON
    const missingColumnsDb = {
      from(table) {
        if (table === 'profiles') {
          const chain = {
            select() { return chain; },
            eq() { return chain; },
            async maybeSingle() {
              return { data: { id: 'admin-1', role: 'admin', is_active: true }, error: null };
            },
          };
          return chain;
        }
        if (table === 'custom_agents') {
          return {
            select() {
              return {
                order() {
                  return {
                    async limit() { return { data: [], error: null }; },
                  };
                },
              };
            },
            async upsert() {
              return { error: { code: '42703', message: 'column "data_privacy_policy" does not exist' } };
            },
          };
        }
        return createInMemorySupabaseAdmin().from(table);
      },
    };
    await assert.rejects(
      saveGlobalAgent(
        {
          id: 'agent-missing-cols',
          slotNumber: 1,
          name: 'Agente Sem Migração',
          role: 'Consultor',
          modelId: 'openai/gpt-4.1-mini',
          dataPrivacyPolicy: 'max_privacy',
        },
        'admin-1',
        missingColumnsDb
      ),
      /Migração SQL de privacidade ainda não executada no Supabase/i
    );

    // Nenhum arquivo JSON de privacidade ou auditoria pode ter sido criado
    assert.equal(fs.existsSync(path.resolve('agent_privacy_store.json')), false);
    assert.equal(fs.existsSync(path.resolve('agent_privacy_audit_store.json')), false);
  });
});
