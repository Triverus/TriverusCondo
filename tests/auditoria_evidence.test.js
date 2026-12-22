import test from 'node:test';
import assert from 'node:assert/strict';
import { evidenceWindow, reviewCue, loadScopedChunks, searchTerms, auditRevision, missingSections } from '../auditoriaEvidence.js';

const hit = (id, n) => ({ documento_id: id, pagina: n, nome_arquivo: id + '.pdf' });
const row = (id, n, content) => ({ document_id: id, page_number: n, chunk_index: 0, content });

test('Regimento inclui continuação e exceções mesmo sem repetir o termo', () => {
  const rows = [row('r',7,'Salão de festas. Exige adimplente.'),row('r',8,'Entrega das chaves.'),
    row('r',9,'Limite de 50 convidados.'),row('outro',9,'Não incluir')];
  const result = evidenceWindow(rows,[hit('r',7)],0,10);
  assert.deepEqual(result.paginas_contexto.map(p=>p.pagina),[7,8,9]);
  assert.match(reviewCue('Quais as regras?', 'Festas permitidas.', [result]), /inadimplência/);
  assert.match(reviewCue('Quais as regras?', 'Festas permitidas.', [result]), /convidados/);
  assert.equal(reviewCue('Resuma as regras', 'Festas permitidas.', [result]), '');
  assert.equal(reviewCue('Qual o horário?', '10h', [result]), '');
  assert.deepEqual(searchTerms('Quais são as regras do salão de festas?'), ['regras','salao','festas']);
});

test('Busca contempla outros arquivos, pagina e sinaliza cobertura parcial', () => {
  const rows = [row('a',1,'Ata'),row('a',4,'x'.repeat(23000)),row('b',1,'Retificação')];
  const matches = [hit('a',1),hit('a',4),hit('b',1)];
  const result = evidenceWindow(rows,matches,0,2);
  assert.deepEqual(result.paginas_contexto.map(p=>p.arquivo),['a.pdf','b.pdf']);
  assert.equal(result.proximo_offset,2);
  assert.equal(result.contexto_parcial,true);
  assert.deepEqual(evidenceWindow(rows,matches,2,2).results,[hit('b',1)]);
});

test('Busca contextual exclui outras versões, arquivos pendentes e outros condomínios', async () => {
  const st = {condo_id:'c',category:'atas',document_id:'d',drive_file_id:'f',indexing_status:'indexed',active_version:2};
  const chunk = {...st,indexing_version:2};
  const db = {from(table) {
    return { eq(){return this},in(){return this},select(){return this},order(){return this},
      data: table.endsWith('_status') ? [st,{...st,document_id:'p',indexing_status:'pending'}] :
        [chunk,{...chunk,indexing_version:1},{...chunk,condo_id:'z'},{...chunk,document_id:'p'}] };
  }};
  assert.deepEqual((await loadScopedChunks(db,'c',['atas'],'',null,null)).data,[chunk]);
});


test('Previsão orçamentária: uma revisão de fontes mantém o escopo dos seis pedidos', () => {
  const q = 'Analise a previsão.\n1. Vigência\n2. Receitas e despesas\n3. Totais\n4. Rateio\n5. Divergências\n6. Confronto';
  const draft = '### 5. Divergências\nReajustes conferidos.';
  const cue = auditRevision(q, draft, [], true);
  assert.match(cue, /1, 2, 3, 4, 6/);
  assert.match(cue, /marcadores/);
  assert.doesNotMatch(cue, /taxa ou desconto/);
  assert.match(auditRevision(q, draft, [], false), /1, 2, 3, 4, 6/);
  const full = '1. Vigência\n**2. Contas**\n### 3. Totais\n4) Rateio pendente\n5. Divergências\n6. Confronto';
  assert.equal(auditRevision(q, full, [], false), '');
  assert.match(auditRevision(q, full, [], true), /Preserve cada achado/);
  assert.deepEqual(missingSections('Qual a taxa?', draft), []);
  assert.deepEqual(missingSections('1.200,00\n2.300,00', draft), []);
});

test('Orçamento inclui abas relacionadas e sinaliza recorte de aba grande, isolando arquivos', () => {
  const data = [row('a',1,'ABA "ORDINÁRIA"\n' + 'x'.repeat(23000) + '\nA98: DESPESAS | N98: 100'),
    row('a',4,'ABA "QUADRO DE RATEIO"\nH2: fórmula=G2 | resultado armazenado=100'),
    row('a',7,'ABA "PREVISÃO"\nG63: 100'),row('b',4,'ABA "RATEIO"\nDados de outro arquivo')];
  const result = evidenceWindow(data,[{...hit('a',1),nome_arquivo:'a.xlsx'}],0,3);
  assert.deepEqual(result.paginas_contexto.map(p=>p.pagina),[1,4,7]);
  assert.equal(result.contexto_parcial,true);
  assert.equal(result.paginas_contexto[0].recorte_parcial,true);
  assert.match(result.paginas_contexto[0].texto,/N98: 100/);
  const q = 'Avalie o orçamento e o rateio';
  const draft = 'Total anual: 100,00\nMensal: 100,00\nSolicito memorial.';
  const cue = auditRevision(q,draft,[result],false);
  assert.match(cue,/12 meses/);
  assert.match(cue,/cota, fundos/);
  assert.equal(auditRevision(q,'Mensal: 100,00\nAnual: 1.200,00',[result],false),'');
});


test('Auditoria geral: consulta categorias vinculadas do mesmo condomínio e apenas versões ativas', async () => {
  const a = { condo_id:'c',category:'atas',document_id:'a',drive_file_id:'fa',indexing_status:'indexed',active_version:2 };
  const b = { ...a,category:'regimento',document_id:'b',drive_file_id:'fb' };
  const orphan = { ...a,document_id:'x',drive_file_id:'fx' };
  const other = { ...a,condo_id:'z',document_id:'z',drive_file_id:'fz' };
  const chunks = [a,b,orphan,other].map(st=>({...st,indexing_version:2}));
  chunks.push({...chunks[0],indexing_version:1});
  const tables = {
    auditoria_documentos: [a,b,other].map(st=>({id:st.document_id,condo_id:st.condo_id,drive_file_id:st.drive_file_id,category:st.category})),
    auditoria_documentos_status: [a,b,orphan,other],
    auditoria_documentos_index: chunks,
  };
  const db = {from(table) {
    return {data:tables[table], select(){return this}, eq(k,v){this.data=this.data.filter(r=>r[k]===v);return this},
      in(k,v){this.data=this.data.filter(r=>v.includes(r[k]));return this},order(){return this}};
  }};
  const result = await loadScopedChunks(db,'c',null,'',null,null,true);
  assert.deepEqual(result.data, chunks.slice(0,2));
  assert.deepEqual((await loadScopedChunks(db,'c',['atas'],'',null,null,true)).data,[chunks[0]]);
  assert.deepEqual((await loadScopedChunks(db,'c',null,'b',null,null,true)).data,[chunks[1]]);
  assert.deepEqual((await loadScopedChunks(db,'c',null,'x',null,null,true)).data,[]);
  assert.deepEqual((await loadScopedChunks(db,'c',null,'z',null,null,true)).data,[]);
});
