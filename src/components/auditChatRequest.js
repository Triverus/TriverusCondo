// One user action, one POST. A lost response may still have been billed.
export async function requestAuditChat(payload, getSession, signal) {
  let token;
  try {
    const session = await getSession();
    token = session.data?.session?.access_token;
  } catch {
    return { text: '⚠️ Não consegui verificar sua sessão. Confira a conexão. A pergunta não foi enviada.' };
  }
  if (!token) return { text: '⚠️ Sessão expirada. Entre novamente. A pergunta não foi enviada.' };

  let res;
  const failure = message => {
    const id = res?.headers.get('x-request-id');
    return { text: '⚠️ ' + message + (id ? ' Código da consulta — ' + id : '') };
  };
  try {
    res = await fetch('/api/condo/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(payload),
      signal,
    });
    if (res.status === 401) return failure('Sessão expirada. Entre novamente.');
    if (res.status === 413) return failure('O histórico excedeu o limite do servidor.');
    if ([408, 504, 524].includes(res.status)) return failure('O servidor excedeu o tempo de espera (HTTP ' + res.status + ').');
    if (!res.headers.get('content-type')?.includes('application/json')) {
      return failure('O servidor devolveu uma resposta inesperada (HTTP ' + res.status + ').');
    }
    const data = await res.json();
    const content = data?.reply || data?.text || data?.message;
    if (typeof content !== 'string' || !content.trim()) {
      return failure('O servidor não retornou uma mensagem (HTTP ' + res.status + ').');
    }
    if (data.ok === false || !res.ok) return failure(content.replace(/^⚠️\s*/, ''));
    return { text: content, results: Array.isArray(data.results) ? data.results : undefined };
  } catch (error) {
    if (signal.aborted) return failure('A espera pela resposta foi interrompida. A consulta pode ter sido processada.');
    if (error instanceof SyntaxError) return failure('O servidor enviou uma resposta incompleta ou inválida.');
    return failure(res ? 'A conexão caiu durante o recebimento da resposta.' : 'A conexão falhou antes de receber a confirmação do servidor.');
  }
}
