import { MAX_DOCUMENT_BYTES } from './auditoriaDocumentProcessor.js';
import { extractPdfTextByPages } from './auditoriaIndexService.js';
import {
  createOpenRouterChatCompletion,
  isOpenRouterConfigured,
  isOpenRouterRouterModel,
  isOpenRouterSafetyRetentionValidated,
  normalizeDataPrivacyPolicy,
  SAFETY_RETENTION_ACK_REQUIRED_MESSAGE,
  SAFETY_RETENTION_UNAVAILABLE_MESSAGE,
} from './openrouterService.js';
import { getGlobalAgentById, getGlobalAssignments } from './agentService.js';
import {
  checkModelCapabilityForAgent,
  ensureOpenRouterCatalogLoaded,
} from './modelCatalogService.js';

const MAX_SIZE_BYTES = MAX_DOCUMENT_BYTES;
const MAX_PROMPT_TEXT_CHARS = 120_000;

const AUDITORIA_CATEGORY_ALIAS_GROUPS = [
  ['convencao', 'convencao_condominio'],
  ['regimento_interno', 'regimento'],
  ['atas_assembleias', 'ata_assembleia', 'atas'],
  ['pastas_prestacao_contas', 'prestacao_contas', 'balancetes', 'pastas_contas', 'pasta_prestacao_contas'],
  ['extratos_bancarios', 'extratos', 'extrato_bancario', 'banco'],
  ['previsao_orcamentaria', 'orcamento', 'previsao_orcamento'],
  ['contratos_fornecedores', 'contratos', 'contrato_fornecedores'],
  ['inadimplencia', 'inadimplentes', 'inadimplente', 'cobranca'],
];

export class AuditoriaAiError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.name = 'AuditoriaAiError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function getCategoryCandidates(category) {
  const norm = String(category || '').trim().toLowerCase();
  const candidates = new Set();
  if (norm) candidates.add(norm);
  for (const group of AUDITORIA_CATEGORY_ALIAS_GROUPS) {
    if (group.includes(norm)) {
      for (const alias of group) candidates.add(alias);
    }
  }
  return candidates;
}

export async function resolveAuditoriaCategoryModel(params) {
  const category = String(params.category || '').trim();
  const candidates = getCategoryCandidates(category);

  const assignments = await getGlobalAssignments(params.supabaseAdmin ?? null);
  const assignment = assignments.find(
    (a) => a.target === 'auditoria' && candidates.has(String(a.categoryKey || '').trim().toLowerCase())
  );

  if (!assignment || !assignment.agentId) {
    throw new AuditoriaAiError(
      422,
      'auditoria_agent_not_assigned',
      `Nenhum agente configurado está atribuído à categoria "${category}" da Auditoria. Atribua um agente compatível no Construtor de Agentes antes de executar a análise.`
    );
  }

  const agent = await getGlobalAgentById(assignment.agentId, params.supabaseAdmin ?? null);
  if (!agent) {
    throw new AuditoriaAiError(
      422,
      'auditoria_agent_not_found',
      `O agente "${assignment.agentId}" atribuído à categoria "${category}" não foi encontrado.`
    );
  }

  const effectivePolicy = normalizeDataPrivacyPolicy(agent.dataPrivacyPolicy);
  const acknowledged = effectivePolicy === 'safety_retention' && agent.dataPrivacyAcknowledged === true;

  if (effectivePolicy === 'safety_retention') {
    if (!isOpenRouterSafetyRetentionValidated()) {
      throw new AuditoriaAiError(
        403,
        'auditoria_privacy_policy_blocked',
        SAFETY_RETENTION_UNAVAILABLE_MESSAGE
      );
    }
    if (!acknowledged) {
      throw new AuditoriaAiError(
        403,
        'auditoria_privacy_policy_blocked',
        SAFETY_RETENTION_ACK_REQUIRED_MESSAGE
      );
    }
  }

  const rawModelId = String(agent.modelId || '').trim();
  if (!rawModelId) {
    throw new AuditoriaAiError(
      422,
      'auditoria_agent_model_missing',
      `O agente "${agent.name}" atribuído à categoria "${category}" não possui modelo OpenRouter configurado.`
    );
  }

  if (isOpenRouterRouterModel(rawModelId)) {
    throw new AuditoriaAiError(
      422,
      'openrouter_router_forbidden',
      `O agente "${agent.name}" usa o roteador "${rawModelId}", que não é permitido na Triverus. Configure um modelo explícito do catálogo OpenRouter.`
    );
  }

  await ensureOpenRouterCatalogLoaded();

  const capabilityCheck = checkModelCapabilityForAgent(
    rawModelId,
    {
      ...(agent.capabilities || {}),
    },
    {
      dataPrivacyPolicy: effectivePolicy,
      dataPrivacyAcknowledged: acknowledged,
    }
  );

  if (!capabilityCheck.isCompatible || !capabilityCheck.canonicalModel) {
    throw new AuditoriaAiError(
      422,
      'auditoria_model_incompatible',
      `Modelo "${rawModelId}" configurado no agente "${agent.name}" (categoria "${category}") não é elegível para execução via OpenRouter: ${capabilityCheck.reason || 'incompatível ou sem suporte a ZDR.'}`
    );
  }

  if (!isOpenRouterConfigured()) {
    throw new AuditoriaAiError(
      503,
      'openrouter_api_key_missing',
      'OPENROUTER_API_KEY não configurada no servidor para executar inferência da Auditoria.'
    );
  }

  return {
    agentId: agent.id,
    agentName: agent.name,
    agentPrompt: agent.prompt || '',
    modelId: capabilityCheck.canonicalModel,
    modelMeta: capabilityCheck.model,
    privacyContext: {
      policy: effectivePolicy,
      acknowledged,
      verifiedNonTrainingProviders: capabilityCheck.verifiedNonTrainingProviders || [],
      excludedSafetyRetentionProviders: capabilityCheck.excludedSafetyRetentionProviders || [],
      requiresZdr: capabilityCheck.requiresZdr !== false,
    },
  };
}

