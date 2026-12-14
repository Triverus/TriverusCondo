import React, { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase.ts';
import type { AgentSlotData } from '../types/agentBuilder.ts';
import SafeAgentMarkdown from './SafeAgentMarkdown.tsx';

type Props = {
  agent: AgentSlotData; condoId: string; category: string; initialQuestion: string; onClose: () => void;
};
type Candidate = {
  id: string; supportsTools: boolean; maxPrivacyCompatible: boolean; safetyRetentionCompatible: boolean;
  pricing?: { inputPerMillionUsd: number | null; outputPerMillionUsd: number | null };
};
type Answer = { model: string; content: string; elapsed: number };

async function accessHeaders() {
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new Error('Sessão expirada. Entre novamente.');
  return { Authorization: 'Bearer ' + data.session.access_token, 'Content-Type': 'application/json' };
}

export default function AuditoriaComparison({agent, condoId, category, initialQuestion, onClose}: Props) {
  const [question, setQuestion] = useState(initialQuestion);
  const [models, setModels] = useState<Candidate[]>([]);
  const [second, setSecond] = useState('');
  const [notice, setNotice] = useState('Consultando o catálogo da OpenRouter…');
  const [busy, setBusy] = useState(false);
  const [answers, setAnswers] = useState<Answer[]>([]);
  useEffect(() => {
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

  async function compare() {
    if (busy || !second || !question.trim()) return;
    setBusy(true);
    setAnswers([]);
    try {
      const headers = await accessHeaders();
      const ask = async (model: string): Promise<Answer> => {
        const start = performance.now();
        try {
          const res = await fetch('/api/condo/chat', { method: 'POST', headers, body: JSON.stringify({
            agentId: agent.id, openrouter_model_override: model,
            messages: [{role: 'user', content: question.trim()}],
            client_context: { mode: 'auditoria', condoId, category },
          }) });
          const data = await res.json();
          return { model: data.model_used || model, content: data.text || data.message || 'Consulta indisponível.', elapsed: performance.now() - start };
        } catch { return { model, content: 'Falha na conexão com o servidor.', elapsed: performance.now() - start }; }
      };
      setAnswers(await Promise.all([ask(agent.modelId), ask(second)]));
    } catch { setNotice('Não foi possível validar sua sessão.'); }
    finally { setBusy(false); }
  }

  return <div role="dialog" aria-modal="true" aria-label="Comparar modelos" className="absolute inset-0 z-50 overflow-y-auto bg-[#16161a] p-5 text-slate-100">
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex justify-between items-center"><h2 className="text-lg font-semibold">Comparar modelos</h2>
        <button type="button" className="text-sm text-slate-300" onClick={onClose}>Fechar</button></div>
      <p className="text-sm text-slate-300">O agente usa <strong>{agent.modelId}</strong>. As duas consultas usam a mesma pergunta e etapa, sem histórico. Ambas consomem créditos. O modelo salvo permanece igual.</p>
      <select aria-label="Segundo modelo" disabled={busy} value={second} onChange={e=>{setSecond(e.target.value); setAnswers([])}} className="w-full p-3 rounded-xl bg-[#303034] text-sm">
        <option value="">Escolha o segundo modelo</option>
        {models.map(m=><option key={m.id} value={m.id}>{m.id} {m.pricing?.inputPerMillionUsd != null && m.pricing?.outputPerMillionUsd != null ? ' · US$ ' + m.pricing.inputPerMillionUsd + ' / ' + m.pricing.outputPerMillionUsd + ' por milhão de tokens de entrada / saída' : ''}</option>)}
      </select>
      {notice && <p role="status" className="text-sm text-amber-300">{notice}</p>}
      <textarea aria-label="Pergunta para os dois modelos" disabled={busy} value={question} onChange={e=>{setQuestion(e.target.value);setAnswers([])}} placeholder="Pergunta para os dois modelos" className="w-full rounded-xl bg-[#303034] p-3 text-sm" rows={4}/>
      <button type="button" onClick={compare} disabled={busy || !second || !question.trim()} className="rounded-xl bg-orange-600 px-4 py-2 font-semibold text-white disabled:opacity-50">{busy ? 'Consultando…' : 'Consultar os dois modelos'}</button>
      <div className="grid gap-4 md:grid-cols-2">{answers.map((a,i)=><article key={i} className="min-w-0 break-words rounded-xl bg-[#27272b] p-4 text-sm">
        <h3 className="mb-3 font-semibold text-orange-400">{a.model} · {(a.elapsed/1000).toFixed(1)} s</h3>
        <SafeAgentMarkdown content={a.content} theme="dark"/>
      </article>)}</div>
    </div>
  </div>;
}
