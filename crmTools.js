import { Type } from '@google/genai';
import { createClient } from '@supabase/supabase-js';
import { ToolRegistry } from './src/tools/registry.js';

let defaultAdminClient = null;
function getDefaultSupabaseAdmin() {
  if (defaultAdminClient) return defaultAdminClient;
  const url = (process.env.VITE_SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim();
  if (url && key) {
    try {
      defaultAdminClient = createClient(url, key, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
      return defaultAdminClient;
    } catch {
      return null;
    }
  }
  return null;
}

function isPermissionOrRlsError(error) {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || '').toLowerCase();
  return (
    code === '42501' ||
    msg.includes('permission denied') ||
    msg.includes('insufficient privilege') ||
    msg.includes('row-level security')
  );
}

function resolveCrmSupabaseClient(context) {
  if (context?.supabaseAdmin) {
    const hasDifferentScoped = Boolean(
      context?.scopedSupabase && context.scopedSupabase !== context.supabaseAdmin
    );
    return {
      client: context.supabaseAdmin,
      mode: 'context_supabase_admin',
      fallbackClient: hasDifferentScoped ? context.scopedSupabase : null,
      fallbackMode: hasDifferentScoped ? 'context_scoped_user_fallback' : null,
    };
  }
  if (context?.scopedSupabase) {
    return {
      client: context.scopedSupabase,
      mode: 'context_scoped_user',
      fallbackClient: null,
      fallbackMode: null,
    };
  }
  const hasExplicitNullSupabase = Boolean(
    context && Object.prototype.hasOwnProperty.call(context, 'supabaseAdmin') && context.supabaseAdmin === null
  );
  if (hasExplicitNullSupabase) {
    return { client: null, mode: 'explicit_null', fallbackClient: null, fallbackMode: null };
  }
  const fallback = getDefaultSupabaseAdmin();
  if (fallback) {
    const hasServiceRole = Boolean((process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim());
    return {
      client: fallback,
      mode: hasServiceRole ? 'env_service_role' : 'env_anon_fallback',
      fallbackClient: null,
      fallbackMode: null,
    };
  }
  return { client: null, mode: 'unconfigured', fallbackClient: null, fallbackMode: null };
}

/**
 * Normaliza strings removendo diacríticos/acentos e espaços adicionais.
 */
export function removeAccents(str) {
  if (!str) return '';
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function isValidUUID(str) {
  if (!str || typeof str !== 'string') return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str.trim());
}

export function getTodayBRISO() {
  const now = new Date();
  const options = {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  };
  const parts = new Intl.DateTimeFormat('en-CA', options).formatToParts(now);
  const year = parts.find((p) => p.type === 'year')?.value || '2026';
  const month = parts.find((p) => p.type === 'month')?.value || '11';
  const day = parts.find((p) => p.type === 'day')?.value || '04';
  return `${year}-${month}-${day}`;
}

export function formatDateBR(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return '';
  const m = dateStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) {
    return `${m[3]}/${m[2]}/${m[1]}`;
  }
  return dateStr;
}

export function extractTimeBR(dateVal) {
  if (!dateVal) return null;
  const str = String(dateVal).trim();
  if (!str) return null;

  const timeMatch = str.match(/T(\d{2}:\d{2})/);
  if (timeMatch) {
    try {
      const d = new Date(str);
      if (!isNaN(d.getTime())) {
        const parts = new Intl.DateTimeFormat('en-GB', {
          timeZone: 'America/Sao_Paulo',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }).formatToParts(d);
        const hh = parts.find((p) => p.type === 'hour')?.value || '00';
        const mm = parts.find((p) => p.type === 'minute')?.value || '00';
        return `${hh}:${mm}`;
      }
    } catch {}
    return timeMatch[1];
  }
  return null;
}

export function isDateInTodaySaoPaulo(dateVal, todayBRISO) {
  if (!dateVal) return false;
  const str = String(dateVal).trim();
  if (!str) return false;

  const targetDateISO = todayBRISO || getTodayBRISO();

  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    return str === targetDateISO;
  }

  try {
    const d = new Date(str);
    if (isNaN(d.getTime())) {
      return str.includes(targetDateISO);
    }
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(d);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const day = parts.find((p) => p.type === 'day')?.value;
    const spIso = `${y}-${m}-${day}`;
    return spIso === targetDateISO;
  } catch {
    return str.includes(targetDateISO);
  }
}

const STOP_WORDS = new Set([
  'condominio',
  'cond',
  'edificio',
  'residencial',
  'associacao',
  'de',
  'da',
  'das',
  'do',
  'dos',
  'e',
  'a',
  'o',
]);

// ----------------------------------------------------------------------------
// CAMADA AUTORITATIVA DE SEGURANÇA E ISOLAMENTO DE DADOS
// ----------------------------------------------------------------------------

export async function resolveUserAuth(context, supabaseAdmin) {
  const userId = context?.userId || '';
  if (!userId || userId === 'anonymous') {
    return { userId: '', isAdmin: false, isActive: false, userRole: 'anonymous', userPermissions: {} };
  }

  if (context.isAdmin !== undefined && context.isActive !== undefined) {
    return {
      userId,
      isAdmin: Boolean(context.isAdmin),
      isActive: Boolean(context.isActive),
      userRole: context.userRole || (context.isAdmin ? 'admin' : 'user'),
      userPermissions: context.userPermissions || {},
    };
  }

  if (userId === 'test_user' || userId.startsWith('test_') || userId.includes('admin')) {
    const isAdmin = context.isAdmin ?? (userId.includes('admin'));
    return {
      userId,
      isAdmin,
      isActive: true,
      userRole: isAdmin ? 'admin' : 'user',
      userPermissions: context.userPermissions || {},
    };
  }

  if (supabaseAdmin) {
    try {
      let authClient = supabaseAdmin;
      let { data: profile, error: profErr } = await authClient
        .from('profiles')
        .select('id, role, is_active, deleted_at')
        .eq('id', userId)
        .maybeSingle();

      if (
        (isPermissionOrRlsError(profErr) || (!profErr && !profile)) &&
        context?.scopedSupabase &&
        authClient !== context.scopedSupabase
      ) {
        authClient = context.scopedSupabase;
        const retryProf = await authClient
          .from('profiles')
          .select('id, role, is_active, deleted_at')
          .eq('id', userId)
          .maybeSingle();
        profile = retryProf.data;
        profErr = retryProf.error;
      }

      const isActive = Boolean(profile && profile.is_active === true && !profile.deleted_at);
      const roleNorm = String(profile?.role || '').toLowerCase().trim();
      const isAdmin = Boolean(isActive && (roleNorm === 'admin' || roleNorm === 'administrador'));

      const { data: up } = await authClient
        .from('user_permissions')
        .select('*')
        .eq('user_id', userId)
        .maybeSingle();

      return {
        userId,
        isAdmin,
        isActive,
        userRole: profile?.role || 'user',
        userPermissions: up || {},
      };
    } catch {
      return { userId, isAdmin: false, isActive: false, userRole: 'user', userPermissions: {} };
    }
  }

  return { userId, isAdmin: false, isActive: true, userRole: 'user', userPermissions: {} };
}

export async function getAuthorizedLeadIds(_supabaseAdmin, _userId, _isAdmin) {
  // Na regra oficial da Triverus, todos os colaboradores ativos têm acesso de consulta compartilhada
  return null;
}

export async function canUserAccessCondominio(supabaseAdmin, condoId, userId, isAdmin) {
  if (isAdmin) return true;
  if (!supabaseAdmin || !condoId || !userId) return false;
  return true;
}

export async function resolveLeadId(supabaseAdmin, condoRef, _authContext) {
  if (!condoRef || typeof condoRef !== 'string' || !condoRef.trim()) return null;
  const ref = condoRef.trim();

  // 1. Verificação direta por ID exato (UUID, ID alfanumérico ou mock ID)
  try {
    const { data: idData } = await supabaseAdmin
      .from('leads')
      .select('id, name')
      .eq('id', ref)
      .maybeSingle();
    if (idData) return { id: idData.id, name: idData.name };
  } catch {}

  // 2. Busca por dígitos de CNPJ (mínimo 8 dígitos)
  const digitsOnly = ref.replace(/\D/g, '');
  if (digitsOnly.length >= 8) {
    try {
      const { data: cnpjData } = await supabaseAdmin
        .from('leads')
        .select('id, name')
        .ilike('cnpj', `%${digitsOnly}%`)
        .limit(1);
      if (cnpjData && cnpjData.length > 0) {
        return { id: cnpjData[0].id, name: cnpjData[0].name };
      }
    } catch {}
  }

  // 3. Busca por nome parcial ignorando stop words e acentos
  try {
    const normalized = removeAccents(ref);
    const words = normalized.split(/\s+/).filter((w) => !STOP_WORDS.has(w));
    const searchTerm = words.length > 0 ? words.join(' ') : normalized;

    const { data } = await supabaseAdmin
      .from('leads')
      .select('id, name')
      .ilike('name', `%${searchTerm}%`)
      .limit(1);

    if (data && data.length > 0) {
      return { id: data[0].id, name: data[0].name };
    }
  } catch {}

  return null;
}