async function extractAuditoriaPdfText(params) {
  const { pdfBuffer, fileName, _testPages } = params;

  if (!pdfBuffer || pdfBuffer.length === 0) {
    throw new AuditoriaAiError(400, 'invalid_pdf_empty', 'Arquivo PDF vazio ou corrompido.');
  }

  if (pdfBuffer.length > MAX_SIZE_BYTES) {
    throw new AuditoriaAiError(
      400,
      'pdf_size_exceeded',
      `O arquivo PDF excede o tamanho máximo suportado (${Math.round(pdfBuffer.length / (1024 * 1024))}MB > 100MB).`
    );
  }

  let pages;
  let totalPages;
  let totalChars;
  let isScanned;
  let readingQuality;

  if (Array.isArray(_testPages)) {
    pages = _testPages;
    totalPages = _testPages.length;
    totalChars = _testPages.reduce((acc, p) => acc + (p.text || '').replace(/\s+/g, '').length, 0);
    isScanned = totalChars < 20;
    readingQuality = isScanned ? 'sem_camada_texto' : totalChars > 500 ? 'alta' : totalChars > 150 ? 'media' : 'baixa';
  } else {
    const extraction = await extractPdfTextByPages(pdfBuffer, fileName);
    if (!extraction.ok && extraction.readingQuality !== 'sem_camada_texto') {
      throw new AuditoriaAiError(
        422,
        'pdf_text_extraction_failed',
        extraction.error || `Falha na extração local de texto do PDF "${fileName}".`
      );
    }
    pages = extraction.pages;
    totalPages = extraction.totalPages;
    totalChars = extraction.totalChars;
    isScanned = extraction.isScanned;
    readingQuality = extraction.readingQuality;
  }

  if (isScanned || readingQuality === 'sem_camada_texto' || totalChars < 20) {
    throw new AuditoriaAiError(
      422,
      'pdf_sem_camada_texto',
      `O documento "${fileName}" é um PDF escaneado sem camada de texto selecionável (sem_camada_texto). Por política estrita de privacidade (ZDR sem plugins externos de OCR), a extração e o OCR local não localizaram conteúdo textual suficiente; solicite uma versão legível antes de analisar com IA.`
    );
  }

  const pageBlocks = [];
  let charAcc = 0;
  let truncated = false;

  for (const page of pages) {
    const cleanText = (page.text || '').trim();
    if (!cleanText) continue;
    const block = `--- [PÁGINA ${page.pageNumber}] ---\n${cleanText}`;
    if (charAcc + block.length > MAX_PROMPT_TEXT_CHARS) {
      const remaining = Math.max(0, MAX_PROMPT_TEXT_CHARS - charAcc);
      if (remaining > 200) {
        pageBlocks.push(block.slice(0, remaining) + '\n[... TEXTO DA PÁGINA TRUNCADO POR LIMITE DE CONTEXTO ...]');
      }
      truncated = true;
      break;
    }
    pageBlocks.push(block);
    charAcc += block.length + 2;
  }

  return {
    formattedText: pageBlocks.join('\n\n'),
    totalPages,
    totalChars,
    readingQuality,
    truncated,
  };
}

