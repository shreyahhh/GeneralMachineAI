import type { ReactNode } from 'react';

// Source documents we have a confirmed public URL for (docs/rules.json meta.primary_sources).
// Only add an entry here once you have a real, checked URL - no placeholders.
export const SOURCE_URLS: Record<string, string> = {
  zoning_plan_2556: 'https://download.asa.or.th/03media/04law/cpa/mr56-bma.pdf',
};

// Turns any "zoning_plan_2556"-style document id inside a citation string into a link
// to its source PDF, leaving everything else (clause numbers, other doc ids) as plain text.
export function linkifyCitation(text: string): ReactNode[] {
  const ids = Object.keys(SOURCE_URLS);
  if (ids.length === 0) return [text];
  const pattern = new RegExp(`(${ids.join('|')})`, 'g');
  return text.split(pattern).map((part, i) =>
    SOURCE_URLS[part] ? (
      <a key={i} href={SOURCE_URLS[part]} target="_blank" rel="noopener noreferrer">
        {part}
      </a>
    ) : (
      <span key={i}>{part}</span>
    )
  );
}
