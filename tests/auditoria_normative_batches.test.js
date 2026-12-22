import test from 'node:test';
import assert from 'node:assert/strict';
import { getNormativePlan, hasCompleteCoverage, renderCoverage } from '../auditoriaCoverage.js';
import { createCitationRegistry } from '../auditoriaCitations.js';
import { partitionNormativePages, needsNormativeBatches, parseNormativeExtraction, investigateNormativeBatches, renderNormativeFallback } from '../auditoriaNormativeBatches.js';

const docs = [
  ['conv','convencao',18], ['reg','regimento_interno',14], ['ata1','atas_assembleias',27],
  ['ata2','atas_assembleias',17], ['ata3','atas_assembleias',14], ['ata4','atas_assembleias',6], ['ata5','atas_assembleias',14],
].map(([id,category,total_pages])=>({id,category,total_pages,indexing_status:'indexed',drive_file_name:id+'.pdf'}));
const scope={mode:'auditoria',verifiedByServer:true,condoId:'c',documents:docs};
const planFor=()=>getNormativePlan(scope,'Compare convenção, regimento e atas para identificar divergências');
const pages=docs.flatMap(d=>Array.from({length:d.total_pages},(_,i)=>({
  documento_id:d.id,arquivo:d.drive_file_name,pagina:i+1,
  texto:'Texto literal da decisão '+d.id+' '+(i+1)+'. '+('Texto indexado de teste. '.repeat(80)),
})));
const complete=async batch=>({ok:true,content:JSON.stringify({pages:batch.map(p=>({page:p.page,quotes:[p.text.split('. ')[0]+'.']}))})});

test('110 pages exceeding one context are processed in bounded batches with actual citations',async()=>{
  const plan=planFor(), citations=createCitationRegistry(docs);
  assert.equal(pages.length,110);
  assert.equal(needsNormativeBatches(pages,56000),true);
  assert.equal(needsNormativeBatches(pages.slice(0,2),56000),false);
  let active=0,maxActive=0,calls=0;
  const result=await investigateNormativeBatches({pages,plan,citations,charLimit:26000,summaryBudget:56000,
    complete:async(batch)=>{calls++;active++;maxActive=Math.max(maxActive,active);await new Promise(r=>setTimeout(r,1));active--;return complete(batch)}});
  assert.ok(calls>1); assert.ok(maxActive<=3);
  assert.equal(hasCompleteCoverage(plan),true);
  assert.equal(result.evidence.length,110);
  assert.equal(plan.batchReport.total,plan.batchReport.completed);
  assert.equal(result.selected.length,110);
  assert.ok(citations.check('Evidência '+result.selected[0].marker).ok);
  assert.match(renderCoverage(plan),/110 trechos literais recuperados/);
});
test('hallucinated, duplicate, incomplete or truncated batch output is not accepted',async()=>{
  const batch=pages.slice(0,2);
  assert.equal(parseNormativeExtraction(JSON.stringify({pages:[{page:1,quotes:['frase inexistente na fonte']},{page:2,quotes:[]}]}),batch),null);
  assert.equal(parseNormativeExtraction(JSON.stringify({pages:[{page:1,quotes:[]},{page:1,quotes:[]}]}),batch),null);
  assert.equal(parseNormativeExtraction(JSON.stringify({pages:[{page:1,quotes:[]}]}),batch),null);
  assert.equal(parseNormativeExtraction('garbage',batch),null);
  const plan=planFor();
  const result=await investigateNormativeBatches({pages,plan,citations:createCitationRegistry(docs),charLimit:26000,summaryBudget:100,maxBatches:2,complete:async batch=>({...await complete(batch),finishReason:'length'})});
  assert.equal(result.evidence.length,0);
  assert.equal(hasCompleteCoverage(plan),false);
  assert.equal(plan.batchReport.completed,0);
  assert.match(renderCoverage(plan),/Extração ou síntese parcial/);
});
test('oversized pages, budget exhaustion and missing batches are explicit; fallback shows verified quotations',async()=>{
  const huge={...pages[0],texto:'A'.repeat(40000)};
  assert.equal(partitionNormativePages([pages[1],huge,pages[2]],26000).length,3);
  const plan=planFor();
  const result=await investigateNormativeBatches({pages:[huge,...pages.slice(1)],plan,citations:createCitationRegistry(docs),charLimit:26000,summaryBudget:300,maxBatches:4,complete});
  assert.equal(plan.byId.get('conv').supplied.has(1),false);
  assert.equal(hasCompleteCoverage(plan),false);
  assert.ok(result.evidence.length>result.selected.length);
  assert.match(renderCoverage(plan),/Extração ou síntese parcial/);
  assert.match(renderNormativeFallback(result.evidence),/não achados confirmados/);
  assert.match(renderNormativeFallback(result.evidence),/Texto literal da decisão/);
});
