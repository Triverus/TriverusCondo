-- ==============================================================================
-- MIGRATION: Agent Data Privacy Control (Zero Data Retention vs Safety Retention)
-- Version: 20261118000000 (Hardened Final)
-- Description:
--   1. Adiciona controle explícito de privacidade de dados por agente na tabela
--      public.custom_agents:
--        - 'max_privacy' (Padrão obrigatório): exige Zero Data Retention (ZDR),
--          sem retenção rotineira e sem treinamento de modelos.
--        - 'safety_retention': permite retenção temporária exclusivamente para
--          prevenção de abusos/segurança pelo provedor, SEM autorização para
--          treinamento de modelos (data_collection: 'deny').
--   2. Protege permissões em public.custom_agents:
--        - Revoga explicitamente TRUNCATE, TRIGGER e REFERENCES de PUBLIC, anon,
--          authenticated e service_role (preservando SELECT, INSERT, UPDATE, DELETE
--          sujeitos às políticas RLS).
--        - Adiciona triggers BEFORE TRUNCATE FOR EACH STATEMENT como defesa em
--          profundidade em public.custom_agents e public.agent_privacy_audit_log.
--   3. Compatibilidade validada com triggers existentes em public.custom_agents
--      (ordem alfabética de execução BEFORE no PostgreSQL):
--        1º trg_custom_agents_created_by (preexistente em produção)
--        2º trg_custom_agents_privacy_guard (esta migração — não altera created_by/updated_at/updated_by)
--        3º trg_custom_agents_updated_at (preexistente em produção)
--        4º trg_custom_agents_privacy_audit (AFTER INSERT OR UPDATE OR DELETE)
--   4. Cria tabela permanente e imutável public.agent_privacy_audit_log SEM FK/
--      ON DELETE CASCADE para preservar 100% do histórico mesmo após exclusão do
--      agente ou reutilização de qualquer um dos 5 slots globais.
--   5. Protege as RPCs de exclusão contra falsificação de administrador:
--        - public.delete_custom_agent_with_audit(p_agent_id, p_reason): exclusiva
--          para authenticated, sem parâmetro p_admin_user_id, exige auth.uid() e is_admin().
--        - public.delete_custom_agent_as_service_role(p_agent_id, p_admin_user_id, p_reason):
--          exclusiva para service_role, valida contexto privilegiado e administrador ativo.
--   6. Reutiliza as funções de segurança existentes:
--      - public.is_active_user()
--      - public.is_admin() (que já exige role = 'admin' e is_active = true)
--
-- ATENÇÃO: NÃO EXECUTAR DIRETAMENTE EM PRODUÇÃO SEM VALIDAÇÃO E APROVAÇÃO.
-- ==============================================================================

-- 1. COLUNAS DE PRIVACIDADE DE DADOS NA TABELA public.custom_agents
ALTER TABLE public.custom_agents
  ADD COLUMN IF NOT EXISTS data_privacy_policy VARCHAR(30) NOT NULL DEFAULT 'max_privacy',
  ADD COLUMN IF NOT EXISTS data_privacy_acknowledged BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS data_privacy_acknowledged_at TIMESTAMPTZ DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS data_privacy_acknowledged_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS data_privacy_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS data_privacy_updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS data_privacy_change_reason TEXT DEFAULT NULL;

-- Garantir CHECK constraints idempotentes em public.custom_agents
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_custom_agents_data_privacy_policy'
      AND conrelid = 'public.custom_agents'::regclass
  ) THEN
    ALTER TABLE public.custom_agents
      ADD CONSTRAINT chk_custom_agents_data_privacy_policy
      CHECK (data_privacy_policy IN ('max_privacy', 'safety_retention'));
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_custom_agents_safety_retention_ack'
      AND conrelid = 'public.custom_agents'::regclass
  ) THEN
    ALTER TABLE public.custom_agents
      ADD CONSTRAINT chk_custom_agents_safety_retention_ack
      CHECK (
        (data_privacy_policy = 'max_privacy' AND data_privacy_acknowledged = FALSE)
        OR (data_privacy_policy = 'safety_retention' AND data_privacy_acknowledged = TRUE)
      );
  END IF;
END
$$;

-- 2. HARDENING DE PERMISSÕES EM public.custom_agents (BLOQUEIO DE TRUNCATE E TRIGGER)
--    Preserva exclusivamente SELECT, INSERT, UPDATE, DELETE (sujeitos ao RLS para authenticated).
REVOKE ALL ON public.custom_agents FROM PUBLIC, anon;
REVOKE TRUNCATE, TRIGGER, REFERENCES ON public.custom_agents FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.custom_agents TO authenticated, service_role;

