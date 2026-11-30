import { Type, type FunctionDeclaration } from '@google/genai';
import { createClient } from '@supabase/supabase-js';

export type OperationType = 'read' | 'write';
export type RequiredAuth = 'active_user' | 'active_admin';

export interface ToolContext {
  userId: string;
  userToken?: string;
  isAdmin?: boolean;
  isActive?: boolean;
  userRole?: string;
  userPermissions?: Record<string, boolean>;
  scopedSupabase?: any;
  supabaseAdmin?: any;
  snapshot?: any;
  agentCapabilities?: Record<string, boolean>;
  agentName?: string;
  agentModelId?: string;
  agent?: any;
  scopedCondoId?: string;
  scopedCategory?: string;
  customDataProvider?: (name: string, args: any) => Promise<any>;
}

export interface ToolParameterProperty {
  type: 'string' | 'integer' | 'number' | 'boolean' | 'array' | 'object';
  description: string;
  enum?: string[];
  items?: any;
}

export interface ToolParametersSchema {
  type: 'object';
  properties: Record<string, ToolParameterProperty>;
  required?: string[];
}

export interface ToolDefinition {
  id: string;
  name: string;
  description: string;
  module: 'crm' | 'auditoria' | 'system';
  capabilityKey?: string;
  operationType: OperationType;
  requiredAuth: RequiredAuth;
  parameters: ToolParametersSchema;
  execute: (args: any, context: ToolContext) => Promise<any>;
}

class ToolRegistryClass {
  private tools: Map<string, ToolDefinition> = new Map();

  public registerTool(tool: ToolDefinition): void {
    if (!tool.name) {
      throw new Error('Impossível registrar ferramenta sem nome.');
    }
    this.tools.set(tool.name, tool);
  }

