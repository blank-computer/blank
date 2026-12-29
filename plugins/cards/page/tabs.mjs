// What the Browser on Home knows without a browser: what his words mean, an address or a search, and which tabs are open.
// Only http and https ever come out of here, whatever goes in.
const SEARCH = 'https://www.google.com/search';
// These are no searches: he meant an address, and none of them is a page of the web.
const NOT_WEB = /^(?:javascript|vbscript|data|file|filesystem|blob|about|view-source|chrome|chrome-[a-z-]+|devtools|edge|brave|resource|res|jar|content|intent|android-app|market|blank|ws|wss|ftp|sftp|ssh|smb|mailto|tel|sms|facetime|vscode):/i;
const NUMBERS = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const loopback = name => name === 'localhost' || name.endsWith('.localhost') || name === '[::1]' || name === '0.0.0.0' || /^127\./.test(name);
const near = name => name === 'localhost' || name.endsWith('.localhost') || name === '[::1]' || NUMBERS.test(name) && (loopback(name) || /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(name));
const parse = text => { try { return new URL(text); } catch { return null; } };
const isWeb = u => Boolean(u && (u.protocol === 'https:' || u.protocol === 'http:') && u.hostname);

// An address of the web, whole and safe to open, or null.
export const web = text => { const u = typeof text === 'string' ? parse(text) : null; return isWeb(u) ? u.href : null; };
// blank itself, by any name this computer has for itself. It is not opened inside itself.
export function own(url, home) {
  const a = parse(url), b = parse(home);
  if (!a || !b) return false;
  const port = u => u.port || (u.protocol === 'https:' ? '443' : '80');
  return port(a) === port(b) && (a.hostname === b.hostname || loopback(a.hostname) && loopback(b.hostname));
}

// { url } to open, { refused } with why not, or null where he typed nothing.
export function address(words, home = '') {
  const text = String(words ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!text) return null;
  const give = u => !isWeb(u) ? { refused: 'That is not a web address.' } : own(u.href, home) ? { refused: 'That is blank itself.' } : { url: u.href };
  if (/^https?:/i.test(text)) return give(parse(text));
  if (NOT_WEB.test(text) || /^[a-z][a-z\d+.-]*:\/\//i.test(text)) return { refused: 'Only web pages open here.' };
  const name = /^(\[[\da-f:.]+\]|[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*\.?)(?::\d{1,5})?(?:[/?#]\S*)?$/iu.exec(text)?.[1].toLowerCase();
  if (name) {
    const last = name.replace(/\.$/, '').split('.').at(-1);
    if (near(name) || NUMBERS.test(name) || name[0] === '[' || name.includes('.') && /^(?:xn--[\w-]+|\p{L}{2,})$/u.test(last)) {
      const u = parse(`${near(name) ? 'http' : 'https'}://${text}`);
      if (isWeb(u)) return give(u);
    }
  }
  const u = new URL(SEARCH);
  u.searchParams.set('q', text);
  return { url: u.href };
}
// How an address is called while he is not writing in it. One that is not encrypted says so.
export function called(url) {
  const u = parse(url);
  return isWeb(u) ? (u.protocol === 'http:' ? 'http://' : '') + u.host.replace(/^www\./, '') : '';
}

// The tabs: { tabs: [{ id, url, title }], on: the id of the one in front, or null }. Every change gives a new list.
export const none = { tabs: [], on: null };
export const front = s => s.tabs.find(t => t.id === s.on) ?? null;
const fresh = () => Math.random().toString(36).slice(2, 10);
export function add(s, url = '', id = fresh()) { return { tabs: [...s.tabs, { id, url, title: '' }], on: id }; }
export const turn = (s, id) => s.tabs.some(t => t.id === id) ? { ...s, on: id } : s;
// The one after it comes in front, or else the one before.
export function shut(s, id) {
  const at = s.tabs.findIndex(t => t.id === id);
  if (at < 0) return s;
  const tabs = s.tabs.filter(t => t.id !== id);
  return { tabs, on: s.on === id ? (tabs[at] ?? tabs.at(-1))?.id ?? null : s.on };
}
// What a page says of itself. An address that is not of the web is not believed.
export function told(s, id, { url, title }) {
  const to = web(url);
  return { ...s, tabs: s.tabs.map(t => t.id !== id ? t : { ...t, url: to ?? t.url, title: typeof title === 'string' ? title.trim().slice(0, 200) : to && to !== t.url ? '' : t.title }) };
}
// Kept on this device and nowhere else. A name and password in an address are not kept, and empty tabs are not either.
export function keep(s) {
  const tabs = s.tabs.filter(t => t.url).map(({ id, url, title }) => { const u = new URL(url); u.username = u.password = ''; return { id, url: u.href, title }; });
  return JSON.stringify({ tabs, on: s.on });
}
export function restore(text, home = '') {
  let it;
  try { it = JSON.parse(text); } catch { return none; }
  const seen = new Set(), tabs = (Array.isArray(it?.tabs) ? it.tabs : []).filter(t => typeof t?.id === 'string' && /^[a-z\d]{1,16}$/.test(t.id) && web(t.url) && !own(t.url, home) && !seen.has(t.id) && seen.add(t.id))
    .map(t => ({ id: t.id, url: web(t.url), title: typeof t.title === 'string' ? t.title.slice(0, 200) : '' }));
  return { tabs, on: tabs.some(t => t.id === it.on) ? it.on : tabs.at(-1)?.id ?? null };
}
