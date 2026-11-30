export interface TooltipCopyItem {
  title: string;
  content: string;
  secondaryText?: string;
}

export const COST_SPEC_TOOLTIPS: {
  developer: TooltipCopyItem;
  tokens: TooltipCopyItem;
  inputPrice: TooltipCopyItem;
  outputPrice: TooltipCopyItem;
  contextWindow: TooltipCopyItem;
  dataTools: TooltipCopyItem;
  auditoriaDocs: TooltipCopyItem;
  privacyZdr: TooltipCopyItem;
  availability: TooltipCopyItem;
};

export type ModelClassificationTier =
  | 'max_privacy_compatible'
  | 'safety_retention_required'
  | 'incompatible';

export interface PrivacyEvaluationOptions {
  privacyPolicy?: 'max_privacy' | 'safety_retention';
  safetyRetentionValidated?: boolean;
  dataPrivacyAcknowledged?: boolean;
}

export interface DeveloperDropdownOption {
  key: string;
  label: string;
  shortLabel: string;
  count: number;
  compatibleCount: number;
  unavailableReason: string | null;
}

export interface CompatibilityCheck {
  isCompatible: boolean;
  tier: ModelClassificationTier;
  requiresSafetyRetention: boolean;
  reason?: string;
}

export interface FilterCatalogOptions extends PrivacyEvaluationOptions {
  tierFilter?: 'all' | 'free' | 'paid';
  developerFilter?: string;
  onlyCompatible?: boolean;
  searchQuery?: string;
  capabilities?: Record<string, boolean>;
}

export interface FilterCatalogResult<T> {
  filtered: T[];
  totalCatalogCount: number;
  baseMatchCount: number;
  compatibleCountInBase: number;
  excludedByCompatCount: number;
  developerOptions: DeveloperDropdownOption[];
  developerFilters: DeveloperDropdownOption[];
}

export interface LegacyModalResolution<T> {
  isLegacy: boolean;
  legacyId: string;
  matchedModel: T | null;
  matchedModelId: string | null;
  isCompatibleWithAgent: boolean;
  incompatibilityReason: string | null;
  guidance: string;
}

export function normalizeDeveloperInfo(
  developerSlug?: string,
  developerName?: string,
  modelId?: string
): { key: string; label: string; shortLabel: string; priority: number };

export function getDeveloperLogoKey(
  developerSlug?: string,
  developerName?: string,
  modelId?: string
): string;

export function getDeveloperMonogram(developer?: string): string;

export function getModelPrivacyTier(model: any): ModelClassificationTier;

export function evaluateModelCompatibility(
  model: any,
  agentCapabilities?: Record<string, boolean>,
  privacyOptions?: PrivacyEvaluationOptions
): CompatibilityCheck;

export function buildDeveloperDropdownOptions(
  models: any[],
  agentCapabilities?: Record<string, boolean>,
  privacyOptions?: PrivacyEvaluationOptions
): DeveloperDropdownOption[];

export function buildDynamicDeveloperFilters(
  models: any[],
  agentCapabilities?: Record<string, boolean>,
  privacyOptions?: PrivacyEvaluationOptions
): { filters: DeveloperDropdownOption[]; primaryKeys: string[] };

export function filterCatalogModels<T = any>(
  models: T[],
  options?: FilterCatalogOptions
): FilterCatalogResult<T>;

export function resolveLegacyModelForModal<T = any>(
  rawModelId?: string,
  catalogModels?: T[],
  capabilities?: Record<string, boolean>,
  privacyOptions?: PrivacyEvaluationOptions
): LegacyModalResolution<T>;