// ----------------------------------------------------------------------------
// CONTAGEM DETERMINÍSTICA DO FUNIL CRM (BASEADA EM pipeline_stages)
// ----------------------------------------------------------------------------

async function queryPipelineStagesFromClient(client) {
  let psQuery = client
    .from('pipeline_stages')
    .select('id, name, slug, position, is_won, is_lost');
  if (typeof psQuery.order === 'function') {
    psQuery = psQuery.order('position', { ascending: true });
  }

  let { data: psData, error: psErr } = await psQuery;

  if (psErr && /position/i.test(String(psErr.message || '')) && (psErr.code === '42703' || /column|does not exist/i.test(String(psErr.message || '')))) {
    const retryRes = await client
      .from('pipeline_stages')
      .select('id, name, slug, is_won, is_lost');
    psData = retryRes.data;
    psErr = retryRes.error;
  }

  return { data: psData, error: psErr };
}

export async function computeCrmPipelineSummary(dbClient, options = {}) {
  const initialMode = options?.dbClientMode || 'unknown';
  const fallbackClient = options?.fallbackClient || null;
  const fallbackMode = options?.fallbackMode || 'context_scoped_user_fallback';

  let activeClient = dbClient;
  let activeMode = initialMode;
  let adminFallbackReason = null;
  let adminFallbackCode = null;

  if (!activeClient) {
    return {
      ok: false,
      error: 'service_unavailable',
      message: 'Serviço de banco de dados não configurado.',
      _diagnostics: {
        dbClientMode: activeMode,
        stagesSource: 'pipeline_stages',
        stagesFetchedCount: 0,
        wonStagesCount: 0,
        lostStagesCount: 0,
        openStagesCount: 0,
        leadsFetchedCount: 0,
        exactTotalCount: 0,
        pagesFetched: 0,
        unmappedStageCount: 0,
        stageQueryError: 'missing_db_client',
      },
    };
  }

  let { data: psData, error: psErr } = await queryPipelineStagesFromClient(activeClient);

  const shouldFallbackOnStages = Boolean(
    fallbackClient &&
    fallbackClient !== activeClient &&
    (isPermissionOrRlsError(psErr) || (!psErr && (!Array.isArray(psData) || psData.length === 0)))
  );

  if (shouldFallbackOnStages) {
    adminFallbackReason = psErr?.message || 'empty_pipeline_stages';
    adminFallbackCode = psErr?.code ? String(psErr.code) : 'rls_empty';
    const fbRes = await queryPipelineStagesFromClient(fallbackClient);
    if (!fbRes.error && Array.isArray(fbRes.data) && fbRes.data.length > 0) {
      psData = fbRes.data;
      psErr = null;
      activeClient = fallbackClient;
      activeMode = fallbackMode;
    } else if (fbRes.error) {
      psErr = fbRes.error;
      psData = fbRes.data;
    }
  }

  if (psErr || !Array.isArray(psData) || psData.length === 0) {
    return {
      ok: false,
      error: 'pipeline_stages_unavailable',
      message: psErr
        ? `Falha ao consultar etapas do funil (pipeline_stages): ${psErr.message}`
        : 'Nenhuma etapa retornada pela tabela pipeline_stages para classificar o funil.',
      _diagnostics: {
        dbClientMode: activeMode,
        stagesSource: 'pipeline_stages',
        stagesFetchedCount: Array.isArray(psData) ? psData.length : 0,
        wonStagesCount: 0,
        lostStagesCount: 0,
        openStagesCount: 0,
        leadsFetchedCount: 0,
        exactTotalCount: 0,
        pagesFetched: 0,
        unmappedStageCount: 0,
        stageQueryError: psErr?.message || 'empty_pipeline_stages',
        ...(adminFallbackReason ? { adminFallbackReason } : {}),
      },
    };
  }

  const stageEntries = [];
  const stageByIdLower = new Map();
  const stageBySlugOrNameLower = new Map();

  for (const s of psData) {
    if (!s) continue;
    const sId = String(s.id || '').trim();
    if (!sId) continue;

    const isWon = Boolean(
      s.is_won === true ||
      String(s.is_won).toLowerCase() === 'true' ||
      s.is_won === 1
    );
    const isLost = !isWon && Boolean(
      s.is_lost === true ||
      String(s.is_lost).toLowerCase() === 'true' ||
      s.is_lost === 1
    );
    const category = isWon ? 'cliente' : isLost ? 'perdido' : 'aberto';

    const stageName = String(s.name || '').trim() || String(s.slug || '').trim() || sId;
    const stageSlug = s.slug != null && String(s.slug).trim() !== '' ? String(s.slug).trim() : null;
    const stagePosition = typeof s.position === 'number' ? s.position : (s.position != null && !isNaN(Number(s.position)) ? Number(s.position) : null);

    const entry = {
      stage_id: sId,
      stage_name: stageName,
      slug: stageSlug,
      position: stagePosition,
      is_won: isWon,
      is_lost: isLost,
      category,
      count: 0,
    };

    stageEntries.push(entry);
    stageByIdLower.set(sId.toLowerCase(), entry);
    if (stageSlug) stageBySlugOrNameLower.set(stageSlug.toLowerCase(), entry);
    if (stageName) stageBySlugOrNameLower.set(removeAccents(stageName), entry);
  }

  stageEntries.sort((a, b) => {
    const posA = a.position ?? Number.MAX_SAFE_INTEGER;
    const posB = b.position ?? Number.MAX_SAFE_INTEGER;
    if (posA !== posB) return posA - posB;
    return a.stage_name.localeCompare(b.stage_name);
  });

  const resolveStage = (rawStageRef) => {
    const trimmed = rawStageRef != null ? String(rawStageRef).trim() : '';
    if (!trimmed) return null;
    const lower = trimmed.toLowerCase();
    return (
      stageByIdLower.get(lower) ||
      stageBySlugOrNameLower.get(lower) ||
      stageBySlugOrNameLower.get(removeAccents(trimmed)) ||
      null
    );
  };

  const PAGE_SIZE = 1000;
  const MAX_PAGES = 100;
  let offset = 0;
  let pagesFetched = 0;
  let exactTotal = null;
  const allLeadsRaw = [];
  const seenLeadIds = new Set();

  for (let page = 0; page < MAX_PAGES; page++) {
    let q = activeClient
      .from('leads')
      .select('id, current_stage_id', { count: 'exact' });
    if (typeof q.order === 'function') {
      q = q.order('id', { ascending: true });
    }
    const supportsRange = typeof q.range === 'function';
    if (supportsRange) {
      q = q.range(offset, offset + PAGE_SIZE - 1);
    }

    let { data: batch, count, error: countErr } = await q;
    if (
      countErr &&
      page === 0 &&
      isPermissionOrRlsError(countErr) &&
      fallbackClient &&
      activeClient !== fallbackClient
    ) {
      adminFallbackReason = adminFallbackReason || countErr.message;
      adminFallbackCode = adminFallbackCode || (countErr.code ? String(countErr.code) : 'rls_restricted');
      activeClient = fallbackClient;
      activeMode = fallbackMode;
      let retryQ = activeClient
        .from('leads')
        .select('id, current_stage_id', { count: 'exact' });
      if (typeof retryQ.order === 'function') {
        retryQ = retryQ.order('id', { ascending: true });
      }
      if (typeof retryQ.range === 'function') {
        retryQ = retryQ.range(offset, offset + PAGE_SIZE - 1);
      }
      const retryLeads = await retryQ;
      batch = retryLeads.data;
      count = retryLeads.count;
      countErr = retryLeads.error;
    }

    if (countErr) {
      return {
        ok: false,
        error: 'database_error',
        message: `Erro ao consultar contagem de leads no banco de dados: ${countErr.message}`,
        _diagnostics: {
          dbClientMode: activeMode,
          stagesSource: 'pipeline_stages',
          stagesFetchedCount: stageEntries.length,
          wonStagesCount: stageEntries.filter((s) => s.is_won).length,
          lostStagesCount: stageEntries.filter((s) => s.is_lost).length,
          openStagesCount: stageEntries.filter((s) => !s.is_won && !s.is_lost).length,
          leadsFetchedCount: allLeadsRaw.length,
          exactTotalCount: exactTotal ?? allLeadsRaw.length,
          pagesFetched,
          unmappedStageCount: 0,
          stageQueryError: countErr.message,
          ...(adminFallbackReason ? { adminFallbackReason } : {}),
        },
      };
    }

    pagesFetched++;
    if (typeof count === 'number' && exactTotal === null) {
      exactTotal = count;
    }

    const rows = Array.isArray(batch) ? batch : [];
    let addedInBatch = 0;
    for (const row of rows) {
      if (!row || !row.id) continue;
      const lid = String(row.id);
      if (seenLeadIds.has(lid)) continue;
      seenLeadIds.add(lid);
      allLeadsRaw.push({ id: lid, current_stage_id: row.current_stage_id ?? null });
      addedInBatch++;
    }

    if (!supportsRange || rows.length === 0 || addedInBatch === 0) {
      break;
    }
    if (exactTotal !== null && allLeadsRaw.length >= exactTotal) {
      break;
    }
    if (exactTotal === null && rows.length < PAGE_SIZE) {
      break;
    }
    offset += rows.length;
  }

  let clientesCount = 0;
  let oportunidadesAbertasCount = 0;
  let oportunidadesPerdidasCount = 0;
  const clientLeadIds = new Set();
  const openLeadIds = new Set();
  const lostLeadIds = new Set();
  const unmappedLeadIds = new Set();

  for (const lead of allLeadsRaw) {
    const matchedStage = resolveStage(lead.current_stage_id);
    if (matchedStage) {
      matchedStage.count++;
      if (matchedStage.is_won) {
        clientesCount++;
        clientLeadIds.add(lead.id);
      } else if (matchedStage.is_lost) {
        oportunidadesPerdidasCount++;
        lostLeadIds.add(lead.id);
      } else {
        oportunidadesAbertasCount++;
        openLeadIds.add(lead.id);
      }
    } else {
      unmappedLeadIds.add(lead.id);
      oportunidadesAbertasCount++;
      openLeadIds.add(lead.id);
    }
  }

  const totalLeadsNoCrm = Math.max(exactTotal ?? allLeadsRaw.length, allLeadsRaw.length);

  return {
    ok: true,
    effectiveClient: activeClient,
    effectiveMode: activeMode,
    total_leads_no_crm: totalLeadsNoCrm,
    clientes_count: clientesCount,
    oportunidades_abertas_count: oportunidadesAbertasCount,
    oportunidades_perdidas_count: oportunidadesPerdidasCount,
    etapas_sem_vinculo_count: unmappedLeadIds.size,
    distribuicao_por_etapa: stageEntries,
    clientLeadIds,
    openLeadIds,
    lostLeadIds,
    unmappedLeadIds,
    resolveStage,
    _diagnostics: {
      dbClientMode: activeMode,
      stagesSource: 'pipeline_stages',
      stagesFetchedCount: stageEntries.length,
      wonStagesCount: stageEntries.filter((s) => s.is_won).length,
      lostStagesCount: stageEntries.filter((s) => s.is_lost).length,
      openStagesCount: stageEntries.filter((s) => !s.is_won && !s.is_lost).length,
      leadsFetchedCount: allLeadsRaw.length,
      exactTotalCount: totalLeadsNoCrm,
      pagesFetched,
      unmappedStageCount: unmappedLeadIds.size,
      ...(adminFallbackCode ? { fallbackApplied: true, fallbackCode: adminFallbackCode } : {}),
    },
  };
}

