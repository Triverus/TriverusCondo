import React, { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { supabase } from '../lib/supabase.ts';
import type { AgentSlotData } from '../types/agentBuilder.ts';
import SafeAgentMarkdown from './SafeAgentMarkdown.tsx';

type Props = {
  agent: AgentSlotData; condoId: string; category: string; initialQuestion: string; onClose: () => void;
};
type Candidate = {
  id: string; name?: string; developer?: string; supportsTools: boolean; maxPrivacyCompatible: boolean; safetyRetentionCompatible: boolean;
  pricing?: { inputPerMillionUsd: number | null; outputPerMillionUsd: number | null };
};
type Answer = { model: string; content: string; elapsed: number; pending?: boolean; failed?: boolean };

const shortcut = 'anthropic/claude-haiku-5.5';
const normalize = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '');

function matchModels(models: Candidate[], query: string) {
  const terms = query.trim().split(/\s+/).map(normalize);
  return models.filter(m => {
    const fields = [m.id, m.name || '', m.developer || ''].map(normalize);
    return terms.every(term => fields.some(field => field.includes(term)));
  }).sort((a, b) => Number(b.id === shortcut) - Number(a.id === shortcut)
    || a.id.localeCompare(b.id, 'en', {numeric: true}));
}

function ModelLabel({model}: {model: Candidate}) {
  const {inputPerMillionUsd: input, outputPerMillionUsd: output} = model.pricing || {};
  const price = input == null || output == null ? 'Preço indisponível'
    : input === 0 && output === 0 ? 'Gratuito' : `US$ ${input} / ${output}`;
  return <span className="flex flex-1 min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
    <span className="break-all">{model.name || model.id}
      {model.name && model.name !== model.id && <span className="block text-xs text-slate-400">{model.id}</span>}
    </span>
    <span className="text-xs tabular-nums text-slate-300">{price}</span>
  </span>;
}

async function accessHeaders() {
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new Error('Sessão expirada. Entre novamente.');
  return { Authorization: 'Bearer ' + data.session.access_token, 'Content-Type': 'application/json' };
}

