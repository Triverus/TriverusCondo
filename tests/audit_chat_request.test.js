import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { requestAuditChat } from '../src/components/auditChatRequest.js';
import { comparisonResponse } from '../comparisonResponse.js';

const session = async () => ({data:{session:{access_token:'mock'}}});
const payload = {agentId:'a',messages:[{role:'user',content:'Confira o orçamento'}],
  client_context:{mode:'auditoria',category:'orcamento',condoId:'c'}};

test('Chat normal aceita JSON com pulsos sem duplicar a consulta', async t => {
  const app = express();
  let calls = 0;
  app.use(express.json());
  app.post('/api/condo/chat',(req,res)=>{
    calls++;
    assert.deepEqual(req.body,payload);
    assert.equal(req.headers.authorization,'Bearer mock');
    const send = comparisonResponse(res,true,5);
    setTimeout(()=>send({ok:true,text:'Análise recebida'}),45);
  });
  const server = app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>server.close());
  const http = globalThis.fetch;
  t.mock.method(globalThis,'fetch',(path,init)=>http('http://127.0.0.1:'+server.address().port+path,init));
  const reply = await requestAuditChat(payload,session,AbortSignal.timeout(3000));
  assert.equal(reply.text,'Análise recebida');
  assert.equal(calls,1);
});

test('Sessão ausente ou indisponível impede o POST', async t=>{
  const mock = t.mock.method(globalThis,'fetch',async()=>{throw Error()});
  for(const getSession of [async()=>({data:{session:null}}),async()=>{throw Error()}]){
    assert.match((await requestAuditChat(payload,getSession,new AbortController().signal)).text,/não foi enviada/);
  }
  assert.equal(mock.mock.callCount(),0);
});

test('Diagnóstico distingue HTTP, JSON interrompido, erro da auditoria e falha de rede',async t=>{
  const samples = [
    [new Response('gateway',{status:504}),/504/],
    [new Response('{',{headers:{'content-type':'application/json'}}),/incompleta/],
    [Response.json({ok:false,text:'⚠️ Referências inválidas'},{headers:{'x-request-id':'req_a'}}),/Referências inválidas.*req_a/],
    [null,/confirmação/],
  ];
  const mock = t.mock.method(globalThis,'fetch',async()=>{throw Error()});
  for(const [res,expected] of samples){
    if(res)mock.mock.mockImplementationOnce(async()=>res);
    assert.match((await requestAuditChat(payload,session,new AbortController().signal)).text,expected);
  }
  assert.equal(mock.mock.callCount(),samples.length);
});
