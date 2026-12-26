import React, { useMemo } from 'react';
import { parseMarkdown, type Block, type Inline } from '../../lib/markdown';

/**
 * Shows an agent answer written in Markdown: paragraphs, lists, tables,
 * headings, quotes and code, in the panel's own type and colours.
 *
 * Everything is built from React elements, so text from a reply is never
 * inserted as HTML. Links open only for web, mail and phone addresses; a path
 * inside the app ("/admin/products") is handed to onInternalLink so it opens
 * without reloading the page, and is plain text when there is none.
 */
export function MarkdownText({
  text,
  className = '',
  onInternalLink,
}: {
  text: string;
  className?: string;
  onInternalLink?: (path: string) => void;
}) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return (
    <div className={`space-y-2.5 break-words ${className}`} data-markdown>
      {blocks.map((block, i) => (
        <BlockView key={i} block={block} onInternalLink={onInternalLink} />
      ))}
    </div>
  );
}

/** A cell that is only an amount or a count keeps to one line. */
const NUMERIC_CELL = /^\s*[-+]?\s*(?:XAF|FCFA|€|\$)?\s*\d[\d\s.,\u00a0\u202f]*(?:\s*(?:XAF|FCFA|%|k|M|pcs|€|\$))?\s*$/i;

function cellText(nodes: Inline[]): string {
  return nodes.map((n) => (n.type === 'text' || n.type === 'code' ? n.text : n.type === 'br' ? ' ' : cellText(n.children))).join('');
}

function BlockView({ block, onInternalLink }: { block: Block; onInternalLink?: (path: string) => void }) {
  switch (block.type) {
    case 'paragraph':
      return (
        <p>
          <InlineView nodes={block.children} onInternalLink={onInternalLink} />
        </p>
      );
    case 'heading': {
      const size = block.level <= 2 ? 'text-[15px] font-bold' : block.level === 3 ? 'text-sm font-bold' : 'text-sm font-semibold';
      return (
        <p role="heading" aria-level={Math.min(6, block.level + 2)} className={`${size} text-ink-900 dark:text-ink-50 pt-1`}>
          <InlineView nodes={block.children} onInternalLink={onInternalLink} />
        </p>
      );
    }
    case 'code':
      return (
        <pre className="overflow-x-auto rounded-xl bg-stone-900 dark:bg-black/60 text-stone-100 text-[12px] leading-relaxed p-3 font-mono">
          <code>{block.text}</code>
        </pre>
      );
    case 'quote':
      return (
        <blockquote className="border-l-2 border-stone-300 dark:border-stone-600 pl-3 text-stone-600 dark:text-stone-300 space-y-2">
          {block.children.map((child, i) => (
            <BlockView key={i} block={child} onInternalLink={onInternalLink} />
          ))}
        </blockquote>
      );
    case 'list': {
      const ListTag = block.ordered ? 'ol' : 'ul';
      return (
        <ListTag
          className={`${block.ordered ? 'list-decimal' : 'list-disc'} pl-5 space-y-1 marker:text-stone-400`}
          start={block.ordered && block.start !== 1 ? block.start : undefined}
        >
          {block.items.map((item, i) => (
            <li key={i} className="pl-0.5">
              {item.length === 1 && item[0].type === 'paragraph' ? (
                <InlineView nodes={item[0].children} onInternalLink={onInternalLink} />
              ) : (
                <div className="space-y-1.5">
                  {item.map((child, j) => (
                    <BlockView key={j} block={child} onInternalLink={onInternalLink} />
                  ))}
                </div>
              )}
            </li>
          ))}
        </ListTag>
      );
    }
    case 'table':
      return (
        <div className="overflow-x-auto rounded-xl border border-stone-200/80 dark:border-stone-700/80">
          <table className="min-w-full text-xs border-collapse">
            <thead className="bg-stone-50 dark:bg-stone-800/60">
              <tr>
                {block.header.map((cell, c) => (
                  <th
                    key={c}
                    scope="col"
                    style={{ textAlign: block.align[c] || 'left' }}
                    className="px-2.5 py-1.5 font-semibold text-stone-600 dark:text-stone-300 border-b border-stone-200/80 dark:border-stone-700/80 whitespace-nowrap"
                  >
                    <InlineView nodes={cell} onInternalLink={onInternalLink} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={r} className="border-b last:border-0 border-stone-100 dark:border-stone-800">
                  {row.map((cell, c) => (
                    <td
                      key={c}
                      style={{ textAlign: block.align[c] || 'left' }}
                      className={`px-2.5 py-1.5 align-top tabular-nums ${NUMERIC_CELL.test(cellText(cell)) ? 'whitespace-nowrap' : ''}`}
                    >
                      <InlineView nodes={cell} onInternalLink={onInternalLink} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'rule':
      return <hr className="border-stone-200 dark:border-stone-700" />;
  }
}

function InlineView({ nodes, onInternalLink }: { nodes: Inline[]; onInternalLink?: (path: string) => void }) {
  return (
    <>
      {nodes.map((node, i) => {
        switch (node.type) {
          case 'text':
            return <React.Fragment key={i}>{node.text}</React.Fragment>;
          case 'br':
            return <br key={i} />;
          case 'strong':
            return (
              <strong key={i} className="font-semibold text-ink-900 dark:text-ink-50">
                <InlineView nodes={node.children} onInternalLink={onInternalLink} />
              </strong>
            );
          case 'em':
            return (
              <em key={i}>
                <InlineView nodes={node.children} onInternalLink={onInternalLink} />
              </em>
            );
          case 'del':
            return (
              <del key={i} className="text-stone-400">
                <InlineView nodes={node.children} onInternalLink={onInternalLink} />
              </del>
            );
          case 'code':
            return (
              <code key={i} className="px-1 py-0.5 rounded-md bg-stone-100 dark:bg-stone-800 font-mono text-[0.85em]">
                {node.text}
              </code>
            );
          case 'link':
            if (node.internal) {
              if (!onInternalLink) {
                return (
                  <React.Fragment key={i}>
                    <InlineView nodes={node.children} />
                  </React.Fragment>
                );
              }
              return (
                <button
                  key={i}
                  type="button"
                  onClick={() => onInternalLink(node.href)}
                  className="font-semibold text-emerald-700 dark:text-emerald-400 underline underline-offset-2"
                >
                  <InlineView nodes={node.children} />
                </button>
              );
            }
            return (
              <a
                key={i}
                href={node.href}
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-emerald-700 dark:text-emerald-400 underline underline-offset-2 break-all"
              >
                <InlineView nodes={node.children} />
              </a>
            );
        }
      })}
    </>
  );
}