function cleanJsonResponse(rawText) {
  return rawText
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '');
}

async function callAuditoriaOpenRouterJson(params) {
  const completion = await createOpenRouterChatCompletion({
    model: params.modelId,
    messages: [
      { role: 'system', content: params.systemPrompt },
      { role: 'user', content: params.userPrompt },
    ],
    temperature: 0.1,
    privacy: params.privacy,
    ...(params.supportsStructuredOutput ? { response_format: { type: 'json_object' } } : {}),
  });

  if (!completion.ok) {
    const status = completion.httpStatus >= 400 && completion.httpStatus < 600 ? completion.httpStatus : 502;
    throw new AuditoriaAiError(
      status,
      String(completion.error?.code || 'openrouter_auditoria_failed'),
      completion.error?.message ||
        `Falha na inferência via OpenRouter para o modelo "${params.modelId}". Nenhuma substituição silenciosa foi aplicada.`
    );
  }

  if (!completion.content || !completion.content.trim()) {
    throw new AuditoriaAiError(
      502,
      'openrouter_empty_response',
      'A IA via OpenRouter não retornou conteúdo após o processamento do documento.'
    );
  }

  return completion.content;
}

/**
 * Executa a análise assistida por IA (exclusivamente via OpenRouter + extração local de PDF)
 * respeitando estritamente o modelo configurado no agente atribuído à categoria da Auditoria.
 */