  public getTool(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  public getAllTools(): ToolDefinition[] {
    return Array.from(this.tools.values());
  }

  public getToolsForModule(moduleName: 'crm' | 'auditoria' | 'system'): ToolDefinition[] {
    return this.getAllTools().filter((t) => t.module === moduleName);
  }

  /**
   * Converte a definição de parâmetros canônica para o formato FunctionDeclaration do Google GenAI SDK.
   */
  public toGeminiTools(toolsList?: ToolDefinition[]): FunctionDeclaration[] {
    const list = toolsList || this.getAllTools();
    return list.map((tool) => {
      const geminiProps: Record<string, any> = {};
      for (const [key, prop] of Object.entries(tool.parameters.properties)) {
        let genType = Type.STRING;
        if (prop.type === 'integer' || prop.type === 'number') genType = Type.NUMBER;
        if (prop.type === 'boolean') genType = Type.BOOLEAN;
        if (prop.type === 'array') genType = Type.ARRAY;
        if (prop.type === 'object') genType = Type.OBJECT;

        geminiProps[key] = {
          type: genType,
          description: prop.description,
        };
      }

      return {
        name: tool.name,
        description: tool.description,
        parameters: {
          type: Type.OBJECT,
          properties: geminiProps,
          required: tool.parameters.required,
        },
      };
    });
  }

  /**
   * Converte a definição de parâmetros canônica para o formato JSON Schema da OpenAI.
   */
  public toOpenAITools(toolsList?: ToolDefinition[]): any[] {
    const list = toolsList || this.getAllTools();
    return list.map((tool) => ({
      type: 'function' as const,
      function: {
        name: tool.name,
        description: tool.description,
        parameters: {
          type: 'object',
          properties: tool.parameters.properties,
          required: tool.parameters.required,
        },
      },
    }));
  }

  /**
   * Executor central de ferramentas com controle de autorização rigoroso por recurso, capacidade e tipo de operação.
   */
  public async executeTool(name: string, args: any, context: ToolContext): Promise<any> {
    const { userId, customDataProvider, agentCapabilities } = context || {};
    const hasExplicitNullSupabase = Boolean(
      context && Object.prototype.hasOwnProperty.call(context, 'supabaseAdmin') && context.supabaseAdmin === null
    );
    const supabaseAdmin = hasExplicitNullSupabase
      ? null
      : (context?.supabaseAdmin || getDefaultSupabaseAdmin());
    const authLookupClient = supabaseAdmin || context?.scopedSupabase || null;

    // 1. Validação de autenticação obrigatória
    if (!userId || userId === 'anonymous') {
      return {
        ok: false,
        error: 'unauthorized',
        message: 'Acesso não autorizado: sessão de usuário inválida ou ausente.',
      };
    }

    const tool = this.getTool(name);
    const hasAgentContext = Boolean(
      agentCapabilities !== undefined ||
      context?.agent !== undefined ||
      context?.agentName !== undefined ||
      context?.agentModelId !== undefined
    );
    const effectiveCapabilities = agentCapabilities ?? context?.agent?.capabilities;
    const requiredCapabilityKey =
      tool?.capabilityKey ||
      (tool && (tool.module === 'crm' || tool.module === 'auditoria') ? tool.module : undefined);

    // 2. Provedor de dados customizado para testes isolados (ainda respeita bloqueio de capacidade do agente)
    if (customDataProvider) {
      if (hasAgentContext && requiredCapabilityKey && !Boolean(effectiveCapabilities?.[requiredCapabilityKey])) {
        return {
          ok: false,
          error: 'capability_disabled',
          message: `A capacidade "${requiredCapabilityKey}" está desabilitada para este agente.`,
        };
      }
      return await customDataProvider(name, args);
    }

    if (!tool) {
      return {
        ok: false,
        error: 'unknown_tool',
        message: `Ferramenta "${name}" não está cadastrada no Tool Registry da Triverus.`,
      };
    }

    // 3. Validação do usuário e autorização
    let enrichedContext: ToolContext = { ...context, supabaseAdmin };

    if (authLookupClient && userId !== 'test_user') {
      try {
        let activeLookupClient = authLookupClient;
        let { data: profile, error: profErr } = await activeLookupClient
          .from('profiles')
          .select('id, is_active, role, deleted_at')
          .eq('id', userId)
          .maybeSingle();

        if (
          profErr &&
          context?.scopedSupabase &&
          activeLookupClient !== context.scopedSupabase &&
          (String(profErr.code || '') === '42501' || /permission denied|insufficient privilege/i.test(String(profErr.message || '')))
        ) {
          activeLookupClient = context.scopedSupabase;
          const retryProf = await activeLookupClient
            .from('profiles')
            .select('id, is_active, role, deleted_at')
            .eq('id', userId)
            .maybeSingle();
          profile = retryProf.data;
          profErr = retryProf.error;
        }

        if (profErr) {
          return {
            ok: false,
            error: 'database_error',
            message: `Erro ao verificar autorização do usuário: ${profErr.message}`,
          };
        }

        if (!profile || profile.is_active !== true || profile.deleted_at) {
          return {
            ok: false,
            error: 'inactive_user',
            message: 'Acesso negado: conta de usuário inativa ou inexistente no CRM Triverus.',
          };
        }

        const normalizedRole = String(profile.role || '').toLowerCase().trim();
        const isAdmin = normalizedRole === 'admin' || normalizedRole === 'administrador';
        let userPerms = context.userPermissions;
        if (!userPerms) {
          const { data: up } = await activeLookupClient
            .from('user_permissions')
            .select('*')
            .eq('user_id', userId)
            .maybeSingle();
          userPerms = up || {};
        }

        enrichedContext = {
          ...enrichedContext,
          isAdmin: context.isAdmin ?? isAdmin,
          isActive: true,
          userRole: context.userRole || profile.role,
          userPermissions: userPerms,
        };
      } catch (err: any) {
        return {
          ok: false,
          error: 'database_error',
          message: `Erro ao validar usuário no CRM: ${err?.message || err}`,
        };
      }
    } else {
      // Para ambiente mock / test_user
      if (context.isActive === false) {
        return {
          ok: false,
          error: 'inactive_user',
          message: 'Acesso negado: conta inativa.',
        };
      }
    }

    // 4. Validação fail-closed de capacidade do agente
    if (requiredCapabilityKey && hasAgentContext) {
      const isCapEnabled = Boolean(effectiveCapabilities?.[requiredCapabilityKey]);
      if (!isCapEnabled) {
        return {
          ok: false,
          error: 'capability_disabled',
          message: `A capacidade "${requiredCapabilityKey}" está desabilitada para este agente.`,
        };
      }
    }

    // 5. Diferenciação de escrita: exige permissão individual específica (usando colunas reais de user_permissions)
    if (tool.operationType === 'write') {
      const hasWritePermission = Boolean(
        enrichedContext.isAdmin ||
        enrichedContext.userPermissions?.can_manage_leads ||
        enrichedContext.userPermissions?.can_manage_contacts ||
        enrichedContext.userPermissions?.can_manage_notes ||
        enrichedContext.userPermissions?.can_change_stage
      );

      if (!hasWritePermission) {
        return {
          ok: false,
          error: 'permission_denied',
          message: 'Acesso negado: seu usuário não possui permissão individual para criar ou editar registros no CRM.',
        };
      }

      return {
        ok: false,
        error: 'read_only_restriction',
        message: 'Operações de gravação/edição no CRM não são permitidas via chat. Faça a alteração pelo Pipeline.',
      };
    }

    // 6. Validação de permissão de administrador
    if (tool.requiredAuth === 'active_admin' && !enrichedContext.isAdmin) {
      return {
        ok: false,
        error: 'forbidden',
        message: 'Acesso negado: esta ferramenta requer privilégios de administrador ativo.',
      };
    }

    // 7. Executar a ferramenta com rastreamento não-PII
    const startedAt = Date.now();
    try {
      const result = await tool.execute(args, enrichedContext);
      const isOk = result?.ok !== false;
      console.log('[ToolRegistry Trace]', JSON.stringify({
        tool: name,
        module: tool.module,
        ok: isOk,
        ...(isOk ? {} : { error: result?.error || 'tool_error' }),
        durationMs: Date.now() - startedAt,
        hasScopedSupabase: Boolean(context?.scopedSupabase),
        hasSupabaseAdmin: Boolean(supabaseAdmin),
        ...(result?._diagnostics ? { diagnostics: result._diagnostics } : {}),
      }));
      return result;
    } catch (err: any) {
      console.log('[ToolRegistry Trace]', JSON.stringify({
        tool: name,
        module: tool.module,
        ok: false,
        error: 'tool_execution_exception',
        durationMs: Date.now() - startedAt,
      }));
      return {
        ok: false,
        error: 'tool_execution_exception',
        message: `Erro ao executar a ferramenta "${name}": ${err?.message || err}`,
      };
    }
  }
}

let defaultAdminClient: any = null;
function getDefaultSupabaseAdmin(): any {
  if (defaultAdminClient) return defaultAdminClient;
  const url = (process.env.VITE_SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim();
  if (url && key) {
    try {
      defaultAdminClient = createClient(url, key, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
      return defaultAdminClient;
    } catch {
      return null;
    }
  }
  return null;
}

export const ToolRegistry = new ToolRegistryClass();