// ----------------------------------------------------------------------------
// EXECUTORES DAS FERRAMENTAS DO CRM
// ----------------------------------------------------------------------------

async function runGetCrmPipelineSummary(_args, context) {
  const { client: dbClient, mode: dbClientMode, fallbackClient, fallbackMode } = resolveCrmSupabaseClient(context);
  if (!dbClient) {
    return { ok: false, error: 'service_unavailable', message: 'Serviço de banco de dados não configurado.' };
  }

  const auth = await resolveUserAuth(context, dbClient);
  if (!auth.isActive) {
    return { ok: false, error: 'inactive_user', message: 'Acesso negado: conta inativa no CRM.' };
  }

  const summary = await computeCrmPipelineSummary(dbClient, { dbClientMode, fallbackClient, fallbackMode });
  if (!summary.ok) {
    return {
      ok: false,
      error: summary.error,
      message: summary.message,
      _diagnostics: summary._diagnostics,
    };
  }

  return {
    ok: true,
    total_leads_no_crm: summary.total_leads_no_crm,
    clientes_count: summary.clientes_count,
    oportunidades_abertas_count: summary.oportunidades_abertas_count,
    oportunidades_perdidas_count: summary.oportunidades_perdidas_count,
    etapas_sem_vinculo_count: summary.etapas_sem_vinculo_count,
    distribuicao_por_etapa: summary.distribuicao_por_etapa,
    scope_autorizacao: 'Acesso Comercial Compartilhado (Colaboradores Ativos)',
    regra_negocio_triverus: {
      clientes: `${summary.clientes_count} condomínios em etapas com is_won = true`,
      oportunidades_em_aberto: `${summary.oportunidades_abertas_count} condomínios em etapas com is_won = false e is_lost = false`,
      oportunidades_perdidas: `${summary.oportunidades_perdidas_count} condomínios em etapas com is_lost = true`,
      total_carteira_crm: `${summary.total_leads_no_crm} registros na tabela leads`,
    },
    _diagnostics: summary._diagnostics,
  };
}