-- 3. TABELA PERMANENTE E IMUTÁVEL DE AUDITORIA DE PRIVACIDADE (SEM ON DELETE CASCADE)
--    Observação: agent_id NÃO possui FK para public.custom_agents(id) para que a
--    exclusão de um agente ou reutilização de um dos 5 slots jamais apague ou
--    bloqueie o histórico permanente de auditoria.
CREATE TABLE IF NOT EXISTS public.agent_privacy_audit_log (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  agent_id TEXT NOT NULL,
  agent_name TEXT,
  slot_number SMALLINT,
  event_type VARCHAR(30) NOT NULL DEFAULT 'POLICY_CHANGED'
    CHECK (event_type IN ('CREATED', 'POLICY_CHANGED', 'DELETED')),
  previous_policy VARCHAR(30)
    CHECK (previous_policy IS NULL OR previous_policy IN ('max_privacy', 'safety_retention')),
  new_policy VARCHAR(30)
    CHECK (new_policy IS NULL OR new_policy IN ('max_privacy', 'safety_retention')),
  acknowledged BOOLEAN NOT NULL DEFAULT FALSE,
  changed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  changed_by_email TEXT,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_agent_privacy_audit_log_agent_changed
  ON public.agent_privacy_audit_log (agent_id, changed_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_privacy_audit_log_slot_changed
  ON public.agent_privacy_audit_log (slot_number, changed_at DESC);

-- 4. CONCESSÃO ESTRITA DE PERMISSÕES EM public.agent_privacy_audit_log
--    Somente SELECT permitido; TRUNCATE/TRIGGER/INSERT/UPDATE/DELETE revogados de todos os papéis não proprietários.
REVOKE ALL ON public.agent_privacy_audit_log FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.agent_privacy_audit_log TO authenticated, service_role;

-- 5. BLOQUEIO DE TRUNCATE COMO DEFESA EM PROFUNDIDADE (BEFORE TRUNCATE FOR EACH STATEMENT)
CREATE OR REPLACE FUNCTION public.prevent_custom_agents_privacy_truncate()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'Operação TRUNCATE bloqueada em %.%: histórico permanente de privacidade exige exclusões individuais auditadas.', TG_TABLE_SCHEMA, TG_TABLE_NAME;
END;
$$;

DROP TRIGGER IF EXISTS trg_custom_agents_prevent_truncate ON public.custom_agents;
CREATE TRIGGER trg_custom_agents_prevent_truncate
  BEFORE TRUNCATE ON public.custom_agents
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.prevent_custom_agents_privacy_truncate();

DROP TRIGGER IF EXISTS trg_agent_privacy_audit_log_prevent_truncate ON public.agent_privacy_audit_log;
CREATE TRIGGER trg_agent_privacy_audit_log_prevent_truncate
  BEFORE TRUNCATE ON public.agent_privacy_audit_log
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.prevent_custom_agents_privacy_truncate();

-- 6. ROW LEVEL SECURITY PARA public.agent_privacy_audit_log (LEITURA EXCLUSIVA PARA ADMINISTRADORES ATIVOS)
ALTER TABLE public.agent_privacy_audit_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "agent_privacy_audit_select_admin" ON public.agent_privacy_audit_log;
CREATE POLICY "agent_privacy_audit_select_admin" ON public.agent_privacy_audit_log
  FOR SELECT TO authenticated
  USING (public.is_admin() IS TRUE);

DROP POLICY IF EXISTS "agent_privacy_audit_insert_admin" ON public.agent_privacy_audit_log;

-- 7. TRIGGER DE IMUTABILIDADE E BLOQUEIO DE INSERÇÃO DIRETA EM public.agent_privacy_audit_log
CREATE OR REPLACE FUNCTION public.handle_agent_privacy_audit_log_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF pg_trigger_depth() < 2 OR current_setting('triverus.privacy_audit_trigger', true) IS DISTINCT FROM '1' THEN
      RAISE EXCEPTION 'Inserção direta em agent_privacy_audit_log não é permitida. Registros de auditoria são gerados exclusivamente de forma transacional por alterações em custom_agents.';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    -- Permite apenas a ação referencial ON DELETE SET NULL caso o usuário em auth.users seja removido
    IF NEW.changed_by IS NULL
       AND OLD.changed_by IS NOT NULL
       AND (to_jsonb(OLD) - 'changed_by') = (to_jsonb(NEW) - 'changed_by') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'agent_privacy_audit_log é imutável (append-only): atualizações não são permitidas.';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'agent_privacy_audit_log é imutável (append-only): exclusões não são permitidas.';
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_agent_privacy_audit_log_guard ON public.agent_privacy_audit_log;
CREATE TRIGGER trg_agent_privacy_audit_log_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.agent_privacy_audit_log
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_agent_privacy_audit_log_guard();

-- 8. TRIGGER DE PROTEÇÃO E NORMALIZAÇÃO DE PRIVACIDADE EM public.custom_agents (BEFORE INSERT OR UPDATE)
--    Ordem alfabética BEFORE garantida com triggers preexistentes em produção:
--      1) trg_custom_agents_created_by  -> define created_by no INSERT
--      2) trg_custom_agents_privacy_guard -> valida autoria/política sem sobrescrever created_by/updated_by/updated_at
--      3) trg_custom_agents_updated_at  -> atualiza updated_at e updated_by no UPDATE
CREATE OR REPLACE FUNCTION public.handle_custom_agents_privacy_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor UUID;
  v_reason TEXT;
  v_privacy_changed BOOLEAN := FALSE;
  v_jwt_role TEXT;
  v_role_setting TEXT;
  v_is_privileged_context BOOLEAN := FALSE;
  v_actor_is_active_admin BOOLEAN := FALSE;
