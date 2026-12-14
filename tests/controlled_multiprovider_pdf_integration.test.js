import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import { runReadAuditoriaDocumento } from '../auditoriaTools.ts';
import {
  checkModelCapabilityForAgent,
  resolveModelCapability,
  registerOpenRouterModelsForTesting,
  clearOpenRouterModelsForTesting,
} from '../modelCatalogService.ts';

/**
 * Constrói um PDF binário controlado de 3 páginas (padrão PDF-1.4)
 * - Página 1: Identificação e regras gerais
 * - Página 2: Tabela de valores (demonstrativo financeiro)
 * - Página 3: Fato exclusivo (Artigo 47: quórum de 2/3 para eleição de síndico)
 */
export function buildControlledPdf() {
  // Tm sets absolute coordinates. Repeated Td translations placed the test evidence outside the page.
  const page1 =
    'BT /F1 16 Tf 50 750 Td (CONVENCAO RESIDENCIAL SOLARIS - PAGINA 1) Tj ' +
    '/F1 10 Tf 1 0 0 1 50 710 Tm (Regras gerais de convivencia e administracao do condominio Solaris.) Tj ' +
    '1 0 0 1 50 690 Tm (Destinacao exclusivamente residencial dos apartamentos.) Tj ET';

  const page2 =
    'BT /F1 16 Tf 50 750 Td (TABELA DE VALORES E TAXAS CONDOMINIAIS - PAGINA 2) Tj ' +
    '/F1 9 Tf 1 0 0 1 50 710 Tm (Unidade: Bloco A - 101 | Taxa Ordinaria: R$ 650,00 | Fundo Reserva: R$ 65,00 | Total: R$ 715,00) Tj ' +
    '1 0 0 1 50 690 Tm (Unidade: Bloco A - 102 | Taxa Ordinaria: R$ 650,00 | Fundo Reserva: R$ 65,00 | Total: R$ 715,00) Tj ' +
    '1 0 0 1 50 670 Tm (Unidade: Bloco B - 201 | Taxa Ordinaria: R$ 920,00 | Fundo Reserva: R$ 92,00 | Total: R$ 1.012,00) Tj ET';

  const page3 =
    'BT /F1 16 Tf 50 750 Td (CLAUSULAS ESPECIFICAS E QUORUM DE ELEICAO - PAGINA 3) Tj ' +
    '/F1 10 Tf 1 0 0 1 50 710 Tm (Artigo 47: O quorum para eleicao de sindico e de 2/3 dos condominos presentes na 1a convocacao.) Tj ' +
    '1 0 0 1 50 690 Tm (Na segunda convocacao, elege-se por maioria simples, com mandato de 2 anos e maximo de 3 reeleicoes.) Tj ET';

  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R 5 0 R 7 0 R] /Count 3 >>\nendobj',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 9 0 R >> >> >>\nendobj',
    `4 0 obj\n<< /Length ${page1.length} >>\nstream\n${page1}\nendstream\nendobj`,
    '5 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 6 0 R /Resources << /Font << /F1 9 0 R >> >> >>\nendobj',
    `6 0 obj\n<< /Length ${page2.length} >>\nstream\n${page2}\nendstream\nendobj`,
    '7 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 8 0 R /Resources << /Font << /F1 9 0 R >> >> >>\nendobj',
    `8 0 obj\n<< /Length ${page3.length} >>\nstream\n${page3}\nendstream\nendobj`,
    '9 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj',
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
  return Buffer.from(pdf, 'utf8');
}