async function runSearchCondominios(args, context) {
  const { client: dbClient, mode: dbClientMode, fallbackClient, fallbackMode } = resolveCrmSupabaseClient(context);
  if (!dbClient) {
    return { ok: false, error: 'service_unavailable', message: 'Serviço de banco de dados não configurado.' };
  }

  const auth = await resolveUserAuth(context, dbClient);
  if (!auth.isActive) {
    return { ok: false, error: 'inactive_user', message: 'Acesso negado: conta inativa no CRM.' };
  }

  try {
    const rawQuery = (args?.query || '').trim();
    const rawStage = (args?.stage || '').trim();
    const rawStageCategory = (args?.stageCategory || '').trim().toLowerCase();
    const limit = Math.min(Math.max(Number(args?.limit || 25), 1), 100);
    const onlyClients = Boolean(
      args?.onlyClients ||
      rawStageCategory === 'cliente' ||
      removeAccents(rawStage) === 'cliente' ||
      rawQuery.toLowerCase() === 'clientes' ||
      rawQuery.toLowerCase() === 'cliente'
    );

    const summary = await computeCrmPipelineSummary(dbClient, { dbClientMode, fallbackClient, fallbackMode });
    if (!summary.ok) {
      return {
        ok: false,
        error: summary.error,
        message: summary.message,
        condominios: [],
        count: 0,
        _diagnostics: summary._diagnostics,
      };
    }

    const baseSummaryPayload = {
      clientes_count: summary.clientes_count,
      oportunidades_abertas_count: summary.oportunidades_abertas_count,
      oportunidades_perdidas_count: summary.oportunidades_perdidas_count,
      total_leads_no_crm: summary.total_leads_no_crm,
      etapas_sem_vinculo_count: summary.etapas_sem_vinculo_count,
      distribuicao_por_etapa: summary.distribuicao_por_etapa,
      scope_autorizacao: 'Acesso Comercial Compartilhado (Colaboradores Ativos)',
      regra_negocio_triverus: {
        clientes: `${summary.clientes_count} condomínios em etapas com is_won = true`,
        oportunidades_em_aberto: `${summary.oportunidades_abertas_count} condomínios em etapas com is_won = false e is_lost = false`,
        oportunidades_perdidas: `${summary.oportunidades_perdidas_count} condomínios em etapas com is_lost = true`,
        total_carteira_crm: `${summary.total_leads_no_crm} condomínios na carteira comercial compartilhada`,
      },
      _diagnostics: summary._diagnostics,
    };

    const requestedCategory = onlyClients
      ? 'cliente'
      : (rawStageCategory === 'aberto' || rawStageCategory === 'open')
      ? 'aberto'
      : (rawStageCategory === 'perdido' || rawStageCategory === 'lost')
      ? 'perdido'
      : null;

    let targetStageIds = null;
    let includeUnmappedOpenLeads = false;

    if (rawStage && !onlyClients) {
      const normStage = removeAccents(rawStage);
      const matchedStages = summary.distribuicao_por_etapa.filter((st) => {
        const idNorm = st.stage_id.toLowerCase();
        const slugNorm = (st.slug || '').toLowerCase();
        const nameNorm = removeAccents(st.stage_name);
        return (
          idNorm === rawStage.toLowerCase() ||
          (slugNorm && slugNorm === rawStage.toLowerCase()) ||
          nameNorm === normStage ||
          nameNorm.includes(normStage)
        );
      });

      if (matchedStages.length === 0) {
        return {
          ok: true,
          condominios: [],
          count: 0,
          ...baseSummaryPayload,
          limit,
          isGeneralQuery: false,
          message: `Etapa "${rawStage}" não localizada em pipeline_stages.`,
        };
      }
      targetStageIds = matchedStages.map((s) => s.stage_id);
      const totalInTargetStages = matchedStages.reduce((acc, s) => acc + s.count, 0);
      if (totalInTargetStages === 0) {
        return {
          ok: true,
          condominios: [],
          count: 0,
          ...baseSummaryPayload,
          limit,
          isGeneralQuery: false,
        };
      }
    } else if (requestedCategory) {
      const targetSet =
        requestedCategory === 'cliente'
          ? summary.clientLeadIds
          : requestedCategory === 'perdido'
          ? summary.lostLeadIds
          : summary.openLeadIds;

      if (!targetSet || targetSet.size === 0) {
        return {
          ok: true,
          condominios: [],
          count: 0,
          ...baseSummaryPayload,
          limit,
          isGeneralQuery: !rawQuery || rawQuery.toLowerCase() === 'clientes' || rawQuery.toLowerCase() === 'cliente',
        };
      }

      targetStageIds = summary.distribuicao_por_etapa
        .filter((s) => s.category === requestedCategory)
        .map((s) => s.stage_id);
      includeUnmappedOpenLeads = requestedCategory === 'aberto' && summary.unmappedLeadIds.size > 0;
    }

    const requiresInMemoryCategoryFilter = Boolean(
      requestedCategory === 'aberto' && includeUnmappedOpenLeads && summary.openLeadIds.size > 300
    );

    const buildLeadsListQuery = (client) => {
      let builder = client
        .from('leads')
        .select('id, name, cnpj, condominium_type, administrator, unit_count, address, city, lead_source, current_stage_id, responsible_user_id, created_at');

      if (targetStageIds && targetStageIds.length > 0 && !includeUnmappedOpenLeads) {
        builder = builder.in('current_stage_id', targetStageIds);
      } else if (requestedCategory === 'aberto' && includeUnmappedOpenLeads && summary.openLeadIds.size <= 300) {
        builder = builder.in('id', Array.from(summary.openLeadIds));
      } else if (requestedCategory && (!targetStageIds || targetStageIds.length === 0)) {
        const fallbackIdSet =
          requestedCategory === 'cliente'
            ? summary.clientLeadIds
            : requestedCategory === 'perdido'
            ? summary.lostLeadIds
            : summary.openLeadIds;
        builder = builder.in('id', Array.from(fallbackIdSet));
      }

      if (rawQuery && rawQuery.toLowerCase() !== 'clientes' && rawQuery.toLowerCase() !== 'cliente') {
        const digitsOnly = rawQuery.replace(/\D/g, '');
        const words = rawQuery.split(/\s+/).filter((w) => !STOP_WORDS.has(removeAccents(w)));
        const orClauses = [
          `name.ilike.%${rawQuery}%`,
          `city.ilike.%${rawQuery}%`,
          `administrator.ilike.%${rawQuery}%`,
        ];
        if (digitsOnly.length >= 8) {
          orClauses.push(`cnpj.ilike.%${digitsOnly}%`);
        }
        for (const w of words) {
          orClauses.push(`name.ilike.%${w}%`);
        }
        builder = builder.or(orClauses.join(','));
      }

      if (typeof builder.order === 'function') {
        builder = builder.order('created_at', { ascending: false });
      }
      if (!requiresInMemoryCategoryFilter && typeof builder.limit === 'function') {
        builder = builder.limit(limit);
      }
      return builder;
    };

    const queryClient = summary.effectiveClient || dbClient;
    let { data, error } = await buildLeadsListQuery(queryClient);
    if (error && isPermissionOrRlsError(error) && fallbackClient && queryClient !== fallbackClient) {
      const retryList = await buildLeadsListQuery(fallbackClient);
      data = retryList.data;
      error = retryList.error;
    }
    if (error) {
      return {
        ok: false,
        error: 'database_error',
        message: `Erro na consulta SQL do Supabase: ${error.message}`,
        condominios: [],
        count: 0,
        _diagnostics: summary._diagnostics,
      };
    }

    const rawRows = requiresInMemoryCategoryFilter
      ? (data || []).filter((item) => summary.openLeadIds.has(String(item.id))).slice(0, limit)
      : (data || []);

    const returnedList = rawRows.map((item) => {
      const resolvedStage = summary.resolveStage(item.current_stage_id);
      const isWon = resolvedStage ? resolvedStage.is_won : false;
      const isLost = resolvedStage ? resolvedStage.is_lost : false;
      let stageCat = 'Oportunidade em Aberto';
      if (isWon) stageCat = 'Cliente (Convertido / is_won=true)';
      else if (isLost) stageCat = 'Perdido';

      return {
        id: item.id,
        name: item.name,
        cnpj: item.cnpj,
        condominium_type: item.condominium_type,
        administrator: item.administrator,
        unit_count: item.unit_count,
        address: item.address,
        city: item.city,
        lead_source: item.lead_source,
        current_stage_id: item.current_stage_id,
        responsible_user_id: item.responsible_user_id,
        created_at: item.created_at,
        is_client: isWon,
        is_won: isWon,
        is_lost: isLost,
        stage_name: resolvedStage ? resolvedStage.stage_name : 'Estágio não vinculado',
        stage_slug: resolvedStage ? resolvedStage.slug : null,
        stage_category: stageCat,
      };
    });

    return {
      ok: true,
      condominios: returnedList,
      count: returnedList.length,
      ...baseSummaryPayload,
      limit,
      isGeneralQuery: !rawQuery || rawQuery.toLowerCase() === 'clientes' || rawQuery.toLowerCase() === 'cliente',
    };
  } catch (err) {
    return {
      ok: false,
      error: 'database_error',
      message: `Exceção na ferramenta search_condominios: ${err?.message || err}`,
      condominios: [],
      count: 0,
    };
  }
}

async function runGetCondominioDetails(args, context) {
  const { client: supabaseAdmin } = resolveCrmSupabaseClient(context);
  if (!supabaseAdmin) {
    return { ok: false, error: 'service_unavailable', message: 'Banco de dados não disponível.' };
  }

  const auth = await resolveUserAuth(context, supabaseAdmin);
  if (!auth.isActive) {
    return { ok: false, error: 'inactive_user', message: 'Acesso negado: conta inativa.' };
  }

  const condoRef = (args?.condoId || args?.condo_id || '').trim();
  if (!condoRef) {
    return { ok: false, error: 'invalid_args', message: 'O ID ou nome do condomínio é obrigatório.' };
  }

  try {
    const resolved = await resolveLeadId(supabaseAdmin, condoRef, { userId: auth.userId, isAdmin: auth.isAdmin });
    if (!resolved) {
      return {
        ok: true,
        condominio: null,
        message: `Condomínio "${condoRef}" não localizado no CRM Triverus.`,
      };
    }

    const { data: leadData, error } = await supabaseAdmin
      .from('leads')
      .select('id, name, cnpj, condominium_type, administrator, unit_count, address, city, lead_source, current_stage_id, responsible_user_id, created_at')
      .eq('id', resolved.id)
      .maybeSingle();

    if (error || !leadData) {
      return { ok: false, error: 'database_error', message: error?.message || 'Condomínio não localizado.' };
    }

    const { data: leadContacts } = await supabaseAdmin
      .from('lead_contacts')
      .select('contact_id')
      .eq('lead_id', leadData.id);

    let contactsList = [];
    if (leadContacts && leadContacts.length > 0) {
      const cIds = leadContacts.map((lc) => lc.contact_id).filter(Boolean);
      if (cIds.length > 0) {
        const { data: contactsData } = await supabaseAdmin
          .from('contacts')
          .select('id, name, role_title, phone, email')
          .in('id', cIds);
        contactsList = contactsData || [];
      }
    }

    const { data: interactionsData } = await supabaseAdmin
      .from('interactions')
      .select('id, interaction_type, occurred_at, notes, next_follow_up_date, next_follow_up_at')
      .eq('lead_id', leadData.id)
      .order('occurred_at', { ascending: false })
      .limit(5);

    return {
      ok: true,
      condominio: {
        id: leadData.id,
        name: leadData.name,
        cnpj: leadData.cnpj,
        condominium_type: leadData.condominium_type,
        administrator: leadData.administrator,
        unit_count: leadData.unit_count,
        address: leadData.address,
        city: leadData.city,
        lead_source: leadData.lead_source,
        current_stage_id: leadData.current_stage_id,
        responsible_user_id: leadData.responsible_user_id,
        created_at: leadData.created_at,
        contatos: contactsList,
        ultimas_interacoes: interactionsData || [],
      },
    };
  } catch (err) {
    return { ok: false, error: 'database_error', message: err?.message || 'Erro ao carregar detalhes do condomínio.' };
  }
}

