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
