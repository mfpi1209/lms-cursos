import * as React from 'react';
import Link from 'next/link';

/** Trilha de navegação das páginas da biblioteca: Cursos / Modelos / … (o último item é a página atual). */
export function LibraryCrumbs({ trail }: { trail: Array<{ label: string; href?: string }> }) {
  return (
    <nav aria-label="Trilha de navegação" className="text-sm text-fg-faint">
      {trail.map((t, i) => (
        <React.Fragment key={t.label}>
          {i > 0 && <span aria-hidden="true"> / </span>}
          {t.href ? (
            <Link href={t.href} className="inline-flex min-h-11 items-center rounded-md hover:text-fg hover:underline">{t.label}</Link>
          ) : (
            <span className="text-fg-muted" aria-current="page">{t.label}</span>
          )}
        </React.Fragment>
      ))}
    </nav>
  );
}