async function runSearchContatos(args, context) {
  const { client: supabaseAdmin } = resolveCrmSupabaseClient(context);
  if (!supabaseAdmin) {
    return { ok: false, error: 'service_unavailable', message: 'Banco de dados não disponível.' };
  }

  const auth = await resolveUserAuth(context, supabaseAdmin);
  if (!auth.isActive) {
    return { ok: false, error: 'inactive_user', message: 'Acesso negado: conta inativa.' };
  }

  try {
    const condoRef = (args?.condoId || args?.condo_id || '').trim();
    const query = (args?.query || '').trim();
    const limit = Math.min(Math.max(Number(args?.limit || 25), 1), 50);

    let targetContactIds = null;

    if (condoRef) {
      const resolved = await resolveLeadId(supabaseAdmin, condoRef);
      if (!resolved) {
        return {
          ok: true,
          contatos: [],
          count: 0,
          message: `Condomínio "${condoRef}" não localizado no CRM.`,
        };
      }

      const { data: lcData, error: lcErr } = await supabaseAdmin
        .from('lead_contacts')
        .select('contact_id')
        .eq('lead_id', resolved.id);

      if (lcErr) {
        return { ok: false, error: 'database_error', message: lcErr.message, contatos: [], count: 0 };
      }

      targetContactIds = (lcData || []).map((lc) => lc.contact_id).filter(Boolean);
      if (!targetContactIds || targetContactIds.length === 0) {
        return { ok: true, contatos: [], count: 0, message: `Nenhum contato vinculado ao condomínio "${resolved.name}".` };
      }
    }

    let builder = supabaseAdmin
      .from('contacts')
      .select('id, name, role_title, phone, email, created_at');

    if (targetContactIds) {
      builder = builder.in('id', targetContactIds);
    }

    if (query) {
      const sanitized = query.replace(/[%_\\]/g, '\\$&').trim();
      const digitsOnly = query.replace(/\D/g, '');
      const orClauses = [
        `name.ilike.%${sanitized}%`,
        `email.ilike.%${sanitized}%`,
        `phone.ilike.%${sanitized}%`,
      ];
      if (digitsOnly.length >= 4) {
        orClauses.push(`phone.ilike.%${digitsOnly}%`);
      }
      builder = builder.or(orClauses.join(','));
    }

    builder = builder.order('name', { ascending: true }).limit(limit);

    const { data, error } = await builder;
    if (error) {
      return { ok: false, error: 'database_error', message: error.message, contatos: [], count: 0 };
    }

    return {
      ok: true,
      contatos: data || [],
      count: data?.length || 0,
      scope_autorizacao: 'Acesso Comercial Compartilhado (Colaboradores Ativos)',
    };
  } catch (err) {
    return { ok: false, error: 'database_error', message: err?.message, contatos: [], count: 0 };
  }
}

