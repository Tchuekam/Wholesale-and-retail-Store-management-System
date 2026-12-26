/**
 * A small Markdown reader for the agent's answers.
 *
 * Models answer in Markdown: bold text, lists, tables, headings and code.
 * Shown as plain text, a reply is littered with "**" and "|" characters. This
 * turns the part of Markdown that models actually write into a tree, which
 * MarkdownText renders with React elements: nothing in a reply is ever
 * inserted as HTML, so a reply cannot inject markup or scripts.
 *
 * It is forgiving on purpose. An answer that is still streaming must render
 * sensibly at every step, so an unclosed "**" stays literal until its closing
 * pair arrives, and an unclosed code fence runs to the end of the text.
 */

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'strong'; children: Inline[] }
  | { type: 'em'; children: Inline[] }
  | { type: 'del'; children: Inline[] }
  | { type: 'code'; text: string }
  | { type: 'link'; href: string; internal: boolean; children: Inline[] }
  | { type: 'br' };

export type Align = 'left' | 'center' | 'right' | null;

export type Block =
  | { type: 'paragraph'; children: Inline[] }
  | { type: 'heading'; level: number; children: Inline[] }
  | { type: 'code'; lang: string; text: string }
  | { type: 'quote'; children: Block[] }
  | { type: 'list'; ordered: boolean; start: number; items: Block[][] }
  | { type: 'table'; align: Align[]; header: Inline[][]; rows: Inline[][][] }
  | { type: 'rule' };

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w#+.-]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}>[ \t]?(.*)$/;
const ITEM = /^( *)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/;

interface ListMarker {
  indent: number;
  ordered: boolean;
  start: number;
  /** Where the item's text starts: continuation lines are cut to this. */
  contentIndent: number;
  content: string;
}

function listMarker(line: string): ListMarker | null {
  const m = ITEM.exec(line);
  if (!m) return null;
  const ordered = /\d/.test(m[2]);
  return {
    indent: m[1].length,
    ordered,
    start: ordered ? parseInt(m[2], 10) : 1,
    contentIndent: line.length - m[3].length,
    content: m[3],
  };
}

const isBlank = (line: string) => line.trim() === '';
const indentOf = (line: string) => line.length - line.trimStart().length;

/** A table row: its cells, split on pipes that are not escaped. */
function splitRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1);
  const cells: string[] = [];
  let cell = '';
  for (let i = 0; i < row.length; i++) {
    const ch = row[i];
    if (ch === '\\' && row[i + 1] === '|') {
      cell += '|';
      i++;
    } else if (ch === '|') {
      cells.push(cell.trim());
      cell = '';
    } else {
      cell += ch;
    }
  }
  cells.push(cell.trim());
  return cells;
}

function tableAlign(line: string): Align[] | null {
  if (!line.includes('|') && !/^\s*:?-+:?\s*$/.test(line)) return null;
  const cells = splitRow(line);
  if (cells.length === 0) return null;
  const align: Align[] = [];
  for (const cell of cells) {
    if (!/^:?-+:?$/.test(cell)) return null;
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    align.push(left && right ? 'center' : right ? 'right' : left ? 'left' : null);
  }
  return align;
}

/** True when the line at i starts a table: a header row, then a separator row. */
function startsTable(lines: string[], i: number): boolean {
  const header = lines[i];
  const sep = lines[i + 1];
  if (sep === undefined || !header.includes('|')) return false;
  const align = tableAlign(sep);
  return Boolean(align && align.length === splitRow(header).length);
}

/** Lines that end a paragraph because they start a block of their own. */
function startsBlock(lines: string[], i: number): boolean {
  const line = lines[i];
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    RULE.test(line) ||
    QUOTE.test(line) ||
    listMarker(line) !== null ||
    startsTable(lines, i)
  );
}

