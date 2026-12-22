// Server-owned document inventory and per-request textual coverage.
// No document contents or findings are written here. Only the published index is read.
import { loadScopedChunks } from './auditoriaEvidence.js';

const norm = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const clean = value => String(value ?? '').replace(/[\r\n|<>`*\[\]]/g, ' ').trim();
const groups = [
  ['Convenção', ['convencao','convencao_condominio']],
  ['Regimento interno', ['regimento_interno','regulamento_interno','regimento']],
  ['Atas de assembleia', ['atas_assembleias','ata_assembleia','atas']],
  ['Prestação de contas', ['pastas_prestacao_contas','prestacao_contas','balancetes','pastas_contas','pasta_prestacao_contas']],
  ['Extratos bancários', ['extratos_bancarios','extratos','extrato_bancario','banco']],
  ['Previsão orçamentária', ['previsao_orcamentaria','orcamento','previsao_orcamento']],
  ['Contratos e fornecedores', ['contratos_fornecedores','contratos','contrato_fornecedores']],
  ['Inadimplência', ['inadimplencia','inadimplentes','inadimplente','cobranca']],
];
const statusNames = {
  indexed: 'Indexado', pending: 'Na fila', indexing: 'Processando',
  sem_registro_indexacao: 'Sem registro de indexação', sem_camada_texto: 'Sem texto recuperável',
  erro_extracao: 'Erro de extração', tamanho_excedido: 'Tamanho excedido', nao_indexavel: 'Não indexável',
};
const groupOf = d => groups.find(([, aliases]) => aliases.includes(norm(d.category)))?.[0] || 'Outras categorias';
const label = d => clean(d.drive_file_name) || 'Arquivo sem nome';

export function isGeneralAudit(scope) {
  return scope?.verifiedByServer === true && scope?.mode === 'auditoria' && Boolean(scope.condoId) && !scope.category;
}

export function isInventoryOnly(question) {
  const q = norm(question);
  return /inventario/.test(q) && /documentos|arquivos/.test(q) &&
    !/concilie|concilia[cç][aã]o dos|execute|realize a auditoria|identifique (?:as |possiveis )?divergencias|compare |confronte |cruze |aponte (?:as |os )?(?:divergencias|achados)|calcule|gere (?:o |um )?relatorio/.test(q);
}

export function renderInventory(scope) {
  const docs = Array.isArray(scope.documents) ? scope.documents : [];
  const byGroup = new Map([...groups.map(([name]) => [name, []]), ['Outras categorias', []]]);
  for (const d of docs) byGroup.get(groupOf(d)).push(d);
  const indexed = docs.filter(d => d.indexing_status === 'indexed').length;
  const lines = [
    '## Inventário documental — ' + clean(scope.condoName || 'Condomínio'),
    '',
    'Total de vínculos: **' + docs.length + '**. Indexados: **' + indexed + '**. Outros estados: **' + (docs.length-indexed) + '**.',
    '',
    '| Categoria | Vinculados | Indexados | Outros estados |',
    '|---|---:|---:|---:|',
  ];
  for (const [name, list] of byGroup) {
    if (name === 'Outras categorias' && !list.length) continue;
    const n = list.filter(d=>d.indexing_status==='indexed').length;
    lines.push('| '+name+' | '+list.length+' | '+n+' | '+(list.length-n)+' |');
  }
  lines.push('| **Total** | **'+docs.length+'** | **'+indexed+'** | **'+(docs.length-indexed)+'** |', '',
    '### Arquivos vinculados e estado do processamento', '');
  for (const [name,list] of byGroup) if (list.length) {
    lines.push('**'+name+'**');
    for (const d of list) lines.push('- '+label(d)+' — '+(statusNames[d.indexing_status] || 'Estado não informado'));
    lines.push('');
  }
  const available = name => byGroup.get(name)?.some(d => d.indexing_status === 'indexed');
  const possible = [
    [['Convenção','Regimento interno','Atas de assembleia'], 'Confrontar deliberações com regras da convenção e do regimento.'],
    [['Extratos bancários','Prestação de contas'], 'Comparar movimentações bancárias com registros de prestação de contas, conforme o detalhamento disponível.'],
    [['Previsão orçamentária','Prestação de contas'], 'Comparar previsão e despesas registradas, se forem do mesmo período e possuírem rubricas comparáveis.'],
    [['Contratos e fornecedores','Extratos bancários'], 'Investigar pagamentos em relação às condições contratuais.'],
    [['Inadimplência','Extratos bancários'], 'Investigar recebimentos e saldos em aberto quando houver identificação suficiente.'],
  ].filter(([needed])=>needed.every(available));
  lines.push('### Investigações possíveis com o acervo indexado','');
  if (possible.length) for (const [,desc] of possible) lines.push('- '+desc);
  else lines.push('Ainda não há combinações suficientes de categorias indexadas para sugerir esses cruzamentos.');
  lines.push('', '**Limite desta consulta:** os números e estados vêm do cadastro, não de uma leitura do conteúdo. Datas e períodos visíveis nos nomes dos arquivos são indicativos; a data-base deve ser conferida dentro de cada documento. Nenhuma conformidade ou conciliação foi certificada.');
  return lines.join('\n');
}

export function getNormativePlan(scope, question) {
  if (!isGeneralAudit(scope)) return null;
  const q = norm(question);
  if (!/convencao/.test(q) || !/regimento|regulamento/.test(q) ||
      !/atas?\b|assembleia/.test(q) || !/diverg|conformidade|confronte|compare|contrari|desacordo|audite|analise/.test(q)) return null;
  const docs = (scope.documents || []).filter(d => groups.slice(0,3).some(([,aliases])=>aliases.includes(norm(d.category))));
  const records = docs.map(doc=>({
    doc, total: Number.isSafeInteger(Number(doc.total_pages)) && Number(doc.total_pages)>0 ? Number(doc.total_pages) : null,
    supplied:new Set(), partial:new Set(), reason:null,
  }));
  return { records, byId:new Map(records.map(r=>[r.doc.id,r])), missingCategories: groups.slice(0,3).filter(([,aliases])=>!docs.some(d=>aliases.includes(norm(d.category)))).map(([name])=>name) };
}

function validPage(record, page) {
  return Number.isInteger(page) && page > 0 && (!record.total || page <= record.total);
}

// Read sequentially from the active index; never re-download a PDF for this scan.
// Round-robin allocation ensures one long document cannot hide every other file.
// The cap is for input evidence, not proof of full review.
export async function loadNormativePages(db, scope, plan) {
  if (!db || !isGeneralAudit(scope) || !plan) return [];
  const queues = new Map();
  for (const record of plan.records) {
    const d = record.doc;
    if (d.indexing_status !== 'indexed') { record.reason = statusNames[d.indexing_status] || 'Índice indisponível'; continue; }
    try {
      const loaded = await loadScopedChunks(db, scope.condoId, [d.category], d.id, null, null, true);
      if (loaded.error) { record.reason = 'Falha de consulta ao índice'; continue; }
      if (loaded.limited) { record.reason = 'Limite de leitura do índice'; continue; }
      if (Number(d.total_chunks) > 0 && loaded.data?.length !== Number(d.total_chunks)) { record.reason = 'Quantidade de trechos diferente do índice publicado'; continue; }
      const pages = new Map();
      for (const row of loaded.data || []) {
        if (row.document_id !== d.id || row.condo_id !== scope.condoId || row.category !== d.category || !validPage(record,row.page_number)) continue;
        if (!pages.has(row.page_number)) pages.set(row.page_number,[]);
        pages.get(row.page_number).push(row);
      }
      queues.set(record,[...pages].sort(([a],[b])=>a-b).flatMap(([pagina, chunks])=>{
        chunks.sort((a,b)=>a.chunk_index-b.chunk_index);
        if (chunks.some((c,i)=>c.chunk_index!==i)) {
          record.reason = 'Sequência de trechos incompleta';
          return [];
        }
        return [{documento_id:d.id, arquivo:d.drive_file_name, pagina, texto:chunks.map(c=>c.content).join('\n')}];
      }));
    } catch { record.reason = 'Falha de consulta ao índice'; }
  }
  return [...queues.values()].flat().filter(page => page.texto.trim());
}

export function selectNormativeEvidence(plan, pages, budget = 56000) {
  const queues = new Map(plan.records.map(r => [r, []]));
  for (const page of pages) {
    const record = plan.byId.get(page.documento_id);
    if (record) queues.get(record).push(page);
  }
  const chosen = [];
  let remaining = Math.max(0, Math.floor(budget));
  for (;;) {
    let advanced = false;
    for (const [record,queue] of queues) {
      if (!queue.length) continue;
      advanced = true;
      const page = queue.shift();
      if (!page.texto.trim()) continue;
      const size = page.texto.length + 180;
      if (size <= remaining) {
        chosen.push(page);
        record.supplied.add(page.pagina);
        remaining -= size;
      } else {
        record.reason = 'Limite de evidência por consulta';
      }
    }
    if (!advanced || remaining < 200) break;
  }
  for (const [record,queue] of queues) if (queue.length) record.reason = 'Limite de evidência por consulta';
  return chosen;
}

export async function preloadNormativeEvidence(db, scope, plan, budget = 56000) {
  if (!db || !isGeneralAudit(scope) || !plan) return [];
  return selectNormativeEvidence(plan, await loadNormativePages(db, scope, plan), budget);
}

// Explicit full page reads may supplement the initial scan; search hits and
// quoted excerpts are only partial evidence, never proof of full page coverage.
export function observeNormativeEvidence(plan, name, result) {
  if (!plan || !result?.ok) return;
  if (name === 'read_document_section') {
    const record = plan.byId.get(result.documento_id);
    if (record && validPage(record,result.pagina) && result.conteudo_pagina?.trim()) record.supplied.add(result.pagina);
  } else if (name === 'search_document_content') {
    for (const page of [...(result.paginas_contexto || []), ...(result.results || [])]) {
      const record = plan.byId.get(page.documento_id);
      if (record && validPage(record,page.pagina) && !record.supplied.has(page.pagina)) record.partial.add(page.pagina);
    }
  }
}
export function hasCompleteCoverage(plan) {
  return Boolean(plan?.records.length && !plan.missingCategories.length && plan.records.every(r =>
    r.total && r.supplied.size === r.total));
}
function ranges(values) {
  const nums = [...values].sort((a,b)=>a-b);
  const out = [];
  for (let i=0;i<nums.length;) {
    const start = nums[i]; let end = start; i++;
    while (nums[i] === end+1) end = nums[i++];
    out.push(start===end?String(start):start+'–'+end);
  }
  return out.join(', ') || 'nenhuma';
}
export function renderCoverage(plan) {
  if (!plan) return '';
  const complete = hasCompleteCoverage(plan);
  const text = [
    '## Cobertura documental registrada pelo sistema',
    '',
    '**'+(complete?'Cobertura textual completa dos arquivos previstos.':'Cobertura textual parcial — auditoria não concluída.')+'**',
    '',
    '| Arquivo | Páginas completas disponibilizadas à IA | Total informado no índice | Trechos adicionais |',
    '|---|---|---:|---|',
  ];
  for (const r of plan.records) text.push('| '+label(r.doc)+' | '+ranges(r.supplied)+' | '+(r.total ?? 'Não informado')+' | '+ranges([...r.partial].filter(p=>!r.supplied.has(p)))+' |');
  if (plan.missingCategories.length) text.push('', 'Categorias não vinculadas: '+plan.missingCategories.join(', ')+'.');
  for (const r of plan.records) if (r.reason && (!r.total || r.supplied.size!==r.total)) text.push('- '+label(r.doc)+': '+r.reason+'.');
  if (plan.batchReport) {
    const b = plan.batchReport;
    text.push('', '**Leitura em lotes:** '+b.completed+' de '+b.total+' lotes retornaram extração verificável; '+b.facts+' trechos literais recuperados. '+b.included+' trechos disponibilizados à síntese.');
    if (b.recoveryPages) text.push('**Recuperação direta:** '+b.recovered+' de '+b.recoveryPages+' páginas originais adicionais foram disponibilizadas na síntese (incluindo normas).');
    if (b.attempts) text.push('Tentativas de extração: '+b.attempts+'. '+Object.entries(b.failures||{}).map(([reason,count])=>reason+': '+count).join('; ')+'.');
    if (!complete || b.included !== b.facts) text.push('**Extração ou síntese parcial:** há páginas ou evidências pendentes. Não conclua a auditoria geral.');
    else if (b.completed !== b.total) text.push('A cobertura textual foi recuperada por leitura direta; a extração estruturada de alguns lotes não foi concluída.');
  }
  text.push('', 'Disponibilizar texto ao modelo não comprova que cada deliberação foi validada. A conclusão exige confrontar a decisão, a regra aplicável e os dados de comprovação. Ausência de achado não equivale a certificação de conformidade.');
  return text.join('\n');
}

export function unsafeNormativeConclusion(plan, answer) {
  if (!plan) return false;
  const q = norm(answer).replace(/[*_]/g,'');
  // The model cannot certify full analysis from text access alone.
  if (/todos (?:os |as )?(?:documentos|atas|arquivos)[^.\n]{0,100}(?:analisad|revisad|examinad|consultad)[^.\n]{0,40}integralmente/.test(q) ||
      /(?:analise|auditoria) (?:foi |esta )?(?:integralmente )?(?:concluida|completa) sem ressalvas/.test(q)) return true;
  if (/todos (?:os |as )?(?:documentos|atas|arquivos)[^.\n]{0,100}integralmente (?:analisad|revisad|examinad|consultad)/.test(q)) return true;
  if (hasCompleteCoverage(plan) && !plan.batchReport) return false;
  // Qualifiers must be attached to the claim itself, not just a disclaimer
  // elsewhere in a lengthy response.
  return q.split(/\n|[.!?](?=\s|$)/).some(line =>
    (/(?:nao (?:foram |foi )?identificad[ao]s?|nao (?:revelou|encontramos|encontrei|identifiquei|constatamos|constatei)|sem)\s+(?:nenhuma?\s+)?(?:divergencias|irregularidades|decisoes assembleares contrarias)/.test(line) &&
      !/nos trechos (?:lidos|consultados|analisados)|nas paginas (?:lidas|consultadas|analisadas)|nas deliberacoes (?:examinadas|consultadas)|com base nas evidencias (?:parciais|disponiveis)/.test(line)) ||
    /(?:todas as deliberacoes|as deliberacoes)[^.\n]{0,90}(?:seguiram os ritos|estao em conformidade|respeitaram integralmente)/.test(line)
  );
}

// A confirmed finding must cite both the decision (minutes) and the applicable
// norm. This is provenance validation, not an automated legal opinion.
export function normativeProofIssue(plan, answer, citations) {
  if (!plan || !citations) return false;
  const resolve = id => plan.records.find(r => r.doc.id === id || r.doc.drive_file_id === id);
  return String(answer || '').split('\n').some(line => {
    const q = norm(line).replace(/[*_]/g,'');
    if (!/^\s*\|/.test(q) || !/divergencia confirmada|conformidade (?:pontual )?comprovada|\|\s*confirmad[ao]\s*\|/.test(q)) return false;
    const sources = [...line.matchAll(/\[\[E(\d+)\]\]/g)].map(m=>resolve(citations.sourceDocument(m[1]))).filter(Boolean);
    const normFound = sources.some(r=>groups.slice(0,2).some(([,aliases])=>aliases.includes(norm(r.doc.category))));
    const decisionFound = sources.some(r=>groups[2][1].includes(norm(r.doc.category)));
    return !normFound || !decisionFound;
  });
}

export const normativeInstructions =
  'INVESTIGAÇÃO NORMATIVA: trabalhe por ata e por deliberação material. Para cada decisão, identifique data, objeto, requisito normativo aplicável, trecho da ata e trecho da convenção ou regimento que sustentam o confronto. '+
  'Quando aplicável, confira quórum numérico, maioria exigida, convocação, mandato, elegibilidade e autorizações. Não classifique como conforme se faltar dado comprobatório. '+
  'Use uma tabela com decisão, regra, evidência dos dois lados, status (divergência confirmada, possível divergência, conformidade pontual comprovada ou pendente) e risco quando pertinente. '+
  'Não gere uma lista genérica de regras que não se relacionam às deliberações. Se a cobertura textual for parcial, não declare ausência geral de divergências. Nunca declare que todos os documentos foram analisados integralmente: o servidor apresentará a cobertura registrada. '+
  'Não escreva uma seção manual de fontes; cite os marcadores de evidência em cada confronto. Diferencie sem evidência de conforme.';