export default function AuditoriaComparison({agent, condoId, category, initialQuestion, onClose}: Props) {
  const [question, setQuestion] = useState(initialQuestion);
  const [models, setModels] = useState<Candidate[]>([]);
  const [second, setSecond] = useState('');
  const [query, setQuery] = useState('');
  const selected = models.find(m => m.id === second);
  const matches = React.useMemo(() => matchModels(models, query), [models, query]);
  const [notice, setNotice] = useState('Consultando o catálogo da OpenRouter…');
  const [busy, setBusy] = useState(false);
  const [answers, setAnswers] = useState<Answer[]>([]);
  useEffect(() => {
    setSecond('');
    setQuery('');
    setModels([]);
    setAnswers([]);
    const controller = new AbortController();
    (async () => {
      const res = await fetch('/api/admin/openrouter/models?filter=eligible', { headers: await accessHeaders(), signal: controller.signal });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error('Catálogo indisponível.');
      const options = data.models.filter((m: Candidate) => m.id !== agent.modelId && m.supportsTools &&
        !m.id.startsWith('openrouter/') && (m.maxPrivacyCompatible ||
          (agent.dataPrivacyPolicy === 'safety_retention' && agent.dataPrivacyAcknowledged && m.safetyRetentionCompatible)));
      setModels(options);
      setNotice(options.length ? '' : 'Nenhum outro modelo compatível disponível.');
    })().catch(() => { if (!controller.signal.aborted) setNotice('Não foi possível carregar o catálogo. Reabra para tentar novamente.'); });
    return () => controller.abort();
  }, [agent.modelId, agent.dataPrivacyPolicy, agent.dataPrivacyAcknowledged]);

  async function compare(retryIndex?: number) {
    if (busy || !selected || !question.trim()) return;
    setBusy(true);
    setNotice('');
    try {
      const headers = await accessHeaders();
      const pair = [agent.modelId, second];
      const pending = pair.map(model => ({model, content: '', pending: true, elapsed: 0}));
      setAnswers(previous => pending.map((item, i) =>
        retryIndex == null || retryIndex === i ? item : previous[i]));
      await Promise.all(pair.map(async (model, i) => {
        if (retryIndex != null && i !== retryIndex) return;
        const start = performance.now();
        let answer: Answer = {model, content: '', elapsed: 0, failed: true};
        try {
          const res = await fetch('/api/condo/chat', { method: 'POST', headers,
            signal: AbortSignal.timeout(240000), body: JSON.stringify({
              agentId: agent.id, openrouter_model_override: model, comparison: true,
              messages: [{role: 'user', content: question.trim()}],
              client_context: { mode: 'auditoria', condoId, category },
            }) });
          if ([408, 504, 524].includes(res.status)) {
            answer.content = `Tempo de espera esgotado (HTTP ${res.status}).`;
          } else if (!res.headers.get('content-type')?.includes('application/json')) {
            answer.content = `Resposta inesperada do servidor (HTTP ${res.status}).`;
          } else {
            const data = await res.json();
            const content = data.text || data.message;
            answer = {model: data.model_used || model, elapsed: 0,
              failed: !res.ok || data.ok === false || !content,
              content: content || `Consulta indisponível (HTTP ${res.status}).`};
          }
        } catch (err) {
          answer.content = err instanceof Error && err.name === 'TimeoutError'
            ? 'A consulta excedeu 4 minutos.'
            : 'A conexão foi interrompida antes de receber a resposta completa.';
        }
        answer.elapsed = performance.now() - start;
        setAnswers(previous => previous.map((item, index) => index === i ? answer : item));
      }));
    } catch { setNotice('Não foi possível validar sua sessão.'); }
    finally { setBusy(false); }
  }

  return <div role="dialog" aria-modal="true" aria-label="Comparar modelos" className="absolute inset-0 z-50 overflow-y-auto bg-[#16161a] p-5 text-slate-100">
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex justify-between items-center"><h2 className="text-lg font-semibold">Comparar modelos</h2>
        <button type="button" className="text-sm text-slate-300" onClick={onClose}>Fechar</button></div>
      <p className="text-sm text-slate-300">O agente usa <strong>{agent.modelId}</strong>. As duas consultas usam a mesma pergunta e etapa, sem histórico. Ambas consomem créditos. O modelo salvo permanece igual.</p>
      {models.length > 0 && <section className="space-y-2 text-sm">
        <div className="flex flex-wrap justify-between gap-1">
          <h3 className="font-semibold">Segundo modelo</h3>
          <span className="text-xs text-slate-400">Entrada / saída por milhão de tokens</span>
        </div>
        {selected ? <div className="flex items-center gap-4 rounded-xl border border-orange-500/60 bg-orange-500/5 p-3">
          <ModelLabel model={selected}/>
          <button type="button" disabled={busy} className="text-orange-400 disabled:opacity-50"
            onClick={() => {setSecond(''); setQuery(''); setAnswers([])}}>Trocar</button>
        </div> : <>
          <label className="flex items-center gap-2 rounded-xl bg-[#303034] px-3 focus-within:ring-1 focus-within:ring-orange-500">
            <Search size={17} aria-hidden="true" className="text-slate-400"/>
            <input type="search" autoFocus aria-label="Buscar segundo modelo" value={query}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (matches.length === 1) setSecond(matches[0].id);
                }
              }}
              placeholder="Buscar por nome, ID ou desenvolvedora" className="min-w-0 flex-1 bg-transparent py-3 outline-none"/>
            <span role="status" className="text-xs text-slate-400">{matches.length} de {models.length}</span>
          </label>
          <div key={query} className="max-h-52 overflow-y-auto rounded-xl border border-white/10 bg-[#222226] divide-y divide-white/5">
            {matches.map(m => <button type="button" key={m.id} onClick={() => setSecond(m.id)}
              className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-white/5 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-orange-500">
              {m.id === shortcut && <span className="rounded bg-orange-500/10 px-2 py-1 text-xs text-orange-400">Atalho</span>}
              <ModelLabel model={m}/>
            </button>)}
            {!matches.length && <p className="p-3 text-slate-300">Nenhum modelo compatível encontrado. Tente outro nome.</p>}
          </div>
        </>}
      </section>}
      {notice && <p role="status" className="text-sm text-amber-300">{notice}</p>}
      <textarea aria-label="Pergunta para os dois modelos" disabled={busy} value={question} onChange={e=>{setQuestion(e.target.value);setAnswers([])}} placeholder="Pergunta para os dois modelos" className="w-full rounded-xl bg-[#303034] p-3 text-sm" rows={4}/>
      <button type="button" onClick={() => compare()} disabled={busy || !selected || !question.trim()} className="rounded-xl bg-orange-600 px-4 py-2 font-semibold text-white disabled:opacity-50">{busy ? 'Consultando…' : 'Consultar os dois modelos'}</button>
      <div className="grid gap-4 md:grid-cols-2">{answers.map((a,i)=><article key={i} className="min-w-0 break-words rounded-xl bg-[#27272b] p-4 text-sm">
        <h3 className="mb-3 font-semibold text-orange-400">{a.model} · {a.pending ? 'Consultando…' : (a.elapsed/1000).toFixed(1) + ' s'}</h3>
        {a.pending ? <p role="status" className="text-slate-300">Aguardando resposta deste modelo…</p>
          : <SafeAgentMarkdown content={a.content} theme="dark"/>}
        {a.failed && <button type="button" disabled={busy} onClick={() => compare(i)}
          className="mt-3 rounded-lg border border-orange-400/50 px-3 py-2 text-orange-300 disabled:opacity-50">
          Repetir só este modelo (nova consulta paga)
        </button>}
      </article>)}</div>
    </div>
  </div>;
}
