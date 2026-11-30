export type BrainProfile = 'economico' | 'equilibrado' | 'avancado' | 'economic' | 'balanced' | 'advanced' | '';

export type AgentDataPrivacyPolicy = 'max_privacy' | 'safety_retention';
export type ModelPrivacyTier = 'max_privacy' | 'safety_retention' | 'incompatible';

export const DEFAULT_AGENT_DATA_PRIVACY_POLICY: AgentDataPrivacyPolicy = 'max_privacy';
export const MAX_PRIVACY_LABEL = 'Privacidade máxima';
export const MAX_PRIVACY_SUBTITLE =
  'Seus dados não ficam armazenados rotineiramente após o processamento.';
export const SAFETY_RETENTION_LABEL = 'Permitir retenção de segurança';
export const SAFETY_RETENTION_SUBTITLE =
  'O provedor poderá armazenar temporariamente solicitações e respostas para prevenção de abusos, sem utilizá-las para treinamento.';
export const SAFETY_RETENTION_UNAVAILABLE_TEXT =
  'Aguardando configuração de privacidade na OpenRouter.';
export const SAFETY_RETENTION_CONFIRMATION_TEXT =
  'Este modelo pode armazenar temporariamente informações enviadas pela Triverus para fins de segurança. Isso pode incluir documentos e dados financeiros de condomínios. Confirme que sua organização autoriza esse tratamento.';

export interface OpenRouterPrivacyCapabilities {
  safetyRetentionValidated: boolean;
  safetyRetentionUnavailableReason: string | null;
  defaultPolicy: AgentDataPrivacyPolicy;
  options: {
    max_privacy: {
      id: 'max_privacy';
      label: string;
      subtitle: string;
      available: true;
      requiresZdr: true;
      dataCollection: 'deny';
    };
    safety_retention: {
      id: 'safety_retention';
      label: string;
      subtitle: string;
      available: boolean;
      unavailableReason: string | null;
      requiresAdminAcknowledgment: true;
      acknowledgmentText: string;
      dataCollection: 'deny';
      allowsTraining: false;
    };
  };
}

export interface AgentModelOption {
  id: string;
  name: string;
  provider: string;
  isAvailable: boolean;
  badge?: string;
  description: string;
}

export interface OwlAvatarOption {
  id: string;
  name: string;
  gender: 'masculino' | 'feminino';
  url: string;
  isReserved?: boolean;
}

export interface AgentSlotData {
  id: string; // 'slot-1' | 'slot-2' | 'slot-3' | 'slot-4' | 'slot-5'
  slotNumber: number; // 1 to 5
  isOfficial?: boolean;
  name: string;
  role: string;
  avatarUrl: string;
  avatarId?: string;
  prompt: string;
  brainProfile: BrainProfile;
  modelId: string;
  isConfigured: boolean;
  capabilities?: Record<string, boolean>;
  dataPrivacyPolicy?: AgentDataPrivacyPolicy;
  dataPrivacyAcknowledged?: boolean;
  dataPrivacyAcknowledgedAt?: string | null;
  dataPrivacyAcknowledgedBy?: string | null;
  dataPrivacyUpdatedAt?: string | null;
  dataPrivacyUpdatedBy?: string | null;
  dataPrivacyChangeReason?: string;
  updatedAt?: string;
}

export interface AgentCapabilityItem {
  key: string;
  name: string;
  description: string;
  isImplemented: boolean;
  defaultEnabled: boolean;
}

export const AGENT_CAPABILITIES_CATALOG: AgentCapabilityItem[] = [
  {
    key: 'crm',
    name: 'CRM Triverus',
    description: 'Consultas de condomínios, contatos, interações e reuniões no CRM',
    isImplemented: true,
    defaultEnabled: false,
  },
  {
    key: 'auditoria',
    name: 'Auditoria Documental',
    description: 'Análise e verificação de documentos e pareceres',
    isImplemented: true,
    defaultEnabled: false,
  },
  {
    key: 'google_drive',
    name: 'Google Drive',
    description: 'Navegação e leitura de pastas e arquivos no Drive',
    isImplemented: false,
    defaultEnabled: false,
  },
  {
    key: 'memorias',
    name: 'Memórias do Agente',
    description: 'Extração e recuperação de memórias contextuais de longo prazo',
    isImplemented: false,
    defaultEnabled: false,
  },
  {
    key: 'agenda',
    name: 'Agenda Google Calendar',
    description: 'Sincronização e agendamento de eventos e reuniões',
    isImplemented: false,
    defaultEnabled: false,
  },
];


// No official or pre-seeded agents: system begins with 0 agents of 5

export const AVAILABLE_OWL_AVATARS: OwlAvatarOption[] = [
  // Corujas Masculinas (5)
  {
    id: 'coruja-j',
    name: 'Coruja J',
    gender: 'masculino',
    url: 'https://adm.triveruscondo.com/wp-content/uploads/2026/11/j-coruja-macho.webp',
  },
  {
    id: 'coruja-i',
    name: 'Coruja I',
    gender: 'masculino',
    url: 'https://adm.triveruscondo.com/wp-content/uploads/2026/10/i-coruja-macho.webp',
  },
  {
    id: 'coruja-g',
    name: 'Coruja G',
    gender: 'masculino',
    url: 'https://adm.triveruscondo.com/wp-content/uploads/2026/10/g-coruja-macho.webp',
  },
  {
    id: 'coruja-h',
    name: 'Coruja H',
    gender: 'masculino',
    url: 'https://adm.triveruscondo.com/wp-content/uploads/2026/10/h-coruja-macho.webp',
  },
  {
    id: 'coruja-f',
    name: 'Coruja F',
    gender: 'masculino',
    url: 'https://adm.triveruscondo.com/wp-content/uploads/2026/11/f-coruja-macho.webp',
  },
  // Corujas Femininas
  {
    id: 'coruja-a',
    name: 'Coruja A',
    gender: 'feminino',
    url: 'https://adm.triveruscondo.com/wp-content/uploads/2026/10/a-coruja-femea.webp',
  },
  {
    id: 'coruja-b',
    name: 'Coruja B',
    gender: 'feminino',
    url: 'https://adm.triveruscondo.com/wp-content/uploads/2026/10/b-coruja-femea.webp',
  },
  {
    id: 'coruja-c',
    name: 'Coruja C',
    gender: 'feminino',
    url: 'https://adm.triveruscondo.com/wp-content/uploads/2026/10/c-coruja-femea.webp',
  },
  {
    id: 'coruja-d',
    name: 'Coruja D',
    gender: 'feminino',
    url: 'https://adm.triveruscondo.com/wp-content/uploads/2026/11/d-coruja-femea.webp',
  },
  {
    id: 'coruja-e',
    name: 'Coruja E',
    gender: 'feminino',
    url: 'https://adm.triveruscondo.com/wp-content/uploads/2026/10/e-coruja-femea.webp',
  },
];

// Catálogo de modelos agora é carregado exclusivamente de forma dinâmica pela OpenRouter (/api/agents/models)
export const AVAILABLE_MODELS: AgentModelOption[] = [];

export const MAX_AGENT_ROLE_LENGTH = 34;

export function validateAgentRole(role: string): { valid: boolean; trimmed: string; remaining: number } {
  const trimmed = (role || '').trim().slice(0, MAX_AGENT_ROLE_LENGTH);
  return {
    valid: trimmed.length <= MAX_AGENT_ROLE_LENGTH,
    trimmed,
    remaining: Math.max(0, MAX_AGENT_ROLE_LENGTH - trimmed.length),
  };
}
