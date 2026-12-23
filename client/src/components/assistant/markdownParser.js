/**
 * Pure Markdown block & table helpers used by SafeMarkdownText.
 * Separated from JSX so deterministic Node tests can verify table and separator handling directly.
 */

export function isTableRowLine(line) {
  const trimmed = String(line || '').trim();
  return trimmed.includes('|') && (trimmed.startsWith('|') || trimmed.split('|').length >= 3);
}

export function isTableSeparatorLine(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed.includes('|')) return false;
  const cells = trimmed
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|');
  return cells.length >= 1 && cells.every((cell) => /^\s*:?-{2,}:?\s*$/.test(cell));
}

export function parseTableCells(line) {
  return String(line || '')
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

/**
 * Parses raw Markdown text into structured safe blocks.
 * Ensures raw |:---| table separator lines are never emitted as literal paragraphs.
 */
export function parseMarkdownBlocks(text = '') {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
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
      blocks.push({ type: 'code', lang, content: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule (---, ***, ___)
    if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      idx += 1;
      continue;
    }

    // Stray Markdown table separator (e.g. |:---|:---|)
    if (isTableSeparatorLine(trimmed)) {
      idx += 1;
      continue;
    }

    // Markdown table block (header row + |:---| separator row + body rows)
    if (
      isTableRowLine(trimmed) &&
      idx + 1 < lines.length &&
      isTableSeparatorLine(lines[idx + 1])
    ) {
      const headers = parseTableCells(trimmed);
      idx += 2; // Skip header + separator row
      const rows = [];
      while (idx < lines.length && isTableRowLine(lines[idx]) && !isTableSeparatorLine(lines[idx])) {
        rows.push(parseTableCells(lines[idx]));
        idx += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Headings
    if (/^#{1,4}\s+/.test(trimmed)) {
      blocks.push({
        type: 'heading',
        content: trimmed.replace(/^#{1,4}\s+/, ''),
      });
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
      blocks.push({ type: 'ul', items });
      continue;
    }

    // Numbered list
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items = [];
      while (idx < lines.length && /^\d+[.)]\s+/.test(lines[idx].trim())) {
        items.push(lines[idx].trim().replace(/^\d+[.)]\s+/, ''));
        idx += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // Paragraph
    blocks.push({ type: 'paragraph', content: trimmed });
    idx += 1;
  }

  return blocks;
}