BEGIN
  -- Captura motivo transacional opcional sem persisti-lo na linha de custom_agents
  v_reason := NULLIF(btrim(COALESCE(NEW.data_privacy_change_reason, '')), '');
  PERFORM set_config('triverus.privacy_change_reason', COALESCE(v_reason, ''), true);
  NEW.data_privacy_change_reason := NULL;

  -- Normalização obrigatória para padrão 'max_privacy' quando omitido
  NEW.data_privacy_policy := COALESCE(NULLIF(btrim(COALESCE(NEW.data_privacy_policy, '')), ''), 'max_privacy');

  -- Identificação confiável do autor: ignora qualquer spoofing vindo de sessão autenticada
  IF auth.uid() IS NOT NULL THEN
    IF public.is_admin() IS NOT TRUE THEN
      RAISE EXCEPTION 'Acesso negado: apenas administradores ativos podem configurar ou alterar privacidade de agentes.';
    END IF;
    v_actor := auth.uid();
  ELSE
    v_jwt_role := NULLIF(btrim(COALESCE(
      NULLIF(current_setting('request.jwt.claim.role', true), ''),
      NULLIF((NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'), ''),
      ''
    )), '');
    v_role_setting := NULLIF(btrim(COALESCE(current_setting('role', true), '')), '');

    v_is_privileged_context :=
      (
        v_jwt_role = 'service_role'
        AND (v_role_setting IS NULL OR v_role_setting IN ('none', 'service_role'))
      )
      OR (
        v_jwt_role IS NULL
        AND session_user IN ('postgres', 'supabase_admin')
        AND (v_role_setting IS NULL OR v_role_setting IN ('none', 'postgres', 'service_role', 'supabase_admin'))
      );

    IF NOT v_is_privileged_context THEN
      RAISE EXCEPTION 'Acesso negado: sessão sem auth.uid() válido não possui privilégio para configurar ou alterar privacidade de agentes.';
    END IF;

    v_actor := COALESCE(
      NULLIF(current_setting('triverus.acting_user_id', true), '')::uuid,
      NEW.data_privacy_updated_by,
      NEW.updated_by,
      NEW.created_by
    );
  END IF;

  -- Exige administrador ativo confirmado para qualquer habilitação de safety_retention
  IF NEW.data_privacy_policy = 'safety_retention' THEN
    IF v_actor IS NULL THEN
      RAISE EXCEPTION 'Identificador de administrador ativo obrigatório para habilitar "safety_retention".';
    END IF;
    SELECT EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = v_actor
        AND p.role = 'admin'
        AND p.is_active IS TRUE
    ) INTO v_actor_is_active_admin;
    IF v_actor_is_active_admin IS NOT TRUE THEN
      RAISE EXCEPTION 'Acesso negado: apenas administradores ativos podem habilitar "safety_retention".';
    END IF;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.data_privacy_updated_at := NOW();
    NEW.data_privacy_updated_by := v_actor;

    IF NEW.data_privacy_policy = 'max_privacy' THEN
      NEW.data_privacy_acknowledged := FALSE;
      NEW.data_privacy_acknowledged_at := NULL;
      NEW.data_privacy_acknowledged_by := NULL;
    ELSIF NEW.data_privacy_policy = 'safety_retention' THEN
      IF NEW.data_privacy_acknowledged IS NOT TRUE THEN
        RAISE EXCEPTION 'Confirmação explícita de administrador ativo (data_privacy_acknowledged = TRUE) é obrigatória para "safety_retention".';
      END IF;
      NEW.data_privacy_acknowledged := TRUE;
      NEW.data_privacy_acknowledged_at := NOW();
      NEW.data_privacy_acknowledged_by := v_actor;
    END IF;

    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE'
  v_privacy_changed :=
    (NEW.data_privacy_policy IS DISTINCT FROM OLD.data_privacy_policy)
    OR (NEW.data_privacy_acknowledged IS DISTINCT FROM OLD.data_privacy_acknowledged)
    OR (NEW.id IS DISTINCT FROM OLD.id);

  IF v_privacy_changed THEN
    NEW.data_privacy_updated_at := NOW();
    NEW.data_privacy_updated_by := v_actor;

    IF NEW.data_privacy_policy = 'max_privacy' THEN
      NEW.data_privacy_acknowledged := FALSE;
      NEW.data_privacy_acknowledged_at := NULL;
      NEW.data_privacy_acknowledged_by := NULL;
    ELSIF NEW.data_privacy_policy = 'safety_retention' THEN
      IF NEW.data_privacy_acknowledged IS NOT TRUE THEN
        RAISE EXCEPTION 'Confirmação explícita de administrador ativo (data_privacy_acknowledged = TRUE) é obrigatória para "safety_retention".';
      END IF;
      IF (OLD.data_privacy_policy IS DISTINCT FROM 'safety_retention')
         OR (OLD.data_privacy_acknowledged IS NOT TRUE)
         OR (OLD.id IS DISTINCT FROM NEW.id) THEN
        NEW.data_privacy_acknowledged := TRUE;
        NEW.data_privacy_acknowledged_at := NOW();
        NEW.data_privacy_acknowledged_by := v_actor;
      ELSE
        NEW.data_privacy_acknowledged := TRUE;
        NEW.data_privacy_acknowledged_at := COALESCE(OLD.data_privacy_acknowledged_at, NOW());
        NEW.data_privacy_acknowledged_by := COALESCE(OLD.data_privacy_acknowledged_by, v_actor);
      END IF;
    END IF;
  ELSE
    -- Edições sem mudança de privacidade preservam metadados de privacidade imutáveis
    NEW.data_privacy_acknowledged := OLD.data_privacy_acknowledged;
    NEW.data_privacy_acknowledged_at := OLD.data_privacy_acknowledged_at;
    NEW.data_privacy_acknowledged_by := OLD.data_privacy_acknowledged_by;
    NEW.data_privacy_updated_at := OLD.data_privacy_updated_at;
    NEW.data_privacy_updated_by := OLD.data_privacy_updated_by;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_custom_agents_privacy_guard ON public.custom_agents;
CREATE TRIGGER trg_custom_agents_privacy_guard
  BEFORE INSERT OR UPDATE ON public.custom_agents
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_custom_agents_privacy_guard();

-- 9. TRIGGER TRANSACIONAL DE AUDITORIA EM public.custom_agents (AFTER INSERT OR UPDATE OR DELETE)
CREATE OR REPLACE FUNCTION public.handle_custom_agents_privacy_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor UUID;
  v_actor_email TEXT;
  v_old_actor UUID;
  v_old_actor_email TEXT;
  v_reason TEXT;
  v_event VARCHAR(30);
BEGIN
  v_reason := NULLIF(current_setting('triverus.privacy_change_reason', true), '');

  PERFORM set_config('triverus.privacy_audit_trigger', '1', true);

  IF TG_OP = 'INSERT' THEN
    v_actor := COALESCE(
      auth.uid(),
      NULLIF(current_setting('triverus.acting_user_id', true), '')::uuid,
      NEW.data_privacy_updated_by,
      NEW.updated_by,
      NEW.created_by
    );
    SELECT p.email INTO v_actor_email FROM public.profiles p WHERE p.id = v_actor;

    INSERT INTO public.agent_privacy_audit_log (
      agent_id,
      agent_name,
      slot_number,
      event_type,
      previous_policy,
      new_policy,
      acknowledged,
      changed_by,
      changed_by_email,
      changed_at,
      reason
    ) VALUES (
      NEW.id,
      NEW.name,
      NEW.slot_number,
      'CREATED',
      NULL,
      NEW.data_privacy_policy,
      NEW.data_privacy_acknowledged,
      v_actor,
      v_actor_email,
      NOW(),
      COALESCE(v_reason, format('Agente criado com política "%s"', NEW.data_privacy_policy))
    );

  ELSIF TG_OP = 'UPDATE' THEN
    v_actor := COALESCE(
      auth.uid(),
      NULLIF(current_setting('triverus.acting_user_id', true), '')::uuid,
      NEW.data_privacy_updated_by,
      NEW.updated_by
    );
    SELECT p.email INTO v_actor_email FROM public.profiles p WHERE p.id = v_actor;

    IF OLD.id IS DISTINCT FROM NEW.id THEN
      -- Reutilização de slot com novo agent_id: encerra histórico do agente anterior e inicia o do novo
      v_old_actor := COALESCE(v_actor, OLD.data_privacy_updated_by, OLD.updated_by);
      SELECT p.email INTO v_old_actor_email FROM public.profiles p WHERE p.id = v_old_actor;

      INSERT INTO public.agent_privacy_audit_log (
        agent_id,
        agent_name,
        slot_number,
        event_type,
        previous_policy,
        new_policy,
        acknowledged,
        changed_by,
        changed_by_email,
        changed_at,
        reason
      ) VALUES (
        OLD.id,
        OLD.name,
        OLD.slot_number,
        'DELETED',
        OLD.data_privacy_policy,
        NULL,
        OLD.data_privacy_acknowledged,
        v_old_actor,
        v_old_actor_email,
        NOW(),
        'Agente substituído na reutilização do slot'
      );

      INSERT INTO public.agent_privacy_audit_log (
        agent_id,
        agent_name,
        slot_number,
        event_type,
        previous_policy,
        new_policy,
        acknowledged,
        changed_by,
        changed_by_email,
        changed_at,
        reason
      ) VALUES (
        NEW.id,
        NEW.name,
        NEW.slot_number,
        'CREATED',
        NULL,
        NEW.data_privacy_policy,
        NEW.data_privacy_acknowledged,
        v_actor,
        v_actor_email,
        NOW(),
        COALESCE(v_reason, format('Agente criado no slot %s com política "%s"', NEW.slot_number, NEW.data_privacy_policy))
      );

    ELSIF (NEW.data_privacy_policy IS DISTINCT FROM OLD.data_privacy_policy)
       OR (NEW.data_privacy_acknowledged IS DISTINCT FROM OLD.data_privacy_acknowledged) THEN
      v_event := 'POLICY_CHANGED';

      INSERT INTO public.agent_privacy_audit_log (
        agent_id,
        agent_name,
        slot_number,
        event_type,
        previous_policy,
        new_policy,
        acknowledged,
        changed_by,
        changed_by_email,
        changed_at,
        reason
      ) VALUES (
        NEW.id,
        NEW.name,
        NEW.slot_number,
        v_event,
        OLD.data_privacy_policy,
        NEW.data_privacy_policy,
        NEW.data_privacy_acknowledged,
        v_actor,
        v_actor_email,
        NOW(),
        COALESCE(v_reason, format('Alteração administrativa para política "%s"', NEW.data_privacy_policy))
      );
    END IF;

  ELSIF TG_OP = 'DELETE' THEN
    v_actor := COALESCE(
      auth.uid(),
      NULLIF(current_setting('triverus.acting_user_id', true), '')::uuid,
      OLD.data_privacy_updated_by,
      OLD.updated_by
    );
    SELECT p.email INTO v_actor_email FROM public.profiles p WHERE p.id = v_actor;

    INSERT INTO public.agent_privacy_audit_log (
      agent_id,
      agent_name,
      slot_number,
      event_type,
      previous_policy,
      new_policy,
      acknowledged,
      changed_by,
      changed_by_email,
      changed_at,
      reason
    ) VALUES (
      OLD.id,
      OLD.name,
      OLD.slot_number,
      'DELETED',
      OLD.data_privacy_policy,
      NULL,
      OLD.data_privacy_acknowledged,
      v_actor,
      v_actor_email,
      NOW(),
      COALESCE(v_reason, 'Agente excluído (histórico de privacidade preservado)')
    );
  END IF;

  PERFORM set_config('triverus.privacy_audit_trigger', '0', true);
  PERFORM set_config('triverus.privacy_change_reason', '', true);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_custom_agents_privacy_audit ON public.custom_agents;
CREATE TRIGGER trg_custom_agents_privacy_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.custom_agents
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_custom_agents_privacy_audit();

-- 10. RPCS TRANSACIONAIS PARA EXCLUSÃO SEGURA SEM FALSIFICAÇÃO DE ADMINISTRADOR
-- Remove assinatura anterior que aceitava p_admin_user_id em contexto potencialmente não privilegiado
DROP FUNCTION IF EXISTS public.delete_custom_agent_with_audit(TEXT, UUID, TEXT);

-- 10.1 RPC para sessões autenticadas (authenticated): utiliza EXCLUSIVAMENTE auth.uid() + is_admin()
CREATE OR REPLACE FUNCTION public.delete_custom_agent_with_audit(
  p_agent_id TEXT,
  p_reason TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor UUID;
  v_deleted_count INTEGER := 0;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Acesso negado: autenticação Supabase obrigatória (auth.uid ausente).';
  END IF;

  IF public.is_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Acesso negado: apenas administradores ativos podem excluir agentes globais.';
  END IF;

  PERFORM set_config('triverus.acting_user_id', v_actor::text, true);
  PERFORM set_config(
    'triverus.privacy_change_reason',
    COALESCE(NULLIF(btrim(COALESCE(p_reason, '')), ''), 'Agente excluído pelo administrador'),
    true
  );

  DELETE FROM public.custom_agents
  WHERE id = p_agent_id;

  GET DIAGNOSTICS v_deleted_count = ROW_COUNT;

  PERFORM set_config('triverus.acting_user_id', '', true);
  PERFORM set_config('triverus.privacy_change_reason', '', true);

  RETURN v_deleted_count > 0;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_custom_agent_with_audit(TEXT, TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.delete_custom_agent_with_audit(TEXT, TEXT) TO authenticated;

-- 10.2 RPC exclusiva para chamadas privilegiadas de backend (service_role)
CREATE OR REPLACE FUNCTION public.delete_custom_agent_as_service_role(
  p_agent_id TEXT,
  p_admin_user_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_jwt_role TEXT;
  v_role_setting TEXT;
  v_is_privileged_context BOOLEAN := FALSE;
  v_is_active_admin BOOLEAN := FALSE;
  v_deleted_count INTEGER := 0;
BEGIN
  v_jwt_role := NULLIF(btrim(COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    NULLIF((NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'), ''),
    ''
  )), '');
  v_role_setting := NULLIF(btrim(COALESCE(current_setting('role', true), '')), '');

  v_is_privileged_context :=
    (
      v_jwt_role = 'service_role'
      AND (v_role_setting IS NULL OR v_role_setting IN ('none', 'service_role'))
    )
    OR (
      v_jwt_role IS NULL
      AND session_user IN ('postgres', 'supabase_admin')
      AND (v_role_setting IS NULL OR v_role_setting IN ('none', 'postgres', 'service_role', 'supabase_admin'))
    );

  IF NOT v_is_privileged_context THEN
    RAISE EXCEPTION 'Acesso negado: função restrita ao contexto privilegiado service_role.';
  END IF;

  IF p_admin_user_id IS NULL THEN
    RAISE EXCEPTION 'Identificador de administrador ativo obrigatório para exclusão de agente.';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = p_admin_user_id
      AND p.role = 'admin'
      AND p.is_active IS TRUE
  ) INTO v_is_active_admin;

  IF v_is_active_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'Acesso negado: apenas administradores ativos podem excluir agentes globais.';
  END IF;

  PERFORM set_config('triverus.acting_user_id', p_admin_user_id::text, true);
  PERFORM set_config(
    'triverus.privacy_change_reason',
    COALESCE(NULLIF(btrim(COALESCE(p_reason, '')), ''), 'Agente excluído pelo administrador'),
    true
  );

  DELETE FROM public.custom_agents
  WHERE id = p_agent_id;

  GET DIAGNOSTICS v_deleted_count = ROW_COUNT;

  PERFORM set_config('triverus.acting_user_id', '', true);
  PERFORM set_config('triverus.privacy_change_reason', '', true);

  RETURN v_deleted_count > 0;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_custom_agent_as_service_role(TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_custom_agent_as_service_role(TEXT, UUID, TEXT) TO service_role;
