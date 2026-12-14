import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { PDFParse } from 'pdf-parse';
import ExcelJS from 'exceljs';
import { createWorker, PSM } from 'tesseract.js';

const require = createRequire(import.meta.url);
const { langPath } = require('@tesseract.js-data/por');
export const MAX_DOCUMENT_BYTES = 100 * 1024 * 1024;
export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export function isSpreadsheet(name = '', mime = '') {
  return mime === XLSX_MIME || /\.xlsx$/i.test(name);
}

export function isSupportedAuditDocument(name = '', mime = '') {
  return mime === 'application/pdf' || /\.pdf$/i.test(name) || isSpreadsheet(name, mime);
}

/** @param {{pageNumber: number, text: string}[]} pages
 * @returns {{ok: boolean, pages: {pageNumber: number, text: string}[], totalPages: number, totalChars: number, isScanned: boolean, readingQuality: 'alta'|'media'|'baixa'|'sem_camada_texto'}} */
function result(pages) {
  const totalChars = pages.reduce((sum, page) => sum + page.text.replace(/\s/g, '').length, 0);
  return {
    ok: totalChars >= 20,
    pages,
    totalPages: pages.length,
    totalChars,
    isScanned: totalChars < 20,
    readingQuality: totalChars < 20 ? 'sem_camada_texto' : totalChars > 500 ? 'alta' : totalChars > 150 ? 'media' : 'baixa',
  };
}

function displayValue(value) {
  if (value == null) return '';
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== 'object') return String(value);
  if ('formula' in value || 'sharedFormula' in value) {
    return `fórmula=${value.formula || `compartilhada com ${value.sharedFormula}`} | resultado armazenado=${value.result == null ? '[ausente]' : displayValue(value.result)}`;
  }
  if ('richText' in value) return value.richText.map(part => part.text).join('');
  if ('error' in value) return `ERRO ${value.error}`;
  if ('text' in value) return String(value.text);
  return JSON.stringify(value);
}

export async function extractSpreadsheet(buffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  let nonEmptyCells = 0;
  const pages = workbook.worksheets.map((sheet, index) => {
    const rows = [];
    sheet.eachRow(row => {
      const cells = [];
      row.eachCell(cell => {
        if (cell.type !== ExcelJS.ValueType.Merge) {
          nonEmptyCells++;
          cells.push(`${cell.address}: ${displayValue(cell.value)}`);
        }
      });
      if (cells.length) rows.push(`[${sheet.name}] ${cells.join(' | ')}`);
    });
    return { pageNumber: index + 1, text: `ABA ${JSON.stringify(sheet.name)} (referência de planilha ${index + 1}; resultados de fórmulas são valores armazenados no arquivo)\n${rows.join('\n')}` };
  });
  if (nonEmptyCells === 0) throw new Error('Planilha sem células preenchidas.');
  return result(pages);
}

// O cabeçalho de um PDF digitalizado pode ser pesquisável, mesmo quando
// toda a informação bancária da página é uma imagem. Não basta contar
// caracteres no documento inteiro.
function needsOcr(text) {
  const length = text.replace(/\s/g, '').length;
  return length < 20 || (length < 750 && /Voltar ao índice|Documento\s+registrado\s+eletronicamente/i.test(text));
}

export async function completePdfWithLocalOcr(buffer, extraction) {
  if (!extraction.ok || !extraction.pages.length) return extraction;
  const candidates = extraction.pages.filter(page => needsOcr(page.text));
  if (!candidates.length) return extraction;

  // Para digitalizações integrais, reduza o consumo de memória do OCR.
  const compact = candidates.length === extraction.pages.length && candidates.length >= 10;
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  let worker;
  try {
    worker = await createWorker('por', 1, { langPath: compact ? langPath + '_best_int' : langPath, cacheMethod: 'none' });
    await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO, preserve_interword_spaces: '1' });
    const pages = extraction.pages.map(page => ({ ...page }));
    let recognizedChars = 0;
    const deadline = Date.now() + 6 * 60 * 1000;
    for (const candidate of candidates) {
      if (Date.now() >= deadline) throw new Error('Tempo máximo de OCR local excedido; documento requer processamento em partes.');
      const screenshot = await parser.getScreenshot({ partial: [candidate.pageNumber], desiredWidth: compact ? 1550 : 2200, imageDataUrl: false, imageBuffer: true });
      const image = screenshot.pages[0]?.data;
      if (!image?.length) throw new Error(`Não foi possível renderizar a página ${candidate.pageNumber}.`);
      let timer;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Tempo de OCR excedido na página ' + candidate.pageNumber)), Math.min(90000, Math.max(1, deadline - Date.now())));
      });
      const { data } = await Promise.race([worker.recognize(Buffer.from(image)), timeout])
        .finally(() => clearTimeout(timer));
      const recognized = data.text.trim();
      recognizedChars += recognized.replace(/\s/g, '').length;
      const page = pages.find(item => item.pageNumber === candidate.pageNumber);
      page.text = `${candidate.text}\n[OCR local; confiança estimada ${Math.round(data.confidence)}%; conferir valores na página original]\n${recognized || '[Sem texto reconhecido por OCR; conteúdo precisa de conferência visual.]'}`;
    }
    // Avisos de OCR não podem transformar um documento vazio em texto válido.
    if (recognizedChars < 20 && candidates.length === pages.length) {
      return { ...extraction, ok: false, isScanned: true, readingQuality: /** @type {const} */ ('sem_camada_texto'), error: 'OCR não reconheceu conteúdo suficiente.' };
    }
    const completed = result(pages);
    return { ...completed, readingQuality: /** @type {const} */ ('media') };
  } catch (error) {
    return { ...extraction, ok: false, isScanned: false, readingQuality: /** @type {const} */ ('baixa'), error: `Falha no OCR local: ${error.message}` };
  } finally {
    await worker?.terminate();
    await parser.destroy();
  }
}

// O arquivo atual do Drive deve corresponder à versão publicada. Nunca misture
// páginas antigas, parciais ou de outro condomínio na leitura direta do agente.
export async function readPublishedDocument(db, status, buffer) {
  if (!status?.active_version || !status.total_chunks || !status.total_pages) return null;
  const hash = createHash('sha256').update(buffer).digest('hex');
  const pages = [];
  let seen = 0;
  let nextChunk = 0;
  while (seen < status.total_chunks) {
    const { data, error } = await db.from('auditoria_documentos_index')
      .select('page_number,chunk_index,content')
      .eq('condo_id', status.condo_id)
      .eq('document_id', status.document_id)
      .eq('drive_file_id', status.drive_file_id)
      .eq('indexing_version', status.active_version)
      .eq('file_hash', hash)
      .order('page_number').order('chunk_index')
      .range(seen, Math.min(seen + 199, status.total_chunks - 1));
    if (error || !data?.length) return null;
    for (const row of data) {
      if (row.page_number < 1 || row.page_number > status.total_pages) return null;
      if (pages.at(-1)?.pageNumber !== row.page_number) {
        pages.push({ pageNumber: row.page_number, text: '' });
        nextChunk = 0;
      }
      if (row.chunk_index !== nextChunk++ || !row.content) return null;
      pages.at(-1).text += (row.chunk_index ? '\n' : '') + row.content;
      seen++;
    }
  }
  if (seen !== status.total_chunks) return null;
  const extracted = result(pages);
  extracted.totalPages = status.total_pages;
  if (pages.some(page => page.text.includes('[OCR local'))) extracted.readingQuality = 'media';
  return extracted;
}
