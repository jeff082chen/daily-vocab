// Small DOM and text helpers shared by every view.
export const $ = (s, root = document) => root.querySelector(s);

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Escapes, then turns the **target word** markers the content uses into <em> (or another tag).
export const marked = (s, tag = 'em') => esc(s).replace(/\*\*(.+?)\*\*/g, `<${tag}>$1</${tag}>`);

export function safeUrl(u) {
  if (typeof u !== 'string' || !/^https:\/\/[^\s\\/]+(?:\/[^\s\\]*)?$/.test(u)) return '';
  try {
    const parsed = new URL(u);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.href : '';
  } catch { return ''; }
}

export const uuid = () => crypto.randomUUID();
