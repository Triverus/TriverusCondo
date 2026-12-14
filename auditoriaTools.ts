import { verifiedExcerpts } from './auditoriaCitations.js';
import { investigationRules } from './auditoriaEvidence.js';
import { MAX_DOCUMENT_BYTES, readPublishedDocument } from './auditoriaDocumentProcessor.js';
import { ToolRegistry, type ToolContext } from './src/tools/registry.ts';
import { resolveUserAuth, removeAccents } from './crmTools.ts';
import { getDriveFileStream } from './googleDriveService.ts';
import { checkModelCapabilityForAgent, ensureOpenRouterCatalogLoaded } from './modelCatalogService.ts';
import {
  extractPdfTextByPages,
  searchDocumentContent,
  readDocumentSection,
  categoriesMatch,
  resolveAuthorizedCondoForAudit,
  listAuthorizedCondoIdsForAudit,
} from './auditoriaIndexService.ts';
import {
  createOpenRouterChatCompletion,
  isOpenRouterConfigured,
  normalizeDataPrivacyPolicy,
  type OpenRouterPrivacyContext,
} from './openrouterService.ts';

// ----------------------------------------------------------------------------
// INTERFACES E METADADOS
// ----------------------------------------------------------------------------

export interface AuditoriaMemoryItem {
  id: string;
  condo_id: string;
  category: string;
  label: string;
  fill_mode: 'manual' | 'ai';
  manual_value?: string | null;
  instruction?: string | null;
  last_result?: string | null;
  page_reference?: string | null;
  source_drive_file_id?: string | null;
  source_drive_file_name?: string | null;
  status: string;
  created_at: string;
  updated_at: string;
  has_result: boolean;
  result_value?: string | null;
}

export interface AuditoriaDocEvidence {
  topic: string;
  page_reference?: string | null;
  quoted_excerpt?: string | null;
  summary: string;
  type: 'explicit_fact' | 'reasoned_interpretation';
}

export interface ReadAuditoriaDocResult {
  ok: boolean;
  error?: string;
  message?: string;
  condominio_name?: string;
  drive_file_id?: string;
  drive_file_name?: string;
  category?: string;
  total_pages_detected?: number | null;
  reading_quality?: 'alta' | 'media' | 'baixa' | 'sem_camada_texto' | 'ilegivel';
  evidencias_encontradas?: AuditoriaDocEvidence[];
  informacoes_nao_encontradas?: string[];
  resposta_sintetizada?: string;
  metodo_leitura?: 'extracao_textual_openrouter' | 'entrada_direta_pdf' | 'entrada_direta_pdf_multimodal' | 'extracao_textual_fallback';
  limites_processamento?: {
    max_mb: number;
    modo: string;
    tipo?: string;
    limite_oficial_provedor?: string;
    metodo_leitura?: string;
    observacao_zdr?: string;
  };
  truncated?: boolean;
  total_chars_extracted?: number;
  chars_analyzed?: number;
  pages_analyzed?: number;
  truncation_notice?: string | null;
  document_status_before_read?: string;
  available_documents_count?: number;
}

// ----------------------------------------------------------------------------
// 1. FERRAMENTA: search_auditoria_memorias
// ----------------------------------------------------------------------------