describe('TRIVERUS — Teste de Integração Documental PDF Controlado via OpenRouter ZDR', () => {
  const CONTROLLED_PDF = buildControlledPdf();

  beforeEach(() => {
    clearOpenRouterModelsForTesting();
    registerOpenRouterModelsForTesting([
      {
        id: 'openai/gpt-4o',
        displayName: 'OpenAI: GPT-4o',
        supportsTools: true,
        supportsStructuredOutput: true,
        zdrCompatible: true,
        eligibleForAccount: true,
      },
      {
        id: 'google/gemini-2.5-flash',
        displayName: 'Google: Gemini 2.5 Flash',
        supportsTools: true,
        supportsThinking: true,
        supportsStructuredOutput: true,
        contextWindow: 1000000,
        maxOutputTokens: 65535,
        zdrCompatible: true,
        eligibleForAccount: true,
      },
      {
        id: 'openai/o3-mini',
        displayName: 'OpenAI: o3-mini',
        supportsTools: false,
        supportsThinking: true,
        zdrCompatible: true,
        eligibleForAccount: true,
      },
      {
        id: 'vendor/no-zdr',
        displayName: 'Vendor: Non-ZDR Model',
        supportsTools: true,
        zdrCompatible: false,
        eligibleForAccount: true,
      },
    ]);
  });

  afterEach(() => {
    clearOpenRouterModelsForTesting();
  });

  it('1. Valida estrutura do PDF controlado (3 páginas, tabela na página 2 e quórum exclusivo na página 3)', () => {
    assert.ok(CONTROLLED_PDF.length > 500, 'PDF deve ter tamanho binário válido');
    assert.strictEqual(CONTROLLED_PDF.slice(0, 8).toString(), '%PDF-1.4');

    const pdfStr = CONTROLLED_PDF.toString('utf8');
    assert.ok(pdfStr.includes('PAGINA 1'), 'Página 1 presente');
    assert.ok(pdfStr.includes('TABELA DE VALORES'), 'Tabela de valores presente na Página 2');
    assert.ok(pdfStr.includes('Artigo 47'), 'Artigo 47 presente na Página 3');
    assert.ok(pdfStr.includes('2/3 dos condominos'), 'Quórum presente');

    const p1Idx = pdfStr.indexOf('PAGINA 1');
    const p2Idx = pdfStr.indexOf('PAGINA 2');
    const p3Idx = pdfStr.indexOf('PAGINA 3');
    assert.ok(p2Idx > p1Idx, 'Página 2 sucede Página 1');
    assert.ok(p3Idx > p2Idx, 'Página 3 sucede Página 2');
  });

function createControlledMockDb(docs) {
  const leads = [{ id: 'condo_solaris', name: 'Residencial Solaris', responsible_user_id: 'usr_admin' }];
  const makeChain = (rowsPromise) => ({
    eq: (col, val) => makeChain(rowsPromise.then((rows) => rows.filter((r) => r && r[col] === val))),
    ilike: (col, val) =>
      makeChain(
        rowsPromise.then((rows) => {
          const needle = String(val || '').replace(/%/g, '').toLowerCase();
          return rows.filter((r) => r && String(r[col] || '').toLowerCase().includes(needle));
        })
      ),
    order: () => makeChain(rowsPromise),
    limit: (n) => makeChain(rowsPromise.then((rows) => rows.slice(0, n))),
    maybeSingle: () => rowsPromise.then((rows) => ({ data: rows[0] || null, error: null })),
    single: () => rowsPromise.then((rows) => ({ data: rows[0] || null, error: rows[0] ? null : { message: 'Not found' } })),
    then: (resolve, reject) => rowsPromise.then((rows) => resolve({ data: rows, error: null })).catch(reject),
  });
  return {
    from: (table) => {
      let rows = [];
      if (table === 'auditoria_documentos') rows = docs;
      else if (table === 'leads' || table === 'crm_leads') rows = leads;
      return { select: () => makeChain(Promise.resolve([...rows])) };
    },
  };
}

  it('2. Extração local + síntese OpenRouter ZDR com openai/gpt-4o (e erro explícito sem OPENROUTER_API_KEY)', async () => {
    const mockDb = createControlledMockDb([
      {
        id: 'doc_solaris_01',
        condo_id: 'condo_solaris',
        condo_name: 'Residencial Solaris',
        drive_file_id: 'drive_pdf_solaris',
        drive_file_name: 'Convencao_Solaris.pdf',
        category: 'convencao',
      },
    ]);

    const prevOrKey = process.env.OPENROUTER_API_KEY;
    delete process.env.OPENROUTER_API_KEY;

    try {
      const resNoKey = await runReadAuditoriaDocumento(
        { condoId: 'condo_solaris', driveFileId: 'drive_pdf_solaris', query: 'Qual o valor total da unidade Bloco B 201?' },
        {
          userId: 'usr_admin',
          supabaseAdmin: mockDb,
          activeProfile: { id: 'usr_admin', is_active: true },
          agentModelId: 'openai/gpt-4o',
          agent: { modelId: 'openai/gpt-4o', capabilities: { auditoria: true } },
          _testPdfBuffer: CONTROLLED_PDF,
        }
      );

      assert.strictEqual(resNoKey.ok, false);
      assert.strictEqual(resNoKey.error, 'openrouter_not_configured');
      assert.strictEqual(resNoKey.message?.includes('OPENROUTER_API_KEY'), true);
    } finally {
      if (prevOrKey !== undefined) process.env.OPENROUTER_API_KEY = prevOrKey;
    }

    const resSynth = await runReadAuditoriaDocumento(
      { condoId: 'condo_solaris', driveFileId: 'drive_pdf_solaris', query: 'Qual o valor total da unidade Bloco B 201?' },
      {
        userId: 'usr_admin',
        supabaseAdmin: mockDb,
        activeProfile: { id: 'usr_admin', is_active: true },
        agentModelId: 'openai/gpt-4o',
        agent: { modelId: 'openai/gpt-4o', capabilities: { auditoria: true } },
        _testPdfBuffer: CONTROLLED_PDF,
        _testOpenRouterCompletionOverride: async ({ model, promptText }) => {
          assert.strictEqual(model, 'openai/gpt-4o');
          assert.ok(promptText.includes('Bloco B - 201'));
          assert.ok(promptText.includes('1.012,00'));
          return {
            ok: true,
            content: JSON.stringify({
              total_pages_detected: 3,
              reading_quality: 'alta',
              evidencias_encontradas: [
                {
                  topic: 'Taxa total Bloco B - 201',
                  page_reference: 'Pág. 2',
                  quoted_excerpt: 'Unidade: Bloco B - 201 | Taxa Ordinaria: R$ 920,00 | Fundo Reserva: R$ 92,00 | Total: R$ 1.012,00',
                  summary: 'Total de R$ 1.012,00 na página 2.',
                  type: 'explicit_fact',
                },
              ],
              informacoes_nao_encontradas: [],
              resposta_sintetizada: 'Para a unidade Bloco B - 201 (Pág. 2), o total é de R$ 1.012,00.',
            }),
          };
        },
      }
    );

    assert.strictEqual(resSynth.ok, true);
    assert.strictEqual(resSynth.condominio_name, 'Residencial Solaris');
    assert.strictEqual(resSynth.metodo_leitura, 'extracao_textual_openrouter');
    assert.strictEqual(resSynth.evidencias_encontradas?.[0]?.page_reference, 'Pág. 2');
  });

  it('3. PDF escaneado sem camada de texto reporta sem_camada_texto honestamente sem plugins OCR externos', async () => {
    const mockDb = createControlledMockDb([
      {
        id: 'doc_solaris_scan',
        condo_id: 'condo_solaris',
        condo_name: 'Residencial Solaris',
        drive_file_id: 'drive_pdf_scan',
        drive_file_name: 'Ata_Escaneada.pdf',
        category: 'atas_assembleias',
      },
    ]);

    const emptyTextPdf = Buffer.from(
      '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n' +
      '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n' +
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n%%EOF',
      'utf8'
    );

    const res = await runReadAuditoriaDocumento(
      { condoId: 'condo_solaris', driveFileId: 'drive_pdf_scan', query: 'O que diz a ata?' },
      {
        userId: 'usr_admin',
        supabaseAdmin: mockDb,
        activeProfile: { id: 'usr_admin', is_active: true },
        agentModelId: 'google/gemini-2.5-flash',
        agent: { modelId: 'google/gemini-2.5-flash', capabilities: { auditoria: true } },
        _testPdfBuffer: emptyTextPdf,
      }
    );

    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.reading_quality, 'sem_camada_texto');
    assert.strictEqual(res.limites_processamento?.observacao_zdr?.includes('ZDR'), true);
  });

  it('4. Valida bloqueio estrito de roteadores, não-ZDR e IDs legados sem prefixo OpenRouter', () => {
    const checkRouter = checkModelCapabilityForAgent('openrouter/auto', { auditoria: true });
    assert.strictEqual(checkRouter.isCompatible, false);
    assert.strictEqual(checkRouter.reason?.includes('roteador'), true);

    const checkNoZdr = checkModelCapabilityForAgent('vendor/no-zdr', { auditoria: true });
    assert.strictEqual(checkNoZdr.isCompatible, false);
    assert.strictEqual(checkNoZdr.reason?.includes('Zero Data Retention'), true);

    const checkLegacy = checkModelCapabilityForAgent('gemini-1.5-flash', { auditoria: true });
    assert.strictEqual(checkLegacy.isCompatible, false);
    assert.strictEqual(checkLegacy.reason?.includes('OpenRouter'), true);
  });

  it('5. Valida metadados OpenRouter para google/gemini-2.5-flash, openai/gpt-4o e openai/o3-mini', () => {
    const g25 = resolveModelCapability('google/gemini-2.5-flash');
    assert.strictEqual(g25.isValid, true);
    assert.strictEqual(g25.canonicalModel, 'google/gemini-2.5-flash');
    assert.strictEqual(g25.model?.provider, 'openrouter');
    assert.strictEqual(g25.model?.supportsTools, true);
    assert.strictEqual(g25.model?.auditoriaCompatible, true);
    assert.strictEqual(g25.model?.contextWindow, 1000000);
    assert.strictEqual(g25.model?.maxOutputTokens, 65535);

    const gpt4o = resolveModelCapability('openai/gpt-4o');
    assert.strictEqual(gpt4o.isValid, true);
    assert.strictEqual(gpt4o.canonicalModel, 'openai/gpt-4o');
    assert.strictEqual(gpt4o.model?.auditoriaCompatible, true);

    const o3mini = resolveModelCapability('openai/o3-mini');
    assert.strictEqual(o3mini.isValid, true);
    assert.strictEqual(o3mini.model?.supportsTools, false);
    assert.strictEqual(o3mini.model?.auditoriaCompatible, false);
  });
});
