import { evidenceWindow, loadScopedChunks, searchTerms } from './auditoriaEvidence.js';
import { completePdfWithLocalOcr, extractSpreadsheet, isSpreadsheet, MAX_DOCUMENT_BYTES } from './auditoriaDocumentProcessor.js';
import crypto from 'crypto';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const pdfParseModule = require('pdf-parse');
import { removeAccents } from './crmTools.ts';

// ----------------------------------------------------------------------------
// INTERFACES E METADADOS
// ----------------------------------------------------------------------------

export interface DocumentChunk {
  id: string;
  condo_id: string;
  document_id: string;
  drive_file_id: string;
  drive_file_name: string;
  category: string;
  page_number: number;
  chunk_index: number;
  content: string;
  content_clean: string;
  char_count: number;
  word_count: number;
  indexing_status: 'indexed' | 'sem_camada_texto' | 'tamanho_excedido' | 'erro_extracao' | 'nao_indexavel';
  indexing_version: number;
  file_hash?: string | null;
  created_at: string;
  updated_at: string;
}

export interface DocumentIndexStatus {
  document_id: string;
  condo_id: string;
  drive_file_id: string;
  drive_file_name: string;
  category: string;
  indexing_status:
    | 'sem_registro_indexacao'
    | 'pending'
    | 'indexing'
    | 'indexed'
    | 'sem_camada_texto'
    | 'tamanho_excedido'
    | 'erro_extracao'
    | 'nao_indexavel';
  indexing_version: number;
  active_version: number;
  total_pages: number;
  total_chunks: number;
  total_chars: number;
  retry_count: number;
  max_retries: number;
  last_error?: string | null;
  locked_at?: string | null;
  locked_by?: string | null;
  last_indexed_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface SearchDocumentContentParams {
  condoId?: string;
  condoName?: string;
  category?: string;
  documentId?: string;
  driveFileId?: string;
  query: string;
  pageMin?: number;
  pageMax?: number;
  limit?: number;
  offset?: number;
}

export interface SearchResultItem {
  condominio_id: string;
  condominio_nome?: string;
  documento_id: string;
  drive_file_id: string;
  nome_arquivo: string;
  categoria: string;
  pagina: number;
  chunk_index: number;
  trecho_original: string;
  relevancia: number;
  estado_indexacao: string;
  versao_indice: number;
}

export interface UnindexedDocumentNotice {
  document_id?: string | null;
  drive_file_id: string;
  drive_file_name: string;
  category: string;
  indexing_status: string;
  last_error?: string | null;
}

export interface SearchDocumentContentResult {
  ok: boolean;
  error?: string;
  message?: string;
  query?: string;
  total?: number;
  results?: SearchResultItem[];
  index_state?: 'no_documents' | 'pending_or_unindexed' | 'indexed_no_match' | 'indexed_matched' | 'partial_index_matched';
  linked_documents_count?: number;
  indexed_documents_count?: number;
  unindexed_documents_count?: number;
  unindexed_documents?: UnindexedDocumentNotice[];
}

export interface ReadDocumentSectionParams {
  condoId?: string;
  documentId?: string;
  driveFileId?: string;
  category?: string;
  pageNumber: number;
}

export interface ReadDocumentSectionResult {
  ok: boolean;
  error?: string;
  message?: string;
  condominio_id?: string;
  documento_id?: string;
  drive_file_id?: string;
  nome_arquivo?: string;
  categoria?: string;
  pagina?: number;
  total_paginas?: number;
  conteudo_pagina?: string;
  trechos_encontrados?: number;
  estado_indexacao?: string;
  versao_indice?: number;
}

// ----------------------------------------------------------------------------
// AMBIENTE DE TESTE UNITÁRIO APENAS (ISOLADO DE PRODUÇÃO)
// ----------------------------------------------------------------------------
const testModeIndex = new Map<string, DocumentChunk>();
const testModeStatus = new Map<string, DocumentIndexStatus>();

const MAX_FILE_SIZE_BYTES = MAX_DOCUMENT_BYTES; // Limite operacional de 100 MB

// ----------------------------------------------------------------------------
// UTILS E EXTRAÇÃO DE TEXTO
// ----------------------------------------------------------------------------

function customPageRenderer(pageData: any): Promise<string> {
  const render_options = {
    normalizeWhitespace: true,
    disableCombineTextItems: false,
  };
  return pageData.getTextContent(render_options).then((textContent: any) => {
    let lastY: number | undefined;
    let text = '';
    for (const item of textContent.items) {
      if (lastY === item.transform[5] || lastY === undefined) {
        text += item.str;
      } else {
        text += '\n' + item.str;
      }
      lastY = item.transform[5];
    }
    return text + '\f';
  });
}

/**
 * Extrai texto por página de um arquivo PDF.
 */
async function extractPdfTextNative(pdfBuffer: Buffer): Promise<{
  ok: boolean;
  pages: Array<{ pageNumber: number; text: string }>;
  totalPages: number;
  totalChars: number;
  isScanned: boolean;
  readingQuality: 'alta' | 'media' | 'baixa' | 'sem_camada_texto';
  error?: string;
}> {
  try {
    if (!pdfBuffer || pdfBuffer.length === 0) {
      return {
        ok: false,
        pages: [],
        totalPages: 0,
        totalChars: 0,
        isScanned: true,
        readingQuality: 'sem_camada_texto',
        error: 'Buffer de PDF vazio.',
      };
    }

    let pages: Array<{ pageNumber: number; text: string }> = [];
    let totalPages = 1;
    let totalChars = 0;

    if (typeof pdfParseModule?.PDFParse === 'function') {
      const parser = new pdfParseModule.PDFParse({ data: new Uint8Array(pdfBuffer) });
      try {
        const result = await parser.getText();
        const parsedPages = Array.isArray(result?.pages) ? result.pages : [];
        totalPages = Number(result?.total) || parsedPages.length || 1;
        if (parsedPages.length > 0) {
          for (let i = 0; i < parsedPages.length; i++) {
            const p = parsedPages[i];
            const pageNum = Number(p?.num) || i + 1;
            const pageContent = String(p?.text || '').trim();
            totalChars += pageContent.replace(/\s+/g, '').length;
            pages.push({ pageNumber: pageNum, text: pageContent });
          }
        } else {
          const fallbackText = String(result?.text || '').trim();
          totalChars += fallbackText.replace(/\s+/g, '').length;
          pages.push({ pageNumber: 1, text: fallbackText });
        }
      } finally {
        if (typeof parser.destroy === 'function') {
          await parser.destroy().catch(() => {});
        }
      }

      // Complemento seguro apenas para PDFs sintéticos pequenos não comprimidos quando pdf-parse extrair texto insuficiente
      if (totalChars < 20 && pdfBuffer.length <= 2 * 1024 * 1024) {
        const rawAscii = pdfBuffer.toString('utf-8');
        if (rawAscii.includes('Tj') && rawAscii.includes('/Page')) {
          const pageBlocks = rawAscii.split(/\/Page\b/);
          if (pageBlocks.length > 1) {
            const tjPages: Array<{ pageNumber: number; text: string }> = [];
            let tjChars = 0;
            for (let pIdx = 1; pIdx < pageBlocks.length; pIdx++) {
              const block = pageBlocks[pIdx];
              const matches = Array.from(block.matchAll(/\(([^)]+)\)\s*Tj/g)).map((m) => m[1]);
              const textStr = matches.join(' ').replace(/\\([\(\)\\])/g, '$1').trim();
              tjChars += textStr.replace(/\s+/g, '').length;
              tjPages.push({ pageNumber: pIdx, text: textStr });
            }
            if (tjChars > totalChars) {
              pages = tjPages;
              totalPages = tjPages.length;
              totalChars = tjChars;
            }
          }
        }
      }
    } else if (typeof pdfParseModule === 'function') {
      const data = await pdfParseModule(pdfBuffer, {
        pagerender: customPageRenderer,
      });

      const rawText = data.text || '';
      totalPages = data.numpages || 1;

      let rawPageTexts = rawText.split(/\f/);
      if (rawPageTexts.length < totalPages && rawText.includes('\n\n\n')) {
        rawPageTexts = rawText.split(/\n\n\n/);
      }

      for (let i = 0; i < totalPages; i++) {
        const pageNum = i + 1;
        const pageContent = (rawPageTexts[i] || rawPageTexts[0] || '').trim();
        totalChars += pageContent.replace(/\s+/g, '').length;
        pages.push({
          pageNumber: pageNum,
          text: pageContent,
        });
      }
    } else {
      throw new Error('Biblioteca pdf-parse incompatível no ambiente.');
    }

    const isScanned = totalChars < 20;
    const readingQuality = isScanned
      ? 'sem_camada_texto'
      : totalChars > 500
      ? 'alta'
      : totalChars > 150
      ? 'media'
      : 'baixa';

    return {
      ok: true,
      pages,
      totalPages,
      totalChars,
      isScanned,
      readingQuality,
    };
  } catch (err: any) {
    if (pdfBuffer.length <= 2 * 1024 * 1024) {
      try {
        const str = pdfBuffer.toString('utf-8');
        const pageBlocks = str.split(/\/Page\b/);
        if (pageBlocks.length > 1) {
          const pagesArr: Array<{ pageNumber: number; text: string }> = [];
          let totalChars = 0;
          for (let pIdx = 1; pIdx < pageBlocks.length; pIdx++) {
            const block = pageBlocks[pIdx];
            const matches = Array.from(block.matchAll(/\(([^)]+)\)\s*Tj/g)).map((m) => m[1]);
            const textStr = matches.join(' ').replace(/\\([\(\)\\])/g, '$1');
            totalChars += textStr.replace(/\s+/g, '').length;
            pagesArr.push({ pageNumber: pIdx, text: textStr });
          }
          if (pagesArr.length > 0 && totalChars >= 10) {
            return {
              ok: true,
              pages: pagesArr,
              totalPages: pagesArr.length,
              totalChars,
              isScanned: false,
              readingQuality: 'alta',
            };
          }
        }
      } catch (fbErr: any) {
        /* fallback */
      }
    }

