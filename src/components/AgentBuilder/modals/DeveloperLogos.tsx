import React, { useId } from 'react';
import { getDeveloperLogoKey, getDeveloperMonogram } from './modelModalUtils';

interface DeveloperLogoProps {
  developer?: string;
  developerSlug?: string;
  modelId?: string;
  size?: 'sm' | 'md';
}

export const DeveloperLogo: React.FC<DeveloperLogoProps> = ({
  developer = '',
  developerSlug = '',
  modelId = '',
  size = 'md',
}) => {
  const uid = useId().replace(/:/g, '');
  const logoKey = getDeveloperLogoKey(developerSlug, developer, modelId);
  const iconClass = size === 'sm' ? 'w-3.5 h-3.5' : 'w-5 h-5';
  const boxClass = size === 'sm'
    ? 'w-5 h-5 rounded-md bg-[#16161b] border border-[#2f2f37] flex items-center justify-center shrink-0'
    : 'w-10 h-10 rounded-xl bg-[#16161b] border border-[#2f2f37] flex items-center justify-center shrink-0';

  const renderMark = () => {
    switch (logoKey) {
      case 'openai':
        // Símbolo oficial OpenAI (flor hexagonal entrelaçada de 6 laços)
        return (
          <svg viewBox="0 0 24 24" fill="currentColor" className={`${iconClass} text-white`} aria-hidden="true" data-logo-key="openai">
            <path d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073zM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494zM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646zM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.896zm16.597 3.855l-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667zm2.01-3.023l-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681zm1.097-2.365l2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5Z" />
          </svg>
        );
      case 'google': {
        // Marca oficial Google Gemini (estrela de 4 pontas côncavas com gradiente Gemini)
        const gradId = `gemini-grad-${uid}`;
        return (
          <svg viewBox="0 0 24 24" fill="none" className={iconClass} aria-hidden="true" data-logo-key="google">
            <defs>
              <linearGradient id={gradId} x1="2" y1="22" x2="22" y2="2" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#1C7DFF" />
                <stop offset="50%" stopColor="#6D72FF" />
                <stop offset="100%" stopColor="#C471ED" />
              </linearGradient>
            </defs>
            <path
              d="M12 1.5C12.38 7.12 16.88 11.62 22.5 12C16.88 12.38 12.38 16.88 12 22.5C11.62 16.88 7.12 12.38 1.5 12C7.12 11.62 11.62 7.12 12 1.5Z"
              fill={`url(#${gradId})`}
            />
          </svg>
        );
      }
      case 'anthropic':
        // Símbolo oficial Anthropic (A estilizado + barra inclinada)
        return (
          <svg viewBox="0 0 24 24" fill="currentColor" className={`${iconClass} text-[#F3EFE6]`} aria-hidden="true" data-logo-key="anthropic">
            <path d="M13.827 3.52h3.603L24 20h-3.603l-6.57-16.48zm-7.258 0h3.767L16.906 20h-3.674l-1.343-3.461H5.017L3.674 20H0l6.569-16.48zm4.132 9.959L8.453 7.687 6.205 13.48h4.496z" />
          </svg>
        );
      case 'meta':
        // Símbolo oficial Meta (laço contínuo de infinito azul Meta)
        return (
          <svg viewBox="0 0 24 24" fill="currentColor" className={`${iconClass} text-[#0866FF]`} aria-hidden="true" data-logo-key="meta">
            <path d="M6.897 4c-1.884 0-3.368 1.385-4.47 3.31C1.325 9.237.75 11.685.75 13.785c0 2.758 1.434 4.715 3.84 4.715 1.872 0 3.247-1.14 5.146-4.142l1.258-1.99c.347.55.7 1.118 1.077 1.72l1.142 1.832c1.823 2.91 3.225 4.58 5.207 4.58 2.382 0 3.83-1.908 3.83-4.715 0-2.164-.62-4.63-1.787-6.647C19.342 5.268 17.855 4 16.017 4c-1.834 0-3.283 1.116-4.828 3.347-.246.355-.494.737-.748 1.148-.266-.42-.525-.809-.78-1.167C8.268 5.367 7.674 4 6.897 4Zm.142 2.456c.576 0 1.245.554 2.263 2.02.313.45.656.985 1.032 1.608l-.87 1.378C7.835 14.04 6.72 15.98 5.31 15.98c-1.254 0-2.11-.998-2.11-2.502 0-1.662.467-3.68 1.334-5.172.777-1.336 1.592-1.85 2.505-1.85Zm8.918 0c.932 0 1.752.536 2.533 1.87.848 1.45 1.31 3.44 1.31 5.152 0 1.504-.85 2.502-2.084 2.502-1.366 0-2.444-1.838-4.084-4.462l-.84-1.347c.385-.624.732-1.158 1.05-1.61 1.04-1.482 1.752-2.105 2.115-2.105Z" />
          </svg>
        );
      case 'deepseek':
        // Símbolo oficial DeepSeek (baleia estilizada azul #4D6BFE)
        return (
          <svg viewBox="0 0 24 24" fill="currentColor" className={`${iconClass} text-[#4D6BFE]`} aria-hidden="true" data-logo-key="deepseek">
            <path d="M21.9 8.8c-.4-.3-.9-.1-1.3.2-.6.5-1.2 1.2-1.9 1.3-.3 0-.5-.1-.7-.3-.6-.7-1-1.8-1.7-2.6-.7-.8-1.7-1.4-2.8-1.5-.8-.1-1.6.1-2.2.5-.2.1-.4 0-.4-.2-.1-.9-.7-1.8-1.5-2.2-.3-.1-.7 0-.7.4 0 .6.2 1.2.1 1.8-.1.4-.4.7-.8.9C5 8 3.2 9.8 2.4 12.2c-.8 2.4-.2 5.2 1.5 7 1.7 1.8 4.4 2.7 7 2.5 3.1-.2 5.9-2 7.4-4.7.8-1.4 1.2-3 1.6-4.5.3-1 .7-2 1.5-2.7.5-.4.9-.7.5-1Zm-11 6.7c-.7 0-1.3-.6-1.3-1.3 0-.7.6-1.3 1.3-1.3.7 0 1.3.6 1.3 1.3 0 .7-.6 1.3-1.3 1.3Z" />
          </svg>
        );
      case 'mistral':
        // Emblema oficial Mistral AI (M geométrico em 5 faixas laranja/amarelo)
        return (
          <svg viewBox="0 0 24 24" className={iconClass} aria-hidden="true" data-logo-key="mistral">
            <rect x="2.5" y="4" width="3.8" height="3.2" fill="#FFD800" />
            <rect x="17.7" y="4" width="3.8" height="3.2" fill="#FFD800" />
            <rect x="2.5" y="7.2" width="7.6" height="3.2" fill="#FFAF00" />
            <rect x="13.9" y="7.2" width="7.6" height="3.2" fill="#FFAF00" />
            <rect x="2.5" y="10.4" width="19" height="3.2" fill="#FF8205" />
            <rect x="2.5" y="13.6" width="3.8" height="3.2" fill="#FA500F" />
            <rect x="10.1" y="13.6" width="3.8" height="3.2" fill="#FA500F" />
            <rect x="17.7" y="13.6" width="3.8" height="3.2" fill="#FA500F" />
            <rect x="2.5" y="16.8" width="6.2" height="3.2" fill="#E10500" />
            <rect x="15.3" y="16.8" width="6.2" height="3.2" fill="#E10500" />
          </svg>
        );
      case 'qwen':
        // Símbolo geométrico Qwen (Alibaba Cloud)
        return (
          <svg viewBox="0 0 24 24" fill="currentColor" className={`${iconClass} text-[#615CED]`} aria-hidden="true" data-logo-key="qwen">
            <path d="M12 2.2 15.1 7.6H21l-3.1 5.2 3.1 5.2h-5.9L12 21.8 8.9 18H3l3.1-5.2L3 7.6h5.9L12 2.2Zm0 5.4-2.8 4.8L12 17.2l2.8-4.8L12 7.6Z" />
          </svg>
        );
      case 'xai':
        // Marca oficial xAI (diagonal geometric slash X)
        return (
          <svg viewBox="0 0 24 24" fill="currentColor" className={`${iconClass} text-white`} aria-hidden="true" data-logo-key="xai">
            <path d="M3 19.5 13.6 4.5h3.3L6.3 19.5H3Zm4.2-15h3.5l2.5 3.6-1.8 2.5L7.2 4.5Zm6.6 15 4.2-5.9V8.8L10.4 19.5h3.4Zm4.2 0h3v-6.2l-3 4.2v2Z" />
          </svg>
        );
      default:
        return (
          <span
            className={`${size === 'sm' ? 'text-[9px]' : 'text-xs'} font-mono font-bold text-slate-200 tracking-tight`}
            data-logo-key="fallback"
          >
            {getDeveloperMonogram(developer || modelId)}
          </span>
        );
    }
  };

  return (
    <div className={boxClass} title={developer || modelId}>
      {renderMark()}
    </div>
  );
};
