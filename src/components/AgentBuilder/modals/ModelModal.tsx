import React, { useState, useEffect, useMemo, useRef, Component, type ErrorInfo, type ReactNode } from 'react';
import {
  X,
  Check,
  RefreshCw,
  AlertTriangle,
  Cpu,
  Search,
  KeyRound,
  Database,
  Coins,
  ExternalLink,
  Wallet,
  ChevronDown,
  SlidersHorizontal,
  Building2,
  ShieldCheck,
  ShieldAlert,
} from 'lucide-react';
import {
  fetchDynamicModelCatalog,
  refreshDynamicModelCatalog,
  fetchOpenRouterAdminUsage,
  getDefaultPrivacyCapabilities,
  type OpenRouterAdminUsageResponse,
} from '../../../lib/agentStore';
import {
  DEFAULT_AGENT_DATA_PRIVACY_POLICY,
  MAX_PRIVACY_LABEL,
  SAFETY_RETENTION_CONFIRMATION_TEXT,
  SAFETY_RETENTION_LABEL,
  SAFETY_RETENTION_UNAVAILABLE_TEXT,
  type AgentDataPrivacyPolicy,
  type OpenRouterPrivacyCapabilities,
} from '../../../types/agentBuilder';
import { useUserPermissions } from '../../../lib/permissionsContext';
import { InfoTooltip } from '../../ui/InfoTooltip';
import { SkeletonModelCard } from '../../ui/Skeleton';
import { DeveloperLogo } from './DeveloperLogos';
import {
  COST_SPEC_TOOLTIPS,
  evaluateModelCompatibility,
  filterCatalogModels,
  getModelPrivacyTier,
  normalizeDeveloperInfo,
  resolveLegacyModelForModal,
} from './modelModalUtils';

export interface CatalogModelPricing {
  prompt: string | null;
  completion: string | null;
  inputPerMillionUsd: number | null;
  outputPerMillionUsd: number | null;
}

export interface OpenRouterFreeModelsBreakdown {
  totalFreeInCatalog: number;
  eligibleInAccount: number;
  zdrCompatible: number;
  zdrAndTools: number;
  excludedNonZdr: number;
  excludedNotInAccount: number;
  excludedNoTools: number;
  explanation: string;
}

export interface CatalogModelItem {
  id: string;
  provider: 'openrouter';
  developer: string;
  developerSlug: string;
  displayName: string;
  description?: string;
  category?: 'recommended' | 'compatible';
  isFree: boolean;
  pricing?: CatalogModelPricing;
  supportsTools?: boolean;
  supportsThinking?: boolean;
  supportsTemperature?: boolean;
  supportsVision?: boolean;
  supportsPdfInput?: boolean;
  supportsPdfReading?: boolean;
  supportsStructuredOutput?: boolean;
  auditoriaCompatible?: boolean;
  compatibleForSelection?: boolean;
  ineligibilityReason?: string | null;
  contextWindow?: number;
  maxFileSizeMb?: number;
  maxOutputTokens?: number;
  status: 'discovered' | 'compatible' | 'operational' | 'unsupported';
  lastVerifiedAt?: string;
  createdAt?: number;
  hasKnownDate?: boolean;
  dateFormatted?: string;
  versionScore?: number;
  versionLabel?: string;
  zdrCompatible?: boolean | null;
  zdrToolsSupported?: boolean | null;
  toolsRestrictedToNonZdr?: boolean;
  zdrProviders?: string[];
  strictZdrProviders?: string[];
  safetyRetentionProviders?: string[];
  maxPrivacyCompatible?: boolean | null;
  safetyRetentionOnly?: boolean;
  safetyRetentionCompatible?: boolean | null;
  nonTrainingProven?: boolean;
  privacyTier?: 'max_privacy' | 'safety_retention' | 'incompatible';
  maxPrivacyToolsSupported?: boolean;
  safetyRetentionToolsSupported?: boolean;
  eligibleForAccount?: boolean;
  supportedParameters?: string[];
  inputModalities?: string[];
  outputModalities?: string[];
}

export interface OpenRouterCatalogStatus {
  provider: 'openrouter';
  state: 'success' | 'stale_cache' | 'missing_key' | 'rate_limit' | 'network_error' | 'not_checked';
  ok: boolean;
  rawCount: number;
  acceptedCount: number;
  eligibleCount: number;
  zdrCount: number;
  freeCount: number;
  paidCount: number;
  freeModelsBreakdown?: OpenRouterFreeModelsBreakdown | null;
  source: 'live_api' | 'cached_real_api' | 'not_configured';
  lastCheckedAt: string;
  lastSuccessAt?: string;
  message: string;
  errorDetail?: string;
}

interface ModelModalProps {
  isOpen: boolean;
  initialValue?: string;
  capabilities?: Record<string, boolean>;
  privacyPolicy?: AgentDataPrivacyPolicy;
  dataPrivacyAcknowledged?: boolean;
  privacyCapabilities?: OpenRouterPrivacyCapabilities | null;
  onChangePrivacy?: (
    policy: AgentDataPrivacyPolicy,
    acknowledged: boolean
  ) => Promise<{ ok: boolean; error?: string }> | void;
  onSave: (modelId: string) => void;
  onClose: () => void;
}

type TierFilter = 'all' | 'free' | 'paid';

interface ErrorBoundaryProps {
  children: ReactNode;
  onClose: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ModelErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: any): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: String(error?.message || error || 'Erro de renderização no catálogo de modelos.'),
    };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('[ModelModal Render Error Caught]:', error, errorInfo);
  }

  handleRetry = () => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div
          className="fixed inset-0 z-50 dark flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-in fade-in duration-150 font-['Roboto',sans-serif]"
          onClick={this.props.onClose}
        >
          <div
            className="w-full max-w-lg bg-[#141418] border border-rose-500/40 rounded-3xl p-6 shadow-2xl text-center space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-12 h-12 rounded-2xl bg-rose-950/60 border border-rose-500/40 text-rose-400 mx-auto flex items-center justify-center">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <div className="space-y-1">
              <h3 className="text-base font-bold text-white tracking-wide">
                Falha ao Renderizar Lista de Modelos
              </h3>
              <p className="text-xs text-slate-300 leading-relaxed">
                Ocorreu uma inconsistência ao exibir os modelos. A plataforma permanece segura e operacional.
              </p>
            </div>
            <div className="text-[11px] font-mono text-rose-300 bg-[#1c1d27] p-3 rounded-xl border border-slate-800 text-left overflow-x-auto max-h-28 custom-scrollbar">
              {this.state.errorMessage}
            </div>
            <div className="flex items-center justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={this.handleRetry}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-300 hover:text-white bg-[#242428] hover:bg-[#303034] transition-colors cursor-pointer"
              >
                Tentar Novamente
              </button>
              <button
                type="button"
                onClick={this.props.onClose}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-white bg-rose-600 hover:bg-rose-500 transition-colors cursor-pointer"
              >
                Fechar Janela
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

