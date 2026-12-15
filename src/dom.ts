export function node<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (el instanceof HTMLButtonElement) el.type = 'button';
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

export function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

/** Keep a live list still under a press until the browser has delivered the native click. */
export function trackPress(el: HTMLElement, released: () => void): () => boolean {
  let pointer: number | null = null;
  el.addEventListener('pointerdown', (e) => { pointer = e.pointerId; });
  const finish = (e: PointerEvent) => {
    if (pointer !== e.pointerId) return;
    setTimeout(() => {
      if (pointer === e.pointerId) pointer = null;
      released();
    }, 0);
  };
  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', finish);
  window.addEventListener('blur', () => { pointer = null; released(); });
  return () => pointer !== null;
}