export async function analyzeAuditoriaDocument(params) {
  const { pdfBuffer, fileName, category, condoName, supabaseAdmin, _testPages } = params;

  try {
    const resolved = await resolveAuditoriaCategoryModel({ category, supabaseAdmin });
    const extracted = await extractAuditoriaPdfText({ pdfBuffer, fileName, _testPages });

    const agentIdentityNote = resolved.agentPrompt.trim()
      ? `\nINSTRUÇÕES ADICIONAIS DO AGENTE CONFIGURADO (${resolved.agentName}):\n${resolved.agentPrompt.trim()}\n`
      : '';

    const systemPrompt = `Você é o auditor assistente especializado em auditoria condominial da plataforma Triverus CRM.
Sua missão é analisar com rigor factual absoluto, precisão técnica e imparcialidade o texto extraído localmente do documento abaixo.
${agentIdentityNote}
CATEGORIA ESPERADA DO VÍNCULO: "${category}".
NOME DO CONDOMÍNIO NO CRM: "${condoName}".
NOME DO ARQUIVO: "${fileName}".
TOTAL DE PÁGINAS DETECTADAS LOCALMENTE: ${extracted.totalPages}.
QUALIDADE LOCAL DA EXTRAÇÃO DE TEXTO: ${extracted.readingQuality}${extracted.truncated ? ' (texto parcialmente truncado por limite de contexto)' : ''}.

DIRETRIZES FUNDAMENTAIS DE CONFIABILIDADE (NÃO VIOLE):
1. FACTUALIDADE ESTRITA: NUNCA invente cláusulas, páginas, artigos, datas ou informações ausentes. Baseie-se EXCLUSIVAMENTE nos trechos marcados com "--- [PÁGINA N] ---" fornecidos pelo usuário.
2. DISTINÇÃO CLARA: Separe categoricamente fatos expressos, inferências da análise e itens que requerem validação por auditor humano.
3. DETECÇÃO DE INCOMPATIBILIDADE DE TIPO:
   - Avalie se o documento corresponde à categoria esperada ("${category}"). Caso seja outro tipo de documento (ex: conta de energia/água, boleto, recibo, contrato alheio), declare is_convention: false e compatibility_status: "incompatible" com detected_type claro.
   - NUNCA invente regras condominiais fictícias para um documento incompatível!
4. LOCALIZAÇÃO E PÁGINAS:
   - Sempre cite a página correspondente indicada no cabeçalho "--- [PÁGINA N] ---" (ex: "Pág. 3", "Pág. 7 - Art. 14").
5. SEM DECLARAÇÃO DE REGULARIDADE JURÍDICA:
   - NUNCA declare que o condomínio está juridicamente regular ou irregular. Esta é uma triagem técnica preliminar.

ESTRUTURA DE RESPOSTA OBRIGATÓRIA (JSON ESTREITO):
Retorne EXCLUSIVAMENTE um objeto JSON válido, sem cercaduras markdown de código ou textos fora do JSON, no seguinte formato:

{
  "document_identification": {
    "title": "Título real ou aparente do documento",
    "detected_type": "Convenção de Condomínio | Regimento Interno | Ata de Assembleia | Prestação de Contas | Conta de Consumo | Outro",
    "is_convention": true,
    "compatibility_status": "compatible",
    "compatibility_notes": "Justificativa clara sobre a compatibilidade ou incompatibilidade",
    "condominium_name_in_doc": "Nome do condomínio citado no texto ou null",
    "estimated_date": "Data ou ano identificado no documento ou null",
    "registry_info": "Dados de cartório/registro de imóveis identificados ou null",
    "total_pages_detected": ${extracted.totalPages}
  },
  "executive_summary": {
    "summary": "Síntese executiva dos principais temas abordados no documento",
    "main_purpose": "Finalidade principal do documento analisado",
    "overall_structure": "Descrição resumida da divisão dos capítulos/seções ou do conteúdo"
  },
  "relevant_clauses": [
    {
      "topic": "Nome do tema",
      "page_reference": "Pág. X ou null",
      "summary": "Resumo do que o documento estipula sobre o tema",
      "quoted_excerpt": "Pequeno trecho literal relevante ou null",
      "relevance": "alta"
    }
  ],
  "points_of_attention": [
    {
      "type": "ambiguidade",
      "description": "Explicação detalhada do ponto de atenção ou risco identificado",
      "page_reference": "Pág. X ou null",
      "recommendation": "Recomendação prática de auditoria para averiguação"
    }
  ],
  "preliminary_checklist": [
    {
      "item": "Item essencial para auditoria",
      "status": "confirmado_no_documento",
      "details": "Justificativa factual do status apontado",
      "page_reference": "Pág. X ou null"
    }
  ],
  "analysis_limitations": {
    "reading_quality": "${extracted.readingQuality}",
    "unreadable_pages": null,
    "limitations_notes": "Notas sobre limitações de leitura ou informações truncadas",
    "confidence_level": "alta",
    "legal_disclaimer": "Esta análise é uma triagem técnica preliminar assistida por inteligência artificial para apoio ao processo de auditoria. Não substitui parecer jurídico formal e não atesta a regularidade legal definitiva do condomínio. As constatações devem ser validadas por um auditor humano com base na via oficial registrada."
  }
}`;

    const userPrompt = `CONTEÚDO EXTRAÍDO DO DOCUMENTO "${fileName}" (${extracted.totalPages} página(s)/aba(s)):\n\n${extracted.formattedText}`;

    const rawText = await callAuditoriaOpenRouterJson({
      modelId: resolved.modelId,
      supportsStructuredOutput: resolved.modelMeta?.supportsStructuredOutput,
      systemPrompt,
      userPrompt,
      privacy: resolved.privacyContext,
    });

    const parsed = JSON.parse(cleanJsonResponse(rawText));

    if (!parsed.document_identification || !parsed.executive_summary) {
      throw new AuditoriaAiError(
        502,
        'auditoria_invalid_json_structure',
        'A resposta gerada não contém a estrutura obrigatória da análise.'
      );
    }

    parsed.relevant_clauses = Array.isArray(parsed.relevant_clauses) ? parsed.relevant_clauses : [];
    parsed.points_of_attention = Array.isArray(parsed.points_of_attention) ? parsed.points_of_attention : [];
    parsed.preliminary_checklist = Array.isArray(parsed.preliminary_checklist) ? parsed.preliminary_checklist : [];

    return parsed;
  } catch (err) {
    console.error('[AUDITORIA_AI_ANALYSIS_ERROR]', err?.message || err);
    if (err instanceof AuditoriaAiError) throw err;
    throw new Error(err?.message || 'Falha ao processar a análise inteligente do documento com IA.');
  }
}