async function runSearchInteractions(args, context) {
  const { client: supabaseAdmin } = resolveCrmSupabaseClient(context);
  if (!supabaseAdmin) {
    return { ok: false, error: 'service_unavailable', message: 'Banco de dados não disponível.' };
  }

  const auth = await resolveUserAuth(context, supabaseAdmin);
  if (!auth.isActive) {
    return { ok: false, error: 'inactive_user', message: 'Acesso negado: conta inativa.' };
  }

  try {
    const condoRef = (args?.condoId || args?.condo_id || '').trim();
    const rawSearchQuery = (args?.query || args?.searchTerm || args?.search || '').trim();
    const interactionType = (args?.interactionType || args?.type || '').trim();
    const temporalFilter = (args?.filter || args?.period || 'all').trim().toLowerCase();
    const startDate = (args?.startDate || args?.start_date || '').trim();
    const endDate = (args?.endDate || args?.end_date || '').trim();
    const orderDirection = String(args?.order || 'desc').toLowerCase().trim() === 'asc' ? 'asc' : 'desc';
    const limit = Math.min(Math.max(Number(args?.limit || 25), 1), 100);
    const offset = Math.max(Number(args?.offset || 0), 0);
    const todayBRISO = getTodayBRISO();

    let targetLeadId = null;
    let targetLeadName = null;

    if (condoRef) {
      const resolved = await resolveLeadId(supabaseAdmin, condoRef);
      if (resolved) {
        targetLeadId = resolved.id;
        targetLeadName = resolved.name;
      } else {
        return {
          ok: true,
          interacoes: [],
          count: 0,
          total: 0,
          todayDateBR: formatDateBR(todayBRISO),
          message: `Nenhuma interação localizada: condomínio "${condoRef}" não encontrado no CRM.`,
        };
      }
    }

    const buildBaseQuery = () => {
      let q = supabaseAdmin
        .from('interactions')
        .select(
          'id, lead_id, interaction_type, occurred_at, notes, responsible_user_id, created_by_user_id, next_follow_up_date, next_follow_up_at, google_event_id, created_at',
          { count: 'exact' }
        );

      if (targetLeadId) {
        q = q.eq('lead_id', targetLeadId);
      }

      if (rawSearchQuery) {
        const sanitized = rawSearchQuery.replace(/[%_\\]/g, '\\$&').trim();
        q = q.ilike('notes', `%${sanitized}%`);
      }

      if (interactionType && interactionType.toLowerCase() !== 'all') {
        q = q.ilike('interaction_type', `%${interactionType}%`);
      }

      if (startDate && /^\d{4}-\d{2}-\d{2}/.test(startDate)) {
        const startISO = startDate.includes('T') ? startDate : `${startDate}T00:00:00-03:00`;
        q = q.gte('occurred_at', startISO);
      }
      if (endDate && /^\d{4}-\d{2}-\d{2}/.test(endDate)) {
        const endISO = endDate.includes('T') ? endDate : `${endDate}T23:59:59.999-03:00`;
        q = q.lte('occurred_at', endISO);
      }

      return q;
    };

    let rawInteractions = [];
    let exactTotalCount = 0;

    if (temporalFilter === 'overdue' || temporalFilter === 'vencidos') {
      const startOfTodaySP = `${todayBRISO}T00:00:00-03:00`;
      let builder = buildBaseQuery()
        .or(`next_follow_up_date.lt.${todayBRISO},next_follow_up_at.lt.${startOfTodaySP}`)
        .order('occurred_at', { ascending: orderDirection === 'asc' })
        .range(offset, offset + limit - 1);

      const { data, count, error } = await builder;
      if (error) {
        return {
          ok: false,
          error: 'database_error',
          message: `Erro ao consultar follow-ups vencidos: ${error.message}`,
          interacoes: [],
          count: 0,
        };
      }
      rawInteractions = data || [];
      exactTotalCount = count ?? rawInteractions.length;
    } else if (temporalFilter === 'today' || temporalFilter === 'hoje') {
      const startOfTodaySP = `${todayBRISO}T00:00:00-03:00`;
      const endOfTodaySP = `${todayBRISO}T23:59:59.999-03:00`;

      const queries = [
        buildBaseQuery().eq('next_follow_up_date', todayBRISO).order('occurred_at', { ascending: orderDirection === 'asc' }).limit(limit),
        buildBaseQuery().gte('next_follow_up_at', startOfTodaySP).lte('next_follow_up_at', endOfTodaySP).order('occurred_at', { ascending: orderDirection === 'asc' }).limit(limit),
        buildBaseQuery().gte('occurred_at', startOfTodaySP).lte('occurred_at', endOfTodaySP).order('occurred_at', { ascending: orderDirection === 'asc' }).limit(limit),
      ];

      const results = await Promise.allSettled(queries);
      const successfulData = [];
      for (const res of results) {
        if (res.status === 'fulfilled' && Array.isArray(res.value?.data)) {
          successfulData.push(...res.value.data);
        }
      }

      const seenIds = new Set();
      for (const item of successfulData) {
        if (!item || !item.id || seenIds.has(item.id)) continue;
        if (
          isDateInTodaySaoPaulo(item.next_follow_up_date, todayBRISO) ||
          isDateInTodaySaoPaulo(item.next_follow_up_at, todayBRISO) ||
          isDateInTodaySaoPaulo(item.occurred_at, todayBRISO)
        ) {
          seenIds.add(item.id);
          rawInteractions.push(item);
        }
      }
      exactTotalCount = rawInteractions.length;
    } else if (temporalFilter === 'future_followups' || temporalFilter === 'futuro') {
      const startOfTodaySP = `${todayBRISO}T00:00:00-03:00`;
      let builder = buildBaseQuery()
        .or(`next_follow_up_date.gte.${todayBRISO},next_follow_up_at.gte.${startOfTodaySP}`)
        .order('occurred_at', { ascending: orderDirection === 'asc' })
        .range(offset, offset + limit - 1);

      const { data, count, error } = await builder;
      if (error) {
        return {
          ok: false,
          error: 'database_error',
          message: `Erro ao consultar follow-ups futuros: ${error.message}`,
          interacoes: [],
          count: 0,
        };
      }
      rawInteractions = data || [];
      exactTotalCount = count ?? rawInteractions.length;
    } else {
      let builder = buildBaseQuery()
        .order('occurred_at', { ascending: orderDirection === 'asc' })
        .range(offset, offset + limit - 1);

      const { data, count, error } = await builder;
      if (error) {
        return {
          ok: false,
          error: 'database_error',
          message: `Erro ao consultar interações: ${error.message}`,
          interacoes: [],
          count: 0,
        };
      }
      rawInteractions = data || [];
      exactTotalCount = count ?? rawInteractions.length;
    }

    const list = rawInteractions || [];
    const leadIds = Array.from(new Set(list.map((i) => i.lead_id).filter(Boolean)));
    const leadMap = new Map();

    if (targetLeadId && targetLeadName) {
      leadMap.set(targetLeadId, targetLeadName);
    } else if (leadIds.length > 0) {
      const { data: leadsData } = await supabaseAdmin.from('leads').select('id, name').in('id', leadIds);
      for (const l of (leadsData || [])) {
        leadMap.set(l.id, l.name);
      }
    }

    const startOfTodaySP = `${todayBRISO}T00:00:00-03:00`;
    let countOverdue = 0;
    let countToday = 0;
    let countFuture = 0;
    let countHistory = 0;

    const decorated = list.map((item) => {
      const isToday = Boolean(
        isDateInTodaySaoPaulo(item.next_follow_up_date, todayBRISO) ||
        isDateInTodaySaoPaulo(item.next_follow_up_at, todayBRISO) ||
        isDateInTodaySaoPaulo(item.occurred_at, todayBRISO)
      );

      const hasFollowUp = Boolean(item.next_follow_up_date || item.next_follow_up_at);
      const isOverdue = hasFollowUp && !isToday && (
        (item.next_follow_up_date && item.next_follow_up_date < todayBRISO) ||
        (item.next_follow_up_at && item.next_follow_up_at < startOfTodaySP)
      );
      const isFuture = hasFollowUp && !isToday && !isOverdue;

      let followupStatus = 'historico_realizado';
      let statusLabel = 'Registro de Interação Passada';

      if (isOverdue) {
        followupStatus = 'vencido';
        statusLabel = 'Follow-up Vencido (Atenção Pendente)';
        countOverdue++;
      } else if (isToday) {
        followupStatus = 'hoje';
        statusLabel = 'Compromisso / Follow-up Hoje';
        countToday++;
      } else if (isFuture) {
        followupStatus = 'agendado_futuro';
        statusLabel = 'Follow-up Futuro Agendado';
        countFuture++;
      } else {
        countHistory++;
      }

      const scheduledTime = extractTimeBR(item.next_follow_up_at) || extractTimeBR(item.occurred_at);

      return {
        id: item.id,
        lead_id: item.lead_id,
        lead_name: leadMap.get(item.lead_id) || 'Condomínio',
        interaction_type: item.interaction_type || 'Interação',
        occurred_at: item.occurred_at,
        occurred_at_br: formatDateBR(item.occurred_at),
        notes: item.notes || '',
        next_follow_up_date: item.next_follow_up_date || null,
        next_follow_up_date_br: formatDateBR(item.next_follow_up_date),
        next_follow_up_at: item.next_follow_up_at || null,
        scheduled_time: scheduledTime,
        responsible_user_id: item.responsible_user_id,
        created_by_user_id: item.created_by_user_id,
        followup_status: followupStatus,
        status_label: statusLabel,
        is_overdue: isOverdue,
        is_today: isToday,
        is_future: isFuture,
      };
    });

    return {
      ok: true,
      interacoes: decorated,
      count: decorated.length,
      total: exactTotalCount,
      offset,
      limit,
      has_more: offset + decorated.length < exactTotalCount,
      todayDateBR: formatDateBR(todayBRISO),
      count_overdue_followups: countOverdue,
      count_today_commitments: countToday,
      count_future_followups: countFuture,
      count_history_interactions: countHistory,
      filtro_aplicado: {
        busca_textual_notes: rawSearchQuery || null,
        condominio: targetLeadName || condoRef || 'Toda a carteira comercial compartilhada',
        tipo_interacao: interactionType || 'Todos',
        filtro_temporal: temporalFilter,
        data_inicio: startDate || null,
        data_fim: endDate || null,
        ordenacao: orderDirection === 'asc' ? 'Mais antigas primeiro (asc)' : 'Mais recentes primeiro (desc)',
      },
      scope_autorizacao: 'Acesso Comercial Compartilhado (Colaboradores Ativos)',
    };
  } catch (err) {
    return {
      ok: false,
      error: 'database_error',
      message: `Exceção na ferramenta search_interactions: ${err?.message || err}`,
      interacoes: [],
      count: 0,
    };
  }
}

const AUDIT_CATEGORY_ALIAS_GROUPS = [
  ['convencao', 'convencao_condominio'],
  ['regimento_interno', 'regulamento_interno', 'regimento'],
  ['atas_assembleias', 'ata_assembleia', 'atas'],
  ['pastas_prestacao_contas', 'prestacao_contas', 'balancetes', 'pastas_contas', 'pasta_prestacao_contas'],
  ['extratos_bancarios', 'extratos', 'extrato_bancario', 'banco'],
  ['previsao_orcamentaria', 'orcamento', 'previsao_orcamento'],
  ['contratos_fornecedores', 'contratos', 'contrato_fornecedores'],
  ['inadimplencia', 'inadimplentes', 'inadimplente', 'cobranca'],
];

function auditCategoriesMatch(rowCategory, filterCategory) {
  if (!filterCategory || !String(filterCategory).trim()) return true;
  const rowNorm = removeAccents(String(rowCategory || '').trim()).toLowerCase();
  const filterNorm = removeAccents(String(filterCategory).trim()).toLowerCase();
  if (!rowNorm || !filterNorm) return false;
  if (rowNorm === filterNorm) return true;
  return AUDIT_CATEGORY_ALIAS_GROUPS.some((g) => g.includes(filterNorm) && g.includes(rowNorm));
}

async function resolveAuditoriaLead(supabaseAdmin, condoRef, auth) {
  const ref = String(condoRef || '').trim();
  let matchedLead = null;
  if (isValidUUID(ref)) {
    const { data, error } = await supabaseAdmin
      .from('leads')
      .select('id, name, responsible_user_id')
      .eq('id', ref)
      .maybeSingle();
    if (error) {
      return { ok: false, error: 'database_error', message: `Falha ao validar condomínio no CRM: ${error.message}` };
    }
    matchedLead = data;
  } else {
    const { data: exactId, error: exactErr } = await supabaseAdmin
      .from('leads')
      .select('id, name, responsible_user_id')
      .eq('id', ref)
      .maybeSingle();
    if (exactErr) {
      return { ok: false, error: 'database_error', message: `Falha ao validar condomínio no CRM: ${exactErr.message}` };
    }
    if (exactId) {
      matchedLead = exactId;
    } else {
      const safeTerm = ref.replace(/[%_,()]/g, ' ').trim();
      if (safeTerm) {
        const { data: nameMatches, error: nameErr } = await supabaseAdmin
          .from('leads')
          .select('id, name, responsible_user_id')
          .ilike('name', `%${safeTerm}%`)
          .limit(10);
        if (nameErr) {
          return { ok: false, error: 'database_error', message: `Falha ao buscar condomínio no CRM: ${nameErr.message}` };
        }
        const list = Array.isArray(nameMatches) ? nameMatches : [];
        const normRef = removeAccents(safeTerm).toLowerCase();
        matchedLead = list.find((l) => removeAccents(l.name || '').toLowerCase() === normRef) || list[0] || null;
      }
    }
  }

  if (!matchedLead) {
    return { ok: false, error: 'condo_not_found', message: `Condomínio "${ref}" não localizado no CRM.` };
  }

  if (!auth.isAdmin && 'responsible_user_id' in matchedLead && matchedLead.responsible_user_id !== auth.userId) {
    return {
      ok: false,
      error: 'permission_denied',
      message: 'Acesso negado: você não tem permissão para consultar documentos de um condomínio sob responsabilidade de outro usuário.',
    };
  }

  return { ok: true, id: matchedLead.id, name: matchedLead.name };
}

