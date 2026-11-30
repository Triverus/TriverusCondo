import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { register } from 'tsx/esm/api';
import { buildAgentSystemPrompt } from '../agentExecutionEngine.js';

register();

const { SafeAgentMarkdown } = await import('../src/components/SafeAgentMarkdown.tsx');
const { CondoMarkdown } = await import('../src/components/CondoAssistant/CondoMarkdown.tsx');

function renderMd(content, props = {}) {
  return renderToStaticMarkup(
    React.createElement(SafeAgentMarkdown, { content, ...props })
  );
}

describe('Triverus — Refinamento da Renderização Markdown nos Chats (A-G)', () => {
  test('A) Resposta curta de 1 frase renderiza compacta sem wrapper whitespace-pre-wrap nem blocos extras', () => {
    const html = renderMd('Você possui 11 clientes convertidos no CRM.');
    assert.ok(html.includes('class="triverus-agent-markdown triverus-md-dark select-text min-w-0"'));
    assert.ok(!html.includes('whitespace-pre-wrap'));
    assert.ok(!html.includes('space-y-'));
    assert.equal((html.match(/<p>/g) || []).length, 1);
    assert.ok(html.includes('<p>Você possui 11 clientes convertidos no CRM.</p>'));
  });

  test('B) Resposta com 3 parágrafos renderiza exatamente 3 <p> limpos em dark e light mode', () => {
    const md = [
      'Primeiro parágrafo objetivo sobre o funil comercial.',
      '',
      'Segundo parágrafo contextualizando as 26 oportunidades em aberto.',
      '',
      'Terceiro parágrafo com o encaminhamento prático.',
    ].join('\n');

    const darkHtml = renderMd(md, { theme: 'dark' });
    const lightHtml = renderMd(md, { theme: 'light' });

    assert.equal((darkHtml.match(/<p>/g) || []).length, 3);
    assert.ok(darkHtml.includes('triverus-md-dark'));
    assert.ok(lightHtml.includes('triverus-md-light'));
  });

  test('C) Lista com 5 itens (compacta e solta + ordenada) sem list-inside', () => {
    const md = [
      '- **Início**: 8 leads',
      '- **Reunião**: 6 leads',
      '- **Proposta**: 5 leads',
      '- **Negociação**: 4 leads',
      '- **Contrato**: 3 leads',
      '',
      '1. Revisar pendências',
      '2. Atualizar histórico',
    ].join('\n');

    const html = renderMd(md);
    assert.ok(html.includes('<ul>'));
    assert.ok(html.includes('<ol>'));
    assert.equal((html.match(/<li>/g) || []).length, 7);
    assert.ok(!html.includes('list-inside'));
  });

  test('D) Tabela de indicadores comerciais com GFM e wrapper de rolagem horizontal', () => {
    const md = [
      '| Etapa | Quantidade | Status |',
      '| :--- | ---: | :--- |',
      '| Cliente | 11 | Convertido |',
      '| Contrato | 3 | Em aberto |',
      '| Perdido | 4 | Encerrado |',
    ].join('\n');

    const html = renderMd(md);
    assert.ok(html.includes('class="triverus-md-table-wrap"'));
    assert.ok(html.includes('<table>'));
    assert.ok(html.includes('<thead>'));
    assert.ok(html.includes('<tbody>'));
    assert.ok(html.includes('<th>Etapa</th>'));
    assert.ok(html.includes('<td>11</td>'));
  });

  test('E) Resposta longa com subtítulos h1, h2, h3, h4, blockquote e separador hr', () => {
    const md = [
      '# Auditoria Financeira',
      '## Achados Principais',
      '### Cláusula 4.2',
      '#### Observação Técnica',
      '> Trecho literal preservado da ata de assembleia.',
      '',
      '---',
      '',
      'Conclusão direta da análise.',
    ].join('\n');

    const html = renderMd(md);
    assert.ok(html.includes('<h1>Auditoria Financeira</h1>'));
    assert.ok(html.includes('<h2>Achados Principais</h2>'));
    assert.ok(html.includes('<h3>Cláusula 4.2</h3>'));
    assert.ok(html.includes('<h4>Observação Técnica</h4>'));
    assert.ok(html.includes('<blockquote>'));
    assert.ok(html.includes('<hr/>'));
  });

  test('F) Blocos de código com e sem linguagem não geram <pre> aninhado e preservam code inline', () => {
    const md = [
      'Consulte a tabela `pipeline_stages` usando:',
      '',
      '```sql',
      'SELECT id, name, is_won FROM pipeline_stages;',
      '```',
      '',
      '```',
      'bloco sem tag de linguagem',
      '```',
    ].join('\n');

    const html = renderMd(md);
    assert.equal((html.match(/<pre\b/g) || []).length, 2);
    assert.ok(!html.includes('<pre class="triverus-md-pre"><pre'));
    assert.ok(html.includes('class="triverus-md-inline-code">pipeline_stages</code>'));
    assert.ok(html.includes('class="language-sql"'));
  });

  test('G) Resposta mista + segurança XSS e bloqueio de protocolos inseguros', () => {
    const md = [
      'Resumo executivo com *ênfase* e **destaque**:',
      '',
      '- Item 1 com [link seguro](https://triverus.com.br)',
      '- Item 2 com [email](mailto:contato@triverus.com.br)',
      '- Item 3 com [link malicioso](javascript:alert(1))',
      '',
      '<script>window.__xss=true</script>',
      '',
      '| Indicador | Valor |',
      '| --- | --- |',
      '| Total CRM | 41 |',
    ].join('\n');

    const html = renderMd(md);
    assert.ok(html.includes('href="https://triverus.com.br"'));
    assert.ok(html.includes('rel="noopener noreferrer"'));
    assert.ok(html.includes('href="mailto:contato@triverus.com.br"'));
    assert.ok(!html.includes('javascript:alert'));
    assert.ok(!html.includes('<script'));
    assert.ok(html.includes('<table>'));

    // CondoMarkdown encaminha corretamente tema claro
    const condoLight = renderToStaticMarkup(
      React.createElement(CondoMarkdown, { content: 'Teste tema claro', theme: 'light' })
    );
    assert.ok(condoLight.includes('triverus-md-light'));
  });
});