/**
 * Executa a extração pontual assistida por IA (OpenRouter exclusivo + extração local de texto)
 * para uma Memória específica da Auditoria Triverus.
 */
export async function executeMemoryExtraction(params) {
  const { pdfBuffer, fileName, category, condoName, memoryLabel, instruction, supabaseAdmin, _testPages } = params;

  try {
    const resolved = await resolveAuditoriaCategoryModel({ category, supabaseAdmin });
    const extracted = await extractAuditoriaPdfText({ pdfBuffer, fileName, _testPages });

    const systemPrompt = `Você é um assistente especialista em auditoria condominial da plataforma Triverus.
Sua missão é analisar o texto extraído localmente do documento "${fileName}" do condomínio "${condoName}" na categoria "${category}" e responder EXCLUSIVAMENTE e com rigor factual estrito à instrução fornecida sobre o campo "${memoryLabel}".

CAMPO / RÓTULO: "${memoryLabel}"
INSTRUÇÃO DO USUÁRIO: "${instruction}"

DIRETRIZES DE EXTRAÇÃO:
1. Responda de forma direta, concisa e fundamentada apenas ao que foi solicitado na instrução.
2. Se a informação estiver presente no texto das páginas fornecidas, extraia a resposta em "value", defina "found": true, e informe a página em "page_reference" (ex: "Pág. 4, Art. 10").
3. Se a informação NÃO estiver presente no texto, informe claramente em "value" que a informação não foi localizada no texto e defina "found": false.
4. NUNCA invente cláusulas, números ou dados ausentes.

ESTRUTURA DE RESPOSTA OBRIGATÓRIA (JSON):
Retorne EXCLUSIVAMENTE um JSON válido no formato:
{
  "value": "Resposta sintética, fundamentada e objetiva para o campo",
  "found": true,
  "page_reference": "Pág. X ou null",
  "quoted_excerpt": "Trecho literal curto do documento ou null",
  "confidence": "alta",
  "notes": "Observação de auditoria complementar se relevante ou null"
}`;

    const userPrompt = `CONTEÚDO EXTRAÍDO DO DOCUMENTO "${fileName}" (${extracted.totalPages} página(s)/aba(s)):\n\n${extracted.formattedText}`;

    const rawText = await callAuditoriaOpenRouterJson({
      modelId: resolved.modelId,
      supportsStructuredOutput: resolved.modelMeta?.supportsStructuredOutput,
      systemPrompt,
      userPrompt,
      privacy: resolved.privacyContext,
    });

    const parsed = JSON.parse(cleanJsonResponse(rawText));

    if (!parsed || typeof parsed.value !== 'string') {
      throw new AuditoriaAiError(
        502,
        'auditoria_invalid_memory_json',
        'Estrutura de resposta inválida gerada pela IA.'
      );
    }

    return {
      value: parsed.value,
      found: Boolean(parsed.found),
      page_reference: parsed.page_reference || null,
      quoted_excerpt: parsed.quoted_excerpt || null,
      confidence: parsed.confidence || 'moderada',
      notes: parsed.notes || null,
    };
  } catch (err) {
    console.error('[AUDITORIA_MEMORY_EXTRACTION_ERROR]', err?.message || err);
    if (err instanceof AuditoriaAiError) throw err;
    throw new Error(err?.message || 'Falha ao executar extração por IA para a memória.');
  }
}

/**
 * Executa a extração em lote assistida por IA (OpenRouter exclusivo + extração local de texto)
 * para múltiplas Memórias associadas ao mesmo PDF em uma única chamada ao modelo configurado na categoria.
 */
