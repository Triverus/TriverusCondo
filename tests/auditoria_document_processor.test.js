import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { extractSpreadsheet, isSupportedAuditDocument } from '../auditoriaDocumentProcessor.js';
import { indexDocument } from '../auditoriaIndexService.js';

test('XLSX preserva aba, célula, valor original, fórmula e resultado armazenado', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Orçamento');
  sheet.getCell('A1').value = 100;
  sheet.getCell('A2').value = 50;
  sheet.getCell('A3').value = { formula: 'SUM(A1:A2)', result: 150 };
  sheet.getCell('A4').value = 140;
  const data = Buffer.from(await workbook.xlsx.writeBuffer());
  const result = await extractSpreadsheet(data);
  assert.equal(result.ok, true);
  assert.equal(result.totalPages, 1);
  assert.match(result.pages[0].text, /Orçamento.*A3: fórmula=SUM\(A1:A2\) \| resultado armazenado=150/);
  assert.match(result.pages[0].text, /A4: 140/);
  const indexed = await indexDocument({ condoId: 'test', documentId: 'spreadsheet-test', driveFileId: 'file', driveFileName: 'Orçamento.xlsx', category: 'previsao_orcamentaria', pdfBuffer: data });
  assert.equal(indexed.ok, true);
  assert.equal(indexed.totalPages, 1);
});

test('Drive permite PDF e XLSX, mas não arquivos arbitrários', () => {
  assert.equal(isSupportedAuditDocument('PREVISÃO.XLSX'), true);
  assert.equal(isSupportedAuditDocument('extrato.pdf'), true);
  assert.equal(isSupportedAuditDocument('programa.exe'), false);
});

test('Leitura reutiliza somente a versão ativa completa e correspondente ao arquivo no Drive', async () => {
  const { readPublishedDocument } = await import('../auditoriaDocumentProcessor.js');
  const { createHash } = await import('node:crypto');
  const buffer = Buffer.from('arquivo');
  const status = { active_version: 3, total_chunks: 2, total_pages: 3, condo_id: 'c', document_id: 'd', drive_file_id: 'f' };
  const filters = {};
  const rows = [
    { page_number: 2, chunk_index: 0, content: '[OCR local] Regras de uso do salão' },
    { page_number: 2, chunk_index: 1, content: 'Festas familiares.' },
  ];
  const db = {
    from() { return this; }, select() { return this; }, order() { return this; },
    eq(key, value) { filters[key] = value; return this; },
    range(start) { return { data: rows.slice(start, start + 1) }; },
  };
  const read = () => readPublishedDocument(db, status, buffer);
  const result = await read();
  assert.deepEqual(filters, { condo_id: 'c', document_id: 'd', drive_file_id: 'f', indexing_version: 3, file_hash: createHash('sha256').update(buffer).digest('hex') });
  assert.equal(result.totalPages, 3);
  assert.equal(result.pages[0].pageNumber, 2);
  assert.equal(result.readingQuality, 'media');
  assert.match(result.pages[0].text, /salão\nFestas/);
  rows[1].chunk_index = 2;
  assert.equal(await read(), null);
  rows.pop();
  assert.equal(await read(), null);
});
