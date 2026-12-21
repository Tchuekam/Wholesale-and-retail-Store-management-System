import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from '../../lib/i18n';

/**
 * Show a long list a page at a time.
 *
 * Drawing a whole catalogue (thousands of rows) at once took seconds on a
 * low-end phone and made every later interaction wait for a redraw. The next
 * page is added when the end of the list comes near the viewport, or when
 * `showMore` is called. The count returns to one page whenever `resetKey`
 * changes, i.e. on a new search or filter.
 */
export function useIncrementalList<T>(items: T[], pageSize: number, resetKey: string) {
  const [paging, setPaging] = useState({ key: resetKey, count: pageSize });
  // Forget the old count as soon as the list changes, so returning to an earlier
  // search starts from one page again. (Updating state while rendering is the
  // supported way to derive it from props; React re-renders before committing.)
  if (paging.key !== resetKey) setPaging({ key: resetKey, count: pageSize });
  const count = paging.key === resetKey ? paging.count : pageSize;
  const hasMore = items.length > count;
  const visible = hasMore ? items.slice(0, count) : items;

  const showMore = useCallback(
    () => setPaging({ key: resetKey, count: count + pageSize }),
    [resetKey, count, pageSize]
  );

  const endRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = endRef.current;
    if (!el || !hasMore || typeof IntersectionObserver === 'undefined') return;
    // A fresh observer per page reports straight away if the end of the list
    // is still near the viewport, so a tall screen keeps filling up.
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) showMore();
      },
      { rootMargin: '600px 0px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore, showMore]);

  return { visible, hasMore, total: items.length, showMore, endRef };
}

/**
 * The end of a paged list: how much is shown, and a button for the rest. The
 * button is also the fallback where scrolling does not trigger the next page.
 */
export function ShowMoreFooter({
  shown,
  total,
  onShowMore,
  endRef,
}: {
  shown: number;
  total: number;
  onShowMore: () => void;
  endRef: React.RefObject<HTMLDivElement>;
}) {
  const t = useT();
  return (
    <div ref={endRef} className="pt-5 flex flex-col items-center gap-2">
      <p className="text-xs text-ink-400 tabular-nums">{t('common.showingCount', { shown, total })}</p>
      <button type="button" onClick={onShowMore} className="btn-secondary">
        {t('common.showMore')}
      </button>
    </div>
  );
}
