import type { ReactNode } from 'react';

export function Aside({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details className="note-details">
      <summary>{summary}</summary>
      <p className="note" style={{ marginTop: 4 }}>
        {children}
      </p>
    </details>
  );
}

export type IconName = 'plot' | 'roads' | 'building' | 'tune' | 'layers' | 'checklist' | 'bonus';

/** Small single-color line icons for section headers, in the spirit of Google
 * Maps' own panel (a plain wall of bold-caps text labels was part of what
 * read as crowded/templated) - simple shapes only, deliberately avoiding
 * complex hand-copied icon paths that are easy to get subtly wrong. */
export function Icon({ name }: { name: IconName }) {
  const common = { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor' } as const;
  switch (name) {
    case 'plot':
      return (
        <svg {...common} strokeWidth={1.8}>
          <path d="M12 21s7-7.2 7-12a7 7 0 1 0-14 0c0 4.8 7 12 7 12z" strokeLinejoin="round" />
          <circle cx="12" cy="9" r="2.5" />
        </svg>
      );
    case 'roads':
      return (
        <svg {...common} strokeWidth={1.8}>
          <path d="M9 3 4.5 21h4l1-6h5l1 6h4L15 3H9z" strokeLinejoin="round" />
          <line x1="12" y1="7" x2="12" y2="15" strokeDasharray="2 2" />
        </svg>
      );
    case 'building':
      return (
        <svg {...common} strokeWidth={1.8}>
          <rect x="5" y="3" width="14" height="18" rx="1" />
          <line x1="8" y1="7" x2="10" y2="7" />
          <line x1="14" y1="7" x2="16" y2="7" />
          <line x1="8" y1="11" x2="10" y2="11" />
          <line x1="14" y1="11" x2="16" y2="11" />
          <line x1="8" y1="15" x2="10" y2="15" />
          <line x1="14" y1="15" x2="16" y2="15" />
          <line x1="10" y1="21" x2="10" y2="18" />
          <line x1="14" y1="21" x2="14" y2="18" />
        </svg>
      );
    case 'tune':
      return (
        <svg {...common} strokeWidth={1.8}>
          <line x1="4" y1="7" x2="20" y2="7" />
          <circle cx="15" cy="7" r="2" fill="#fff" />
          <line x1="4" y1="14" x2="20" y2="14" />
          <circle cx="9" cy="14" r="2" fill="#fff" />
          <line x1="4" y1="20" x2="20" y2="20" />
          <circle cx="17" cy="20" r="2" fill="#fff" />
        </svg>
      );
    case 'layers':
      return (
        <svg {...common} strokeWidth={1.8} strokeLinejoin="round">
          <path d="M12 3 3 8l9 5 9-5-9-5z" />
          <path d="M3 13l9 5 9-5" />
        </svg>
      );
    case 'checklist':
      return (
        <svg {...common} strokeWidth={1.8}>
          <rect x="4" y="3" width="16" height="18" rx="1.5" />
          <path d="M8 9.5l1.6 1.6L13 7.5" strokeLinecap="round" strokeLinejoin="round" />
          <line x1="8" y1="15" x2="16" y2="15" strokeLinecap="round" />
        </svg>
      );
    case 'bonus':
      return (
        <svg {...common} strokeWidth={1.8}>
          <circle cx="12" cy="12" r="9" />
          <line x1="12" y1="8" x2="12" y2="16" strokeLinecap="round" />
          <line x1="8" y1="12" x2="16" y2="12" strokeLinecap="round" />
        </svg>
      );
  }
}

export function SectionHeading({ icon, children }: { icon: IconName; children: ReactNode }) {
  return (
    <h2>
      <Icon name={icon} />
      <span>{children}</span>
    </h2>
  );
}