export async function runSearchAuditoriaMemorias(args: any, context: ToolContext) {
  const supabaseAdmin = context?.supabaseAdmin;
  if (!supabaseAdmin) {
    return { ok: false, error: 'service_unavailable', message: 'Banco de dados não disponível.' };
  }

  const auth = await resolveUserAuth(context, supabaseAdmin);
  if (!auth.isActive) {
    return { ok: false, error: 'inactive_user', message: 'Acesso negado: conta inativa.' };
  }

  // Permissões documentais de auditoria obrigatórias
  if (!auth.isAdmin) {
    const canAccessAudit = Boolean(
      auth.userPermissions?.can_access_auditoria || auth.userPermissions?.can_manage_auditoria
    );
    if (!canAccessAudit) {
      return {
        ok: false,
        error: 'permission_denied',
        message: 'Acesso restrito: seu perfil de usuário não possui permissão para acessar o módulo de Auditoria.',
      };
    }
  }

  try {
    const scopedCondoId = (context?.scopedCondoId || '').trim();
    const scopedCategory = (context?.scopedCategory || '').trim();
    const condoRef = (args?.condoId || args?.condo_id || scopedCondoId || '').trim();
    const query = (args?.query || args?.searchTerm || '').trim();
    const requestedCategory = (args?.category || '').trim();

    if (scopedCategory && requestedCategory && !categoriesMatch(requestedCategory, scopedCategory)) {
      return {
        ok: false,
        error: 'permission_denied',
        message: `Escopo restrito à categoria ativa "${scopedCategory}". Não é permitido consultar memórias de outra categoria neste chat contextual.`,
        memorias: [],
        count: 0,
      };
    }

    const effectiveCategory = requestedCategory || scopedCategory;
    const limit = Math.min(Math.max(Number(args?.limit || 25), 1), 50);

    let targetCondoId: string | null = null;
    let targetCondoName: string | null = null;

    if (condoRef) {
      const resolved = await resolveAuthorizedCondoForAudit(supabaseAdmin, condoRef, auth);
      if (!resolved.ok) {
        if (resolved.error === 'permission_denied' || resolved.error === 'database_error') {
          return {
            ok: false,
            error: resolved.error,
            message: resolved.message,
            memorias: [],
            count: 0,
          };
        }
        return {
          ok: true,
          memorias: [],
          count: 0,
          message: `Condomínio "${condoRef}" não localizado no módulo de Auditoria.`,
        };
      }

      if (scopedCondoId && resolved.id !== scopedCondoId) {
        return {
          ok: false,
          error: 'permission_denied',
          message: 'Acesso negado: o chat contextual da Auditoria está restrito ao condomínio selecionado.',
          memorias: [],
          count: 0,
        };
      }

      targetCondoId = resolved.id;
      targetCondoName = resolved.name;
    }

    const authorizedCondoIds = targetCondoId
      ? [targetCondoId]
      : await listAuthorizedCondoIdsForAudit(supabaseAdmin, auth);
    const authorizedSet = authorizedCondoIds !== null ? new Set(authorizedCondoIds) : null;

    let memoriesData: any[] = [];
    let queryBuilder = supabaseAdmin
      .from('auditoria_memorias')
      .select('*');
    if (targetCondoId) {
      queryBuilder = queryBuilder.eq('condo_id', targetCondoId);
    }
    const { data, error } = await queryBuilder.order('created_at', { ascending: false });

    if (error) {
      return {
        ok: false,
        error: 'database_error',
        message: `Erro ao consultar memórias de auditoria: ${error.message}`,
        memorias: [],
        count: 0,
      };
    }

    if (Array.isArray(data)) {
      memoriesData = data;
    }

    let filtered = memoriesData.filter((m: any) => {
      if (authorizedSet && !authorizedSet.has(m.condo_id)) return false;
      if (targetCondoId && m.condo_id !== targetCondoId) return false;
      if (effectiveCategory && !categoriesMatch(m.category, effectiveCategory)) return false;

      if (query) {
        const normQ = removeAccents(query);
        const searchStr = removeAccents(
          `${m.label || ''} ${m.instruction || ''} ${m.manual_value || ''} ${m.last_result || ''} ${m.category || ''} ${m.source_drive_file_name || ''}`
        );
        if (!searchStr.includes(normQ)) return false;
      }

      return true;
    });

    filtered = filtered.slice(0, limit);

    const decoratedItems: AuditoriaMemoryItem[] = filtered.map((m: any) => {
      const hasResult = Boolean(
        (m.last_result && m.last_result.trim()) || (m.manual_value && m.manual_value.trim())
      );
      const resultVal = m.last_result || m.manual_value || null;

      return {
        id: m.id,
        condo_id: m.condo_id,
        category: m.category,
        label: m.label,
        fill_mode: m.fill_mode || 'ai',
        manual_value: m.manual_value || null,
        instruction: m.instruction || null,
        last_result: m.last_result || null,
        page_reference: m.page_reference || null,
        source_drive_file_id: m.source_drive_file_id || null,
        source_drive_file_name: m.source_drive_file_name || null,
        status: m.status || 'never_searched',
        created_at: m.created_at,
        updated_at: m.updated_at,
        has_result: hasResult,
        result_value: resultVal,
      };
    });

    return {
      ok: true,
      memorias: decoratedItems,
      count: decoratedItems.length,
      total_memories_found: decoratedItems.length,
      filtro_aplicado: {
        condominio: targetCondoName || condoRef || 'Todos os condomínios autorizados',
        categoria: effectiveCategory || 'Todas',
        busca_textual: query || null,
      },
      scope_autorizacao: 'Acesso Documental de Auditoria (Autorizado)',
    };
  } catch (err: any) {
    return {
      ok: false,
      error: 'database_error',
      message: `Erro ao consultar memórias de auditoria: ${err?.message || err}`,
      memorias: [],
      count: 0,
    };
  }
}

// ----------------------------------------------------------------------------
// 2. FERRAMENTA: read_auditoria_documento
// ----------------------------------------------------------------------------