describe('Auditoria Estrutural — Isolamento nos Chats e Prompt do Motor', () => {
  test('CondoDrawer e AuditoriaPopup não aplicam whitespace-pre-wrap sobre Markdown de IA e protegem largura com min-w-0', () => {
    const root = process.cwd();
    const drawerSrc = fs.readFileSync(
      path.join(root, 'src/components/CondoAssistant/CondoDrawer.tsx'),
      'utf8'
    );
    const auditoriaSrc = fs.readFileSync(
      path.join(root, 'src/components/AuditoriaPopup.tsx'),
      'utf8'
    );
    const cssSrc = fs.readFileSync(path.join(root, 'src/index.css'), 'utf8');

    // CondoDrawer: bolha externa não deve ter whitespace-pre-wrap, apenas <p> de usuário
    const bubbleBlockMatch = drawerSrc.match(/className=\{\`max-w-\[85%\][^`]+\`\}/);
    assert.ok(bubbleBlockMatch, 'Bubble container found in CondoDrawer');
    assert.ok(
      !bubbleBlockMatch[0].includes('whitespace-pre-wrap'),
      'Bubble wrapper de Markdown no CondoDrawer não pode usar whitespace-pre-wrap'
    );
    assert.ok(drawerSrc.includes('theme={isLight ? \'light\' : \'dark\'}'));
    assert.ok(drawerSrc.includes('<p className="whitespace-pre-wrap break-words leading-[1.55]">{msg.content}</p>'));

    // AuditoriaPopup: SafeAgentMarkdown fora de whitespace-pre-wrap, coluna com min-w-0
    assert.ok(auditoriaSrc.includes('flex flex-col max-w-[85%] min-w-0 gap-2'));
    assert.ok(auditoriaSrc.includes('<SafeAgentMarkdown content={msg.content} theme="dark" />'));

    // CSS isolado e sem regra legada .condo-markdown
    assert.ok(!cssSrc.includes('.condo-markdown'));
    assert.ok(cssSrc.includes('.triverus-agent-markdown'));
    assert.ok(cssSrc.includes('.triverus-agent-markdown li > p'));
    assert.ok(cssSrc.includes('.triverus-md-table-wrap'));
    assert.ok(cssSrc.includes('.triverus-md-dark'));
    assert.ok(cssSrc.includes('.triverus-md-light'));
  });

  test('buildAgentSystemPrompt orienta organização conversacional concisa em TS e JS sem quebrar isolamento', () => {
    const root = process.cwd();
    const tsEngineSrc = fs.readFileSync(path.join(root, 'agentExecutionEngine.ts'), 'utf8');
    const jsPrompt = buildAgentSystemPrompt(
      {
        id: 'agent-1',
        name: 'Consultor CRM',
        role: 'Analista Comercial',
        prompt: '',
        capabilities: { crm: true, auditoria: false },
      },
      'Gemini',
      'Equilibrado'
    );

    assert.ok(jsPrompt.includes('VERACIDADE E ORGANIZAÇÃO CONVERSACIONAL'));
    assert.ok(jsPrompt.includes('Nunca repita exatamente os mesmos números ou itens'));
    assert.ok(jsPrompt.includes('prefira tabelas Markdown compactas'));
    assert.ok(tsEngineSrc.includes('VERACIDADE E ORGANIZAÇÃO CONVERSACIONAL'));
    assert.ok(tsEngineSrc.includes('Nunca repita exatamente os mesmos números ou itens'));
  });
});