export async function executeBatchMemoryExtraction(params) {
  const { pdfBuffer, fileName, category, condoName, items, supabaseAdmin, _testPages } = params;

  if (!items || items.length === 0) {
    return [];
  }

  try {
    const resolved = await resolveAuditoriaCategoryModel({ category, supabaseAdmin });
    const extracted = await extractAuditoriaPdfText({ pdfBuffer, fileName, _testPages });

    const systemPrompt = `Você é um assistente especialista em auditoria condominial da plataforma Triverus.
Sua missão é analisar o texto extraído localmente do documento "${fileName}" do condomínio "${condoName}" na categoria "${category}" e responder EXCLUSIVAMENTE e com rigor factual estrito a CADA UMA das instruções fornecidas na lista de memórias abaixo.

LISTA DE MEMÓRIAS PARA EXTRAIR (Total: ${items.length}):
${JSON.stringify(
  items.map((it) => ({
    id: it.id,
    label: it.label,
    instruction: it.instruction,
  })),
  null,
  2
)}

DIRETRIZES DE EXTRAÇÃO EM LOTE:
1. Responda individualmente para cada item da lista utilizando o "id" exato de cada memória como chave de identificação.
2. Se a informação solicitada estiver expressa no texto das páginas fornecidas, extraia uma resposta objetiva em "value", defina "found": true, e informe a página ou artigo em "page_reference" (ex: "Pág. 5, Art. 18").
3. Se a informação NÃO constar no documento, defina "found": false, informe claramente em "value" que a informação não foi localizada neste arquivo, e defina "page_reference": null.
4. NUNCA invente artigos, quóruns, valores ou dados ausentes.
5. Retorne a resposta para TODOS os itens informados na lista.

ESTRUTURA DE RESPOSTA OBRIGATÓRIA (JSON):
Retorne EXCLUSIVAMENTE um objeto JSON válido com a propriedade "results" contendo um array de objetos:
{
  "results": [
    {
      "id": "identificador_exato_do_item",
      "value": "Resposta sintética, fundamentada e objetiva para o campo",
      "found": true,
      "page_reference": "Pág. X ou null",
      "quoted_excerpt": "Trecho literal curto do documento ou null",
      "confidence": "alta",
      "notes": "Observação de auditoria complementar se relevante ou null"
    }
  ]
}`;

    const userPrompt = `CONTEÚDO EXTRAÍDO DO DOCUMENTO "${fileName}" (${extracted.totalPages} página(s)/aba(s)):\n\n${extracted.formattedText}`;

    const rawText = await callAuditoriaOpenRouterJson({
      modelId: resolved.modelId,
      supportsStructuredOutput: resolved.modelMeta?.supportsStructuredOutput,
      systemPrompt,
      userPrompt,
      privacy: resolved.privacyContext,
    });

    const cleaned = cleanJsonResponse(rawText);

    let parsedArray = [];
    try {
      const parsed = JSON.parse(cleaned);
      if (Array.isArray(parsed)) {
        parsedArray = parsed;
      } else if (parsed && Array.isArray(parsed.results)) {
        parsedArray = parsed.results;
      } else if (parsed && typeof parsed === 'object') {
        parsedArray = Object.values(parsed);
      }
    } catch (parseErr) {
      console.warn('[AUDITORIA_BATCH_PARSE_WARN] Falha ao fazer parse direto do JSON:', parseErr);
    }

    const resultMap = new Map();
    for (const res of parsedArray) {
      if (res && res.id) {
        resultMap.set(String(res.id), {
          id: String(res.id),
          value: typeof res.value === 'string' ? res.value : 'Informação processada pela IA.',
          found: Boolean(res.found),
          page_reference: res.page_reference || null,
          quoted_excerpt: res.quoted_excerpt || null,
          confidence: res.confidence || 'moderada',
          notes: res.notes || null,
        });
      }
    }

    return items.map((item) => {
      const foundItem = resultMap.get(item.id);
      if (foundItem) {
        return foundItem;
      }
      return {
        id: item.id,
        value: 'Informação não localizada ou não retornada no processamento deste documento.',
        found: false,
        page_reference: null,
        quoted_excerpt: null,
        confidence: 'baixa',
        notes: 'Item ausente na resposta da IA.',
      };
    });
  } catch (err) {
    console.error('[AUDITORIA_BATCH_EXTRACTION_ERROR]', err?.message || err);
    if (err instanceof AuditoriaAiError) throw err;
    throw new Error(err?.message || 'Falha ao executar extração agrupada por IA para os itens.');
  }
}