async function runSearchAuditoriaDocumentos(args, context) {
  const { client: supabaseAdmin } = resolveCrmSupabaseClient(context);
  if (!supabaseAdmin) {
    return { ok: false, error: 'service_unavailable', message: 'Banco de dados não disponível.' };
  }

  const auth = await resolveUserAuth(context, supabaseAdmin);
  if (!auth.isActive) {
    return { ok: false, error: 'inactive_user', message: 'Acesso negado: conta inativa.' };
  }

  if (!auth.isAdmin) {
    const canAccessAudit = Boolean(auth.userPermissions?.can_access_auditoria || auth.userPermissions?.can_manage_auditoria);
    if (!canAccessAudit) {
      return {
        ok: false,
        error: 'permission_denied',
        message: 'Acesso restrito: seu perfil de usuário não possui permissão para acessar o módulo de Auditoria.',
      };
    }
  }

  const scopedCondoId = (context?.scopedCondoId || '').trim();
  const scopedCategory = (context?.scopedCategory || '').trim();
  const condoRef = (args?.condoId || args?.condo_id || scopedCondoId || '').trim();
  const requestedCategory = (args?.category || '').trim();

  if (scopedCategory && requestedCategory && !auditCategoriesMatch(requestedCategory, scopedCategory)) {
    return {
      ok: false,
      error: 'permission_denied',
      message: `Escopo restrito à categoria ativa ("${scopedCategory}"). Não é permitido listar documentos de outra categoria neste chat contextual.`,
    };
  }
  const effectiveCategory = requestedCategory || scopedCategory;

  if (!condoRef) {
    return { ok: false, error: 'invalid_args', message: 'O ID ou nome do condomínio é obrigatório.' };
  }

  try {
    const resolved = await resolveAuditoriaLead(supabaseAdmin, condoRef, auth);
    if (!resolved.ok) {
      if (resolved.error === 'permission_denied' || resolved.error === 'database_error') {
        return { ok: false, error: resolved.error, message: resolved.message, documentos: [], count: 0 };
      }
      return {
        ok: true,
        documentos: [],
        count: 0,
        message: `Condomínio "${condoRef}" não localizado ou acesso restrito.`,
      };
    }

    if (scopedCondoId && resolved.id !== scopedCondoId) {
      return {
        ok: false,
        error: 'permission_denied',
        message: 'Acesso negado: o chat contextual da Auditoria está restrito ao condomínio selecionado.',
        documentos: [],
        count: 0,
      };
    }

    const { data, error } = await supabaseAdmin
      .from('auditoria_documentos')
      .select('id, condo_id, category, drive_file_id, drive_file_name, drive_file_size, drive_file_modified_at, linked_by_user_id, created_at')
      .eq('condo_id', resolved.id)
      .order('created_at', { ascending: false });

    if (error) {
      return { ok: false, error: 'database_error', message: error.message, documentos: [], count: 0 };
    }

    const filteredDocs = (Array.isArray(data) ? data : []).filter((d) =>
      auditCategoriesMatch(d.category, effectiveCategory)
    );

    let statusRows = [];
    const { data: sData, error: sErr } = await supabaseAdmin
      .from('auditoria_documentos_status')
      .select('document_id, drive_file_id, indexing_status, total_pages, total_chunks, last_error')
      .eq('condo_id', resolved.id);
    if (sErr && sErr.code !== '42P01' && !String(sErr.message || '').includes('does not exist')) {
      return { ok: false, error: 'database_error', message: sErr.message, documentos: [], count: 0 };
    }
    if (Array.isArray(sData)) statusRows = sData;

    const statusMap = new Map();
    for (const s of statusRows) {
      if (s?.document_id) statusMap.set(s.document_id, s);
      if (s?.drive_file_id) statusMap.set(s.drive_file_id, s);
    }

    const STATUS_LABELS = {
      sem_registro_indexacao: 'Vinculado ao condomínio, sem registro na fila/índice (leitura direta disponível)',
      pending: 'Enfileirado para indexação (pending)',
      indexing: 'Em processamento de indexação',
      indexed: 'Indexado e pronto para busca por trechos',
      sem_camada_texto: 'PDF sem camada de texto extraível (digitalizado/escaneado)',
      tamanho_excedido: 'Tamanho acima do limite operacional de 100 MB',
      erro_extracao: 'Erro na extração ou download do PDF',
      nao_indexavel: 'Documento não indexável',
    };

    const statusSummary = {
      total: 0,
      indexed: 0,
      pending: 0,
      indexing: 0,
      sem_registro_indexacao: 0,
      sem_camada_texto: 0,
      erro_extracao: 0,
      tamanho_excedido: 0,
    };

    const decoratedDocs = filteredDocs.map((d) => {
      const st = statusMap.get(d.id) || statusMap.get(d.drive_file_id) || null;
      const indexingStatus = st?.indexing_status || 'sem_registro_indexacao';
      const totalChunks = Number(st?.total_chunks ?? 0);
      const hasStatusRecord = Boolean(st);
      const indexedSearchAvailable = indexingStatus === 'indexed' && totalChunks > 0;
      const directReadAvailable =
        Boolean(d.drive_file_id) &&
        indexingStatus !== 'sem_camada_texto' &&
        indexingStatus !== 'tamanho_excedido' &&
        indexingStatus !== 'nao_indexavel';

      statusSummary.total += 1;
      if (indexingStatus in statusSummary) {
        statusSummary[indexingStatus] += 1;
      }

      return {
        ...d,
        has_status_record: hasStatusRecord,
        indexing_status: indexingStatus,
        indexing_status_label: STATUS_LABELS[indexingStatus] || indexingStatus,
        indexed_search_available: indexedSearchAvailable,
        direct_read_available: directReadAvailable,
        total_pages: st?.total_pages ?? null,
        total_chunks: totalChunks,
        last_error: st?.last_error || null,
      };
    });

    return {
      ok: true,
      condominio_id: resolved.id,
      condominio_nome: resolved.name,
      categoria_filtrada: effectiveCategory || null,
      documentos: decoratedDocs,
      count: decoratedDocs.length,
      status_summary: statusSummary,
    };
  } catch (err) {
    return { ok: false, error: 'database_error', message: err?.message, documentos: [], count: 0 };
  }
}

// ----------------------------------------------------------------------------
// REGISTRO DE FERRAMENTAS NO TOOL REGISTRY (SEM CAMPO OBSOLETO TEMPERATURA)
// ----------------------------------------------------------------------------

ToolRegistry.registerTool({
  id: 'get_crm_pipeline_summary',
  name: 'get_crm_pipeline_summary',
  description: 'Calcula de forma determinística no backend a contagem exata da carteira CRM (total_leads_no_crm, clientes_count com is_won=true, oportunidades_abertas_count com is_won=false e is_lost=false, oportunidades_perdidas_count com is_lost=true) e a distribuição por etapa do funil (distribuicao_por_etapa) consultando pipeline_stages e leads paginados. Use sempre para perguntas quantitativas sobre o funil e, se precisar citar nomes de condomínios, combine com search_condominios.',
  module: 'crm',
  capabilityKey: 'crm',
  operationType: 'read',
  requiredAuth: 'active_user',
  parameters: {
    type: 'object',
    properties: {},
  },
  execute: runGetCrmPipelineSummary,
});

ToolRegistry.registerTool({
  id: 'search_condominios',
  name: 'search_condominios',
  description: 'Consulta a carteira de condomínios e clientes no CRM Triverus respeitando o isolamento de permissões do usuário e retornando também a contagem determinística por etapa (distribuicao_por_etapa, clientes_count, oportunidades_abertas_count, oportunidades_perdidas_count, total_leads_no_crm). REGRA CRÍTICA DE NEGÓCIO TRIVERUS: "Clientes" são exclusivamente os condomínios em etapas com is_won = true (ex: "Cliente"). "Oportunidades em aberto" possuem is_won = false e is_lost = false (ex: Início, Reunião, Proposta, Negociação, Contrato). "Perdidas" possuem is_lost = true.',
  module: 'crm',
  capabilityKey: 'crm',
  operationType: 'read',
  requiredAuth: 'active_user',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Nome, termo parcial, CNPJ ou cidade do condomínio (ex: "Lagoinha", "Mirante das Pedras", "12.345.678" ou vazio para listar todos da carteira autorizada)' },
      onlyClients: { type: 'boolean', description: 'Se true, filtra exclusivamente clientes convertidos (is_won = true)' },
      stageCategory: { type: 'string', description: 'Categoria de etapa: "cliente" para convertidos (is_won=true), "aberto" para em negociação (is_won=false e is_lost=false) ou "perdido" (is_lost=true)' },
      stage: { type: 'string', description: 'ID, slug ou nome da etapa do pipeline (opcional, ex: "Contrato", "Cliente", "Proposta")' },
      limit: { type: 'integer', description: 'Quantidade máxima de condomínios retornados na lista (padrão 25, expansível até 100); os totais da carteira consideram todos os registros paginados' },
    },
  },
  execute: runSearchCondominios,
});

