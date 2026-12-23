/**
 * Print one part of the screen.
 *
 * The element is copied into a holder outside the React root and a class on
 * <html> tells the print stylesheet (index.css) to show only that holder, so a
 * receipt prints as a receipt rather than as the whole till screen behind it.
 * Going through the browser's own dialog keeps "Save as PDF" and paired thermal
 * printers working, including on phones where pop-up windows are blocked.
 */
export function printElement(element: Element | null | undefined): void {
  if (typeof document === 'undefined') return;
  if (!element) {
    window.print();
    return;
  }

  document.querySelectorAll('.print-holder').forEach((node) => node.remove());
  const copy = element.cloneNode(true) as Element;
  copyFormValues(element, copy);

  const holder = document.createElement('div');
  holder.className = 'print-holder';
  holder.appendChild(copy);
  document.body.appendChild(holder);

  const html = document.documentElement;
  html.classList.add('print-isolated');
  let cleaned = false;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (fallbackTimer) clearTimeout(fallbackTimer);
    window.removeEventListener('afterprint', cleanup);
    window.removeEventListener('focus', onFocusCleanup);
    html.classList.remove('print-isolated');
    holder.remove();
  };
  const onFocusCleanup = () => {
    setTimeout(cleanup, 300);
  };
  // Clean up on afterprint, when window regains focus after print dialog closes,
  // or after a 60s safety fallback for mobile WebViews that skip afterprint.
  window.addEventListener('afterprint', cleanup);
  window.addEventListener('focus', onFocusCleanup, { once: true });
  fallbackTimer = setTimeout(cleanup, 60_000);
  window.print();
}

/** cloneNode copies attributes, not what someone typed; carry typed values over. */
function copyFormValues(source: Element, copy: Element) {
  const from = source.querySelectorAll('input, textarea, select');
  const to = copy.querySelectorAll('input, textarea, select');
  from.forEach((field, i) => {
    const target = to[i];
    if (!target) return;
    if (field instanceof HTMLInputElement && target instanceof HTMLInputElement) {
      if (field.type === 'checkbox' || field.type === 'radio') {
        if (field.checked) target.setAttribute('checked', '');
        else target.removeAttribute('checked');
      } else {
        target.setAttribute('value', field.value);
      }
    } else if (field instanceof HTMLTextAreaElement && target instanceof HTMLTextAreaElement) {
      target.textContent = field.value;
    } else if (field instanceof HTMLSelectElement && target instanceof HTMLSelectElement) {
      Array.from(target.options).forEach((option, j) => {
        if (j === field.selectedIndex) option.setAttribute('selected', '');
        else option.removeAttribute('selected');
      });
    }
  });
}
