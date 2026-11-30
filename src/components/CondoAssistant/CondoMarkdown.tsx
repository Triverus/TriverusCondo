import React from 'react';
import SafeAgentMarkdown from '../SafeAgentMarkdown.tsx';

interface CondoMarkdownProps {
  content: string;
  className?: string;
  theme?: 'dark' | 'light';
}

export function CondoMarkdown({
  content,
  className = '',
  theme = 'dark',
}: CondoMarkdownProps) {
  return <SafeAgentMarkdown content={content} className={className} theme={theme} />;
}

export default CondoMarkdown;