export async function runReadAuditoriaDocumento(args: any, context: ToolContext): Promise<ReadAuditoriaDocResult> {
  const supabaseAdmin = context?.supabaseAdmin;
  if (!supabaseAdmin) {
    return { ok: false, error: 'service_unavailable', message: 'Banco de dados não disponível.' };
  }

  const auth = await resolveUserAuth(context, supabaseAdmin);
  if (!auth.isActive) {
    return { ok: false, error: 'inactive_user', message: 'Acesso negado: conta inativa.' };
  }

  // Validação estrita de permissão de auditoria
  if (!auth.isAdmin) {
    const canAccessAudit = Boolean(
      auth.userPermissions?.can_access_auditoria || auth.userPermissions?.can_manage_auditoria
    );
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
  const inputDriveFileId = (args?.driveFileId || args?.drive_file_id || args?.documentId || '').trim();
  const requestedCategory = (args?.category || '').trim();
  const userQuery = (args?.query || args?.topic || args?.question || '').trim();

  if (scopedCategory && requestedCategory && !categoriesMatch(requestedCategory, scopedCategory)) {
    return {
      ok: false,
      error: 'permission_denied',
      message: `Escopo restrito à categoria ativa "${scopedCategory}". Não é permitido ler documentos de outra categoria neste chat contextual.`,
    };
  }

  const effectiveCategory = requestedCategory || scopedCategory;

  if (!condoRef && !inputDriveFileId) {
    return {
      ok: false,
      error: 'invalid_args',
      message: 'Informe o ID/nome do condomínio ou o drive_file_id do documento para leitura.',
    };
  }

  try {
    let resolvedCondo: { id: string; name: string } | null = null;
    if (condoRef) {
      const resolved = await resolveAuthorizedCondoForAudit(supabaseAdmin, condoRef, auth);
      if (!resolved.ok) {
        return {
          ok: false,
          error:
            resolved.error === 'permission_denied' || resolved.error === 'database_error'
              ? resolved.error
              : 'document_not_found',
          message: resolved.message,
        };
      }
      if (scopedCondoId && resolved.id !== scopedCondoId) {
        return {
          ok: false,
          error: 'permission_denied',
          message: 'Acesso negado: o chat contextual da Auditoria está restrito ao condomínio selecionado.',
        };
      }
      resolvedCondo = { id: resolved.id, name: resolved.name };
    }

    // 1. Localizar metadados do documento em auditoria_documentos
    let docsData: any[] = [];
    const { data: dbDocs, error: dbErr } = await supabaseAdmin
      .from('auditoria_documentos')
      .select('id, condo_id, category, drive_file_id, drive_file_name');

    if (dbErr) {
      return {
        ok: false,
        error: 'database_error',
        message: `Erro ao consultar documentos da Auditoria: ${dbErr.message}`,
      };
    }

    if (Array.isArray(dbDocs)) {
      docsData = dbDocs;
    }

    // Selecionar documento alvo com validação de autorização
    let targetDoc: any = null;
    let availableDocsCount = 0;
    if (inputDriveFileId) {
      targetDoc = docsData.find((d: any) => d.drive_file_id === inputDriveFileId || d.id === inputDriveFileId);
      if (!targetDoc) {
        return {
          ok: false,
          error: 'unauthorized_document',
          message: `Acesso negado: o arquivo "${inputDriveFileId}" do Google Drive não está vinculado a nenhum condomínio no módulo de Auditoria.`,
        };
      }
      if (resolvedCondo && targetDoc.condo_id !== resolvedCondo.id) {
        return {
          ok: false,
          error: 'unauthorized_document',
          message: `O documento "${targetDoc.drive_file_name || inputDriveFileId}" não pertence ao condomínio "${resolvedCondo.name}".`,
        };
      }
      if (scopedCondoId && targetDoc.condo_id !== scopedCondoId) {
        return {
          ok: false,
          error: 'unauthorized_document',
          message: `O documento "${targetDoc.drive_file_name || inputDriveFileId}" pertence a outro condomínio fora do contexto atual.`,
        };
      }
      if (!resolvedCondo && targetDoc.condo_id) {
        const docOwnerCheck = await resolveAuthorizedCondoForAudit(supabaseAdmin, targetDoc.condo_id, auth);
        if (!docOwnerCheck.ok) {
          return {
            ok: false,
            error:
              docOwnerCheck.error === 'permission_denied' || docOwnerCheck.error === 'database_error'
                ? docOwnerCheck.error
                : 'unauthorized_document',
            message: docOwnerCheck.message,
          };
        }
        resolvedCondo = { id: docOwnerCheck.id, name: docOwnerCheck.name };
      }
      if (effectiveCategory && targetDoc.category && !categoriesMatch(targetDoc.category, effectiveCategory)) {
        return {
          ok: false,
          error: 'unauthorized_document',
          message: `O documento "${targetDoc.drive_file_name || inputDriveFileId}" pertence à categoria "${targetDoc.category}" e não corresponde à categoria "${effectiveCategory}".`,
        };
      }
      availableDocsCount = docsData.filter(
        (d: any) =>
          d.condo_id === targetDoc.condo_id &&
          (!effectiveCategory || categoriesMatch(d.category, effectiveCategory))
      ).length;
    } else if (resolvedCondo) {
      const condoDocs = docsData.filter((d: any) => d.condo_id === resolvedCondo!.id);
      if (effectiveCategory) {
        const catDocs = condoDocs.filter((d: any) => categoriesMatch(d.category, effectiveCategory));
        availableDocsCount = catDocs.length;
        targetDoc = catDocs[0];
      } else if (condoDocs.length > 0) {
        availableDocsCount = condoDocs.length;
        targetDoc = condoDocs[0];
      }
    }

    if (!targetDoc || !targetDoc.drive_file_id) {
      return {
        ok: false,
        error: 'document_not_found',
        message: effectiveCategory
          ? `Nenhum documento PDF vinculado na categoria "${effectiveCategory}" foi encontrado para o condomínio ${resolvedCondo?.name || condoRef}.`
          : `Nenhum documento PDF cadastrado foi encontrado para o condomínio ${resolvedCondo?.name || condoRef}.`,
      };
    }

    // Nome do condomínio associado
    const condoName = resolvedCondo?.name || targetDoc.condo_name || 'Condomínio Triverus';
    const driveFileId = targetDoc.drive_file_id;
    const driveFileName = targetDoc.drive_file_name || 'Documento Auditoria PDF';
    const docCategory = targetDoc.category || effectiveCategory || 'auditoria';

    // Verificar status de indexação conhecido quando não houver buffer de teste explícito.

    let publishedStatus = null;
    let documentStatusBeforeRead = 'sem_registro_indexacao';
    try {
      const { data: statusRows } = await supabaseAdmin
        .from('auditoria_documentos_status')
        .select('*')
        .eq('condo_id', targetDoc.condo_id);
      const docStatus = Array.isArray(statusRows)
        ? statusRows.find((s: any) => s.document_id === targetDoc.id || s.drive_file_id === driveFileId)
        : null;
      if (docStatus?.indexing_status) {
        documentStatusBeforeRead = docStatus.indexing_status;
      }
      if (!(context as any)?._testPdfBuffer) {
        if (docStatus?.indexing_status === 'indexed' && docStatus.document_id === targetDoc.id && docStatus.drive_file_id === driveFileId) {
          publishedStatus = docStatus;
        }
        if (docStatus?.indexing_status === 'pending' || docStatus?.indexing_status === 'indexing') {
          return {
            ok: false,
            error: 'document_indexing_in_progress',
            message: `O documento \"${driveFileName}\" está na fila de processamento local. Aguarde a conclusão da indexação para consultar o conteúdo com evidências.`,
            document_status_before_read: documentStatusBeforeRead,
            available_documents_count: availableDocsCount,
          };
        }

        if (docStatus?.indexing_status === 'sem_camada_texto') {
          return {
            ok: true,
            condominio_name: condoName,
            drive_file_id: driveFileId,
            drive_file_name: driveFileName,
            category: docCategory,
            total_pages_detected: docStatus.total_pages || null,
            reading_quality: 'sem_camada_texto',
            evidencias_encontradas: [],
            informacoes_nao_encontradas: [userQuery || 'Conteúdo textual completo do documento'],
            resposta_sintetizada: `O documento "${driveFileName}" está registrado como PDF digitalizado sem camada de texto extraível (status: sem_camada_texto). O OCR local deve ser reprocessado pela sincronização da pasta; confira a página original se a leitura continuar incompleta.`,
            metodo_leitura: 'extracao_textual_openrouter',
            document_status_before_read: documentStatusBeforeRead,
            available_documents_count: availableDocsCount,
          };
        }
        if (docStatus?.indexing_status === 'tamanho_excedido') {
          return {
            ok: false,
            error: 'pdf_too_large',
            message: docStatus.last_error || `O documento "${driveFileName}" excede o limite operacional de 100 MB da Triverus.`,
            document_status_before_read: documentStatusBeforeRead,
            available_documents_count: availableDocsCount,
          };
        }
      }
    } catch {
      // Tabela de status opcional em ambientes/mocks antigos
    }

    // 2. Resolução e validação estrita do modelo OpenRouter + Política de Privacidade persistida no agente
    const agentModelId = (context.agentModelId || context.agent?.modelId || '').trim();
    if (!agentModelId) {
      return {
        ok: false,
        error: 'missing_model_configuration',
        message: 'Nenhum modelo OpenRouter configurado para este agente executar leitura documental.',
      };
    }

    const agentPrivacyPolicy = normalizeDataPrivacyPolicy(context.agent?.dataPrivacyPolicy);
    const agentPrivacyAcknowledged =
      agentPrivacyPolicy === 'safety_retention' && context.agent?.dataPrivacyAcknowledged === true;

    await ensureOpenRouterCatalogLoaded();
    const capCheck = checkModelCapabilityForAgent(
      agentModelId,
      { auditoria: true },
      {
        dataPrivacyPolicy: agentPrivacyPolicy,
        dataPrivacyAcknowledged: agentPrivacyAcknowledged,
      }
    );

    if (!capCheck.isCompatible || !capCheck.model) {
      return {
        ok: false,
        error: 'model_capability_incompatible',
        message: `Incompatibilidade de modelo/privacidade para Auditoria na OpenRouter: ${capCheck.reason || 'O modelo selecionado não é compatível com a capacidade Auditoria e a política de privacidade configurada.'}`,
      };
    }

    const privacyContext: OpenRouterPrivacyContext = {
      policy: agentPrivacyPolicy,
      acknowledged: agentPrivacyAcknowledged,
      verifiedNonTrainingProviders: capCheck.verifiedNonTrainingProviders,
      excludedSafetyRetentionProviders: capCheck.excludedSafetyRetentionProviders,
      requiresZdr: capCheck.requiresZdr,
    };

    const canonicalModel = capCheck.canonicalModel || agentModelId;
    const modelDisplayName = capCheck.displayName || canonicalModel;

    // 3. Download do PDF no Google Drive via getDriveFileStream (ou buffer de teste injetado em contexto)
    let pdfBuffer: Buffer;
    if ((context as any)?._testPdfBuffer) {
      pdfBuffer = (context as any)._testPdfBuffer;
    } else {
      let driveRes: Response;
      try {
        driveRes = await getDriveFileStream(driveFileId);
      } catch (driveErr: any) {
        return {
          ok: false,
          error: 'drive_download_failed',
          message: `Não foi possível recuperar o arquivo PDF no Google Drive ("${driveFileName}"): ${driveErr?.message || driveErr}`,
        };
      }

      const arrayBuf = await driveRes.arrayBuffer();
      pdfBuffer = Buffer.from(arrayBuf);
    }

    if (!pdfBuffer || pdfBuffer.length === 0) {
      return {
        ok: false,
        error: 'empty_pdf',
        message: `O arquivo PDF "${driveFileName}" está vazio ou corrompido no Google Drive.`,
      };
    }

    const MAX_BYTES = MAX_DOCUMENT_BYTES; // Limite operacional da plataforma Triverus
    if (pdfBuffer.length > MAX_BYTES) {
      return {
        ok: false,
        error: 'pdf_too_large',
        message: `O documento PDF excede o limite operacional da plataforma Triverus de 100MB para análise sob demanda (${Math.round(pdfBuffer.length / (1024 * 1024))}MB).`,
      };
    }

    // 4. Extração local de texto por página (preserva política de privacidade e evita plugins OCR externos)
    const extracted = publishedStatus
      ? await readPublishedDocument(supabaseAdmin, publishedStatus, pdfBuffer)
      : await extractPdfTextByPages(pdfBuffer, driveFileName);
    if (!extracted) {
      return {
        ok: false,
        error: 'document_index_unavailable',
        message: 'Não foi possível confirmar a versão completa do documento no índice. Verifique a sincronização da pasta antes de consultar novamente.',
      };
    }
    pdfBuffer = null as any;
    if (!extracted.ok || extracted.isScanned || extracted.readingQuality === 'sem_camada_texto') {
      return {
        ok: true,
        condominio_name: condoName,
        drive_file_id: driveFileId,
        drive_file_name: driveFileName,
        category: docCategory,
        total_pages_detected: extracted.totalPages || null,
        reading_quality: 'sem_camada_texto',
        evidencias_encontradas: [],
        informacoes_nao_encontradas: [userQuery || 'Conteúdo textual completo do documento'],
        resposta_sintetizada: `O documento "${driveFileName}" não possui camada de texto extraível (parece ser um PDF escaneado/imagem). Não foi possível reconhecer conteúdo útil com a extração local. Solicite uma cópia legível e confira o arquivo original.`,
        metodo_leitura: 'extracao_textual_openrouter',
        document_status_before_read: documentStatusBeforeRead,
        available_documents_count: availableDocsCount,
        limites_processamento: {
          max_mb: 100,
          tipo: 'limite_operacional_triverus',
          limite_oficial_provedor: 'Extração textual local + OpenRouter (sem plugins externos de PDF)',
          modo: 'extracao_textual_local_zdr',
          metodo_leitura: 'extracao_textual_openrouter',
          observacao_zdr: `Plugins de PDF/OCR da OpenRouter permanecem desativados (${agentPrivacyPolicy === 'max_privacy' ? 'ZDR estrito, ' : ''}data_collection: deny); política aplicada: ${agentPrivacyPolicy}.`,
        },
      };
    }

    const MAX_DIRECT_READ_CHARS = 120000;
    const pageBlocks = extracted.pages.map((p) => ({
      pageNumber: p.pageNumber,
      block: `--- [PÁGINA ${p.pageNumber}] ---\n${p.text}`,
    }));
    const fullFormattedPagesText = pageBlocks.map((b) => b.block).join('\n\n');
    const totalCharsExtracted = fullFormattedPagesText.length;
    const isTruncated = totalCharsExtracted > MAX_DIRECT_READ_CHARS;

    let formattedPagesText = '';
    let pagesAnalyzed = 0;
    if (!isTruncated) {
      formattedPagesText = fullFormattedPagesText;
      pagesAnalyzed = pageBlocks.length;
    } else {
      for (const item of pageBlocks) {
        const sep = formattedPagesText ? '\n\n' : '';
        if (formattedPagesText.length + sep.length + item.block.length <= MAX_DIRECT_READ_CHARS) {
          formattedPagesText += sep + item.block;
          pagesAnalyzed++;
        } else {
          const remaining = MAX_DIRECT_READ_CHARS - formattedPagesText.length - sep.length;
          if (remaining > 200) {
            formattedPagesText += sep + item.block.slice(0, remaining);
            pagesAnalyzed++;
          }
          break;
        }
      }
    }

    const charsAnalyzed = formattedPagesText.length;
    const truncationNotice = isTruncated
      ? `Leitura direta parcial: o documento possui ${totalCharsExtracted} caracteres extraídos (${extracted.totalPages} páginas), mas a janela de leitura direta sob demanda analisou os primeiros ${charsAnalyzed} caracteres (páginas 1 a ${pagesAnalyzed}).`
      : null;

    const promptText = `Você é o assistente auditor documental da Triverus CRM.
Analise o conteúdo textual extraído por página do documento PDF abaixo e responda com rigor factual absoluto.

CONDOMÍNIO: "${condoName}"
NOME DO ARQUIVO: "${driveFileName}"
CATEGORIA: "${docCategory}"
TOTAL DE PÁGINAS DETECTADAS: ${extracted.totalPages}
COBERTURA DA LEITURA DIRETA: ${charsAnalyzed} de ${totalCharsExtracted} caracteres (${isTruncated ? `PARCIAL — páginas 1 a ${pagesAnalyzed}` : 'TEXTO INTEGRAL'})
PERGUNTA / TÓPICO SOLICITADO: "${userQuery || 'Analise as principais regras, quóruns, cláusulas e obrigações do documento.'}"

DIRETRIZES DE RESPOSTA OBRIGATÓRIAS:
${investigationRules}
Nesta leitura individual, use somente as páginas fornecidas, sem acionar ferramentas. Registre lacunas para o agente verificar depois.
1. FACTUALIDADE: NUNCA invente cláusulas, artigos, números de página ou valores.
2. EVIDÊNCIAS E PÁGINAS: Para cada regra ou fato encontrado, informe a referência exata da página (ex: "Pág. 3", "Pág. 5 - Art. 12").
3. ESTRUTURA DE EVIDÊNCIAS: Identifique o trecho textual exato (quoted_excerpt) e faça o resumo (summary).
4. LIMITAÇÕES: Se algum tópico não constar no texto extraído, liste em "informacoes_nao_encontradas".${truncationNotice ? `\n5. TRUNCAMENTO: ${truncationNotice} Se não encontrar a informação neste trecho inicial, informe explicitamente que a análise direta cobriu apenas as páginas 1 a ${pagesAnalyzed}.` : ''}

CONTEÚDO EXTRAÍDO DO DOCUMENTO:
${formattedPagesText}

Retorne EXCLUSIVAMENTE um objeto JSON válido no seguinte formato:
{
  "total_pages_detected": ${extracted.totalPages},
  "reading_quality": "${extracted.readingQuality}",
  "evidencias_encontradas": [
    {
      "topic": "Nome do tópico",
      "page_reference": "Pág. X",
      "quoted_excerpt": "Trecho literal extraído",
      "summary": "Resumo objetivo",
      "type": "explicit_fact" | "reasoned_interpretation"
    }
  ],
  "informacoes_nao_encontradas": ["Tópicos não localizados"],
  "resposta_sintetizada": "Texto explicativo sintetizando o que foi encontrado com citações de páginas."
}`;

    if (!isOpenRouterConfigured() && !(context as any)?._testOpenRouterCompletionOverride) {
      return {
        ok: false,
        error: 'openrouter_not_configured',
        message: `Chave de API OpenRouter (OPENROUTER_API_KEY) não configurada no servidor para executar leitura com o modelo ${modelDisplayName}.`,
      };
    }

    let parsedResult: any = null;
    try {
      const completion = (context as any)?._testOpenRouterCompletionOverride
        ? await (context as any)._testOpenRouterCompletionOverride({
            model: canonicalModel,
            promptText,
            extracted,
            privacy: privacyContext,
          })
        : await createOpenRouterChatCompletion({
            model: canonicalModel,
            messages: [
              {
                role: 'system',
                content:
                  'Você é um assistente especialista em auditoria documental da Triverus. Analise apenas o texto extraído das páginas fornecidas, cite a página exata e responda exclusivamente em JSON válido.',
              },
              { role: 'user', content: promptText },
            ],
            temperature: 0.1,
            max_tokens: 4096,
            response_format: capCheck.model.supportsStructuredOutput ? { type: 'json_object' } : undefined,
            user: context.userId,
            privacy: privacyContext,
          });

      if (!completion.ok) {
        return {
          ok: false,
          error: 'openrouter_execution_error',
          message: `Erro na leitura documental via OpenRouter (${modelDisplayName}): ${completion.error?.message || completion.error || 'Falha na chamada ao provedor'}`,
        };
      }

      const rawText = completion.content || '';
      const cleanJson = rawText.replace(/```json\n?|\n?```/g, '').trim();
      parsedResult = JSON.parse(cleanJson);
    } catch (aiErr: any) {
      console.warn(`[ReadAuditoriaDoc] Falha na síntese OpenRouter (${modelDisplayName}):`, aiErr?.message);
      return {
        ok: false,
        error: 'openrouter_execution_error',
        message: `Erro ao interpretar leitura documental via OpenRouter (${modelDisplayName}): ${aiErr?.message || aiErr}`,
      };
    }

    const evidencias = verifiedExcerpts(parsedResult?.evidencias_encontradas, extracted.pages);
    if (context?.scopedCondoId && !evidencias.length) {
      return { ok: false, error: 'no_verified_excerpt', message: 'Nenhuma citação literal pôde ser confirmada. Consulte o índice ou solicite o trecho original antes de concluir.' };
    }

    let respostaSintetizada =
      parsedResult?.resposta_sintetizada ||
      `Documento **${driveFileName}** (${docCategory}) analisado para o condomínio **${condoName}**. ` +
      (evidencias.length > 0 ? `Foram encontradas ${evidencias.length} evidências relevantes.` : 'Nenhuma evidência específica foi localizada.');

    if (isTruncated && !String(respostaSintetizada).toLowerCase().includes('parcial') && !String(respostaSintetizada).toLowerCase().includes('caracteres')) {
      respostaSintetizada = `${respostaSintetizada}\n\nObservação: ${truncationNotice}`;
    }

    return {
      ok: true,
      condominio_name: condoName,
      drive_file_id: driveFileId,
      drive_file_name: driveFileName,
      category: docCategory,
      total_pages_detected: parsedResult?.total_pages_detected || extracted.totalPages || null,
      reading_quality: parsedResult?.reading_quality || extracted.readingQuality || 'alta',
      evidencias_encontradas: evidencias,
      informacoes_nao_encontradas: parsedResult?.informacoes_nao_encontradas || [],
      resposta_sintetizada: respostaSintetizada,
      metodo_leitura: 'extracao_textual_openrouter',
      truncated: isTruncated,
      total_chars_extracted: totalCharsExtracted,
      chars_analyzed: charsAnalyzed,
      pages_analyzed: pagesAnalyzed,
      truncation_notice: truncationNotice,
      document_status_before_read: documentStatusBeforeRead,
      available_documents_count: availableDocsCount,
      limites_processamento: {
        max_mb: 100,
        tipo: 'limite_operacional_triverus',
        limite_oficial_provedor: 'Extração textual local + OpenRouter (sem plugins externos)',
        modo: 'leitura_sob_demanda_autorizada_zdr',
        metodo_leitura: 'extracao_textual_openrouter',
        observacao_zdr: `Política aplicada: ${agentPrivacyPolicy} (data_collection: deny, plugins externos desativados).`,
      },
    };
  } catch (err: any) {
    return {
      ok: false,
      error: 'execution_error',
      message: `Erro ao executar leitura documental: ${err?.message || err}`,
    };
  }
}

// ----------------------------------------------------------------------------
// REGISTRO NO TOOL REGISTRY DA TRIVERUS
// ----------------------------------------------------------------------------

ToolRegistry.registerTool({
  id: 'search_auditoria_memorias',
  name: 'search_auditoria_memorias',
  description: 'Busca e consulta as memórias de auditoria cadastradas no módulo de Auditoria da Triverus por condomínio, categoria ou termo textual. Retorna instruções, resultados prévios, referências de página e arquivos de origem.',
  module: 'auditoria',
  capabilityKey: 'auditoria',
  operationType: 'read',
  requiredAuth: 'active_user',
  parameters: {
    type: 'object',
    properties: {
      condoId: { type: 'string', description: 'ID (UUID) ou nome do condomínio (ex: "Lagoinha", "Mirante das Pedras")' },
      query: { type: 'string', description: 'Termo ou palavra-chave para buscar nas memórias (ex: "síndico", "convenção", "multa")' },
      category: { type: 'string', description: 'Categoria da auditoria (ex: "convencao", "regimento_interno", "atas_assembleias")' },
      limit: { type: 'integer', description: 'Quantidade máxima de memórias retornadas (padrão 25)' },
    },
  },
  execute: runSearchAuditoriaMemorias,
});

ToolRegistry.registerTool({
  id: 'read_auditoria_documento',
  name: 'read_auditoria_documento',
  description: 'Lê e analisa em tempo real o conteúdo real de um documento PDF da Auditoria (armazenado no Google Drive) associado a um condomínio. Extrai cláusulas, regras, quóruns e evidências textuais com referência de página e arquivo.',
  module: 'auditoria',
  capabilityKey: 'auditoria',
  operationType: 'read',
  requiredAuth: 'active_user',
  parameters: {
    type: 'object',
    properties: {
      condoId: { type: 'string', description: 'ID ou nome do condomínio para localizar o documento' },
      driveFileId: { type: 'string', description: 'ID do arquivo PDF no Google Drive (opcional se condoId informado)' },
      category: { type: 'string', description: 'Categoria do documento (ex: "convencao", "regimento_interno")' },
      query: { type: 'string', description: 'Pergunta ou tópico específico a ser pesquisado dentro do PDF' },
    },
  },
  execute: runReadAuditoriaDocumento,
});

// ----------------------------------------------------------------------------
// 3. FERRAMENTA: search_document_content
// ----------------------------------------------------------------------------

export async function runSearchDocumentContent(args: any, context: ToolContext) {
  const supabaseAdmin = context?.supabaseAdmin;
  const auth = await resolveUserAuth(context, supabaseAdmin);

  return searchDocumentContent(
    {
      condoId: args?.condoId || args?.condo_id,
      condoName: args?.condoName || args?.condo_name,
      category: args?.category,
      documentId: args?.documentId || args?.document_id,
      driveFileId: args?.driveFileId || args?.drive_file_id,
      query: args?.query || args?.searchTerm || '',
      pageMin: args?.pageMin,
      pageMax: args?.pageMax,
      limit: args?.limit || 10,
      offset: args?.offset || 0,
    },
    {
      ...auth,
      scopedCondoId: context?.scopedCondoId,
      scopedCategory: context?.scopedCategory,
    },
    supabaseAdmin
  );
}

ToolRegistry.registerTool({
  id: 'search_document_content',
  name: 'search_document_content',
  description: 'Encontra trechos relevantes em documentos PDF da Auditoria indexados no acervo Triverus. Permite buscar por termos/frases, condomínio, categoria, documento e faixa de páginas, retornando trecho original, página e metadados de rastreabilidade.',
  module: 'auditoria',
  capabilityKey: 'auditoria',
  operationType: 'read',
  requiredAuth: 'active_user',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Termo ou frase textual a ser pesquisada nos documentos (ex: "eleição de síndico", "multa por barulho", "2/3")' },
      condoId: { type: 'string', description: 'ID ou nome do condomínio para filtrar a busca (opcional)' },
      category: { type: 'string', description: 'Categoria documental (ex: "convencao", "regimento_interno", "atas_assembleias")' },
      documentId: { type: 'string', description: 'ID específico do documento na Auditoria (opcional)' },
      pageMin: { type: 'integer', description: 'Número da página inicial para filtrar o intervalo (opcional)' },
      pageMax: { type: 'integer', description: 'Número da página final para filtrar o intervalo (opcional)' },
      offset: { type: 'integer', description: 'Use proximo_offset da pesquisa anterior para continuar a mesma busca.' },
      limit: { type: 'integer', description: 'Quantidade máxima de trechos retornados (padrão 10)' },
    },
    required: ['query'],
  },
  execute: runSearchDocumentContent,
});