function formatCompactPrice(usd: number | null | undefined): string {
  if (typeof usd !== 'number' || !Number.isFinite(usd)) return 'N/D';
  if (usd === 0) return '$0';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd < 1) return `$${usd.toFixed(2)}`;
  return `$${usd.toFixed(2)}`;
}

function formatPricePerMillion(usd: number | null | undefined, isFree: boolean): string {
  if (isFree || usd === 0) return 'Gratuito';
  if (typeof usd !== 'number' || !Number.isFinite(usd)) return 'Sob consulta';
  if (usd < 0.01) return `$${usd.toFixed(4)}/1M`;
  if (usd < 1) return `$${usd.toFixed(3)}/1M`;
  return `$${usd.toFixed(2)}/1M`;
}

function formatCardPricingSummary(model: CatalogModelItem): string {
  if (model.isFree) return 'Gratuito';
  const inVal = model.pricing?.inputPerMillionUsd;
  const outVal = model.pricing?.outputPerMillionUsd;
  if (typeof inVal === 'number' && typeof outVal === 'number') {
    return `${formatCompactPrice(inVal)} / ${formatCompactPrice(outVal)} por 1M`;
  }
  return 'Pago';
}

function formatUsdAmount(usd: number | null | undefined): string {
  if (typeof usd !== 'number' || !Number.isFinite(usd)) return '—';
  if (usd > 0 && usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

function formatAuditoriaPdfSummary(model: CatalogModelItem): { label: string; detail: string; positive: boolean } {
  if (!model.supportsTools) {
    return {
      label: 'Incompatível com Auditoria',
      detail: 'Não suporta consulta aos documentos indexados da Auditoria.',
      positive: false,
    };
  }
  if (model.supportsPdfReading) {
    return {
      label: 'Busca indexada + leitura direta de PDFs',
      detail: 'Consulta documentos indexados e também interpreta imagens/PDFs enviados diretamente.',
      positive: true,
    };
  }
  return {
    label: 'Busca em documentos indexados (texto)',
    detail: 'Consulta documentos já indexados na Auditoria. PDFs digitalizados sem texto selecionável exigem leitura visual/OCR.',
    positive: true,
  };
}

const ModelModalContent: React.FC<ModelModalProps> = ({
  isOpen,
  initialValue = '',
  capabilities = {},
  privacyPolicy = DEFAULT_AGENT_DATA_PRIVACY_POLICY,
  dataPrivacyAcknowledged = false,
  privacyCapabilities: initialPrivacyCapabilities = null,
  onChangePrivacy,
  onSave,
  onClose,
}) => {
  const { isAdmin } = useUserPermissions();
  const safeInitialValue = String(initialValue || '').trim();
  const [selectedModelId, setSelectedModelId] = useState<string>(safeInitialValue);
  const [searchQuery, setSearchQuery] = useState('');
  const [tierFilter, setTierFilter] = useState<TierFilter>('all');
  const [developerFilter, setDeveloperFilter] = useState<string>('__all__');
  const [onlyCompatible, setOnlyCompatible] = useState<boolean>(false);
  const [catalog, setCatalog] = useState<CatalogModelItem[]>([]);
  const [openrouterStatus, setOpenrouterStatus] = useState<OpenRouterCatalogStatus | null>(null);
  const [privacyCaps, setPrivacyCaps] = useState<OpenRouterPrivacyCapabilities>(
    () => initialPrivacyCapabilities || getDefaultPrivacyCapabilities()
  );
  const [localPrivacyPolicy, setLocalPrivacyPolicy] = useState<AgentDataPrivacyPolicy>(privacyPolicy);
  const [localAcknowledged, setLocalAcknowledged] = useState<boolean>(dataPrivacyAcknowledged);
  const [isLoading, setIsLoading] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [costModalModel, setCostModalModel] = useState<CatalogModelItem | null>(null);

  // Dropdown "Todas as desenvolvedoras" & menu "Filtros"
  const [devDropdownOpen, setDevDropdownOpen] = useState(false);
  const [devSearchQuery, setDevSearchQuery] = useState('');
  const [filtersMenuOpen, setFiltersMenuOpen] = useState(false);
  const devDropdownRef = useRef<HTMLDivElement>(null);
  const filtersMenuRef = useRef<HTMLDivElement>(null);

  // Admin usage & credits panel state
  const [usageData, setUsageData] = useState<OpenRouterAdminUsageResponse | null>(null);
  const [isLoadingUsage, setIsLoadingUsage] = useState(false);

  useEffect(() => {
    setSelectedModelId(String(initialValue || '').trim());
    setSearchQuery('');
    setDeveloperFilter('__all__');
    setTierFilter('all');
    setDevDropdownOpen(false);
    setDevSearchQuery('');
    setFiltersMenuOpen(false);
    setRefreshError(null);
    setLocalPrivacyPolicy(privacyPolicy);
    setLocalAcknowledged(privacyPolicy === 'safety_retention' && dataPrivacyAcknowledged);
    if (initialPrivacyCapabilities) {
      setPrivacyCaps(initialPrivacyCapabilities);
    }
  }, [initialValue, isOpen, privacyPolicy, dataPrivacyAcknowledged, initialPrivacyCapabilities]);

  // Fechar popovers ao clicar fora ou pressionar Escape
  useEffect(() => {
    if (!devDropdownOpen && !filtersMenuOpen) return;

    const handleClickOutside = (e: MouseEvent) => {
      if (
        devDropdownOpen &&
        devDropdownRef.current &&
        !devDropdownRef.current.contains(e.target as Node)
      ) {
        setDevDropdownOpen(false);
      }
      if (
        filtersMenuOpen &&
        filtersMenuRef.current &&
        !filtersMenuRef.current.contains(e.target as Node)
      ) {
        setFiltersMenuOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDevDropdownOpen(false);
        setFiltersMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [devDropdownOpen, filtersMenuOpen]);

  useEffect(() => {
    if (!isOpen) return;

    let isMounted = true;
    setIsLoading(true);
    setRefreshError(null);

    fetchDynamicModelCatalog()
      .then((res) => {
        if (!isMounted) return;
        setIsLoading(false);
        if (res && res.ok && Array.isArray(res.catalog)) {
          setCatalog(res.catalog.filter(Boolean));
        } else {
          setCatalog([]);
          if (res?.lastError) setRefreshError(res.lastError);
        }
        if (res?.openrouterStatus) {
          setOpenrouterStatus(res.openrouterStatus);
        }
        if (res?.privacyCapabilities) {
          setPrivacyCaps(res.privacyCapabilities);
        }
      })
      .catch((err) => {
        if (!isMounted) return;
        setIsLoading(false);
        setCatalog([]);
        setRefreshError(err?.message || 'Falha ao consultar lista de modelos.');
      });

    if (isAdmin) {
      setIsLoadingUsage(true);
      fetchOpenRouterAdminUsage(false)
        .then((uRes) => {
          if (!isMounted) return;
          setIsLoadingUsage(false);
          setUsageData(uRes);
        })
        .catch((err) => {
          if (!isMounted) return;
          setIsLoadingUsage(false);
          setUsageData({
            ok: false,
            keyConfigured: false,
            keyUsage: null,
            credits: null,
            billingUrl: 'https://openrouter.ai/settings/credits',
            error: err?.message || 'Erro ao consultar consumo.',
          });
        });
    }

    return () => {
      isMounted = false;
    };
  }, [isOpen, isAdmin]);

  const handleManualRefresh = async () => {
    if (!isAdmin || isRefreshing) return;
    setIsRefreshing(true);
    setRefreshError(null);

    try {
      const res = await refreshDynamicModelCatalog();
      setIsRefreshing(false);

      if (res && res.ok && Array.isArray(res.catalog)) {
        setCatalog(res.catalog.filter(Boolean));
        if (res.openrouterStatus) {
          setOpenrouterStatus(res.openrouterStatus);
        }
        if (res.privacyCapabilities) {
          setPrivacyCaps(res.privacyCapabilities);
        }
      } else if (res?.error) {
        setRefreshError(res.error);
      }
    } catch (err: any) {
      setIsRefreshing(false);
      setRefreshError(err?.message || 'Erro ao atualizar modelos.');
    }
  };

  const handleRefreshUsage = async () => {
    if (!isAdmin || isLoadingUsage) return;
    setIsLoadingUsage(true);
    try {
      const res = await fetchOpenRouterAdminUsage(true);
      setUsageData(res);
    } finally {
      setIsLoadingUsage(false);
    }
  };

  const safeCatalog = useMemo(() => (Array.isArray(catalog) ? catalog.filter((m) => m && m.id) : []), [catalog]);

  const freeCount = useMemo(() => safeCatalog.filter((m) => m.isFree).length, [safeCatalog]);
  const paidCount = useMemo(() => safeCatalog.filter((m) => !m.isFree).length, [safeCatalog]);

  const privacyEvalOptions = useMemo(
    () => ({
      privacyPolicy: localPrivacyPolicy,
      safetyRetentionValidated: Boolean(privacyCaps?.safetyRetentionValidated),
      dataPrivacyAcknowledged: Boolean(localAcknowledged),
    }),
    [localPrivacyPolicy, privacyCaps?.safetyRetentionValidated, localAcknowledged]
  );

  const filterResult = useMemo(
    () =>
      filterCatalogModels<CatalogModelItem>(safeCatalog, {
        tierFilter,
        developerFilter,
        onlyCompatible,
        searchQuery,
        capabilities,
        ...privacyEvalOptions,
      }),
    [safeCatalog, tierFilter, developerFilter, onlyCompatible, searchQuery, capabilities, privacyEvalOptions]
  );

  // Garantir reset limpo somente se uma opção inexistente desaparecer após refresh
  useEffect(() => {
    if (
      developerFilter !== '__all__' &&
      !filterResult.developerOptions.some((f) => f.key === developerFilter)
    ) {
      setDeveloperFilter('__all__');
    }
  }, [developerFilter, filterResult.developerOptions]);

  const selectedDeveloperOption = useMemo(
    () =>
      filterResult.developerOptions.find((opt) => opt.key === developerFilter) ||
      filterResult.developerOptions[0] || {
        key: '__all__',
        label: 'Todas as desenvolvedoras',
        shortLabel: 'Todas',
        count: safeCatalog.length,
        compatibleCount: safeCatalog.length,
        unavailableReason: null,
      },
    [filterResult.developerOptions, developerFilter, safeCatalog.length]
  );

  const visibleDeveloperDropdownOptions = useMemo(() => {
    const q = devSearchQuery.trim().toLowerCase();
    if (!q) return filterResult.developerOptions;
    return filterResult.developerOptions.filter(
      (opt) =>
        opt.key === '__all__' ||
        opt.label.toLowerCase().includes(q) ||
        opt.shortLabel.toLowerCase().includes(q) ||
        opt.key.toLowerCase().includes(q)
    );
  }, [filterResult.developerOptions, devSearchQuery]);

  const legacyResolution = useMemo(
    () =>
      resolveLegacyModelForModal<CatalogModelItem>(
        safeInitialValue,
        safeCatalog,
        capabilities,
        privacyEvalOptions
      ),
    [safeInitialValue, safeCatalog, capabilities, privacyEvalOptions]
  );

  const selectedModelObj = useMemo(
    () => safeCatalog.find((m) => m && String(m.id).toLowerCase() === selectedModelId.toLowerCase()) || null,
    [selectedModelId, safeCatalog]
  );

  const selectedModelCompatibility = useMemo(() => {
    if (!selectedModelId) {
      return {
        isCompatible: false,
        tier: 'incompatible' as const,
        requiresSafetyRetention: false,
        reason: 'Selecione um modelo da lista.',
      };
    }
    if (!selectedModelObj) {
      return {
        isCompatible: false,
        tier: 'incompatible' as const,
        requiresSafetyRetention: false,
        reason: legacyResolution.isLegacy && selectedModelId === safeInitialValue
          ? legacyResolution.guidance
          : `Modelo "${selectedModelId}" não encontrado no catálogo ativo.`,
      };
    }
    return evaluateModelCompatibility(selectedModelObj, capabilities, privacyEvalOptions);
  }, [selectedModelId, selectedModelObj, capabilities, legacyResolution, safeInitialValue, privacyEvalOptions]);

  const freeBreakdown = openrouterStatus?.freeModelsBreakdown || null;
  const isSafetyRetentionAvailable = Boolean(privacyCaps?.safetyRetentionValidated);

  if (!isOpen) return null;

  const handleSave = () => {
    if (!selectedModelId || !selectedModelCompatibility.isCompatible) return;
    onSave(selectedModelId);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 dark flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-in fade-in duration-150 font-['Roboto',sans-serif]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl neon-modal-shell overflow-hidden shadow-2xl flex flex-col h-[90vh] max-h-[840px]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="neon-modal-inner p-5 sm:p-6 flex flex-col overflow-hidden flex-1">
          {/* Header */}
          <div className="flex items-start justify-between pb-3 shrink-0 gap-3">
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="w-11 h-11 rounded-2xl bg-fuchsia-500/10 border border-fuchsia-500/40 flex items-center justify-center text-fuchsia-400 shadow-[0_0_15px_rgba(217,70,239,0.35)] shrink-0">
                <Cpu className="w-5 h-5 stroke-[2.2]" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h3 className="text-xl font-bold text-white tracking-wide">
                    Modelo do Agente
                  </h3>
                  <InfoTooltip
                    title="Sobre a escolha do modelo"
                    content="Cada modelo oferece um equilíbrio diferente entre custo, velocidade e capacidade para consultar dados do CRM ou documentos da Auditoria."
                    secondaryText="Todos os modelos compatíveis operam sem armazenamento dos seus dados pelos provedores."
                    theme="dark"
                  />
                </div>
                <p className="text-xs text-slate-400 mt-0.5">
                  Escolha a inteligência artificial que será utilizada por este agente.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-xl text-slate-400 hover:text-white hover:bg-[#242428] transition-colors cursor-pointer shrink-0"
              aria-label="Fechar"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Barra compacta de Consumo OpenRouter (Apenas Admins) */}
          {isAdmin && (
            <div className="mb-3 px-3.5 py-2 rounded-2xl bg-[#18181d] border border-[#2c2c33] flex items-center justify-between gap-3 flex-wrap shrink-0 text-[11px]">
              <div className="flex items-center gap-3 flex-wrap min-w-0">
                <span className="inline-flex items-center gap-1.5 text-slate-300 font-semibold">
                  <Wallet className="w-3.5 h-3.5 text-fuchsia-400 shrink-0" />
                  <span>Consumo de IA:</span>
                </span>

                {isLoadingUsage && !usageData ? (
                  <span className="text-slate-400">Consultando consumo...</span>
                ) : usageData?.ok && usageData.keyUsage ? (
                  <div className="flex items-center gap-x-2.5 gap-y-1 flex-wrap font-mono tabular-nums text-slate-300">
                    <span>
                      Mês:{' '}
                      <strong className="text-white">
                        {formatUsdAmount(usageData.keyUsage.usageMonthlyUsd)}
                      </strong>
                    </span>
                    <span className="text-slate-600">·</span>
                    <span>
                      Limite:{' '}
                      <strong className="text-white">
                        {usageData.keyUsage.limitUsd !== null
                          ? formatUsdAmount(usageData.keyUsage.limitUsd)
                          : 'Sem limite'}
                      </strong>
                    </span>
                    {usageData.keyUsage.limitRemainingUsd !== null && (
                      <>
                        <span className="text-slate-600">·</span>
                        <span>
                          Restante:{' '}
                          <strong className="text-emerald-400">
                            {formatUsdAmount(usageData.keyUsage.limitRemainingUsd)}
                          </strong>
                        </span>
                      </>
                    )}
                    {usageData.credits?.available && (
                      <>
                        <span className="text-slate-600">·</span>
                        <span>
                          Saldo:{' '}
                          <strong className="text-emerald-400">
                            {formatUsdAmount(usageData.credits.remainingCreditsUsd)}
                          </strong>
                        </span>
                      </>
                    )}
                  </div>
                ) : (
                  <span className="text-amber-300/90 font-sans">
                    {usageData?.error || 'Consumo indisponível no momento.'}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleRefreshUsage}
                  disabled={isLoadingUsage}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#242428] hover:bg-[#303034] border border-[#36363e] text-slate-300 hover:text-white transition-colors cursor-pointer disabled:opacity-50"
                  title="Atualizar consumo agora"
                >
                  <RefreshCw className={`w-3 h-3 ${isLoadingUsage ? 'animate-spin text-fuchsia-400' : ''}`} />
                  <span>Atualizar</span>
                </button>
                <a
                  href={usageData?.billingUrl || 'https://openrouter.ai/settings/credits'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#242428] hover:bg-[#303034] border border-[#36363e] text-fuchsia-300 hover:text-fuchsia-200 transition-colors font-medium"
                >
                  <span>Gerenciar créditos</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            </div>
          )}

          {/* Faixa compacta de Política de Privacidade do Agente (2 opções estritas, sem treinamento) */}
          <div className="mb-2.5 px-3.5 py-2 rounded-2xl bg-[#18181d] border border-[#2c2c33] space-y-2 shrink-0 text-xs">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <ShieldCheck
                  className={`w-3.5 h-3.5 shrink-0 ${
                    localPrivacyPolicy === 'safety_retention' ? 'text-amber-400' : 'text-emerald-400'
                  }`}
                />
                <span className="font-semibold text-slate-200">Privacidade dos dados:</span>
              </div>

              <div className="flex items-center gap-1.5 flex-wrap" role="radiogroup" aria-label="Nível de privacidade no seletor">
                <button
                  type="button"
                  role="radio"
                  aria-checked={localPrivacyPolicy === 'max_privacy'}
                  disabled={!isAdmin}
                  onClick={async () => {
                    if (!isAdmin) return;
                    setLocalPrivacyPolicy('max_privacy');
                    setLocalAcknowledged(false);
                    if (onChangePrivacy) {
                      await onChangePrivacy('max_privacy', false);
                    }
                  }}
                  className={`px-2.5 py-1 rounded-xl text-[11px] font-medium border transition-colors ${
                    localPrivacyPolicy === 'max_privacy'
                      ? 'bg-emerald-950/60 border-emerald-500/70 text-emerald-200'
                      : 'bg-[#242428] border-[#303034] text-slate-300 hover:text-white'
                  } ${!isAdmin ? 'opacity-65 cursor-not-allowed' : 'cursor-pointer'}`}
                >
                  {MAX_PRIVACY_LABEL}
                </button>

                <button
                  type="button"
                  role="radio"
                  aria-checked={localPrivacyPolicy === 'safety_retention'}
                  aria-disabled={!isSafetyRetentionAvailable || !isAdmin}
                  disabled={!isSafetyRetentionAvailable || !isAdmin}
                  onClick={() => {
                    if (!isSafetyRetentionAvailable || !isAdmin) return;
                    setLocalPrivacyPolicy('safety_retention');
                  }}
                  className={`px-2.5 py-1 rounded-xl text-[11px] font-medium border transition-colors ${
                    localPrivacyPolicy === 'safety_retention'
                      ? 'bg-amber-950/50 border-amber-500/70 text-amber-200'
                      : 'bg-[#242428] border-[#303034] text-slate-300'
                  } ${
                    !isSafetyRetentionAvailable || !isAdmin
                      ? 'opacity-55 cursor-not-allowed'
                      : 'hover:text-white cursor-pointer'
                  }`}
                  title={!isSafetyRetentionAvailable ? SAFETY_RETENTION_UNAVAILABLE_TEXT : SAFETY_RETENTION_LABEL}
                >
                  {SAFETY_RETENTION_LABEL}
                </button>
              </div>
            </div>

            {!isSafetyRetentionAvailable && (
              <p className="text-[11px] text-amber-300/90 flex items-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span>{SAFETY_RETENTION_LABEL}: {SAFETY_RETENTION_UNAVAILABLE_TEXT}</span>
              </p>
            )}

            {isSafetyRetentionAvailable && localPrivacyPolicy === 'safety_retention' && (
              <label className="flex items-start gap-2 pt-1.5 border-t border-[#2b2b33] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={localAcknowledged}
                  disabled={!isAdmin}
                  onChange={async (e) => {
                    const checked = e.target.checked;
                    setLocalAcknowledged(checked);
                    if (checked && isAdmin && onChangePrivacy) {
                      await onChangePrivacy('safety_retention', true);
                    }
                  }}
                  className="mt-0.5 rounded border-amber-500/60 bg-[#242428] text-amber-500 focus:ring-amber-500/40 cursor-pointer"
                />
                <span className="text-[11px] text-amber-100 leading-snug">
                  {SAFETY_RETENTION_CONFIRMATION_TEXT}
                </span>
              </label>
            )}
          </div>

          {/* Barra Única de Filtros: [Todos | Gratuitos | Pagos] + [Todas as desenvolvedoras v] + [Filtros] + [Atualizar] */}
          <div className="flex items-center justify-between gap-2 flex-wrap pb-2.5 shrink-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => setTierFilter('all')}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer tabular-nums ${
                  tierFilter === 'all'
                    ? 'bg-[#3b1849] border border-fuchsia-500/80 text-white'
                    : 'bg-[#242428] border border-[#303034] text-slate-300 hover:text-white hover:bg-[#303034]'
                }`}
              >
                Todos ({safeCatalog.length})
              </button>

              <button
                type="button"
                onClick={() => setTierFilter('free')}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer tabular-nums ${
                  tierFilter === 'free'
                    ? 'bg-[#3b1849] border border-fuchsia-500/80 text-white'
                    : 'bg-[#242428] border border-[#303034] text-slate-300 hover:text-white hover:bg-[#303034]'
                }`}
              >
                Gratuitos ({freeCount})
              </button>

              <button
                type="button"
                onClick={() => setTierFilter('paid')}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer tabular-nums ${
                  tierFilter === 'paid'
                    ? 'bg-[#3b1849] border border-fuchsia-500/80 text-white'
                    : 'bg-[#242428] border border-[#303034] text-slate-300 hover:text-white hover:bg-[#303034]'
                }`}
              >
                Pagos ({paidCount})
              </button>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {/* Seletor Suspenso Único de Desenvolvedoras */}
              <div className="relative" ref={devDropdownRef}>
                <button
                  type="button"
                  onClick={() => {
                    setDevDropdownOpen((prev) => !prev);
                    setFiltersMenuOpen(false);
                  }}
                  aria-haspopup="listbox"
                  aria-expanded={devDropdownOpen}
                  aria-label="Selecionar desenvolvedora"
                  className={`flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer max-w-[230px] ${
                    developerFilter !== '__all__'
                      ? 'bg-[#3b1849]/70 border-fuchsia-500/70 text-white'
                      : 'bg-[#242428] border-[#303034] text-slate-200 hover:bg-[#303034] hover:text-white'
                  }`}
                >
                  {developerFilter !== '__all__' ? (
                    <DeveloperLogo
                      developer={selectedDeveloperOption.shortLabel}
                      developerSlug={selectedDeveloperOption.key}
                      size="sm"
                    />
                  ) : (
                    <Building2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  )}
                  <span className="truncate">{selectedDeveloperOption.label}</span>
                  <span className="text-[11px] font-mono text-slate-400 tabular-nums shrink-0">
                    ({selectedDeveloperOption.count})
                  </span>
                  <ChevronDown className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform ${devDropdownOpen ? 'rotate-180' : ''}`} />
                </button>

                {devDropdownOpen && (
                  <div
                    role="listbox"
                    aria-label="Desenvolvedoras disponíveis"
                    className="absolute right-0 sm:left-0 mt-1.5 w-72 sm:w-80 bg-[#1a1a20] border border-[#383842] rounded-2xl shadow-2xl z-40 overflow-hidden animate-in fade-in duration-100"
                  >
                    {filterResult.developerOptions.length > 7 && (
                      <div className="p-2 border-b border-[#2b2b33]">
                        <div className="relative">
                          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2 pointer-events-none" />
                          <input
                            type="text"
                            value={devSearchQuery}
                            onChange={(e) => setDevSearchQuery(e.target.value)}
                            placeholder="Buscar desenvolvedora..."
                            autoFocus
                            className="w-full bg-[#24242b] border border-[#34343e] focus:border-fuchsia-500/70 rounded-xl pl-8 pr-7 py-1.5 text-xs text-white placeholder-slate-400 focus:outline-none"
                          />
                          {devSearchQuery && (
                            <button
                              type="button"
                              onClick={() => setDevSearchQuery('')}
                              className="absolute right-2 top-1.5 text-slate-400 hover:text-white cursor-pointer"
                              aria-label="Limpar busca de empresa"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    <div className="max-h-64 overflow-y-auto p-1.5 space-y-0.5 custom-scrollbar">
                      {visibleDeveloperDropdownOptions.length === 0 ? (
                        <div className="px-3 py-4 text-center text-xs text-slate-400">
                          Nenhuma desenvolvedora encontrada.
                        </div>
                      ) : (
                        visibleDeveloperDropdownOptions.map((opt) => {
                          const isSelected = developerFilter === opt.key;
                          const isUnavailable = opt.count === 0 || (onlyCompatible && opt.compatibleCount === 0);
                          return (
                            <button
                              key={opt.key}
                              type="button"
                              role="option"
                              aria-selected={isSelected}
                              onClick={() => {
                                setDeveloperFilter(opt.key);
                                setDevDropdownOpen(false);
                                setDevSearchQuery('');
                              }}
                              className={`w-full px-2.5 py-2 rounded-xl text-left flex items-center justify-between gap-2 text-xs transition-colors cursor-pointer ${
                                isSelected
                                  ? 'bg-[#3b1849] text-white border border-fuchsia-500/60'
                                  : 'text-slate-200 hover:bg-[#27272f] border border-transparent'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                {opt.key === '__all__' ? (
                                  <span className="w-5 h-5 rounded-md bg-[#24242b] border border-[#34343e] flex items-center justify-center shrink-0">
                                    <Building2 className="w-3 h-3 text-slate-300" />
                                  </span>
                                ) : (
                                  <DeveloperLogo
                                    developer={opt.shortLabel}
                                    developerSlug={opt.key}
                                    size="sm"
                                  />
                                )}
                                <div className="min-w-0">
                                  <span className="font-medium truncate block">{opt.label}</span>
                                  {opt.unavailableReason && (
                                    <span className="text-[10px] text-amber-400/90 block truncate">
                                      Indisponível para este agente
                                    </span>
                                  )}
                                </div>
                              </div>

                              <span
                                className={`text-[11px] font-mono tabular-nums shrink-0 ${
                                  isUnavailable ? 'text-amber-400/80' : 'text-slate-400'
                                }`}
                              >
                                {opt.count}
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Menu compacto de Filtros Avançados ("Apenas compatíveis") */}
              <div className="relative" ref={filtersMenuRef}>
                <button
                  type="button"
                  onClick={() => {
                    setFiltersMenuOpen((prev) => !prev);
                    setDevDropdownOpen(false);
                  }}
                  aria-expanded={filtersMenuOpen}
                  aria-label="Filtros avançados"
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                    onlyCompatible
                      ? 'bg-emerald-950/60 border-emerald-500/60 text-emerald-200'
                      : 'bg-[#242428] border-[#303034] text-slate-300 hover:text-white hover:bg-[#303034]'
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>Filtros</span>
                  {onlyCompatible && (
                    <span className="px-1.5 py-0.2 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-mono tabular-nums">
                      1
                    </span>
                  )}
                </button>

                {filtersMenuOpen && (
                  <div className="absolute right-0 mt-1.5 w-72 bg-[#1a1a20] border border-[#383842] rounded-2xl shadow-2xl p-3.5 z-40 space-y-2.5 animate-in fade-in duration-100">
                    <label className="flex items-start gap-2.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={onlyCompatible}
                        onChange={(e) => setOnlyCompatible(e.target.checked)}
                        className="mt-0.5 rounded border-slate-600 bg-[#242428] text-emerald-500 focus:ring-emerald-500/40 cursor-pointer"
                      />
                      <div className="space-y-0.5">
                        <span className="text-xs font-semibold text-white block">
                          Apenas compatíveis
                        </span>
                        <span className="text-[11px] text-slate-400 leading-snug block">
                          Oculta modelos que não atendem à privacidade (ZDR) ou às ferramentas ativas deste agente.
                        </span>
                      </div>
                    </label>

                    <div className="pt-2 border-t border-[#2b2b33] text-[11px] text-slate-400 flex items-center justify-between">
                      <span>Compatíveis neste recorte:</span>
                      <span className="font-mono text-emerald-300 tabular-nums">
                        {filterResult.compatibleCountInBase} / {filterResult.baseMatchCount}
                      </span>
                    </div>
                  </div>
                )}
              </div>

              {isAdmin && (
                <button
                  type="button"
                  onClick={handleManualRefresh}
                  disabled={isRefreshing}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-slate-300 bg-[#242428] hover:bg-[#303034] hover:text-white transition-all cursor-pointer border border-[#303034] disabled:opacity-50 shrink-0"
                  title="Sincronizar catálogo atualizado"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-fuchsia-400' : ''}`} />
                  <span className="hidden sm:inline">{isRefreshing ? 'Atualizando...' : 'Atualizar'}</span>
                </button>
              )}
            </div>
          </div>

          {/* Search Input + Discreet Count */}
          <div className="flex items-center gap-2.5 pb-2.5 shrink-0">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-2.5 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar modelo por nome ou desenvolvedora..."
                className="w-full bg-[#242428] border border-[#303034] focus:border-fuchsia-500/70 focus:ring-1 focus:ring-fuchsia-500/30 rounded-2xl pl-10 pr-9 py-2 text-xs text-white placeholder-slate-400 focus:outline-none transition-colors"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-3 top-2 text-slate-400 hover:text-white p-0.5 cursor-pointer"
                  aria-label="Limpar busca"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            {!isLoading && (
              <span className="text-[11px] font-mono tabular-nums text-slate-400 whitespace-nowrap shrink-0">
                {filterResult.filtered.length} de {safeCatalog.length}
              </span>
            )}
          </div>

          {/* Alertas Diagnósticos Compactos */}
          {(openrouterStatus?.state === 'missing_key' ||
            openrouterStatus?.state === 'network_error' ||
            openrouterStatus?.state === 'rate_limit' ||
            refreshError) && (
            <div className="mb-2 space-y-1.5 shrink-0">
              {openrouterStatus?.state === 'missing_key' && (
                <div className="px-3 py-2 rounded-xl bg-amber-950/40 border border-amber-500/40 text-amber-200 text-xs flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>Chave de integração não configurada no servidor.</span>
                </div>
              )}
              {(openrouterStatus?.state === 'network_error' || openrouterStatus?.state === 'rate_limit' || refreshError) && (
                <div className="px-3 py-2 rounded-xl bg-rose-950/40 border border-rose-500/40 text-rose-200 text-xs flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                  <span>{refreshError || openrouterStatus?.message || 'Falha temporária ao listar os modelos.'}</span>
                </div>
              )}
            </div>
          )}

          {/* Aviso Compacto de Modelo Legado (preserva seleção manual e bloqueio seguro) */}
          {!isLoading && legacyResolution.isLegacy && selectedModelId === safeInitialValue && (
            <div
              className={`mb-2 px-3 py-2 rounded-xl border text-xs flex items-center justify-between gap-3 shrink-0 ${
                legacyResolution.isCompatibleWithAgent
                  ? 'bg-sky-950/35 border-sky-500/40 text-sky-100'
                  : 'bg-amber-950/40 border-amber-500/45 text-amber-100'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <AlertTriangle
                  className={`w-3.5 h-3.5 shrink-0 ${
                    legacyResolution.isCompatibleWithAgent ? 'text-sky-400' : 'text-amber-400'
                  }`}
                />
                <span className="truncate" title={legacyResolution.guidance}>
                  {legacyResolution.guidance}
                </span>
              </div>
              {legacyResolution.isCompatibleWithAgent && legacyResolution.matchedModelId ? (
                <button
                  type="button"
                  onClick={() => setSelectedModelId(legacyResolution.matchedModelId!)}
                  className="px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-semibold transition-colors cursor-pointer shrink-0"
                >
                  Selecionar equivalente
                </button>
              ) : (
                !onlyCompatible && (
                  <button
                    type="button"
                    onClick={() => setOnlyCompatible(true)}
                    className="px-2.5 py-1 rounded-lg bg-amber-600/80 hover:bg-amber-500 text-white text-[11px] font-semibold transition-colors cursor-pointer shrink-0"
                  >
                    Filtrar compatíveis
                  </button>
                )
              )}
            </div>
          )}

          {/* Nota contextual para Gratuitos / Apenas compatíveis */}
          {!isLoading && tierFilter === 'free' && freeBreakdown && (
            <div className="mb-2 px-3 py-2 rounded-xl bg-[#1b1b21] border border-[#2c2c34] text-[11px] text-slate-300 leading-snug shrink-0">
              {freeBreakdown.explanation}
            </div>
          )}

          {!isLoading &&
            onlyCompatible &&
            filterResult.excludedByCompatCount === 0 &&
            filterResult.filtered.length > 0 && (
              <div className="mb-2 px-3 py-1.5 rounded-xl bg-emerald-950/30 border border-emerald-500/30 text-[11px] text-emerald-300 shrink-0">
                Todos os {filterResult.filtered.length} modelo(s) exibidos já atendem aos requisitos deste agente.
              </div>
            )}

          {/* Lista Rolável de Modelos (Cards Simplificados) */}
          <div className="overflow-y-auto flex-1 space-y-2 pr-1 custom-scrollbar">
            {isLoading ? (
              <div className="space-y-2.5 animate-in fade-in duration-150" aria-busy="true">
                <div className="flex items-center justify-between pb-1 px-1">
                  <span className="text-xs text-slate-400 font-medium">Carregando modelos disponíveis...</span>
                  <span className="w-2.5 h-2.5 rounded-full border-2 border-fuchsia-500 border-t-transparent animate-spin" />
                </div>
                {Array.from({ length: 4 }).map((_, idx) => (
                  <SkeletonModelCard key={idx} theme="dark" />
                ))}
              </div>
            ) : filterResult.filtered.length === 0 ? (
              <div className="py-12 text-center text-slate-400 text-xs space-y-2.5 bg-[#242428]/60 rounded-2xl p-6 border border-[#303034]">
                <p className="text-slate-300 font-medium">
                  {developerFilter === 'google' && selectedDeveloperOption.unavailableReason
                    ? selectedDeveloperOption.unavailableReason
                    : 'Nenhum modelo encontrado com os filtros aplicados.'}
                </p>
                {tierFilter === 'free' && onlyCompatible && (
                  <p className="text-[11px] text-slate-400 max-w-md mx-auto">
                    Poucos modelos gratuitos atendem simultaneamente à privacidade zero-retenção (ZDR) e à consulta de ferramentas.
                  </p>
                )}
                {(searchQuery || onlyCompatible || tierFilter !== 'all' || developerFilter !== '__all__') && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setTierFilter('all');
                      setDeveloperFilter('__all__');
                      setOnlyCompatible(false);
                    }}
                    className="text-fuchsia-400 hover:underline text-xs cursor-pointer font-medium"
                  >
                    Restaurar filtros
                  </button>
                )}
              </div>
            ) : (
              filterResult.filtered.map((model) => {
                const isSelected = selectedModelId?.toLowerCase() === model.id.toLowerCase();
                const compat = evaluateModelCompatibility(model, capabilities, privacyEvalOptions);
                const devDisplay = normalizeDeveloperInfo(model.developerSlug, model.developer, model.id);
                const statusBadge = compat.isCompatible
                  ? compat.requiresSafetyRetention
                    ? { label: 'Retenção de segurança', className: 'text-sky-300' }
                    : { label: 'Compatível', className: 'text-emerald-400' }
                  : compat.tier === 'safety_retention_required'
                  ? { label: 'Requer retenção de segurança', className: 'text-amber-400' }
                  : { label: 'Incompatível', className: 'text-amber-400' };

                return (
                  <div
                    key={model.id}
                    onClick={() => setSelectedModelId(model.id)}
                    className={`w-full px-4 py-3 rounded-2xl border transition-all flex items-center justify-between gap-4 cursor-pointer select-none text-left ${
                      !compat.isCompatible
                        ? isSelected
                          ? 'bg-amber-950/25 border-amber-500/70'
                          : 'bg-[#242428]/70 border-[#303034] opacity-80 hover:bg-[#2b2b30]'
                        : isSelected
                        ? 'bg-[#303034] border-fuchsia-500 shadow-[0_0_15px_rgba(217,70,239,0.22)]'
                        : 'bg-[#242428] border-[#303034] hover:border-[#3f3f46] hover:bg-[#2b2b30]'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <DeveloperLogo
                        developer={model.developer}
                        developerSlug={model.developerSlug}
                        modelId={model.id}
                        size="md"
                      />

                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="text-sm font-bold text-white tracking-wide truncate">
                          {model.displayName || model.id}
                        </div>

                        <div className="text-xs text-slate-400 flex items-center flex-wrap gap-x-1.5 gap-y-0.5 tabular-nums">
                          <span className="text-slate-200 font-medium">{devDisplay.shortLabel}</span>
                          <span className="text-slate-600">·</span>
                          <span className={model.isFree ? 'text-emerald-400 font-medium' : 'text-slate-300'}>
                            {model.isFree ? 'Gratuito' : `Pago · ${formatCardPricingSummary(model)}`}
                          </span>
                        </div>

                        {!compat.isCompatible && compat.reason && (
                          <p className="text-[11px] text-amber-300/90 leading-snug line-clamp-1">
                            {compat.reason}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Direita: Indicador de compatibilidade + Ver custo + Seleção */}
                    <div className="flex items-center gap-3 shrink-0">
                      <span className={`text-[11px] font-semibold hidden sm:inline ${statusBadge.className}`}>
                        {statusBadge.label}
                      </span>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setCostModalModel(model);
                        }}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#303034] hover:bg-[#38383e] border border-[#3f3f46] text-slate-300 hover:text-white text-xs font-medium transition-colors cursor-pointer"
                        title="Ver ID técnico, contexto, custos e capacidades"
                      >
                        <Database className="w-3.5 h-3.5 text-slate-400" />
                        <span>Ver custo</span>
                      </button>

                      <div
                        className={`w-5 h-5 rounded-full flex items-center justify-center border transition-all ${
                          isSelected
                            ? !compat.isCompatible
                              ? 'border-amber-500 bg-transparent'
                              : 'border-fuchsia-500 bg-transparent'
                            : 'border-slate-600 bg-transparent'
                        }`}
                      >
                        {isSelected && (
                          <div
                            className={`w-2.5 h-2.5 rounded-full ${
                              !compat.isCompatible ? 'bg-amber-500' : 'bg-fuchsia-500'
                            }`}
                          />
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Footer Fixo */}
          <div className="border-t border-[#242428] pt-3.5 mt-3 flex items-center justify-between gap-3 flex-wrap shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-xs text-slate-400 font-medium whitespace-nowrap">
                Modelo selecionado:
              </span>
              <span
                className={`px-3 py-1 rounded-xl border text-xs font-medium truncate max-w-[280px] ${
                  !selectedModelCompatibility.isCompatible && selectedModelId
                    ? 'bg-amber-950/60 border-amber-500/60 text-amber-300'
                    : 'bg-[#221c32] border-fuchsia-500/50 text-white'
                }`}
              >
                {selectedModelObj?.displayName || selectedModelId || 'Nenhum'}
              </span>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={onClose}
                className="px-6 py-2 rounded-xl text-xs font-medium text-slate-300 hover:text-white bg-[#242428] hover:bg-[#303034] border border-[#303034] transition-colors cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={!selectedModelId || !selectedModelCompatibility.isCompatible}
                onClick={handleSave}
                className={`px-6 py-2 rounded-xl text-xs font-bold text-white transition-all shadow-lg flex items-center gap-2 ${
                  !selectedModelId || !selectedModelCompatibility.isCompatible
                    ? 'bg-slate-700 opacity-50 cursor-not-allowed shadow-none'
                    : 'bg-gradient-to-r from-purple-600 to-fuchsia-600 hover:from-purple-700 hover:to-fuchsia-700 shadow-purple-500/25 cursor-pointer'
                }`}
              >
                <Check className="w-4 h-4 stroke-[3]" />
                <span>Salvar Modelo</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Modal de Detalhes Técnicos e Custo ("Ver custo") */}
      {costModalModel && (() => {
        const auditoriaSummary = formatAuditoriaPdfSummary(costModalModel);
        const costPrivacyTier = getModelPrivacyTier(costModalModel);
        const costCompat = evaluateModelCompatibility(costModalModel, capabilities, privacyEvalOptions);
        const isModelAvailable = costCompat.isCompatible;

        return (
          <div
            className="fixed inset-0 z-60 dark flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-100"
            onClick={() => setCostModalModel(null)}
          >
            <div
              className="w-full max-w-lg bg-[#242428] border border-[#303034] rounded-3xl p-6 shadow-2xl space-y-4"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between border-b border-[#303034] pb-3">
                <div className="flex items-center gap-3 min-w-0">
                  <DeveloperLogo
                    developer={costModalModel.developer}
                    developerSlug={costModalModel.developerSlug}
                    modelId={costModalModel.id}
                    size="md"
                  />
                  <div className="min-w-0">
                    <h4 className="text-sm font-bold text-white truncate">
                      Custos e Especificações do Modelo
                    </h4>
                    <span className="text-xs text-fuchsia-300 font-medium truncate block">
                      {costModalModel.displayName || costModalModel.id}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setCostModalModel(null)}
                  className="p-1 rounded-lg text-slate-400 hover:text-white cursor-pointer"
                  aria-label="Fechar detalhes"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-2 text-xs font-mono tabular-nums">
                <div className="flex items-center justify-between gap-3 py-1.5 border-b border-slate-800">
                  <span className="text-slate-300 font-sans inline-flex items-center gap-1.5">
                    <span>Desenvolvedora</span>
                    <InfoTooltip {...COST_SPEC_TOOLTIPS.developer} theme="dark" />
                  </span>
                  <span className="text-white font-sans font-medium">{costModalModel.developer}</span>
                </div>

                <div className="flex items-center justify-between gap-3 py-1.5 border-b border-slate-800">
                  <span className="text-slate-300 font-sans">ID Canônico</span>
                  <span className="text-slate-400 text-[11px] truncate max-w-[240px]">{costModalModel.id}</span>
                </div>

                <div className="flex items-center justify-between gap-3 py-1.5 border-b border-slate-800">
                  <span className="text-slate-300 font-sans inline-flex items-center gap-1.5">
                    <span>Cobrança por tokens</span>
                    <InfoTooltip {...COST_SPEC_TOOLTIPS.tokens} theme="dark" />
                  </span>
                  <span className={costModalModel.isFree ? 'text-emerald-400 font-sans font-semibold' : 'text-white font-sans'}>
                    {costModalModel.isFree ? 'Gratuito (sem custo por uso)' : 'Pago conforme uso de tokens'}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-3 py-1.5 border-b border-slate-800">
                  <span className="text-slate-300 font-sans inline-flex items-center gap-1.5">
                    <span>Preço de entrada (leitura)</span>
                    <InfoTooltip {...COST_SPEC_TOOLTIPS.inputPrice} theme="dark" />
                  </span>
                  <span className="text-white">
                    {formatPricePerMillion(costModalModel.pricing?.inputPerMillionUsd, costModalModel.isFree)}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-3 py-1.5 border-b border-slate-800">
                  <span className="text-slate-300 font-sans inline-flex items-center gap-1.5">
                    <span>Preço de saída (resposta)</span>
                    <InfoTooltip {...COST_SPEC_TOOLTIPS.outputPrice} theme="dark" />
                  </span>
                  <span className="text-white">
                    {formatPricePerMillion(costModalModel.pricing?.outputPerMillionUsd, costModalModel.isFree)}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-3 py-1.5 border-b border-slate-800">
                  <span className="text-slate-300 font-sans inline-flex items-center gap-1.5">
                    <span>Janela de contexto</span>
                    <InfoTooltip {...COST_SPEC_TOOLTIPS.contextWindow} theme="dark" />
                  </span>
                  <span className="text-slate-200">
                    {costModalModel.contextWindow
                      ? `${costModalModel.contextWindow.toLocaleString('pt-BR')} tokens`
                      : 'N/D'}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-3 py-1.5 border-b border-slate-800">
                  <span className="text-slate-300 font-sans inline-flex items-center gap-1.5">
                    <span>Consulta dados e ferramentas</span>
                    <InfoTooltip {...COST_SPEC_TOOLTIPS.dataTools} theme="dark" />
                  </span>
                  <span className={costModalModel.supportsTools ? 'text-emerald-400 font-sans font-medium' : 'text-amber-400 font-sans'}>
                    {costModalModel.supportsTools ? 'Sim' : 'Não'}
                  </span>
                </div>

                <div className="flex items-start justify-between gap-3 py-1.5 border-b border-slate-800">
                  <span className="text-slate-300 font-sans inline-flex items-center gap-1.5 shrink-0">
                    <span>Compatibilidade com Auditoria</span>
                    <InfoTooltip {...COST_SPEC_TOOLTIPS.auditoriaDocs} theme="dark" />
                  </span>
                  <span className={`font-sans text-right ${auditoriaSummary.positive ? 'text-emerald-400' : 'text-amber-400'}`}>
                    {auditoriaSummary.label}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-3 py-1.5 border-b border-slate-800">
                  <span className="text-slate-300 font-sans inline-flex items-center gap-1.5">
                    <span>Privacidade dos dados</span>
                    <InfoTooltip {...COST_SPEC_TOOLTIPS.privacyZdr} theme="dark" />
                  </span>
                  <span
                    className={`font-sans text-right ${
                      costPrivacyTier === 'max_privacy_compatible'
                        ? 'text-emerald-400 font-medium'
                        : costPrivacyTier === 'safety_retention_required'
                        ? 'text-amber-300 font-medium'
                        : 'text-rose-400'
                    }`}
                  >
                    {costPrivacyTier === 'max_privacy_compatible'
                      ? 'Zero retenção (ZDR)'
                      : costPrivacyTier === 'safety_retention_required'
                      ? 'Retenção temporária de segurança (sem treinamento)'
                      : 'Não garantida'}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-3 py-1.5 border-b border-slate-800">
                  <span className="text-slate-300 font-sans inline-flex items-center gap-1.5">
                    <span>Disponibilidade</span>
                    <InfoTooltip {...COST_SPEC_TOOLTIPS.availability} theme="dark" />
                  </span>
                  <span className={isModelAvailable ? 'text-emerald-400 font-sans font-medium' : 'text-amber-400 font-sans'}>
                    {isModelAvailable
                      ? 'Disponível na conta'
                      : costPrivacyTier === 'safety_retention_required'
                      ? 'Aguardando autorização/retenção'
                      : 'Indisponível para este uso'}
                  </span>
                </div>

                <div className="p-3 bg-[#141418] rounded-xl border border-slate-800 text-[11px] font-sans text-slate-300 leading-relaxed flex items-start gap-2">
                  <Coins className="w-4 h-4 text-fuchsia-400 shrink-0 mt-0.5" />
                  <span>{auditoriaSummary.detail}</span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setCostModalModel(null)}
                className="w-full py-2.5 rounded-xl bg-[#303034] hover:bg-[#3f3f46] text-white text-xs font-semibold transition-colors cursor-pointer"
              >
                Entendido
              </button>
            </div>
          </div>
        );
      })()}
    </div>
  );
};

export const ModelModal: React.FC<ModelModalProps> = (props) => {
  if (!props.isOpen) return null;
  return (
    <ModelErrorBoundary onClose={props.onClose}>
      <ModelModalContent {...props} />
    </ModelErrorBoundary>
  );
};
