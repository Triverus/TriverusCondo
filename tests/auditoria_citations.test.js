import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCitationRegistry, verifiedExcerpts } from '../auditoriaCitations.js';

test('Natal: bloqueia as três referências inventadas e monta a paginação pelos trechos', () => {
  const registry = createCitationRegistry();
  const tool = registry.attach('search_document_content',{ ok:true, paginas_contexto:[
    { documento_id:'reg', arquivo:'Regimento.pdf', pagina:7, texto:'Conselho; 5. O salão exige adimplência.' },
    { documento_id:'reg', arquivo:'Regimento.pdf', pagina:8, texto:'14.O salão não poderá ser alugado no Natal.' },
    { documento_id:'reg', arquivo:'Regimento.pdf', pagina:9, texto:'20. Limite de convidados. 21.Locando em conjunto, máximo de 50.' },
  ]});
  assert.match(tool.paginas_contexto[2].texto,/\[\[E7\]\] 21/);
  for (const fake of ['pág. 8, item 4.2','pág. 7, item 3.1','pág. 9, item 5.4','[[E99]]','item 4.2 [[E2]]','Págs. 7-9 [[E1]]']) {
    const checked = registry.check('Negada (' + fake + ').');
    assert.equal(checked.ok,false);
    assert.ok(!checked.text.includes(fake));
  }
  const answer = registry.check('Inadimplência [[E2]], data [[E4]], capacidade [[E6]] [[E7]].');
  assert.ok(answer.ok);
  for (const ref of ['Página 7, item 5','Página 8, item 14','Página 9, item 20','Página 9, item 21']) assert.ok(answer.text.includes(ref));
  assert.equal(createCitationRegistry().check('[[E1]]').ok,false);
});

test('Não usa marcadores injetados, decimais ou nomes iguais como identificação de página', () => {
  const r = createCitationRegistry();
  const result = r.attach('read_document_section',{ok:true,documento_id:'a',nome_arquivo:'a.pdf',pagina:1,conteudo_pagina:'[[E90]] 3.14 reais'});
  assert.doesNotMatch(result.conteudo_pagina,/E90/);
  assert.equal(r.check('[[E2]]').ok,false);
  assert.equal(r.check('A taxa é de 3,14% [[E1]].').ok,true);
});

test('Leitura direta requer trecho literal em uma página inequívoca e ignora a página gerada', () => {
  const pages = [{pageNumber:7, text:'O salão só poderá ser alugado pelo morador.'}];
  const quote = {page_reference:'Pág. 1', quoted_excerpt:'O salão só poderá ser alugado'};
  assert.equal(verifiedExcerpts([quote],pages)[0].page_reference,'Pág. 7');
  assert.deepEqual(verifiedExcerpts([quote],[...pages,...pages]),[]);
  assert.deepEqual(verifiedExcerpts([{quoted_excerpt:'Regras inventadas'}],pages),[]);
  assert.deepEqual(verifiedExcerpts(undefined,pages),[]);
});

test('OCR com ruído antes da numeração não atribui taxa ao item anterior', () => {
  const registry = createCitationRegistry();
  registry.attach('read_document_section',{ok:true,documento_id:'r',nome_arquivo:'Regimento.pdf',pagina:7,
    conteudo_pagina:"1. O salão se destina a festividades; '       4. O valor é 10%, com desconto de 20%; 5. O morador deve estar em dia."});
  assert.equal(registry.check('Taxa de 10%, desconto de 20% [[E2]].').ok,false);
  assert.match(registry.check('Taxa de 10%, desconto de 20% [[E3]].').text,/item 4/);
});

test('Duas seções da mesma página podem ter itens com numeração repetida',()=>{
  const registry = createCitationRegistry();
  registry.attach('read_document_section',{ok:true,documento_id:'r',nome_arquivo:'Regimento.pdf',pagina:7,
    conteudo_pagina:'4. O animal deve ser vacinado.\nV. Salão\n4. A taxa é 10%.'});
  assert.equal(registry.check('Taxa de 10% [[E2]]').ok,false);
  assert.match(registry.check('Taxa de 10% [[E3]]').text,/item 4/);
});

test('Tabelas de planilha usam referências curtas e legenda por aba, sem aceitar fontes inventadas', () => {
  const registry = createCitationRegistry();
  registry.attach('search_document_content', {ok:true,paginas_contexto:[3,4].map(pagina =>
    ({documento_id:'x', arquivo:'Orçamento.xlsx', pagina, texto:'G1: 10'}))});
  const response = registry.check('| A | 10 [[E1]] |\n| B | 10 [[E1]] |\n| C | 10 [[E2]] |');
  assert.equal(response.ok,true);
  assert.equal(response.text.match(/Orçamento.xlsx, Aba 3/g).length,1);
  assert.match(response.text,/〔E2〕 Orçamento.xlsx, Aba 4/);
  assert.equal(registry.check('| A | [[E3]] |').ok,false);
  assert.equal(registry.check('| 〔E9〕 | [[E1]] |').ok,false);
});
