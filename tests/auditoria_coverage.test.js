import test from 'node:test';
import assert from 'node:assert/strict';
import { createCitationRegistry } from '../auditoriaCitations.js';
import { isInventoryOnly, renderInventory, getNormativePlan, preloadNormativeEvidence, observeNormativeEvidence, hasCompleteCoverage, renderCoverage, unsafeNormativeConclusion, normativeProofIssue } from '../auditoriaCoverage.js';

const doc = (id,category,total_pages=2,indexing_status='indexed') => ({id,drive_file_id:'f-'+id,drive_file_name:id+'.pdf',category,total_pages,indexing_status});
const docs = [doc('conv','convencao'),doc('reg','regimento_interno'),doc('ata','atas_assembleias')];
const scope = {verifiedByServer:true,mode:'auditoria',condoId:'c',condoName:'Teste',category:'',documents:docs};
const question = 'Analise a convenção, regimento interno e todas as atas. Identifique divergências.';
function mockDB() {
  const statuses = docs.map(d=>({...d,document_id:d.id,condo_id:'c',active_version:2}));
  const chunks = statuses.flatMap(s=>[1,2].map(page_number=>({...s,page_number,chunk_index:0,indexing_version:2,content:'Texto de '+s.id+' página '+page_number})));
  chunks.push({...chunks[0], indexing_version:1,content:'Versão antiga'}, {...chunks[0],condo_id:'outro',content:'Outro condomínio'});
  const tables = {auditoria_documentos:docs.map(d=>({...d,condo_id:'c'})),auditoria_documentos_status:statuses,auditoria_documentos_index:chunks};
  return {from(table){return {data:tables[table],select(){return this},eq(k,v){this.data=this.data.filter(x=>x[k]===v);return this},in(k,v){this.data=this.data.filter(x=>v.includes(x[k]));return this},order(){return this}}}};
}

test('inventory counts all links deterministically, separates pending and does not imply content was read',()=>{
  const many = [...docs,...Array.from({length:16},(_,i)=>doc('contrato-'+i,'contratos')),doc('pendente','extratos',2,'pending')];
  const text=renderInventory({...scope,documents:many});
  assert.match(text,/\| Contratos e fornecedores \| 16 \| 16 \| 0 \|/);
  assert.match(text,/\| \*\*Total\*\* \| \*\*20\*\* \| \*\*19\*\* \| \*\*1\*\* \|/);
  assert.match(text,/não de uma leitura do conteúdo/);
  assert.equal(isInventoryOnly('Apresente um inventário dos documentos e quais análises cruzadas consegue realizar'),true);
  assert.equal(isInventoryOnly('Faça inventário dos documentos e identifique divergências'),false);
});
test('normative plan reads full active pages only, excludes older versions and external condo',async()=>{
  const plan=getNormativePlan(scope,question);
  const pages=await preloadNormativeEvidence(mockDB(),scope,plan,10000);
  assert.equal(pages.length,6);
  assert.ok(!pages.some(p=>/Versão antiga|Outro condomínio/.test(p.texto)));
  assert.equal(hasCompleteCoverage(plan),true);
  assert.match(renderCoverage(plan),/Cobertura textual completa/);
  assert.equal(unsafeNormativeConclusion(plan,'Todos os documentos foram analisados integralmente.'),true);
  assert.equal(getNormativePlan({...scope,category:'convencao'},question),null);
  assert.equal(getNormativePlan({...scope,verifiedByServer:false},question),null);
});
test('partial coverage counts full pages separately; search is not proof of full read',async()=>{
  const plan=getNormativePlan(scope,question);
  await preloadNormativeEvidence(mockDB(),scope,plan,400);
  assert.equal(hasCompleteCoverage(plan),false);
  observeNormativeEvidence(plan,'search_document_content',{ok:true,paginas_contexto:[{documento_id:'ata',pagina:2,texto:'recorte'}]});
  assert.equal(plan.byId.get('ata').supplied.has(2),false);
  assert.equal(plan.byId.get('ata').partial.has(2),true);
  observeNormativeEvidence(plan,'read_document_section',{ok:true,documento_id:'ata',pagina:2,conteudo_pagina:'texto completo'});
  assert.equal(plan.byId.get('ata').supplied.has(2),true);
  assert.match(renderCoverage(plan),/Cobertura textual parcial/);
  assert.equal(unsafeNormativeConclusion(plan,'Análise preliminar. Não foram identificadas decisões assembleares contrárias às normas.'),true);
  assert.equal(unsafeNormativeConclusion(plan,'Não identifiquei divergências nos trechos consultados.'),false);
});
test('confirmed confrontations require evidence from both minutes and normative document',()=>{
  const plan=getNormativePlan(scope,question);
  const refs=createCitationRegistry(docs);
  refs.attach('search_document_content',{ok:true,paginas_contexto:[
    {documento_id:'conv',arquivo:'conv.pdf',pagina:1,texto:'Norma'},
    {documento_id:'ata',arquivo:'ata.pdf',pagina:1,texto:'Deliberação'},
  ]});
  assert.equal(normativeProofIssue(plan,'| decisão | divergência confirmada [[E1]] |',refs),true);
  assert.equal(normativeProofIssue(plan,'| decisão | divergência confirmada [[E1]] [[E2]] |',refs),false);
  assert.equal(normativeProofIssue(plan,'| decisão | possível divergência [[E1]] |',refs),false);
});