// ----------------------------------------------------------------------------
// 4. FERRAMENTA: read_document_section
// ----------------------------------------------------------------------------

export async function runReadDocumentSection(args: any, context: ToolContext) {
  const supabaseAdmin = context?.supabaseAdmin;
  const auth = await resolveUserAuth(context, supabaseAdmin);

  return readDocumentSection(
    {
      condoId: args?.condoId || args?.condo_id,
      documentId: args?.documentId || args?.document_id,
      driveFileId: args?.driveFileId || args?.drive_file_id,
      category: args?.category,
      pageNumber: args?.pageNumber || args?.page_number || 1,
    },
    {
      ...auth,
      scopedCondoId: context?.scopedCondoId,
      scopedCategory: context?.scopedCategory,
    },
    supabaseAdmin
  );
}

ToolRegistry.registerTool({
  id: 'read_document_section',
  name: 'read_document_section',
  description: 'Recupera o conteúdo textual completo de uma página ou seção específica de um documento indexado da Auditoria, preservando a fonte, número de página e estado de indexação.',
  module: 'auditoria',
  capabilityKey: 'auditoria',
  operationType: 'read',
  requiredAuth: 'active_user',
  parameters: {
    type: 'object',
    properties: {
      condoId: { type: 'string', description: 'ID ou nome do condomínio (opcional)' },
      documentId: { type: 'string', description: 'ID do documento na Auditoria' },
      driveFileId: { type: 'string', description: 'ID do arquivo no Google Drive' },
      category: { type: 'string', description: 'Categoria do documento' },
      pageNumber: { type: 'integer', description: 'Número exato da página a ser lida' },
    },
    required: ['pageNumber'],
  },
  execute: runReadDocumentSection,
});
