import React from 'react';
import { parseMarkdownBlocks } from './markdownParser';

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
  const blocks = parseMarkdownBlocks(text);

  return (
    <div className="space-y-1">
      {blocks.map((block, idx) => {
        if (block.type === 'code') {
          return (
            <div
              key={`code-${idx}`}
              className="my-2 overflow-hidden rounded-xl border border-slate-800 bg-slate-900"
            >
              {block.lang && (
                <div className="border-b border-slate-800 px-3 py-1 text-[11px] font-medium uppercase tracking-wide text-slate-300">
                  {block.lang}
                </div>
              )}
              <pre className="overflow-x-auto p-3 text-xs leading-relaxed text-slate-100">
                <code>{block.content}</code>
              </pre>
            </div>
          );
        }

        if (block.type === 'hr') {
          return <hr key={`hr-${idx}`} className="my-3 border-vault-border/80" />;
        }

        if (block.type === 'table') {
          return (
            <div
              key={`table-${idx}`}
              className="my-2 overflow-x-auto rounded-xl border border-vault-border bg-white"
            >
              <table className="min-w-full divide-y divide-vault-bg text-left text-xs">
                <thead className="bg-vault-surface text-slate-900">
                  <tr>
                    {block.headers.map((headerCell, hIdx) => (
                      <th key={hIdx} className="px-3 py-2 font-semibold">
                        {renderInlineSegments(headerCell, sourceMap, onOpenSource)}
                      </th>
                    ))}
                  </tr>
                </thead>
                {block.rows.length > 0 && (
                  <tbody className="divide-y divide-vault-bg text-gray-800">
                    {block.rows.map((rowCells, rIdx) => (
                      <tr key={rIdx} className="align-top">
                        {block.headers.map((_, cIdx) => (
                          <td key={cIdx} className="px-3 py-2">
                            {renderInlineSegments(rowCells[cIdx] ?? '', sourceMap, onOpenSource)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                )}
              </table>
            </div>
          );
        }

        if (block.type === 'heading') {
          return (
            <h4 key={`h-${idx}`} className="mb-1 mt-2.5 text-sm font-bold text-slate-900">
              {renderInlineSegments(block.content, sourceMap, onOpenSource)}
            </h4>
          );
        }

        if (block.type === 'ul') {
          return (
            <ul
              key={`ul-${idx}`}
              className="my-1.5 list-disc space-y-1 pl-5 text-sm leading-relaxed text-gray-800"
            >
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx}>{renderInlineSegments(item, sourceMap, onOpenSource)}</li>
              ))}
            </ul>
          );
        }

        if (block.type === 'ol') {
          return (
            <ol
              key={`ol-${idx}`}
              className="my-1.5 list-decimal space-y-1 pl-5 text-sm leading-relaxed text-gray-800"
            >
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx}>{renderInlineSegments(item, sourceMap, onOpenSource)}</li>
              ))}
            </ol>
          );
        }

        return (
          <p key={`p-${idx}`} className="my-1.5 break-words text-sm leading-relaxed text-gray-800">
            {renderInlineSegments(block.content, sourceMap, onOpenSource)}
          </p>
        );
      })}
    </div>
  );
}