function parseLines(lines: string[]): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1];
      const body: string[] = [];
      i++;
      while (i < lines.length) {
        const close = lines[i].trim();
        if (close.startsWith(marker[0].repeat(marker.length)) && /^(`+|~+)$/.test(close)) {
          i++;
          break;
        }
        body.push(lines[i]);
        i++;
      }
      blocks.push({ type: 'code', lang: fence[2] || '', text: body.join('\n') });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, children: parseInline(heading[2]) });
      i++;
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ type: 'rule' });
      i++;
      continue;
    }

    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) {
        body.push((QUOTE.exec(lines[i]) as RegExpExecArray)[1]);
        i++;
      }
      blocks.push({ type: 'quote', children: parseLines(body) });
      continue;
    }

    if (startsTable(lines, i)) {
      const header = splitRow(line);
      const align = tableAlign(lines[i + 1]) as Align[];
      i += 2;
      const rows: Inline[][][] = [];
      while (i < lines.length && !isBlank(lines[i]) && lines[i].includes('|')) {
        const cells = splitRow(lines[i]);
        // Rows with too few cells are padded and extra cells dropped, as in GitHub's tables.
        const row = header.map((_, c) => parseInline(cells[c] ?? ''));
        rows.push(row);
        i++;
      }
      blocks.push({ type: 'table', align, header: header.map((h) => parseInline(h)), rows });
      continue;
    }

    const marker = listMarker(line);
    if (marker) {
      const items: string[][] = [];
      const base = marker.indent;
      while (i < lines.length) {
        const current = lines[i];
        const m = listMarker(current);
        if (m && m.indent <= base + 1 && m.ordered === marker.ordered) {
          items.push([m.content]);
          i++;
          continue;
        }
        if (m && m.indent <= base + 1) break; // a list of the other kind starts
        if (isBlank(current)) {
          // A blank line ends the list unless the list goes on after it.
          let j = i + 1;
          while (j < lines.length && isBlank(lines[j])) j++;
          const next = j < lines.length ? lines[j] : null;
          const nextMarker = next !== null ? listMarker(next) : null;
          const continues =
            next !== null &&
            ((nextMarker && nextMarker.indent <= base + 1 && nextMarker.ordered === marker.ordered) ||
              indentOf(next) > base + 1);
          if (!continues) break;
          items[items.length - 1].push('');
          i++;
          continue;
        }
        if (indentOf(current) > base + 1) {
          // A nested list or a continuation line of the item.
          items[items.length - 1].push(current.slice(Math.min(indentOf(current), marker.contentIndent)));
          i++;
          continue;
        }
        const previous = items[items.length - 1];
        if (!startsBlock(lines, i) && previous.length > 0 && !isBlank(previous[previous.length - 1])) {
          // A line that simply carries on the item's sentence.
          previous.push(current.trim());
          i++;
          continue;
        }
        break;
      }
      blocks.push({ type: 'list', ordered: marker.ordered, start: marker.start, items: items.map(parseLines) });
      continue;
    }

    // A paragraph: lines up to a blank line or the start of another block.
    const body: string[] = [line.trim()];
    i++;
    while (i < lines.length && !isBlank(lines[i]) && !startsBlock(lines, i)) {
      body.push(lines[i].trim());
      i++;
    }
    blocks.push({ type: 'paragraph', children: parseInline(body.join('\n')) });
  }
  return blocks;
}

export function parseMarkdown(text: string): Block[] {
  const lines = String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '    ')
    .split('\n');
  return parseLines(lines);
}

// -----------------------------------------------------------------------------
// Inline text
// -----------------------------------------------------------------------------

const ESCAPABLE = /[\\`*_{}[\]()#+\-.!|~>]/;
const SAFE_SCHEME = /^(https?:|mailto:|tel:)/i;

/**
 * Only web, mail and phone links open, and paths inside the app ("/admin/…").
 * Anything else ("javascript:", "data:"…) is shown as plain text.
 */
export function safeHref(raw: string): { href: string; internal: boolean } | null {
  const href = raw.trim().replace(/^<(.*)>$/, '$1');
  if (!href) return null;
  if (href.startsWith('/') && !href.startsWith('//')) return { href, internal: true };
  if (SAFE_SCHEME.test(href)) return { href, internal: false };
  return null;
}

function matchLink(src: string, start: number): { text: string; href: string; end: number } | null {
  let depth = 0;
  let i = start;
  for (; i < src.length; i++) {
    if (src[i] === '\\') {
      i++;
      continue;
    }
    if (src[i] === '[') depth++;
    else if (src[i] === ']') {
      depth--;
      if (depth === 0) break;
    }
  }
  if (depth !== 0 || src[i + 1] !== '(') return null;
  const text = src.slice(start + 1, i);
  let j = i + 2;
  let parens = 1;
  for (; j < src.length; j++) {
    if (src[j] === '(') parens++;
    else if (src[j] === ')') {
      parens--;
      if (parens === 0) break;
    } else if (src[j] === '\n') return null;
  }
  if (parens !== 0) return null;
  const target = src
    .slice(i + 2, j)
    .trim()
    .replace(/\s+("[^"]*"|'[^']*')$/, '');
  return { text, href: target, end: j + 1 };
}

const isSpace = (ch: string | undefined) => ch === undefined || /\s/.test(ch);
const isWordChar = (ch: string | undefined) => ch !== undefined && /[\p{L}\p{N}]/u.test(ch);

/** The closing delimiter for emphasis that opens at `from`, or -1. */
function findClose(src: string, delim: string, from: number): number {
  let i = from;
  while (i < src.length) {
    if (src[i] === '\\') {
      i += 2;
      continue;
    }
    if (src[i] === '`') {
      // Delimiters inside a code span do not count.
      let n = 1;
      while (src[i + n] === '`') n++;
      const end = src.indexOf('`'.repeat(n), i + n);
      i = end === -1 ? i + n : end + n;
      continue;
    }
    if (src.startsWith(delim, i) && !isSpace(src[i - 1])) {
      const single = delim.length === 1;
      // A single "*" must not be half of a "**" pair.
      if (!single || (src[i + 1] !== delim && src[i - 1] !== delim)) {
        if (delim[0] !== '_' || !isWordChar(src[i + delim.length])) return i;
      }
    }
    i++;
  }
  return -1;
}

/**
 * Emphasis that opens at i. The length of the run decides what it is: "*" is
 * italic, "**" bold, "***" both, "~~" struck through. The closing run must be
 * the same; without one the characters stay as typed.
 */
function matchEmphasis(src: string, i: number): { node: Inline; end: number } | null {
  const ch = src[i];
  let size = 1;
  while (src[i + size] === ch) size++;
  if (ch === '~' ? size !== 2 : size > 3) return null;
  const run = ch.repeat(size);
  const open = i + size;
  // An opening run is followed by text, and "_" only opens at the start of a
  // word, so snake_case_names stay as they are.
  if (isSpace(src[open])) return null;
  if (ch === '_' && isWordChar(src[i - 1])) return null;
  const close = findClose(src, run, open);
  if (close === -1 || close === open) return null;
  const inner = parseInline(src.slice(open, close));
  const end = close + size;
  if (ch === '~') return { node: { type: 'del', children: inner }, end };
  if (size === 3) return { node: { type: 'strong', children: [{ type: 'em', children: inner }] }, end };
  if (size === 2) return { node: { type: 'strong', children: inner }, end };
  return { node: { type: 'em', children: inner }, end };
}

const AUTOLINK = /^(?:https?:\/\/|www\.)[^\s<]*[^\s<.,:;"')\]!?*_~]/i;

export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  let buf = '';
  const flush = () => {
    if (buf) {
      out.push({ type: 'text', text: buf });
      buf = '';
    }
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\' && ESCAPABLE.test(src[i + 1] || '')) {
      buf += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === '\n') {
      flush();
      out.push({ type: 'br' });
      i++;
      continue;
    }
    if (ch === '`') {
      let n = 1;
      while (src[i + n] === '`') n++;
      const fence = '`'.repeat(n);
      const end = src.indexOf(fence, i + n);
      if (end !== -1) {
        flush();
        const text = src.slice(i + n, end);
        out.push({ type: 'code', text: /^ .* $/.test(text) ? text.slice(1, -1) : text });
        i = end + n;
        continue;
      }
      buf += fence;
      i += n;
      continue;
    }
    if (ch === '[') {
      const link = matchLink(src, i);
      if (link) {
        flush();
        const safe = safeHref(link.href);
        const children = parseInline(link.text);
        if (safe) out.push({ type: 'link', href: safe.href, internal: safe.internal, children });
        else out.push(...children);
        i = link.end;
        continue;
      }
    }
    if ((ch === 'h' || ch === 'H' || ch === 'w' || ch === 'W') && (i === 0 || /[\s(]/.test(src[i - 1]))) {
      const m = AUTOLINK.exec(src.slice(i));
      if (m && (/^https?:\/\//i.test(m[0]) || m[0].length > 4)) {
        flush();
        const url = m[0];
        out.push({
          type: 'link',
          href: /^www\./i.test(url) ? `https://${url}` : url,
          internal: false,
          children: [{ type: 'text', text: url }],
        });
        i += url.length;
        continue;
      }
    }
    if (ch === '*' || ch === '_' || ch === '~') {
      const em = matchEmphasis(src, i);
      if (em) {
        flush();
        out.push(em.node);
        i = em.end;
        continue;
      }
      // Copy the whole run so its other half is not read as a delimiter.
      let n = 1;
      while (src[i + n] === ch) n++;
      buf += ch.repeat(n);
      i += n;
      continue;
    }
    buf += ch;
    i++;
  }
  flush();
  return out;
}

/** The reply as plain text, without Markdown marks (for voice and copying). */
export function markdownToPlainText(text: string): string {
  const inline = (nodes: Inline[]): string =>
    nodes
      .map((n) => {
        if (n.type === 'text' || n.type === 'code') return n.text;
        if (n.type === 'br') return '\n';
        return inline(n.children);
      })
      .join('');
  const block = (b: Block): string => {
    switch (b.type) {
      case 'paragraph':
      case 'heading':
        return inline(b.children);
      case 'code':
        return b.text;
      case 'quote':
        return b.children.map(block).join('\n');
      case 'list':
        return b.items
          .map((item, idx) => `${b.ordered ? `${b.start + idx}.` : '•'} ${item.map(block).join('\n')}`)
          .join('\n');
      case 'table':
        return [b.header, ...b.rows].map((row) => row.map(inline).join(' | ')).join('\n');
      case 'rule':
        return '';
    }
  };
  return parseMarkdown(text).map(block).filter(Boolean).join('\n\n');
}
