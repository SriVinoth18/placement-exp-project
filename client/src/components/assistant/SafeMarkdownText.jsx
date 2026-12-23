import React from 'react';

// Matches inline code, citation pills, bold+italic (***...***), bold (**...**),
// and strict *italic* (requiring non-space inside delimiters so 2 * n math is untouched)
const INLINE_TOKEN_REGEX =
  /(`[^`]+`|\[S\d+(?:\s*,\s*S\d+)*\]|\*\*\*[^\n*](?:[^\n]*?[^\n*])?\*\*\*|\*\*[^\n*](?:[^\n]*?[^\n*])?\*\*|(?<![\w*])\*(?!\s)[^*\n]+(?<!\s)\*(?![\w*]))/gi;

function renderInlineSegments(text, sourceMap, onOpenSource) {
  const parts = String(text || '').split(INLINE_TOKEN_REGEX);

  return parts.map((part, idx) => {
    if (!part) return null;

    // Inline code
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <code
          key={idx}
          className="rounded bg-vault-surface px-1.5 py-0.5 font-mono text-xs text-[#6D28D9]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }

    // Source citations [S1] or [S1, S2]
    if (/^\[S\d+(?:\s*,\s*S\d+)*\]$/i.test(part)) {
      const ids = part
        .slice(1, -1)
        .split(',')
        .map((s) => s.trim().toUpperCase());

      return (
        <span key={idx} className="inline-flex flex-wrap items-center gap-1 align-baseline">
          {ids.map((id) => {
            const matchedSource = sourceMap.get(id);
            if (!matchedSource) {
              return (
                <span
                  key={id}
                  className="mx-0.5 inline-flex items-center rounded bg-vault-bg px-1.5 py-0.5 text-[11px] font-semibold text-[#6D28D9]"
                >
                  {id}
                </span>
              );
            }

            return (
              <button
                key={id}
                type="button"
                onClick={() => onOpenSource?.(matchedSource)}
                title={matchedSource.label}
                className="mx-0.5 inline-flex items-center rounded bg-vault-bg px-1.5 py-0.5 text-[11px] font-semibold text-[#6D28D9] transition hover:bg-vault-border"
              >
                {id}
              </button>
            );
          })}
        </span>
      );
    }

    // Bold + Italic (***text***)
    if (part.startsWith('***') && part.endsWith('***') && part.length > 6) {
      return (
        <strong key={idx} className="font-semibold italic text-slate-900">
          {part.slice(3, -3)}
        </strong>
      );
    }

    // Bold (**text**)
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-slate-900">
          {part.slice(2, -2)}
        </strong>
      );
    }

    // Italic (*text*)
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return (
        <em key={idx} className="italic text-gray-800">
          {part.slice(1, -1)}
        </em>
      );
    }

    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export default function SafeMarkdownText({ text = '', sources = [], onOpenSource }) {
  const sourceMap = new Map(sources.map((s) => [String(s.sourceId).toUpperCase(), s]));
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');

  const elements = [];
  let idx = 0;

  while (idx < lines.length) {
    const trimmed = lines[idx].trim();

    if (!trimmed) {
      idx += 1;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      const codeLines = [];
      idx += 1;
      while (idx < lines.length && !lines[idx].trim().startsWith('```')) {
        codeLines.push(lines[idx]);
        idx += 1;
      }
      idx += 1; // Skip closing ```
      elements.push(
        <div
          key={`code-${idx}`}
          className="my-2 overflow-hidden rounded-xl border border-slate-800 bg-slate-900"
        >
          {lang && (
            <div className="border-b border-slate-800 px-3 py-1 text-[11px] font-medium uppercase tracking-wide text-slate-300">
              {lang}
            </div>
          )}
          <pre className="overflow-x-auto p-3 text-xs leading-relaxed text-slate-100">
            <code>{codeLines.join('\n')}</code>
          </pre>
        </div>
      );
      continue;
    }

    // Horizontal rule (---, ***, ___)
    if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) {
      elements.push(<hr key={`hr-${idx}`} className="my-3 border-vault-border/80" />);
      idx += 1;
      continue;
    }

    // Headings
    if (/^#{1,4}\s+/.test(trimmed)) {
      const headingText = trimmed.replace(/^#{1,4}\s+/, '');
      elements.push(
        <h4 key={`h-${idx}`} className="mb-1 mt-2.5 text-sm font-bold text-slate-900">
          {renderInlineSegments(headingText, sourceMap, onOpenSource)}
        </h4>
      );
      idx += 1;
      continue;
    }

    // Bullet list
    if (/^[-*•]\s+/.test(trimmed)) {
      const items = [];
      while (idx < lines.length && /^[-*•]\s+/.test(lines[idx].trim())) {
        items.push(lines[idx].trim().replace(/^[-*•]\s+/, ''));
        idx += 1;
      }
      elements.push(
        <ul
          key={`ul-${idx}`}
          className="my-1.5 list-disc space-y-1 pl-5 text-sm leading-relaxed text-gray-800"
        >
          {items.map((item, itemIdx) => (
            <li key={itemIdx}>{renderInlineSegments(item, sourceMap, onOpenSource)}</li>
          ))}
        </ul>
      );
      continue;
    }

    // Numbered list
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items = [];
      while (idx < lines.length && /^\d+[.)]\s+/.test(lines[idx].trim())) {
        items.push(lines[idx].trim().replace(/^\d+[.)]\s+/, ''));
        idx += 1;
      }
      elements.push(
        <ol
          key={`ol-${idx}`}
          className="my-1.5 list-decimal space-y-1 pl-5 text-sm leading-relaxed text-gray-800"
        >
          {items.map((item, itemIdx) => (
            <li key={itemIdx}>{renderInlineSegments(item, sourceMap, onOpenSource)}</li>
          ))}
        </ol>
      );
      continue;
    }

    // Regular paragraph
    elements.push(
      <p key={`p-${idx}`} className="my-1.5 break-words text-sm leading-relaxed text-gray-800">
        {renderInlineSegments(trimmed, sourceMap, onOpenSource)}
      </p>
    );
    idx += 1;
  }

  return <div className="space-y-1">{elements}</div>;
}