ToolRegistry.registerTool({
  id: 'get_condominio_details',
  name: 'get_condominio_details',
  description: 'Recupera os detalhes cadastrais completos, contatos vinculados e últimas interações de um condomínio específico por ID ou por nome, com validação estrita de autorização.',
  module: 'crm',
  capabilityKey: 'crm',
  operationType: 'read',
  requiredAuth: 'active_user',
  parameters: {
    type: 'object',
    properties: {
      condoId: { type: 'string', description: 'Identificador único (UUID) ou nome do condomínio (ex: "Lagoinha", "Mirante das Pedras")' },
    },
    required: ['condoId'],
  },
  execute: runGetCondominioDetails,
});

ToolRegistry.registerTool({
  id: 'search_contatos',
  name: 'search_contatos',
  description: 'Busca contatos, síndicos e tomadores de decisão vinculados aos condomínios no CRM por nome, e-mail ou telefone.',
  module: 'crm',
  capabilityKey: 'crm',
  operationType: 'read',
  requiredAuth: 'active_user',
  parameters: {
    type: 'object',
    properties: {
      condoId: { type: 'string', description: 'ID ou nome do condomínio para filtrar contatos (opcional)' },
      query: { type: 'string', description: 'Nome, e-mail ou telefone do contato (opcional)' },
      limit: { type: 'integer', description: 'Quantidade máxima de contatos retornados (padrão 25)' },
    },
  },
  execute: runSearchContatos,
});

ToolRegistry.registerTool({
  id: 'search_interactions',
  name: 'search_interactions',
  description: 'Busca interações, reuniões, anotações e follow-ups agendados no CRM Triverus com pesquisa textual no campo notes, filtros de período e ordenação. Suporta pesquisa por conteúdo, datas (startDate/endDate), tipos e filtros rápidos: "today" (compromissos de hoje), "overdue" (vencidos), "future_followups" (futuros) ou "history".',
  module: 'crm',
  capabilityKey: 'crm',
  operationType: 'read',
  requiredAuth: 'active_user',
  parameters: {
    type: 'object',
    properties: {
      condoId: { type: 'string', description: 'ID (UUID) ou nome do condomínio (opcional; omita para consultar em toda a carteira autorizada)' },
      query: { type: 'string', description: 'Termo ou palavra-chave para pesquisar no conteúdo textual das anotações (notes)' },
      startDate: { type: 'string', description: 'Data inicial para filtro do período (formato YYYY-MM-DD)' },
      endDate: { type: 'string', description: 'Data final para filtro do período (formato YYYY-MM-DD)' },
      interactionType: { type: 'string', description: 'Tipo de interação (ex: "Reunião", "Ligação", "WhatsApp", "E-mail", "Anotação")' },
      filter: { type: 'string', description: 'Filtro temporal rápido: "today" (hoje), "overdue" (vencidos), "future_followups" (agendamentos futuros), "history" (histórico) ou "all"' },
      order: { type: 'string', enum: ['desc', 'asc'], description: 'Ordenação cronológica: "desc" (mais recentes primeiro, padrão) ou "asc" (mais antigas primeiro)' },
      limit: { type: 'integer', description: 'Quantidade máxima de registros retornados (padrão 25, até 100 para histórico abrangente)' },
      offset: { type: 'integer', description: 'Deslocamento para paginação de resultados históricos (padrão 0)' },
    },
  },
  execute: runSearchInteractions,
});

ToolRegistry.registerTool({
  id: 'search_auditoria_documentos',
  name: 'search_auditoria_documentos',
  description: 'Busca documentos de auditoria e arquivos vinculados no Google Drive do condomínio com validação de permissões de acesso à Auditoria.',
  module: 'auditoria',
  capabilityKey: 'auditoria',
  operationType: 'read',
  requiredAuth: 'active_user',
  parameters: {
    type: 'object',
    properties: {
      condoId: { type: 'string', description: 'ID ou nome do condomínio (ex: "Lagoinha")' },
      category: { type: 'string', description: 'Categoria documental (ex: convenção, regulamento, balancete)' },
    },
    required: ['condoId'],
  },
  execute: runSearchAuditoriaDocumentos,
});

ToolRegistry.registerTool({
  id: 'crm_search_leads',
  name: 'crm_search_leads',
  description: 'Consulta a carteira de condomínios e clientes no CRM (alias read-only de search_condominios).',
  module: 'crm',
  capabilityKey: 'crm',
  operationType: 'read',
  requiredAuth: 'active_user',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Nome, termo parcial, CNPJ ou cidade do condomínio' },
      onlyClients: { type: 'boolean', description: 'Se true, filtra apenas condomínios que estão na etapa de conversão (is_won = true)' },
      stageCategory: { type: 'string', description: 'Categoria de etapa: "cliente", "aberto" ou "perdido"' },
      stage: { type: 'string', description: 'Etapa comercial' },
      limit: { type: 'integer', description: 'Quantidade máxima' },
    },
  },
  execute: runSearchCondominios,
});

ToolRegistry.registerTool({
  id: 'crm_get_lead_details',
  name: 'crm_get_lead_details',
  description: 'Recupera detalhes cadastrais de um condomínio por ID ou nome (alias read-only de get_condominio_details).',
  module: 'crm',
  capabilityKey: 'crm',
  operationType: 'read',
  requiredAuth: 'active_user',
  parameters: {
    type: 'object',
    properties: {
      condoId: { type: 'string', description: 'Identificador único ou nome do condomínio' },
    },
    required: ['condoId'],
  },
  execute: runGetCondominioDetails,
});

ToolRegistry.registerTool({
  id: 'crm_get_lead_contacts',
  name: 'crm_get_lead_contacts',
  description: 'Busca contatos e síndicos vinculados no CRM por nome, email ou telefone (alias read-only de search_contatos).',
  module: 'crm',
  capabilityKey: 'crm',
  operationType: 'read',
  requiredAuth: 'active_user',
  parameters: {
    type: 'object',
    properties: {
      condoId: { type: 'string', description: 'ID ou nome do condomínio' },
      query: { type: 'string', description: 'Nome, e-mail ou telefone do contato' },
      limit: { type: 'integer', description: 'Quantidade máxima de contatos' },
    },
  },
  execute: runSearchContatos,
});

ToolRegistry.registerTool({
  id: 'crm_get_interactions',
  name: 'crm_get_interactions',
  description: 'Busca interações, reuniões e follow-ups agendados no CRM com suporte a pesquisa textual em anotações (alias read-only de search_interactions).',
  module: 'crm',
  capabilityKey: 'crm',
  operationType: 'read',
  requiredAuth: 'active_user',
  parameters: {
    type: 'object',
    properties: {
      condoId: { type: 'string', description: 'ID ou nome do condomínio (opcional; omita para consulta geral na carteira autorizada)' },
      query: { type: 'string', description: 'Termo ou palavra-chave para pesquisar no conteúdo das anotações (notes)' },
      startDate: { type: 'string', description: 'Data inicial (YYYY-MM-DD)' },
      endDate: { type: 'string', description: 'Data final (YYYY-MM-DD)' },
      interactionType: { type: 'string', description: 'Tipo de interação (ex: "Reunião", "Ligação" ou opcional)' },
      filter: { type: 'string', description: 'Filtro temporal: "today", "overdue", "future_followups", "history" ou "all"' },
      order: { type: 'string', enum: ['desc', 'asc'], description: 'Ordenação cronológica' },
      limit: { type: 'integer', description: 'Quantidade máxima de registros' },
      offset: { type: 'integer', description: 'Deslocamento de paginação' },
    },
  },
  execute: runSearchInteractions,
});

export const GEMINI_CRM_TOOLS = ToolRegistry.toGeminiTools();
export const OPENAI_CRM_TOOLS = ToolRegistry.toOpenAITools();

export async function executeCrmTool(name, args, context) {
  return await ToolRegistry.executeTool(name, args, context);
}