    return {
      ok: false,
      pages: [],
      totalPages: 0,
      totalChars: 0,
      isScanned: true,
      readingQuality: 'sem_camada_texto',
      error: `Erro ao extrair texto do PDF: ${err?.message || err}`,
    };
  }
}

/** Processa PDF ou XLSX localmente, preservando referências de origem. */
export async function extractPdfTextByPages(pdfBuffer: Buffer, fileName = ''): ReturnType<typeof extractPdfTextNative> {
  if (isSpreadsheet(fileName)) {
    try {
      return await extractSpreadsheet(pdfBuffer);
    } catch (error) {
      return { ok: false, pages: [], totalPages: 0, totalChars: 0, isScanned: false, readingQuality: 'baixa' as const, error: `Falha na leitura da planilha: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  const native = await extractPdfTextNative(pdfBuffer);
  return completePdfWithLocalOcr(pdfBuffer, native);
}

/**
 * Fragmenta o texto das páginas em trechos pesquisáveis de tamanho controlado.
 */
export function chunkPageText(
  pages: Array<{ pageNumber: number; text: string }>,
  chunkSize: number = 400
): Array<{ pageNumber: number; chunkIndex: number; content: string }> {
  const chunks: Array<{ pageNumber: number; chunkIndex: number; content: string }> = [];

  for (const page of pages) {
    const text = page.text.trim();
    if (!text) continue;

    if (text.length <= chunkSize) {
      chunks.push({
        pageNumber: page.pageNumber,
        chunkIndex: chunks.filter((c) => c.pageNumber === page.pageNumber).length,
        content: text,
      });
      continue;
    }

    const lines = text.split(/(?<=\.|\n|\;)\s+/);
    let currentChunk = '';
    let pageChunkIdx = 0;

    for (const line of lines) {
      if ((currentChunk + ' ' + line).length > chunkSize && currentChunk.length > 50) {
        chunks.push({
          pageNumber: page.pageNumber,
          chunkIndex: pageChunkIdx++,
          content: currentChunk.trim(),
        });
        currentChunk = line;
      } else {
        currentChunk = currentChunk ? `${currentChunk} ${line}` : line;
      }
    }

    if (currentChunk.trim().length > 0) {
      chunks.push({
        pageNumber: page.pageNumber,
        chunkIndex: pageChunkIdx++,
        content: currentChunk.trim(),
      });
    }
  }

  return chunks;
}

// ----------------------------------------------------------------------------
// PIPELINE DE INDEXAÇÃO DOCUMENTAL (PUBLICAÇÃO ATÔMICA & PERSISTENTE)
// ----------------------------------------------------------------------------

export async function indexDocument(params: {
  condoId: string;
  documentId: string;
  driveFileId: string;
  driveFileName: string;
  category: string;
  pdfBuffer: Buffer;
  workerId?: string;
  supabaseAdmin?: any;
  forceReindex?: boolean;
}): Promise<{
  ok: boolean;
  documentId: string;
  status: 'indexed' | 'sem_camada_texto' | 'tamanho_excedido' | 'erro_extracao' | 'nao_indexavel' | 'feature_not_configured';
  totalPages: number;
  totalChunks: number;
  totalChars: number;
  version: number;
  message: string;
  skippedUnchanged?: boolean;
}> {
  const {
    condoId,
    documentId,
    driveFileId,
    driveFileName,
    category,
    pdfBuffer,
    workerId = `worker_${process.pid}`,
    supabaseAdmin,
    forceReindex = false,
  } = params;
  const nowStr = new Date().toISOString();

  // Se não houver cliente Supabase, executa em modo de teste isolado
  if (!supabaseAdmin) {
    return indexDocumentTestMode(params);
  }

  // 1. Validação de Tamanho (Limite Operacional de 100 MB)
  if (pdfBuffer && pdfBuffer.length > MAX_FILE_SIZE_BYTES) {
    const sizeMb = (pdfBuffer.length / (1024 * 1024)).toFixed(1);
    const msg = `O arquivo PDF possui ${sizeMb} MB, excedendo o limite operacional de 100 MB da Triverus. A análise não pode ser realizada de forma parcial para evitar interpretações incompletas.`;

    const statusRecord = {
      document_id: documentId,
      condo_id: condoId,
      drive_file_id: driveFileId,
      drive_file_name: driveFileName,
      category,
      indexing_status: 'tamanho_excedido',
      indexing_version: 1,
      active_version: 0,
      total_pages: 0,
      total_chunks: 0,
      total_chars: pdfBuffer.length,
      retry_count: 0,
      max_retries: 3,
      last_error: msg,
      locked_at: null,
      locked_by: null,
      last_indexed_at: nowStr,
      updated_at: nowStr,
    };

    try {
      await supabaseAdmin.from('auditoria_documentos_status').upsert(statusRecord);
    } catch (e: any) {
      console.warn('[Indexation] Falha ao atualizar auditoria_documentos_status:', e?.message);
    }

    return {
      ok: false,
      documentId,
      status: 'tamanho_excedido',
      totalPages: 0,
      totalChunks: 0,
      totalChars: pdfBuffer.length,
      version: 1,
      message: msg,
    };
  }

  const fileHash = pdfBuffer ? crypto.createHash('sha256').update(pdfBuffer).digest('hex') : null;

  // 2. Leitura da versão atual e reserva da trava pelo workerId
  let activeVersion = 0;
  let nextVersion = 1;
  let currentStatus: any = null;

  try {
    const { data: statusData, error: statusErr } = await supabaseAdmin
      .from('auditoria_documentos_status')
      .select('*')
      .eq('document_id', documentId)
      .maybeSingle();

    if (statusErr && (statusErr.code === '42P01' || statusErr.message?.includes('does not exist'))) {
      return {
        ok: false,
        documentId,
        status: 'feature_not_configured',
        totalPages: 0,
        totalChunks: 0,
        totalChars: 0,
        version: 0,
        message: 'A busca no acervo documental exige a aplicação da migração de banco de dados no Supabase (tabelas auditoria_documentos_index e auditoria_documentos_status pendentes de criação).',
      };
    }

    currentStatus = statusData || null;

    if (currentStatus) {
      activeVersion = currentStatus.active_version || 0;
      nextVersion = Math.max(currentStatus.indexing_version || 0, activeVersion) + 1;
    }

    // Se já está indexado com o mesmo hash SHA-256 e sem solicitação de força bruta, evita duplicação/reprocessamento desnecessário
    if (!forceReindex && fileHash && currentStatus && activeVersion > 0 && (currentStatus.total_chunks || 0) > 0) {
      try {
        const { data: existingSample } = await supabaseAdmin
          .from('auditoria_documentos_index')
          .select('file_hash')
          .eq('document_id', documentId)
          .eq('indexing_version', activeVersion)
          .limit(1);

        if (Array.isArray(existingSample) && existingSample[0]?.file_hash === fileHash) {
          await supabaseAdmin
            .from('auditoria_documentos_status')
            .update({
              indexing_status: 'indexed',
              drive_file_name: driveFileName,
              category,
              last_error: null,
              locked_at: null,
              locked_by: null,
              retry_count: 0,
              updated_at: nowStr,
            })
            .eq('document_id', documentId);

          return {
            ok: true,
            documentId,
            status: 'indexed',
            totalPages: currentStatus.total_pages || 0,
            totalChunks: currentStatus.total_chunks || 0,
            totalChars: currentStatus.total_chars || 0,
            version: activeVersion,
            skippedUnchanged: true,
            message: `Documento "${driveFileName}" já possui versão ativa idêntica no índice (v${activeVersion}).`,
          };
        }
      } catch {
        // Prossegue para indexação completa se consulta de hash falhar
      }
    }

    // Sinaliza início de indexação da nova versão registrando workerId
    await supabaseAdmin.from('auditoria_documentos_status').upsert({
      document_id: documentId,
      condo_id: condoId,
      drive_file_id: driveFileId,
      drive_file_name: driveFileName,
      category,
      indexing_status: 'indexing',
      indexing_version: nextVersion,
      active_version: activeVersion,
      retry_count: currentStatus?.retry_count ?? 0,
      max_retries: currentStatus?.max_retries ?? 3,
      locked_at: nowStr,
      locked_by: workerId,
      updated_at: nowStr,
    });
  } catch (e: any) {
    console.warn('[Indexation] Erro ao consultar estado do documento:', e?.message);
  }

  // 3. Extração local do texto por páginas
  const extraction = await extractPdfTextByPages(pdfBuffer, driveFileName);
  if (!extraction.ok || extraction.isScanned || extraction.readingQuality === 'sem_camada_texto') {
    const isNoText = extraction.readingQuality === 'sem_camada_texto' || extraction.isScanned;
    const finalStatus = isNoText ? 'sem_camada_texto' : 'erro_extracao';
    const msg = isNoText
      ? `O documento PDF "${driveFileName}" é digitalizado (imagem) ou não possui camada de texto selecionável. A extração local não encontrou texto útil; confira a qualidade do original.`
      : (extraction.error || 'Erro ao extrair texto do documento.');

    try {
      await supabaseAdmin.from('auditoria_documentos_status').upsert({
        document_id: documentId,
        condo_id: condoId,
        drive_file_id: driveFileId,
        drive_file_name: driveFileName,
        category,
        indexing_status: finalStatus,
        indexing_version: nextVersion,
        active_version: activeVersion, // Mantém a versão anterior ativa se houver
        total_pages: isNoText ? extraction.totalPages || 0 : 0,
        total_chunks: activeVersion > 0 ? (currentStatus?.total_chunks || 0) : 0,
        total_chars: extraction.totalChars || 0,
        retry_count: isNoText ? 0 : (currentStatus?.retry_count ?? 0),
        max_retries: currentStatus?.max_retries ?? 3,
        last_error: msg,
        locked_at: null,
        locked_by: null,
        updated_at: nowStr,
      });
    } catch (e: any) {}

    return {
      ok: false,
      documentId,
      status: finalStatus,
      totalPages: isNoText ? extraction.totalPages || 0 : 0,
      totalChunks: 0,
      totalChars: extraction.totalChars || 0,
      version: nextVersion,
      message: msg,
    };
  }

  // 4. Fragmentação (Chunking) e Inserção em lotes da Nova Versão
  const pageChunks = chunkPageText(extraction.pages);
  if (pageChunks.length === 0) {
    const msg = `O documento PDF "${driveFileName}" não produziu trechos textuais extraíveis (sem camada de texto útil).`;
    try {
      await supabaseAdmin.from('auditoria_documentos_status').upsert({
        document_id: documentId,
        condo_id: condoId,
        drive_file_id: driveFileId,
        drive_file_name: driveFileName,
        category,
        indexing_status: 'sem_camada_texto',
        indexing_version: nextVersion,
        active_version: activeVersion,
        total_pages: extraction.totalPages || 0,
        total_chunks: activeVersion > 0 ? (currentStatus?.total_chunks || 0) : 0,
        total_chars: extraction.totalChars || 0,
        retry_count: 0,
        max_retries: currentStatus?.max_retries ?? 3,
        last_error: msg,
        locked_at: null,
        locked_by: null,
        updated_at: nowStr,
      });
    } catch {}

    return {
      ok: false,
      documentId,
      status: 'sem_camada_texto',
      totalPages: extraction.totalPages || 0,
      totalChunks: 0,
      totalChars: extraction.totalChars || 0,
      version: nextVersion,
      message: msg,
    };
  }

  const newChunks: any[] = [];

  for (let i = 0; i < pageChunks.length; i++) {
    const item = pageChunks[i];
    const cleanContent = removeAccents(item.content).toLowerCase();

    newChunks.push({
      condo_id: condoId,
      document_id: documentId,
      drive_file_id: driveFileId,
      drive_file_name: driveFileName,
      category: category.toLowerCase(),
      page_number: item.pageNumber,
      chunk_index: item.chunkIndex,
      content: item.content,
      content_clean: cleanContent,
      char_count: item.content.length,
      word_count: item.content.split(/\s+/).length,
      indexing_status: 'indexed',
      indexing_version: nextVersion,
      file_hash: fileHash,
      created_at: nowStr,
      updated_at: nowStr,
    });
  }

  const expectedPagesForPublish = extraction.totalPages;

  try {
    // Limpeza preventiva de eventuais sobras incompletas da mesma nextVersion antes de inserir
    await supabaseAdmin
      .from('auditoria_documentos_index')
      .delete()
      .eq('document_id', documentId)
      .eq('indexing_version', nextVersion);

    // Insere os trechos em lotes controlados (200 por requisição) para controlar memória e payload
    const INSERT_BATCH_SIZE = 200;
    for (let offset = 0; offset < newChunks.length; offset += INSERT_BATCH_SIZE) {
      const batch = newChunks.slice(offset, offset + INSERT_BATCH_SIZE);
      const { error: insertErr } = await supabaseAdmin.from('auditoria_documentos_index').insert(batch);
      if (insertErr) {
        throw new Error(`Falha ao salvar trechos no Supabase: ${insertErr.message}`);
      }
    }

    // 5. Publicação Atômica Estrita via Stored Procedure Segura no Supabase
    const { error: rpcErr } = await supabaseAdmin.rpc('publish_auditoria_document_index_version', {
      p_document_id: documentId,
      p_condo_id: condoId,
      p_new_version: nextVersion,
      p_expected_chunks: newChunks.length,
      p_expected_pages: expectedPagesForPublish,
      p_expected_chars: extraction.totalChars,
      p_worker_id: workerId,
    });

    if (rpcErr) {
      throw new Error(`Falha na publicação atômica via RPC publish_auditoria_document_index_version: ${rpcErr.message}`);
    }

    // Garante reset de retry_count após publicação bem-sucedida
    try {
      await supabaseAdmin
        .from('auditoria_documentos_status')
        .update({ retry_count: 0, last_error: null, updated_at: new Date().toISOString() })
        .eq('document_id', documentId);
    } catch {}

    return {
      ok: true,
      documentId,
      status: 'indexed',
      totalPages: extraction.totalPages,
      totalChunks: newChunks.length,
      totalChars: extraction.totalChars,
      version: nextVersion,
      message: `Documento "${driveFileName}" indexado com sucesso no Supabase (${extraction.totalPages} pág, ${newChunks.length} trechos).`,
    };
  } catch (err: any) {
    console.error('[Indexation] Erro durante a publicação da nova versão:', err?.message);

    // Remove chunks incompletos da versão que falhou
    try {
      await supabaseAdmin
        .from('auditoria_documentos_index')
        .delete()
        .eq('document_id', documentId)
        .eq('indexing_version', nextVersion);

      await supabaseAdmin.from('auditoria_documentos_status').upsert({
        document_id: documentId,
        condo_id: condoId,
        drive_file_id: driveFileId,
        drive_file_name: driveFileName,
        category,
        indexing_status: 'erro_extracao',
        indexing_version: nextVersion,
        active_version: activeVersion, // Mantém a versão anterior publicada intacta
        retry_count: currentStatus?.retry_count ?? 0,
        max_retries: currentStatus?.max_retries ?? 3,
        last_error: err?.message || 'Erro durante gravação da indexação.',
        locked_at: null,
        locked_by: null,
        updated_at: nowStr,
      });
    } catch (e: any) {}

    return {
      ok: false,
      documentId,
      status: 'erro_extracao',
      totalPages: 0,
      totalChunks: 0,
      totalChars: 0,
      version: activeVersion,
      message: `Erro na publicação da indexação: ${err?.message || err}`,
    };
  }
}

/**
 * Modo de teste isolado para suítes unitárias sem banco Supabase remoto.
 */
function indexDocumentTestMode(params: any) {
  const { condoId, documentId, driveFileId, driveFileName, category, pdfBuffer } = params;
  const nowStr = new Date().toISOString();

  if (pdfBuffer && pdfBuffer.length > MAX_FILE_SIZE_BYTES) {
    const sizeMb = (pdfBuffer.length / (1024 * 1024)).toFixed(1);
    const msg = `O arquivo PDF possui ${sizeMb} MB, excedendo o limite operacional de 100 MB da Triverus. A análise não pode ser realizada de forma parcial para evitar interpretações incompletas.`;
    testModeStatus.set(documentId, {
      document_id: documentId,
      condo_id: condoId,
      drive_file_id: driveFileId,
      drive_file_name: driveFileName,
      category,
      indexing_status: 'tamanho_excedido',
      indexing_version: 1,
      active_version: 0,
      total_pages: 0,
      total_chunks: 0,
      total_chars: pdfBuffer.length,
      retry_count: 0,
      max_retries: 3,
      last_error: msg,
      last_indexed_at: nowStr,
      created_at: nowStr,
      updated_at: nowStr,
    });
    return Promise.resolve({
      ok: false,
      documentId,
      status: 'tamanho_excedido' as const,
      totalPages: 0,
      totalChunks: 0,
      totalChars: pdfBuffer.length,
      version: 1,
      message: msg,
    });
  }

  return extractPdfTextByPages(pdfBuffer, driveFileName).then((extraction) => {
    if (!extraction.ok || extraction.isScanned || extraction.readingQuality === 'sem_camada_texto') {
      const isNoText = extraction.readingQuality === 'sem_camada_texto' || extraction.isScanned;
      const finalStatus = isNoText ? ('sem_camada_texto' as const) : ('erro_extracao' as const);
      const msg = isNoText
        ? `O documento PDF "${driveFileName}" é digitalizado (imagem) ou não possui camada de texto selecionável. A extração local não encontrou texto útil; confira a qualidade do original.`
        : (extraction.error || 'Erro ao extrair texto do documento.');

      testModeStatus.set(documentId, {
        document_id: documentId,
        condo_id: condoId,
        drive_file_id: driveFileId,
        drive_file_name: driveFileName,
        category,
        indexing_status: finalStatus,
        indexing_version: 1,
        active_version: 0,
        total_pages: 0,
        total_chunks: 0,
        total_chars: 0,
        retry_count: 0,
        max_retries: 3,
        last_error: msg,
        last_indexed_at: nowStr,
        created_at: nowStr,
        updated_at: nowStr,
      });

      return {
        ok: false,
        documentId,
        status: finalStatus,
        totalPages: 0,
        totalChunks: 0,
        totalChars: 0,
        version: 1,
        message: msg,
      };
    }

    const existingStatus = testModeStatus.get(documentId);
    const nextVersion = (existingStatus?.indexing_version || 0) + 1;

    for (const [chunkId, chunk] of Array.from(testModeIndex.entries())) {
      if (chunk.document_id === documentId) {
        testModeIndex.delete(chunkId);
      }
    }

    const pageChunks = chunkPageText(extraction.pages);
    const newChunks: DocumentChunk[] = [];

    for (let i = 0; i < pageChunks.length; i++) {
      const item = pageChunks[i];
      const chunkId = `idx_${documentId}_p${item.pageNumber}_c${item.chunkIndex}_v${nextVersion}`;
      const cleanContent = removeAccents(item.content).toLowerCase();

      const chunkObj: DocumentChunk = {
        id: chunkId,
        condo_id: condoId,
        document_id: documentId,
        drive_file_id: driveFileId,
        drive_file_name: driveFileName,
        category: category.toLowerCase(),
        page_number: item.pageNumber,
        chunk_index: item.chunkIndex,
        content: item.content,
        content_clean: cleanContent,
        char_count: item.content.length,
        word_count: item.content.split(/\s+/).length,
        indexing_status: 'indexed',
        indexing_version: nextVersion,
        created_at: nowStr,
        updated_at: nowStr,
      };

      testModeIndex.set(chunkId, chunkObj);
      newChunks.push(chunkObj);
    }

    const finalStatus: DocumentIndexStatus = {
      document_id: documentId,
      condo_id: condoId,
      drive_file_id: driveFileId,
      drive_file_name: driveFileName,
      category,
      indexing_status: 'indexed',
      indexing_version: nextVersion,
      active_version: nextVersion,
      total_pages: extraction.totalPages,
      total_chunks: newChunks.length,
      total_chars: extraction.totalChars,
      retry_count: 0,
      max_retries: 3,
      last_indexed_at: nowStr,
      created_at: existingStatus?.created_at || nowStr,
      updated_at: nowStr,
    };

    testModeStatus.set(documentId, finalStatus);

    return {
      ok: true,
      documentId,
      status: 'indexed' as const,
      totalPages: extraction.totalPages,
      totalChunks: newChunks.length,
      totalChars: extraction.totalChars,
      version: nextVersion,
      message: `Documento "${driveFileName}" indexado em modo de teste.`,
    };
  });
}

/**
 * Remove o índice do documento quando desvinculado.
 */
export async function removeDocumentIndex(
  documentId: string,
  supabaseAdmin?: any
): Promise<{ ok: boolean; removedChunks: number }> {
  let count = 0;

  for (const [chunkId, chunk] of Array.from(testModeIndex.entries())) {
    if (chunk.document_id === documentId) {
      testModeIndex.delete(chunkId);
      count++;
    }
  }
  testModeStatus.delete(documentId);

  if (supabaseAdmin) {
    try {
      const { data } = await supabaseAdmin
        .from('auditoria_documentos_index')
        .delete()
        .eq('document_id', documentId)
        .select('id');

      if (Array.isArray(data)) count = data.length;

      await supabaseAdmin.from('auditoria_documentos_status').delete().eq('document_id', documentId);
    } catch (err: any) {
      /* noop */
    }
  }

  return { ok: true, removedChunks: count };
}

/**
 * Enfileira de forma persistente e idempotente um documento vinculado na tabela auditoria_documentos_status.
 * Nunca cria registros duplicados nem rebaixa documentos já indexados sem necessidade.
 */
export async function enqueueDocumentForIndexing(
  supabaseAdmin: any,
  doc: {
    id: string;
    condo_id: string;
    drive_file_id: string;
    drive_file_name: string;
    category: string;
  },
  options: { forceReindex?: boolean; documentModified?: boolean } = {}
): Promise<{
  ok: boolean;
  action: 'enqueued' | 'requeued' | 'preserved' | 'skipped' | 'feature_not_configured' | 'error';
  indexing_status?: string;
  message?: string;
}> {
  if (!supabaseAdmin || !doc?.id || !doc?.condo_id || !doc?.drive_file_id) {
    return { ok: false, action: 'skipped', message: 'Dados insuficientes para enfileirar documento.' };
  }

  const nowStr = new Date().toISOString();
  const cleanCategory = String(doc.category || 'auditoria').trim().toLowerCase();
  const cleanName = String(doc.drive_file_name || 'Documento PDF').trim();

  try {
    const { data: existing, error: lookupErr } = await supabaseAdmin
      .from('auditoria_documentos_status')
      .select('*')
      .eq('document_id', doc.id)
      .maybeSingle();

    if (lookupErr) {
      if (lookupErr.code === '42P01' || String(lookupErr.message || '').includes('does not exist')) {
        return {
          ok: false,
          action: 'feature_not_configured',
          message: 'Tabela auditoria_documentos_status ainda não aplicada no Supabase.',
        };
      }
      return { ok: false, action: 'error', message: lookupErr.message };
    }

    if (!existing) {
      const insertRow = {
        document_id: doc.id,
        condo_id: doc.condo_id,
        drive_file_id: doc.drive_file_id,
        drive_file_name: cleanName,
        category: cleanCategory,
        indexing_status: 'pending',
        indexing_version: 1,
        active_version: 0,
        total_pages: 0,
        total_chunks: 0,
        total_chars: 0,
        retry_count: 0,
        max_retries: 3,
        last_error: null,
        locked_at: null,
        locked_by: null,
        created_at: nowStr,
        updated_at: nowStr,
      };
      const { error: insertErr } = await supabaseAdmin.from('auditoria_documentos_status').insert(insertRow);
      if (insertErr) {
        return { ok: false, action: 'error', message: insertErr.message };
      }
      return { ok: true, action: 'enqueued', indexing_status: 'pending' };
    }

    const driveFileChanged = String(existing.drive_file_id || '') !== String(doc.drive_file_id || '');
    const shouldRequeue = Boolean(options.forceReindex || options.documentModified || driveFileChanged || ['sem_camada_texto', 'tamanho_excedido'].includes(existing.indexing_status));

    if (shouldRequeue) {
      const { error: updErr } = await supabaseAdmin
        .from('auditoria_documentos_status')
        .update({
          drive_file_id: doc.drive_file_id,
          drive_file_name: cleanName,
          category: cleanCategory,
          indexing_status: 'pending',
          retry_count: 0,
          last_error: null,
          locked_at: null,
          locked_by: null,
          updated_at: nowStr,
        })
        .eq('document_id', doc.id);
      if (updErr) {
        return { ok: false, action: 'error', message: updErr.message };
      }
      return { ok: true, action: 'requeued', indexing_status: 'pending' };
    }

    // Atualiza apenas metadados de exibição se alterados, preservando estado/versão existentes
    if (existing.drive_file_name !== cleanName || existing.category !== cleanCategory) {
      await supabaseAdmin
        .from('auditoria_documentos_status')
        .update({
          drive_file_name: cleanName,
          category: cleanCategory,
          updated_at: nowStr,
        })
        .eq('document_id', doc.id);
    }

    return { ok: true, action: 'preserved', indexing_status: existing.indexing_status };
  } catch (err: any) {
    return { ok: false, action: 'error', message: err?.message || String(err) };
  }
}

/**
 * Reconcilia de forma controlada documentos já vinculados em auditoria_documentos
 * que não possuem registro correspondente em auditoria_documentos_status.
 */
export async function reconcileUnindexedDocuments(
  supabaseAdmin: any,
  options: {
    condoId?: string;
    category?: string;
    limit?: number;
    dryRun?: boolean;
    includeFailedForRetry?: boolean;
  } = {}
): Promise<{
  ok: boolean;
  error?: string;
  message?: string;
  scannedCount: number;
  missingStatusCount: number;
  enqueuedCount: number;
  alreadyTrackedCount: number;
  enqueuedDocumentIds: string[];
}> {
  if (!supabaseAdmin) {
    return {
      ok: false,
      error: 'supabase_not_configured',
      message: 'Supabase Admin indisponível para reconciliação.',
      scannedCount: 0,
      missingStatusCount: 0,
      enqueuedCount: 0,
      alreadyTrackedCount: 0,
      enqueuedDocumentIds: [],
    };
  }

  const limit = Math.min(Math.max(Number(options.limit || 50), 1), 200);
  const dryRun = Boolean(options.dryRun);
  const condoId = options.condoId ? String(options.condoId).trim() : '';
  const category = options.category ? String(options.category).trim() : '';

  try {
    let docsQuery = supabaseAdmin
      .from('auditoria_documentos')
      .select('id, condo_id, category, drive_file_id, drive_file_name');
    if (condoId) docsQuery = docsQuery.eq('condo_id', condoId);

    const { data: rawDocs, error: docsErr } = await docsQuery;
    if (docsErr) {
      return {
        ok: false,
        error: 'database_error',
        message: `Falha ao consultar documentos vinculados: ${docsErr.message}`,
        scannedCount: 0,
        missingStatusCount: 0,
        enqueuedCount: 0,
        alreadyTrackedCount: 0,
        enqueuedDocumentIds: [],
      };
    }

    let docs = Array.isArray(rawDocs) ? rawDocs : [];
    if (category) {
      docs = docs.filter((d: any) => categoriesMatch(d.category, category));
    }

    let statusQuery = supabaseAdmin
      .from('auditoria_documentos_status')
      .select('document_id, drive_file_id, indexing_status');
    if (condoId) statusQuery = statusQuery.eq('condo_id', condoId);

    const { data: rawStatuses, error: statusErr } = await statusQuery;
    if (statusErr) {
      if (statusErr.code === '42P01' || String(statusErr.message || '').includes('does not exist')) {
        return {
          ok: false,
          error: 'feature_not_configured',
          message: 'Tabelas auditoria_documentos_status/auditoria_documentos_index pendentes de criação no Supabase.',
          scannedCount: docs.length,
          missingStatusCount: docs.length,
          enqueuedCount: 0,
          alreadyTrackedCount: 0,
          enqueuedDocumentIds: [],
        };
      }
      return {
        ok: false,
        error: 'database_error',
        message: `Falha ao consultar auditoria_documentos_status: ${statusErr.message}`,
        scannedCount: docs.length,
        missingStatusCount: 0,
        enqueuedCount: 0,
        alreadyTrackedCount: 0,
        enqueuedDocumentIds: [],
      };
    }

    const statusByDocId = new Map<string, any>();
    for (const s of Array.isArray(rawStatuses) ? rawStatuses : []) {
      if (s?.document_id) statusByDocId.set(s.document_id, s);
    }

    let missingStatusCount = 0;
    let enqueuedCount = 0;
    let alreadyTrackedCount = 0;
    const enqueuedDocumentIds: string[] = [];

    for (const doc of docs) {
      const existing = statusByDocId.get(doc.id);
      const isMissing = !existing;
      const shouldRetryFailed = Boolean(options.includeFailedForRetry && existing?.indexing_status === 'erro_extracao');

      if (!isMissing && !shouldRetryFailed) {
        alreadyTrackedCount++;
        continue;
      }

      if (isMissing) missingStatusCount++;

      if (enqueuedCount >= limit) continue;

      if (dryRun) {
        enqueuedCount++;
        enqueuedDocumentIds.push(doc.id);
        continue;
      }

      const enq = await enqueueDocumentForIndexing(supabaseAdmin, doc, {
        forceReindex: shouldRetryFailed,
      });
      if (enq.ok && (enq.action === 'enqueued' || enq.action === 'requeued')) {
        enqueuedCount++;
        enqueuedDocumentIds.push(doc.id);
      }
    }

    return {
      ok: true,
      scannedCount: docs.length,
      missingStatusCount,
      enqueuedCount,
      alreadyTrackedCount,
      enqueuedDocumentIds,
    };
  } catch (err: any) {
    return {
      ok: false,
      error: 'database_error',
      message: err?.message || String(err),
      scannedCount: 0,
      missingStatusCount: 0,
      enqueuedCount: 0,
      alreadyTrackedCount: 0,
      enqueuedDocumentIds: [],
    };
  }
}

// ----------------------------------------------------------------------------
// HELPERS DE ISOLAMENTO, CATEGORIA CANÔNICA E STATUS DE INDEXAÇÃO
// ----------------------------------------------------------------------------

const INDEX_CATEGORY_ALIAS_GROUPS: string[][] = [
  ['convencao', 'convencao_condominio'],
  ['regimento_interno', 'regulamento_interno', 'regimento'],
  ['atas_assembleias', 'ata_assembleia', 'atas'],
  ['pastas_prestacao_contas', 'prestacao_contas', 'balancetes', 'pastas_contas', 'pasta_prestacao_contas'],
  ['extratos_bancarios', 'extratos', 'extrato_bancario', 'banco'],
  ['previsao_orcamentaria', 'orcamento', 'previsao_orcamento'],
  ['contratos_fornecedores', 'contratos', 'contrato_fornecedores'],
  ['inadimplencia', 'inadimplentes', 'inadimplente', 'cobranca'],
];

export function getCategoryAliases(category?: string | null): Set<string> {
  const norm = removeAccents(String(category || '').trim()).toLowerCase();
  const out = new Set<string>();
  if (!norm) return out;
  out.add(norm);
  for (const group of INDEX_CATEGORY_ALIAS_GROUPS) {
    if (group.includes(norm)) {
      for (const alias of group) out.add(alias);
    }
  }
  return out;
}

export function categoriesMatch(rowCategory?: string | null, filterCategory?: string | null): boolean {
  if (!filterCategory || !filterCategory.trim()) return true;
  const rowNorm = removeAccents(String(rowCategory || '').trim()).toLowerCase();
  if (!rowNorm) return false;
  return getCategoryAliases(filterCategory).has(rowNorm);
}

function hasAuditoriaAccess(userAuth: any): boolean {
  if (!userAuth || !userAuth.isActive) return false;
  if (userAuth.isAdmin) return true;
  return Boolean(userAuth.userPermissions?.can_access_auditoria || userAuth.userPermissions?.can_manage_auditoria);
}

function isUuidString(val: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);
}

function sanitizeSearchToken(val: string): string {
  return String(val || '').replace(/[%_,()]/g, ' ').trim();
}

export async function resolveAuthorizedCondoForAudit(
  supabaseAdmin: any,
  condoRef: string,
  userAuth: any
): Promise<{ ok: true; id: string; name: string } | { ok: false; error: string; message: string }> {
  const trimmed = String(condoRef || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'condo_not_found', message: 'Condomínio não informado.' };
  }

  let matchedLead: any = null;
  if (isUuidString(trimmed)) {
    const { data, error } = await supabaseAdmin
      .from('leads')
      .select('id, name, responsible_user_id')
      .eq('id', trimmed)
      .maybeSingle();
    if (error) {
      return {
        ok: false,
        error: 'database_error',
        message: `Falha ao validar condomínio no CRM: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    matchedLead = data;
  } else {
    const safeTerm = sanitizeSearchToken(trimmed);
    const { data: exactIdMatch, error: exactErr } = await supabaseAdmin
      .from('leads')
      .select('id, name, responsible_user_id')
      .eq('id', trimmed)
      .maybeSingle();

    if (exactErr) {
      return {
        ok: false,
        error: 'database_error',
        message: `Falha ao validar condomínio no CRM: ${exactErr.message}`,
      };
    }

    if (exactIdMatch) {
      matchedLead = exactIdMatch;
    } else if (safeTerm) {
      const { data: nameMatches, error: nameErr } = await supabaseAdmin
        .from('leads')
        .select('id, name, responsible_user_id')
        .ilike('name', `%${safeTerm}%`)
        .limit(10);
      if (nameErr) {
        return {
          ok: false,
          error: 'database_error',
          message: `Falha ao buscar condomínio no CRM: ${nameErr.message}`,
        };
      }
      const list = Array.isArray(nameMatches) ? nameMatches : [];
      const normRef = removeAccents(safeTerm).toLowerCase();
      matchedLead =
        list.find((l: any) => removeAccents(l.name || '').toLowerCase() === normRef) ||
        list[0] ||
        null;
    }
  }

  if (!matchedLead) {
    return {
      ok: false,
      error: 'condo_not_found',
      message: `Condomínio "${trimmed}" não localizado no CRM.`,
    };
  }

  if (!userAuth.isAdmin && 'responsible_user_id' in matchedLead && matchedLead.responsible_user_id !== userAuth.userId) {
    return {
      ok: false,
      error: 'permission_denied',
      message: 'Acesso negado: você não tem permissão para consultar documentos de um condomínio sob responsabilidade de outro usuário.',
    };
  }

  return { ok: true, id: matchedLead.id, name: matchedLead.name };
}

export async function listAuthorizedCondoIdsForAudit(supabaseAdmin: any, userAuth: any): Promise<string[] | null> {
  if (userAuth.isAdmin) return null; // Admin accesses all condos
  const { data: leadsList, error } = await supabaseAdmin
    .from('leads')
    .select('id, responsible_user_id');
  if (error) {
    throw new Error(`Falha ao listar condomínios autorizados no CRM: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!Array.isArray(leadsList)) return [];
  return leadsList
    .filter((l: any) => ('responsible_user_id' in l ? l.responsible_user_id === userAuth.userId : true))
    .map((l: any) => l.id);
}

async function inspectDocumentIndexStatusSupabase(params: {
  supabaseAdmin: any;
  condoIds: string[] | null;
  targetCondoId?: string | null;
  categoryFilter?: string;
  docFilter?: string;
}): Promise<{
  linkedCount: number;
  indexedCount: number;
  unindexedDocuments: UnindexedDocumentNotice[];
}> {
  const { supabaseAdmin, condoIds, targetCondoId, categoryFilter, docFilter } = params;
  let docsQuery = supabaseAdmin
    .from('auditoria_documentos')
    .select('id, condo_id, category, drive_file_id, drive_file_name');
  if (targetCondoId) docsQuery = docsQuery.eq('condo_id', targetCondoId);
  const { data: rawDocs, error: docsErr } = await docsQuery;
  if (docsErr) {
    throw new Error(`Falha ao consultar documentos vinculados na Auditoria: ${docsErr.message}`);
  }
  let docs: any[] = Array.isArray(rawDocs) ? rawDocs : [];

  if (condoIds !== null) {
    const allowedSet = new Set(condoIds);
    docs = docs.filter((d) => allowedSet.has(d.condo_id));
  }
  if (categoryFilter) {
    docs = docs.filter((d) => categoriesMatch(d.category, categoryFilter));
  }
  if (docFilter) {
    docs = docs.filter((d) => d.id === docFilter || d.drive_file_id === docFilter);
  }

  let statusRows: any[] = [];
  let statusQuery = supabaseAdmin
    .from('auditoria_documentos_status')
    .select('document_id, drive_file_id, indexing_status, active_version, total_chunks, last_error');
  if (targetCondoId) statusQuery = statusQuery.eq('condo_id', targetCondoId);
  const { data: sData, error: statusErr } = await statusQuery;
  if (statusErr && statusErr.code !== '42P01' && !String(statusErr.message || '').includes('does not exist')) {
    throw new Error(`Falha ao consultar status de indexação da Auditoria: ${statusErr.message}`);
  }
  if (Array.isArray(sData)) statusRows = sData;

    const statusByDocId = new Map<string, any>();
    const statusByDriveId = new Map<string, any>();
    for (const s of statusRows) {
      if (s?.document_id) statusByDocId.set(s.document_id, s);
      if (s?.drive_file_id) statusByDriveId.set(s.drive_file_id, s);
    }

    let indexedCount = 0;
    const unindexedDocuments: UnindexedDocumentNotice[] = [];

    for (const doc of docs) {
      const statusRow = statusByDocId.get(doc.id) || statusByDriveId.get(doc.drive_file_id) || null;
      const st = statusRow ? (statusRow.indexing_status || 'pending') : 'sem_registro_indexacao';
      if (st === 'indexed' && ((statusRow?.active_version || 0) > 0 || (statusRow?.total_chunks || 0) > 0)) {
        indexedCount++;
      } else {
        unindexedDocuments.push({
          document_id: doc.id,
          drive_file_id: doc.drive_file_id,
          drive_file_name: doc.drive_file_name || 'Documento sem nome',
          category: doc.category || categoryFilter || 'auditoria',
          indexing_status: st,
          last_error: statusRow?.last_error || null,
        });
      }
    }

  return {
    linkedCount: docs.length,
    indexedCount,
    unindexedDocuments,
  };
}

export function describeUnindexedStatusLabel(status: string): string {
  switch (status) {
    case 'sem_registro_indexacao':
      return 'vinculado sem registro na fila/índice (não enfileirado; leitura direta disponível via read_auditoria_documento)';
    case 'pending':
      return 'enfileirado para indexação (pending; leitura direta disponível via read_auditoria_documento)';
    case 'indexing':
      return 'em processo de indexação';
    case 'sem_camada_texto':
      return 'PDF digitalizado sem camada de texto extraível (requer OCR prévio)';
    case 'tamanho_excedido':
      return 'excede o limite operacional de 100 MB';
    case 'erro_extracao':
      return 'erro na extração/indexação textual';
    case 'nao_indexavel':
      return 'não indexável';
    default:
      return status;
  }
}

// ----------------------------------------------------------------------------
// BUSCA TEXTUAL E CONSULTA DE SEÇÕES (SEM FALLBACK DE PRODUÇÃO EM MEMÓRIA)
// ----------------------------------------------------------------------------

export async function searchDocumentContent(
  params: SearchDocumentContentParams,
  userAuth: any,
  supabaseAdmin?: any
): Promise<SearchDocumentContentResult> {
  // 1. Validação do Usuário e Permissão de Auditoria
  if (!userAuth || !userAuth.isActive) {
    return { ok: false, error: 'inactive_user', message: 'Acesso negado: conta inativa.' };
  }

  if (!hasAuditoriaAccess(userAuth)) {
    return {
      ok: false,
      error: 'permission_denied',
      message: 'Acesso restrito: seu perfil de usuário não possui permissão para consultar o índice da Auditoria.',
    };
  }

  const query = (params.query || '').trim();
  if (!query) {
    return { ok: false, error: 'empty_query', message: 'Informe um termo ou palavra-chave para a busca.' };
  }

  // Se não houver cliente Supabase, executa em modo de teste isolado
  if (!supabaseAdmin) {
    return searchDocumentContentTestMode(params, userAuth);
  }

  const normQuery = removeAccents(query).toLowerCase();
  const queryTerms = searchTerms(normQuery);

  const scopedCondoId = (userAuth.scopedCondoId || '').trim();
  const scopedCategory = (userAuth.scopedCategory || '').trim();

  const condoRef = (params.condoId || params.condoName || scopedCondoId || '').trim();
  const requestedCategory = (params.category || '').trim();
  if (scopedCategory && requestedCategory && !categoriesMatch(requestedCategory, scopedCategory)) {
    return {
      ok: false,
      error: 'permission_denied',
      message: `Escopo restrito à categoria ativa da Auditoria ("${scopedCategory}"). Não é permitido consultar outra categoria neste chat contextual.`,
    };
  }
  const effectiveCategory = requestedCategory || scopedCategory;
  const docFilter = (params.documentId || params.driveFileId || '').trim();
  const pageMin = params.pageMin ? Number(params.pageMin) : null;
  const pageMax = params.pageMax ? Number(params.pageMax) : null;
  const limit = Math.min(Math.max(Number(params.limit || 10), 1), 50);

  let targetCondoId: string | null = null;
  let targetCondoName: string | null = null;

  if (condoRef) {
    const resolved = await resolveAuthorizedCondoForAudit(supabaseAdmin, condoRef, userAuth);
    if (!resolved.ok) {
      if (resolved.error === 'permission_denied' || resolved.error === 'database_error') {
        return { ok: false, error: resolved.error, message: resolved.message };
      }
      return {
        ok: true,
        query,
        total: 0,
        results: [],
        index_state: 'no_documents',
        linked_documents_count: 0,
        indexed_documents_count: 0,
        unindexed_documents_count: 0,
        unindexed_documents: [],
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

    targetCondoId = resolved.id;
    targetCondoName = resolved.name;
  }

  try {
    const authorizedCondoIds = targetCondoId
      ? [targetCondoId]
      : await listAuthorizedCondoIdsForAudit(supabaseAdmin, userAuth);

    if (authorizedCondoIds !== null && authorizedCondoIds.length === 0) {
      return {
        ok: true,
        query,
        total: 0,
        results: [],
        index_state: 'no_documents',
        linked_documents_count: 0,
        indexed_documents_count: 0,
        unindexed_documents_count: 0,
        unindexed_documents: [],
        message: 'Nenhum condomínio sob sua responsabilidade foi encontrado para busca documental.',
      };
    }

    let qBuilder = supabaseAdmin.from('auditoria_documentos_index').select('*');
    if (targetCondoId) qBuilder = qBuilder.eq('condo_id', targetCondoId);
    if (pageMin !== null) qBuilder = qBuilder.gte('page_number', pageMin);
    if (pageMax !== null) qBuilder = qBuilder.lte('page_number', pageMax);

    const scoped = scopedCondoId && targetCondoId;
    const loaded = scoped
      ? await loadScopedChunks(supabaseAdmin, targetCondoId, effectiveCategory ? [...getCategoryAliases(effectiveCategory)] : null, docFilter, pageMin, pageMax, !scopedCategory)
      : await qBuilder;
    const { data, error } = loaded;

    if (error) {
      if (error.code === '42P01' || error.message?.includes('does not exist')) {
        return {
          ok: false,
          error: 'feature_not_configured',
          message: 'A busca no acervo documental exige a aplicação da migração de banco de dados no Supabase (tabelas auditoria_documentos_index e auditoria_documentos_status pendentes de criação).',
        };
      }
      return {
        ok: false,
        error: 'db_error',
        message: `Erro ao consultar banco de dados Supabase: ${error instanceof Error ? error.message : String(error)}`,
      };
    }

    const authorizedSet = authorizedCondoIds !== null ? new Set(authorizedCondoIds) : null;
    const candidates: DocumentChunk[] = (data || []).filter((chunk: DocumentChunk) => {
      if (authorizedSet && !authorizedSet.has(chunk.condo_id)) return false;
      if (effectiveCategory && !categoriesMatch(chunk.category, effectiveCategory)) return false;
      if (docFilter && chunk.document_id !== docFilter && chunk.drive_file_id !== docFilter) return false;
      return true;
    });

    const matchedResults: SearchResultItem[] = [];

    for (const chunk of candidates) {
      const chunkClean = chunk.content_clean || removeAccents(chunk.content).toLowerCase();
      let score = 0;

      if (chunkClean.includes(normQuery)) score += 100;

      for (const term of queryTerms) {
        if (chunkClean.includes(term)) score += 20;
      }

      if (score > 0) {
        matchedResults.push({
          condominio_id: chunk.condo_id,
          condominio_nome: targetCondoName || 'Condomínio Vinculado',
          documento_id: chunk.document_id,
          drive_file_id: chunk.drive_file_id,
          nome_arquivo: chunk.drive_file_name,
          categoria: chunk.category,
          pagina: chunk.page_number,
          chunk_index: chunk.chunk_index,
          trecho_original: chunk.content,
          relevancia: score,
          estado_indexacao: chunk.indexing_status || 'indexed',
          versao_indice: chunk.indexing_version || 1,
        });
      }
    }

    matchedResults.sort((a, b) => b.relevancia - a.relevancia);

    const statusInfo = await inspectDocumentIndexStatusSupabase({
      supabaseAdmin,
      condoIds: authorizedCondoIds,
      targetCondoId,
      categoryFilter: effectiveCategory,
      docFilter,
    });

    if (loaded.limited && !matchedResults.length) {
      return { ok: false, error: 'partial_search', message: 'Busca parcial. Refine por arquivo ou intervalo de páginas antes de concluir que a informação está ausente.' };
    }

    const indexedDocCount = Math.max(
      statusInfo.indexedCount,
      new Set(candidates.map((c) => c.document_id)).size
    );
    const linkedDocCount = Math.max(statusInfo.linkedCount, indexedDocCount + statusInfo.unindexedDocuments.length);

    if (matchedResults.length === 0) {
      if (candidates.length === 0) {
        if (statusInfo.unindexedDocuments.length > 0) {
          const descList = statusInfo.unindexedDocuments
            .map((u) => `"${u.drive_file_name}" (${describeUnindexedStatusLabel(u.indexing_status)})`)
            .join('; ');
          return {
            ok: true,
            query,
            total: 0,
            results: [],
            index_state: 'pending_or_unindexed',
            linked_documents_count: linkedDocCount,
            indexed_documents_count: 0,
            unindexed_documents_count: statusInfo.unindexedDocuments.length,
            unindexed_documents: statusInfo.unindexedDocuments,
            message: `Nenhum trecho pôde ser pesquisado no índice porque os documento(s) vinculado(s) ainda não estão indexados ou não possuem camada de texto extraível: ${descList}. Não é possível afirmar que a informação não existe no documento.`,
          };
        }
        return {
          ok: true,
          query,
          total: 0,
          results: [],
          index_state: 'no_documents',
          linked_documents_count: linkedDocCount,
          indexed_documents_count: 0,
          unindexed_documents_count: 0,
          unindexed_documents: [],
          message: 'Nenhum documento vinculado ou indexado foi encontrado para o condomínio e categoria informados.',
        };
      }

      const partialNotice =
        statusInfo.unindexedDocuments.length > 0
          ? ` Atenção: há também ${statusInfo.unindexedDocuments.length} documento(s) ainda não indexado(s) (${statusInfo.unindexedDocuments.map((u) => `"${u.drive_file_name}": ${describeUnindexedStatusLabel(u.indexing_status)}`).join('; ')}).`
          : '';
      return {
        ok: true,
        query,
        total: 0,
        results: [],
        index_state: statusInfo.unindexedDocuments.length > 0 ? 'pending_or_unindexed' : 'indexed_no_match',
        linked_documents_count: linkedDocCount,
        indexed_documents_count: indexedDocCount,
        unindexed_documents_count: statusInfo.unindexedDocuments.length,
        unindexed_documents: statusInfo.unindexedDocuments,
        message: `O termo "${query}" não foi encontrado nas páginas indexadas (${indexedDocCount} documento(s) indexado(s)).${partialNotice}`,
      };
    }

    return {
      ok: true,
      query,
      total: matchedResults.length,
      ...(scoped ? evidenceWindow(candidates, matchedResults, params.offset, limit, loaded.limited)
        : { results: matchedResults.slice(0, limit) }),
      index_state: statusInfo.unindexedDocuments.length > 0 ? 'partial_index_matched' : 'indexed_matched',
      linked_documents_count: linkedDocCount,
      indexed_documents_count: indexedDocCount,
      unindexed_documents_count: statusInfo.unindexedDocuments.length,
      unindexed_documents: statusInfo.unindexedDocuments,
    };
  } catch (err: any) {
    return {
      ok: false,
      error: 'db_error',
      message: `Exceção ao consultar o índice no Supabase: ${err?.message || err}`,
    };
  }
}

function searchDocumentContentTestMode(params: any, userAuth: any): SearchDocumentContentResult {
  if (!userAuth || !userAuth.isActive) {
    return { ok: false, error: 'inactive_user', message: 'Acesso negado: conta inativa.' };
  }

  if (!hasAuditoriaAccess(userAuth)) {
    return {
      ok: false,
      error: 'permission_denied',
      message: 'Acesso restrito: seu perfil de usuário não possui permissão para consultar o índice da Auditoria.',
    };
  }

  const query = (params.query || '').trim();
  const normQuery = removeAccents(query).toLowerCase();
  const queryTerms = searchTerms(normQuery);

  const scopedCondoId = (userAuth.scopedCondoId || '').trim();
  const scopedCategory = (userAuth.scopedCategory || '').trim();

  const condoRef = (params.condoId || params.condoName || scopedCondoId || '').trim();
  const requestedCategory = (params.category || '').trim();
  if (scopedCategory && requestedCategory && !categoriesMatch(requestedCategory, scopedCategory)) {
    return {
      ok: false,
      error: 'permission_denied',
      message: `Escopo restrito à categoria ativa "${scopedCategory}".`,
    };
  }
  const categoryFilter = requestedCategory || scopedCategory;
  if (scopedCondoId && params.condoId && params.condoId !== scopedCondoId) {
    return {
      ok: false,
      error: 'permission_denied',
      message: 'Escopo restrito ao condomínio selecionado na Auditoria.',
    };
  }

  const docFilter = (params.documentId || params.driveFileId || '').trim();
  const pageMin = params.pageMin ? Number(params.pageMin) : null;
  const pageMax = params.pageMax ? Number(params.pageMax) : null;
  const limit = Math.min(Math.max(Number(params.limit || 10), 1), 50);

  const candidates = Array.from(testModeIndex.values());
  const matchedResults: SearchResultItem[] = [];
  let matchingChunksTotal = 0;

  const isCondoUuid = isUuidString(condoRef);
  const condoTokens = removeAccents(condoRef)
    .toLowerCase()
    .split(/\s+/)
    .filter((t: string) => t.length >= 3 && !['condominio', 'residencial', 'edificio'].includes(t));

  for (const chunk of candidates) {
    if (condoRef) {
      if (isCondoUuid) {
        if (chunk.condo_id !== condoRef) continue;
      } else if (chunk.condo_id !== condoRef) {
        const hay = removeAccents(`${chunk.condo_id} ${chunk.drive_file_name} ${chunk.content}`).toLowerCase();
        const matchesName = condoTokens.length > 0
          ? condoTokens.some((tok: string) => hay.includes(tok))
          : hay.includes(removeAccents(condoRef).toLowerCase());
        if (!matchesName) continue;
      }
    }
    if (categoryFilter && !categoriesMatch(chunk.category, categoryFilter)) continue;
    if (
      docFilter &&
      chunk.document_id !== docFilter &&
      chunk.drive_file_id !== docFilter &&
      !(chunk.drive_file_name && removeAccents(chunk.drive_file_name).toLowerCase().includes(removeAccents(docFilter).toLowerCase()))
    ) continue;
    if (pageMin !== null && chunk.page_number < pageMin) continue;
    if (pageMax !== null && chunk.page_number > pageMax) continue;

    matchingChunksTotal++;
    const chunkClean = chunk.content_clean || removeAccents(chunk.content).toLowerCase();
    let score = 0;

    if (chunkClean.includes(normQuery)) score += 100;

    for (const term of queryTerms) {
      if (chunkClean.includes(term)) score += 20;
    }

    if (score > 0) {
      matchedResults.push({
        condominio_id: chunk.condo_id,
        condominio_nome: 'Condomínio Vinculado',
        documento_id: chunk.document_id,
        drive_file_id: chunk.drive_file_id,
        nome_arquivo: chunk.drive_file_name,
        categoria: chunk.category,
        pagina: chunk.page_number,
        chunk_index: chunk.chunk_index,
        trecho_original: chunk.content,
        relevancia: score,
        estado_indexacao: chunk.indexing_status || 'indexed',
        versao_indice: chunk.indexing_version || 1,
      });
    }
  }

  matchedResults.sort((a, b) => b.relevancia - a.relevancia);

  const unindexedTestDocs: UnindexedDocumentNotice[] = [];
  for (const st of testModeStatus.values()) {
    if (condoRef && st.condo_id !== condoRef) continue;
    if (categoryFilter && !categoriesMatch(st.category, categoryFilter)) continue;
    if (docFilter && st.document_id !== docFilter && st.drive_file_id !== docFilter) continue;
    if (st.indexing_status !== 'indexed') {
      unindexedTestDocs.push({
        document_id: st.document_id,
        drive_file_id: st.drive_file_id,
        drive_file_name: st.drive_file_name,
        category: st.category,
        indexing_status: st.indexing_status,
        last_error: st.last_error || null,
      });
    }
  }

  if (matchedResults.length === 0) {
    if (matchingChunksTotal === 0 && unindexedTestDocs.length > 0) {
      const descList = unindexedTestDocs
        .map((u) => `"${u.drive_file_name}" (${describeUnindexedStatusLabel(u.indexing_status)})`)
        .join('; ');
      return {
        ok: true,
        query,
        total: 0,
        results: [],
        index_state: 'pending_or_unindexed',
        unindexed_documents_count: unindexedTestDocs.length,
        unindexed_documents: unindexedTestDocs,
        message: `Documento(s) vinculado(s) ainda não estão indexados ou sem camada de texto extraível: ${descList}.`,
      };
    }

    return {
      ok: true,
      query,
      total: 0,
      results: [],
      index_state: matchingChunksTotal === 0 ? 'no_documents' : 'indexed_no_match',
      unindexed_documents_count: unindexedTestDocs.length,
      unindexed_documents: unindexedTestDocs,
    };
  }

  return {
    ok: true,
    query,
    total: matchedResults.length,
    results: matchedResults.slice(0, limit),
    index_state: unindexedTestDocs.length > 0 ? 'partial_index_matched' : 'indexed_matched',
    unindexed_documents_count: unindexedTestDocs.length,
    unindexed_documents: unindexedTestDocs,
  };
}

/**
 * Recupera o conteúdo textual completo de uma página ou seção do documento indexado.
 */
export async function readDocumentSection(
  params: ReadDocumentSectionParams,
  userAuth: any,
  supabaseAdmin?: any
): Promise<ReadDocumentSectionResult> {
  if (!userAuth || !userAuth.isActive) {
    return { ok: false, error: 'inactive_user', message: 'Acesso negado: conta inativa.' };
  }

  if (!hasAuditoriaAccess(userAuth)) {
    return {
      ok: false,
      error: 'permission_denied',
      message: 'Acesso restrito: seu perfil de usuário não possui permissão para ler seções da Auditoria.',
    };
  }

  const pageNum = Number(params.pageNumber || 1);
  const docRef = (params.documentId || params.driveFileId || '').trim();
  const scopedCondoId = (userAuth.scopedCondoId || '').trim();
  const scopedCategory = (userAuth.scopedCategory || '').trim();
  const requestedCategory = (params.category || '').trim();

  if (scopedCategory && requestedCategory && !categoriesMatch(requestedCategory, scopedCategory)) {
    return {
      ok: false,
      error: 'permission_denied',
      message: `Escopo restrito à categoria ativa "${scopedCategory}".`,
    };
  }

  const effectiveCategory = requestedCategory || scopedCategory;
  const condoRef = (params.condoId || scopedCondoId || '').trim();

  if (!supabaseAdmin) {
    return readDocumentSectionTestMode(params, userAuth);
  }

  let targetCondoId: string | null = null;
  if (condoRef) {
    const resolved = await resolveAuthorizedCondoForAudit(supabaseAdmin, condoRef, userAuth);
    if (!resolved.ok) {
      return { ok: false, error: resolved.error, message: resolved.message };
    }
    if (scopedCondoId && resolved.id !== scopedCondoId) {
      return {
        ok: false,
        error: 'permission_denied',
        message: 'Acesso negado: o chat contextual está restrito ao condomínio selecionado.',
      };
    }
    targetCondoId = resolved.id;
  }

  try {
    const authorizedCondoIds = targetCondoId
      ? [targetCondoId]
      : await listAuthorizedCondoIdsForAudit(supabaseAdmin, userAuth);

    let qBuilder = supabaseAdmin.from('auditoria_documentos_index').select('*');
    if (targetCondoId) qBuilder = qBuilder.eq('condo_id', targetCondoId);
    qBuilder = qBuilder.eq('page_number', pageNum);

    const scoped = scopedCondoId && targetCondoId;
    const loaded = scoped
      ? await loadScopedChunks(supabaseAdmin, targetCondoId, effectiveCategory ? [...getCategoryAliases(effectiveCategory)] : null, docRef, pageNum, pageNum, !scopedCategory)
      : await qBuilder;
    const { data, error } = loaded;

    if (error) {
      if (error.code === '42P01' || error.message?.includes('does not exist')) {
        return {
          ok: false,
          error: 'feature_not_configured',
          message: 'A leitura de seções exige a aplicação da migração de banco no Supabase (tabelas pendentes).',
        };
      }
      return { ok: false, error: 'db_error', message: error.message };
    }

    const authorizedSet = authorizedCondoIds !== null ? new Set(authorizedCondoIds) : null;
    const rawChunks: DocumentChunk[] = (data || []).filter((c: DocumentChunk) => {
      if (docRef && c.document_id !== docRef && c.drive_file_id !== docRef) return false;
      if (effectiveCategory && !categoriesMatch(c.category, effectiveCategory)) return false;
      return true;
    });

    if (rawChunks.length > 0 && authorizedSet && !rawChunks.some((c) => authorizedSet.has(c.condo_id))) {
      return {
        ok: false,
        error: 'permission_denied',
        message: 'Acesso negado: o documento solicitado pertence a um condomínio fora da sua carteira autorizada.',
      };
    }

    const pageChunks = rawChunks.filter((c) => !authorizedSet || authorizedSet.has(c.condo_id));
    pageChunks.sort((a, b) => a.chunk_index - b.chunk_index);

    if (pageChunks.length === 0) {
      const statusInfo = await inspectDocumentIndexStatusSupabase({
        supabaseAdmin,
        condoIds: authorizedCondoIds,
        targetCondoId,
        categoryFilter: effectiveCategory,
        docFilter: docRef,
      });

      if (statusInfo.unindexedDocuments.length > 0 && statusInfo.indexedCount === 0) {
        const firstUnindexed = statusInfo.unindexedDocuments[0];
        return {
          ok: false,
          error: 'document_not_indexed',
          condominio_id: targetCondoId || undefined,
          documento_id: firstUnindexed.document_id || undefined,
          drive_file_id: firstUnindexed.drive_file_id,
          nome_arquivo: firstUnindexed.drive_file_name,
          categoria: firstUnindexed.category,
          estado_indexacao: firstUnindexed.indexing_status,
          pagina: pageNum,
          message: `O documento "${firstUnindexed.drive_file_name}" ainda não está indexado (estado: ${describeUnindexedStatusLabel(firstUnindexed.indexing_status)}). Não é possível ler a página ${pageNum} pelo índice até que o documento possua camada de texto e indexação concluída.`,
        };
      }

      return {
        ok: false,
        error: 'section_not_found',
        message: `Página ${pageNum} não foi localizada nos documentos indexados para o filtro especificado.`,
        pagina: pageNum,
      };
    }

    if (loaded.limited || new Set(pageChunks.map(c => c.document_id)).size > 1) {
      return { ok: false, error: 'ambiguous_document', message: 'Informe o documentId de um único arquivo para ler a página sem misturar fontes.' };
    }
    const first = pageChunks[0];
    const combinedText = pageChunks.map((c) => c.content).join('\n\n');

    return {
      ok: true,
      condominio_id: first.condo_id,
      documento_id: first.document_id,
      drive_file_id: first.drive_file_id,
      nome_arquivo: first.drive_file_name,
      categoria: first.category,
      pagina: pageNum,
      conteudo_pagina: combinedText,
      trechos_encontrados: pageChunks.length,
      estado_indexacao: first.indexing_status || 'indexed',
      versao_indice: first.indexing_version || 1,
    };
  } catch (err: any) {
    return {
      ok: false,
      error: 'db_error',
      message: `Erro ao ler seção no Supabase: ${err?.message || err}`,
    };
  }
}

function readDocumentSectionTestMode(params: any, userAuth: any): ReadDocumentSectionResult {
  if (!userAuth || !userAuth.isActive) {
    return { ok: false, error: 'inactive_user', message: 'Acesso negado: conta inativa.' };
  }

  if (!hasAuditoriaAccess(userAuth)) {
    return {
      ok: false,
      error: 'permission_denied',
      message: 'Acesso restrito: seu perfil de usuário não possui permissão para ler seções da Auditoria.',
    };
  }

  const scopedCondoId = (userAuth.scopedCondoId || '').trim();
  const scopedCategory = (userAuth.scopedCategory || '').trim();
  const requestedCategory = (params.category || '').trim();
  if (scopedCategory && requestedCategory && !categoriesMatch(requestedCategory, scopedCategory)) {
    return { ok: false, error: 'permission_denied', message: `Escopo restrito à categoria ativa "${scopedCategory}".` };
  }
  if (scopedCondoId && params.condoId && params.condoId !== scopedCondoId) {
    return { ok: false, error: 'permission_denied', message: 'Escopo restrito ao condomínio selecionado.' };
  }

  const pageNum = Number(params.pageNumber || 1);
  const docRef = (params.documentId || params.driveFileId || '').trim();
  const categoryFilter = requestedCategory || scopedCategory;
  const condoFilter = (params.condoId || scopedCondoId || '').trim();

  const chunks = Array.from(testModeIndex.values()).filter((c) => {
    if (condoFilter && c.condo_id !== condoFilter) return false;
    if (
      docRef &&
      c.document_id !== docRef &&
      c.drive_file_id !== docRef &&
      !(c.drive_file_name && removeAccents(c.drive_file_name).toLowerCase().includes(removeAccents(docRef).toLowerCase()))
    ) return false;
    if (categoryFilter && !categoriesMatch(c.category, categoryFilter)) return false;
    return c.page_number === pageNum;
  });

  chunks.sort((a, b) => a.chunk_index - b.chunk_index);

  if (chunks.length === 0) {
    for (const st of testModeStatus.values()) {
      if (condoFilter && st.condo_id !== condoFilter) continue;
      if (categoryFilter && !categoriesMatch(st.category, categoryFilter)) continue;
      if (docRef && st.document_id !== docRef && st.drive_file_id !== docRef) continue;
      if (st.indexing_status !== 'indexed') {
        return {
          ok: false,
          error: 'document_not_indexed',
          condominio_id: st.condo_id,
          documento_id: st.document_id,
          drive_file_id: st.drive_file_id,
          nome_arquivo: st.drive_file_name,
          categoria: st.category,
          estado_indexacao: st.indexing_status,
          pagina: pageNum,
          message: `O documento "${st.drive_file_name}" ainda não está indexado (${describeUnindexedStatusLabel(st.indexing_status)}).`,
        };
      }
    }

    return {
      ok: false,
      error: 'section_not_found',
      message: `Página ${pageNum} não foi localizada nos documentos indexados.`,
      pagina: pageNum,
    };
  }

  const first = chunks[0];
  const combinedText = chunks.map((c) => c.content).join('\n\n');

  return {
    ok: true,
    condominio_id: first.condo_id,
    documento_id: first.document_id,
    drive_file_id: first.drive_file_id,
    nome_arquivo: first.drive_file_name,
    categoria: first.category,
    pagina: pageNum,
    conteudo_pagina: combinedText,
    trechos_encontrados: chunks.length,
    estado_indexacao: first.indexing_status || 'indexed',
    versao_indice: first.indexing_version || 1,
  };
}

export function getInMemoryIndexState() {
  return {
    indexMap: testModeIndex,
    statusMap: testModeStatus,
  };
}
