import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

export interface SafeAgentMarkdownProps {
  content: string;
  className?: string;
  theme?: 'dark' | 'light';
}

/**
 * Renderizador de Markdown seguro, compacto e unificado para mensagens dos agentes de IA
 * (Chat Global e Chat da Auditoria).
 * Bloqueia HTML/scripts arbitrários e protocolos inseguros em links.
 */
export function SafeAgentMarkdown({
  content,
  className = '',
  theme = 'dark',
}: SafeAgentMarkdownProps) {
  if (!content || typeof content !== 'string') return null;

  const normalizedContent = content.replace(/\r\n/g, '\n');
  const themeClass = theme === 'light' ? 'triverus-md-light' : 'triverus-md-dark';

  return (
    <div
      className={`triverus-agent-markdown ${themeClass} select-text min-w-0 ${className}`.trim()}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml={true}
        components={{
          a: ({ href, children }) => {
            if (!href) return <span>{children}</span>;
            const cleanHref = href.trim();
            if (/^(javascript|data|vbscript):/i.test(cleanHref)) {
              return <span>{children}</span>;
            }
            const isMailto = cleanHref.toLowerCase().startsWith('mailto:');
            return (
              <a
                href={cleanHref}
                target={isMailto ? '_self' : '_blank'}
                rel={isMailto ? undefined : 'noopener noreferrer'}
                className="font-semibold underline decoration-1 underline-offset-2 hover:opacity-80 transition-opacity break-words"
              >
                {children}
              </a>
            );
          },
          p: ({ children }) => <p>{children}</p>,
          h1: ({ children }) => <h1>{children}</h1>,
          h2: ({ children }) => <h2>{children}</h2>,
          h3: ({ children }) => <h3>{children}</h3>,
          h4: ({ children }) => <h4>{children}</h4>,
          ul: ({ children }) => <ul>{children}</ul>,
          ol: ({ children }) => <ol>{children}</ol>,
          li: ({ children }) => <li>{children}</li>,
          strong: ({ children }) => <strong>{children}</strong>,
          em: ({ children }) => <em>{children}</em>,
          hr: () => <hr />,
          pre: ({ children }) => <pre className="triverus-md-pre">{children}</pre>,
          code: ({ className: codeClassName, children }) => {
            const isFencedLanguage = Boolean(
              codeClassName && codeClassName.includes('language-')
            );
            return (
              <code
                className={
                  isFencedLanguage
                    ? codeClassName
                    : 'triverus-md-inline-code'
                }
              >
                {children}
              </code>
            );
          },
          table: ({ children }) => (
            <div className="triverus-md-table-wrap">
              <table>{children}</table>
            </div>
          ),
          thead: ({ children }) => <thead>{children}</thead>,
          tbody: ({ children }) => <tbody>{children}</tbody>,
          tr: ({ children }) => <tr>{children}</tr>,
          th: ({ children }) => <th>{children}</th>,
          td: ({ children }) => <td>{children}</td>,
          blockquote: ({ children }) => <blockquote>{children}</blockquote>,
        }}
      >
        {normalizedContent}
      </ReactMarkdown>
    </div>
  );
}

export default SafeAgentMarkdown;
