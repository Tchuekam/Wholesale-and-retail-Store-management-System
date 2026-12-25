/**
 * Document & Report Generator for MAGIDA AI Agent.
 *
 * Produces safe, ready-to-download / print-to-PDF business artifacts:
 *   - HTML (print-ready A4 layout with clean typography, store header, tables, totals, signature box)
 *   - CSV  (UTF-8 BOM Excel-compatible spreadsheet)
 *   - Markdown (.md)
 *   - Plain text (.txt — WhatsApp/SMS ready)
 *
 * All interpolated values are strictly HTML-escaped so store data or AI output
 * can never inject scripts or markup into downloaded/printed documents.
 */

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function csvCell(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  let s = String(value ?? '');
  const isPlainSignedNumber = /^[-+]?\d+(?:\.\d+)?$/.test(s.trim());
  // Neutralize spreadsheet formula injection (=, +, -, @, leading tab/CR) without mangling valid negative numbers
  if (!isPlainSignedNumber && /^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\r\n;]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function slugify(text) {
  return String(text || 'document')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'document';
}

function fmtNum(val, currency = '') {
  const n = Number(val);
  if (!Number.isFinite(n)) return String(val ?? '');
  const formatted = n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return currency ? `${formatted} ${currency}` : formatted;
}

function buildSvgBarChart({ title = '', data = [], currency = '' }) {
  if (!Array.isArray(data) || data.length === 0) return '';
  const items = data.slice(0, 12);
  const maxVal = Math.max(1, ...items.map((d) => Math.abs(Number(d.value) || 0)));
  const barW = Math.max(24, Math.floor(540 / items.length) - 8);
  const svgW = Math.max(320, items.length * (barW + 8) + 24);
  const svgH = 148;
  const chartH = 96;

  const bars = items
    .map((d, idx) => {
      const val = Math.max(0, Number(d.value) || 0);
      const h = Math.max(3, Math.round((val / maxVal) * chartH));
      const x = 12 + idx * (barW + 8);
      const y = 20 + (chartH - h);
      const lbl = String(d.label || '').slice(0, 10);
      return `<rect x="${x}" y="${y}" width="${barW}" height="${h}" rx="4" fill="#1c1917"/>
        <text x="${x + barW / 2}" y="${y - 4}" text-anchor="middle" font-size="9" fill="#44403c">${escapeHtml(fmtNum(val))}</text>
        <text x="${x + barW / 2}" y="${chartH + 36}" text-anchor="middle" font-size="9" fill="#78716c">${escapeHtml(lbl)}</text>`;
    })
    .join('');

  return `<div class="chart-wrap">
    ${title ? `<div class="chart-title">${escapeHtml(title)}${currency ? ` (${escapeHtml(currency)})` : ''}</div>` : ''}
    <svg viewBox="0 0 ${svgW} ${svgH}" width="100%" height="${svgH}" xmlns="http://www.w3.org/2000/svg">${bars}</svg>
  </div>`;
}

/**
 * Renders a print-ready A4 HTML document with clean corporate styling.
 */
function buildHtmlDocument({
  title,
  subtitle = '',
  store = {},
  generatedDate = new Date().toISOString().slice(0, 10),
  reference = '',
  summaryCards = [],
  chart = null,
  sections = [],
  columns = [],
  rows = [],
  notes = [],
  bodyText = '',
  signatureLabels = [],
  posterMode = false,
}) {
  const currency = store.currency || 'XAF';
  const cardsHtml = summaryCards.length
    ? `<div class="cards">${summaryCards
        .map(
          (c) => `<div class="card"><div class="card-label">${escapeHtml(c.label)}</div><div class="card-value">${escapeHtml(
            c.money ? fmtNum(c.value, currency) : String(c.value ?? '')
          )}</div></div>`
        )
        .join('')}</div>`
    : '';

  const chartHtml = chart && Array.isArray(chart.data) && chart.data.length > 0
    ? buildSvgBarChart({ title: chart.title, data: chart.data, currency: chart.money ? currency : '' })
    : '';

  const sectionsHtml = Array.isArray(sections) && sections.length > 0
    ? sections
        .map((sec) => {
          const secCols = Array.isArray(sec.columns) ? sec.columns : [];
          const secRows = Array.isArray(sec.rows) ? sec.rows : [];
          const secTable = secCols.length && secRows.length
            ? `<table><thead><tr>${secCols.map((col) => `<th class="${col.align === 'right' ? 'r' : ''}">${escapeHtml(col.label)}</th>`).join('')}</tr></thead><tbody>${secRows
                .map(
                  (row) =>
                    `<tr>${secCols
                      .map((col) => `<td class="${col.align === 'right' ? 'r' : ''}">${escapeHtml(col.money ? fmtNum(row[col.key], currency) : row[col.key] ?? '')}</td>`)
                      .join('')}</tr>`
                )
                .join('')}</tbody></table>`
            : '';
          const secBody = sec.body ? `<div class="prose"><p>${escapeHtml(sec.body).replace(/\n/g, '<br/>')}</p></div>` : '';
          return `<div class="section"><h2>${escapeHtml(sec.title || '')}</h2>${secBody}${secTable}</div>`;
        })
        .join('')
    : '';

  const tableHtml =
    columns.length > 0 && rows.length > 0
      ? `<table><thead><tr>${columns
          .map((col) => `<th class="${col.align === 'right' ? 'r' : ''}">${escapeHtml(col.label)}</th>`)
          .join('')}</tr></thead><tbody>${rows
          .map(
            (row) =>
              `<tr>${columns
                .map((col) => {
                  const raw = row[col.key];
                  const display = col.money ? fmtNum(raw, currency) : raw ?? '';
                  return `<td class="${col.align === 'right' ? 'r' : ''}">${escapeHtml(display)}</td>`;
                })
                .join('')}</tr>`
          )
          .join('')}</tbody></table>`
      : '';

  const bodyHtml = bodyText
    ? `<div class="prose">${escapeHtml(bodyText)
        .split(/\n{2,}/)
        .map((p) => `<p>${p.replace(/\n/g, '<br/>')}</p>`)
        .join('')}</div>`
    : '';

  const notesHtml = notes.length
    ? `<div class="notes"><strong>Notes</strong><ul>${notes.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}</ul></div>`
    : '';

  const sigHtml = signatureLabels.length
    ? `<div class="signatures">${signatureLabels
        .map((label) => `<div class="sig-box"><div class="sig-line"></div><div>${escapeHtml(label)}</div></div>`)
        .join('')}</div>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'self' data:;"/>
<title>${escapeHtml(title)}</title>
<style>
  @page { size: A4; margin: 16mm; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #1c1917; margin: 0; padding: 24px; line-height: 1.45; }
  .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #1c1917; padding-bottom: 14px; margin-bottom: 20px; gap: 16px; }
  .brand { font-size: 20px; font-weight: 800; letter-spacing: -0.02em; }
  .meta { font-size: 11px; color: #57534e; margin-top: 3px; }
  .doc-title { text-align: right; }
  .doc-title h1 { font-size: 18px; margin: 0; }
  .doc-title .sub { font-size: 11px; color: #57534e; margin-top: 4px; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; margin-bottom: 18px; }
  .card { border: 1px solid #e7e5e4; border-radius: 10px; padding: 10px 12px; background: #fafaf9; }
  .card-label { font-size: 10px; text-transform: uppercase; letter-spacing: 0.05em; color: #78716c; font-weight: 700; }
  .card-value { font-size: 16px; font-weight: 800; margin-top: 2px; }
  table { width: 100%; border-collapse: collapse; margin: 14px 0 18px; font-size: 12px; }
  th { background: #1c1917; color: #fff; text-align: left; padding: 8px 10px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.03em; }
  td { border-bottom: 1px solid #e7e5e4; padding: 7px 10px; vertical-align: top; }
  tr:nth-child(even) td { background: #fafaf9; }
  .r { text-align: right; font-variant-numeric: tabular-nums; }
  .prose { font-size: 12.5px; color: #292524; margin-bottom: 16px; }
  .prose p { margin: 0 0 10px; }
  .notes { margin-top: 14px; padding: 12px; border-radius: 8px; background: #f5f5f4; font-size: 11.5px; }
  .notes ul { margin: 6px 0 0 18px; padding: 0; }
  .signatures { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 32px; margin-top: 42px; font-size: 11px; color: #57534e; }
  .sig-line { border-bottom: 1px solid #44403c; height: 28px; margin-bottom: 6px; }
  .footer { margin-top: 32px; padding-top: 10px; border-top: 1px solid #e7e5e4; font-size: 10px; color: #78716c; display: flex; justify-content: space-between; }
  .chart-wrap { border: 1px solid #e7e5e4; border-radius: 10px; padding: 12px 14px; margin-bottom: 18px; background: #fff; }
  .chart-title { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: #57534e; margin-bottom: 6px; }
  .section { margin: 18px 0; }
  .section h2 { font-size: 13.5px; margin: 0 0 8px; padding-bottom: 4px; border-bottom: 1px solid #e7e5e4; color: #1c1917; }
  ${posterMode ? '.header { background: #1c1917; color: #fff; padding: 24px; border-radius: 16px; border: none; } .meta, .doc-title .sub { color: #d6d3d1; } .card-value { font-size: 26px; }' : ''}
  @media print { body { padding: 0; } }
</style>
</head>
<body>
  <div class="header">
    <div>
      <div class="brand">${escapeHtml(store.name || 'MAGIDA Store')}</div>
      ${store.address ? `<div class="meta">${escapeHtml(store.address)}</div>` : ''}
      ${store.phone ? `<div class="meta">Tel: ${escapeHtml(store.phone)}${store.email ? ` | ${escapeHtml(store.email)}` : ''}</div>` : store.email ? `<div class="meta">${escapeHtml(store.email)}</div>` : ''}
    </div>
    <div class="doc-title">
      <h1>${escapeHtml(title)}</h1>
      ${subtitle ? `<div class="sub">${escapeHtml(subtitle)}</div>` : ''}
      <div class="sub">Date: ${escapeHtml(generatedDate)}${reference ? ` | Ref: ${escapeHtml(reference)}` : ''}</div>
    </div>
  </div>
  ${cardsHtml}
  ${chartHtml}
  ${bodyHtml}
  ${tableHtml}
  ${sectionsHtml}
  ${notesHtml}
  ${sigHtml}
  <div class="footer">
    <span>${escapeHtml(store.receipt_footer || store.name || 'MAGIDA')}</span>
    <span>Generated by MAGIDA AI Agent</span>
  </div>
</body>
</html>`;
}

function buildCsvDocument({ columns = [], rows = [] }) {
  const bom = '\uFEFF';
  const header = columns.map((c) => csvCell(c.label)).join(',');
  const lines = rows.map((row) => columns.map((c) => csvCell(row[c.key] ?? '')).join(','));
  return bom + [header, ...lines].join('\r\n');
}

function buildMarkdownDocument({ title, subtitle = '', summaryCards = [], sections = [], columns = [], rows = [], bodyText = '', notes = [], store = {} }) {
  const currency = store.currency || 'XAF';
  const out = [`# ${title}`];
  if (subtitle) out.push(`*${subtitle}*`);
  if (store.name) out.push(`\n**Store:** ${store.name}`);
  if (summaryCards.length) {
    out.push('\n## Summary');
    for (const c of summaryCards) {
      out.push(`- **${c.label}:** ${c.money ? fmtNum(c.value, currency) : c.value}`);
    }
  }
  if (bodyText) out.push('\n' + bodyText);
  if (columns.length && rows.length) {
    out.push('\n| ' + columns.map((c) => c.label).join(' | ') + ' |');
    out.push('| ' + columns.map((c) => (c.align === 'right' ? '---:' : '---')).join(' | ') + ' |');
    for (const row of rows) {
      out.push('| ' + columns.map((c) => String(c.money ? fmtNum(row[c.key], currency) : row[c.key] ?? '').replace(/\|/g, '/')).join(' | ') + ' |');
    }
  }
  if (Array.isArray(sections) && sections.length > 0) {
    for (const sec of sections) {
      if (sec.title) out.push(`\n## ${sec.title}`);
      if (sec.body) out.push('\n' + sec.body);
      const secCols = Array.isArray(sec.columns) ? sec.columns : [];
      const secRows = Array.isArray(sec.rows) ? sec.rows : [];
      if (secCols.length && secRows.length) {
        out.push('\n| ' + secCols.map((c) => c.label).join(' | ') + ' |');
        out.push('| ' + secCols.map((c) => (c.align === 'right' ? '---:' : '---')).join(' | ') + ' |');
        for (const row of secRows) {
          out.push('| ' + secCols.map((c) => String(c.money ? fmtNum(row[c.key], currency) : row[c.key] ?? '').replace(/\|/g, '/')).join(' | ') + ' |');
        }
      }
    }
  }
  if (notes.length) {
    out.push('\n## Notes');
    for (const n of notes) out.push(`- ${n}`);
  }
  return out.join('\n');
}

/**
 * Unified artifact builder returning `{ filename, mime_type, format, title, content }`.
 */
function generateArtifact({
  format = 'html',
  title = 'MAGIDA Report',
  subtitle = '',
  reference = '',
  store = {},
  summaryCards = [],
  chart = null,
  sections = [],
  columns = [],
  rows = [],
  notes = [],
  bodyText = '',
  signatureLabels = [],
  posterMode = false,
  dateStamp = new Date().toISOString().slice(0, 10),
}) {
  const fmt = ['html', 'csv', 'markdown', 'txt'].includes(format) ? format : 'html';
  const baseName = `${slugify(title)}-${dateStamp}`;

  if (fmt === 'csv') {
    const csvCols = columns.length ? columns : [{ key: 'section', label: 'Section' }, { key: 'value', label: 'Value' }];
    const csvRows = rows.length
      ? rows
      : summaryCards.map((c) => ({ section: c.label, value: c.value }));
    return {
      filename: `${baseName}.csv`,
      mime_type: 'text/csv;charset=utf-8',
      format: 'csv',
      title,
      content: buildCsvDocument({ columns: csvCols, rows: csvRows }),
    };
  }

  if (fmt === 'markdown') {
    return {
      filename: `${baseName}.md`,
      mime_type: 'text/markdown;charset=utf-8',
      format: 'markdown',
      title,
      content: buildMarkdownDocument({ title, subtitle, summaryCards, sections, columns, rows, bodyText, notes, store }),
    };
  }

  if (fmt === 'txt') {
    const text = buildMarkdownDocument({ title, subtitle, summaryCards, sections, columns, rows, bodyText, notes, store })
      .replace(/^#+\s*/gm, '')
      .replace(/\*\*/g, '');
    return {
      filename: `${baseName}.txt`,
      mime_type: 'text/plain;charset=utf-8',
      format: 'txt',
      title,
      content: text,
    };
  }

  return {
    filename: `${baseName}.html`,
    mime_type: 'text/html;charset=utf-8',
    format: 'html',
    title,
    printable: true,
    content: buildHtmlDocument({
      title,
      subtitle,
      store,
      generatedDate: dateStamp,
      reference,
      summaryCards,
      chart,
      sections,
      columns,
      rows,
      notes,
      bodyText,
      signatureLabels,
      posterMode,
    }),
  };
}

module.exports = {
  generateArtifact,
  escapeHtml,
  csvCell,
  slugify,
};
