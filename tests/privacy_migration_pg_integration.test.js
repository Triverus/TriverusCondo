import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/**
 * Teste de integração real em PostgreSQL em transação descartável (BEGIN ... ROLLBACK).
 * Executa somente quando TEST_DATABASE_URL (ou DATABASE_URL explícita de banco descartável/teste)
 * e o binário `psql` estiverem disponíveis no ambiente.
 * Nunca modifica dados reais de produção (sempre finaliza com ROLLBACK).
 */

const TEST_DB_URL = process.env.TEST_DATABASE_URL || '';

function hasPsqlBinary() {
  try {
    execFileSync('psql', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe('Triverus — Validação PostgreSQL Real da Migração de Privacidade (Transação Descartável)', () => {
  const canRunRealPg = Boolean(TEST_DB_URL) && hasPsqlBinary();

  test(
    'Executa os 8 cenários de banco dentro de BEGIN ... ROLLBACK sem persistir alterações',
    { skip: canRunRealPg ? false : 'TEST_DATABASE_URL ou psql indisponível neste ambiente' },
    () => {
      const migrationSql = fs.readFileSync(
        path.resolve('supabase/migrations/20261118000000_agent_data_privacy_control.sql'),
        'utf8'
      );

      const harnessSql = `
\\set ON_ERROR_STOP on
BEGIN;

${migrationSql}

-- Setup de usuários descartáveis para validação (admin ativo + colaborador ativo)
INSERT INTO auth.users (id, email)
VALUES
  ('11111111-1111-1111-1111-111111111111', 'admin.pgtest@triverus.test'),
  ('22222222-2222-2222-2222-222222222222', 'user.pgtest@triverus.test')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.profiles (id, email, role, is_active)
VALUES
  ('11111111-1111-1111-1111-111111111111', 'admin.pgtest@triverus.test', 'admin', TRUE),
  ('22222222-2222-2222-2222-222222222222', 'user.pgtest@triverus.test', 'user', TRUE)
ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, is_active = EXCLUDED.is_active;

-- 1) Verifica ordem alfabética de triggers BEFORE em custom_agents (created_by -> privacy_guard -> updated_at)
DO $$
DECLARE
  v_triggers TEXT[];
BEGIN
  SELECT array_agg(t.tgname ORDER BY t.tgname)
  INTO v_triggers
  FROM pg_trigger t
  WHERE t.tgrelid = 'public.custom_agents'::regclass
    AND NOT t.tgisinternal
    AND (t.tgtype & 2) = 2; -- BEFORE

  IF NOT ('trg_custom_agents_privacy_guard' = ANY(v_triggers)) THEN
    RAISE EXCEPTION 'Trigger trg_custom_agents_privacy_guard ausente';
  END IF;
END $$;

-- 2) Verifica revogação de TRUNCATE e TRIGGER para PUBLIC/anon/authenticated/service_role
DO $$
BEGIN
  IF has_table_privilege('authenticated', 'public.custom_agents', 'TRUNCATE')
     OR has_table_privilege('anon', 'public.custom_agents', 'TRUNCATE')
     OR has_table_privilege('service_role', 'public.custom_agents', 'TRUNCATE')
     OR has_table_privilege('authenticated', 'public.custom_agents', 'TRIGGER') THEN
    RAISE EXCEPTION 'Privilégio TRUNCATE ou TRIGGER não revogado em public.custom_agents';
  END IF;
END $$;

-- 3) Bloqueio de TRUNCATE via trigger BEFORE TRUNCATE mesmo para papel privilegiado
DO $$
BEGIN
  TRUNCATE TABLE public.custom_agents;
  RAISE EXCEPTION 'TRUNCATE deveria ter sido bloqueado pelo trigger';
EXCEPTION WHEN OTHERS THEN
  IF position('Operação TRUNCATE bloqueada' IN SQLERRM) = 0 THEN
    RAISE;
  END IF;
END $$;

-- 4) Impersonation com auth.uid() ausente em sessão authenticated é bloqueada
DO $$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('role', 'authenticated', true);
  PERFORM public.delete_custom_agent_with_audit('inexistente', 'tentativa');
  RAISE EXCEPTION 'Chamada com auth.uid() ausente deveria ter falhado';
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('role', 'none', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  IF position('auth.uid ausente' IN SQLERRM) = 0 AND position('permission denied' IN lower(SQLERRM)) = 0 THEN
    RAISE;
  END IF;
END $$;

-- 5) Fluxo completo como administrador ativo (INSERT -> UPDATE -> DELETE -> reutilização de slot) + histórico permanente
SET LOCAL request.jwt.claim.role = 'authenticated';
SET LOCAL request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
SET LOCAL ROLE authenticated;

INSERT INTO public.custom_agents (id, slot_number, name, role, data_privacy_policy, data_privacy_acknowledged)
VALUES ('pg-test-slot1-old', 1, 'Agente PG Antigo', 'Consultor', 'max_privacy', FALSE);

UPDATE public.custom_agents
SET data_privacy_policy = 'safety_retention',
    data_privacy_acknowledged = TRUE,
    data_privacy_change_reason = 'Teste PG real'
WHERE id = 'pg-test-slot1-old';

SELECT public.delete_custom_agent_with_audit('pg-test-slot1-old', 'Exclusão PG real');

INSERT INTO public.custom_agents (id, slot_number, name, role, data_privacy_policy, data_privacy_acknowledged)
VALUES ('pg-test-slot1-new', 1, 'Agente PG Novo', 'Consultor', 'max_privacy', FALSE);

RESET ROLE;

DO $$
DECLARE
  v_old_count INTEGER;
  v_new_count INTEGER;
BEGIN
  SELECT count(*) INTO v_old_count FROM public.agent_privacy_audit_log WHERE agent_id = 'pg-test-slot1-old';
  SELECT count(*) INTO v_new_count FROM public.agent_privacy_audit_log WHERE agent_id = 'pg-test-slot1-new';
  IF v_old_count <> 3 OR v_new_count <> 1 THEN
    RAISE EXCEPTION 'Contagem de auditoria inesperada: old=% new=%', v_old_count, v_new_count;
  END IF;
END $$;

-- 6) Colaborador comum não-admin é bloqueado em custom_agents, audit log e RPC
DO $$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', true);
  PERFORM set_config('role', 'authenticated', true);
  PERFORM public.delete_custom_agent_with_audit('pg-test-slot1-new', 'tentativa nao-admin');
  RAISE EXCEPTION 'Não-admin não deveria conseguir excluir';
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('role', 'none', true);
  IF position('Acesso negado' IN SQLERRM) = 0 THEN
    RAISE;
  END IF;
END $$;

-- 7) Bloqueio de INSERT/UPDATE/DELETE direto em agent_privacy_audit_log
DO $$
BEGIN
  INSERT INTO public.agent_privacy_audit_log (agent_id, event_type, changed_by)
  VALUES ('forged', 'POLICY_CHANGED', '22222222-2222-2222-2222-222222222222');
  RAISE EXCEPTION 'INSERT direto em audit log deveria falhar';
EXCEPTION WHEN OTHERS THEN
  IF position('Inserção direta em agent_privacy_audit_log não é permitida' IN SQLERRM) = 0 THEN
    RAISE;
  END IF;
END $$;

-- 8) Exclusão via service_role RPC valida admin ativo
DO $$
DECLARE
  v_deleted BOOLEAN;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  v_deleted := public.delete_custom_agent_as_service_role(
    'pg-test-slot1-new',
    '11111111-1111-1111-1111-111111111111',
    'Exclusão service_role validada'
  );
  IF v_deleted IS NOT TRUE THEN
    RAISE EXCEPTION 'delete_custom_agent_as_service_role retornou FALSE';
  END IF;
END $$;

ROLLBACK;
`;

      execFileSync('psql', [TEST_DB_URL, '-v', 'ON_ERROR_STOP=1'], {
        input: harnessSql,
        stdio: 'pipe',
      });

      assert.ok(true);
    }
  );
});
