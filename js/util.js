// Small DOM and text helpers shared by every view.
export const $ = (s, root = document) => root.querySelector(s);

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Escapes, then turns the **target word** markers the content uses into <em> (or another tag).
export const marked = (s, tag = 'em') => esc(s).replace(/\*\*(.+?)\*\*/g, `<${tag}>$1</${tag}>`);

export const safeUrl = (u) => (typeof u === 'string' && /^https:\/\/[^\s]+$/.test(u) ? u : '');

export const uuid = () => crypto.randomUUID();
