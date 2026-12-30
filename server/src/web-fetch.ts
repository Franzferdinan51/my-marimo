import dns from 'node:dns/promises';
import net from 'node:net';

const MAX_FETCH_BYTES = 1_500_000;
const MAX_TEXT_CHARS = 8_000;
const MAX_REDIRECTS = 4;

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true;
  }
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

function isPrivateIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === '::' || lower === '::1') return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
  if (/^fe[89ab]/.test(lower)) return true;
  if (lower.startsWith('::ffff:')) {
    const mapped = lower.slice(7);
    return net.isIP(mapped) === 4 ? isPrivateIpv4(mapped) : true;
  }
  return false;
}

export function isPrivateAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return isPrivateIpv4(address);
  if (family === 6) return isPrivateIpv6(address);
  return true;
}

async function assertPublicHost(hostname: string): Promise<void> {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) throw new Error('URL has no host.');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Local and private hosts are not allowed for web_fetch.');
  }
  if (net.isIP(host)) {
    if (isPrivateAddress(host)) {
      throw new Error('Local, private, or link-local addresses are not allowed for web_fetch.');
    }
    return;
  }
  let records: Array<{ address: string; family: number }>;
  try {
    records = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error(`Could not resolve host: ${host}`);
  }
  if (records.length === 0) throw new Error(`Could not resolve host: ${host}`);
  for (const record of records) {
    if (isPrivateAddress(record.address)) {
      throw new Error('Host resolves to a local, private, or link-local address; web_fetch refused it.');
    }
  }
}

export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_match, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

export function htmlToText(html: string): string {
  const stripped = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<head\b[\s\S]*?<\/head>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(?:br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|header|footer|blockquote)>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, ' ');
  return decodeHtmlEntities(stripped)
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isTextContentType(contentType: string): boolean {
  const type = contentType.toLowerCase().split(';')[0].trim();
  if (!type) return true;
  return (
    type.startsWith('text/') ||
    type === 'application/json' ||
    type.endsWith('+json') ||
    type === 'application/xml' ||
    type.endsWith('+xml') ||
    type === 'application/rss+xml' ||
    type === 'application/atom+xml'
  );
}

export async function fetchUrlText(rawUrl: string, maxChars = MAX_TEXT_CHARS): Promise<{
  url: string;
  finalUrl: string;
  contentType: string;
  text: string;
  truncated: boolean;
}> {
  const initial = rawUrl.trim();
  if (!initial) throw new Error('URL is required.');
  let url: URL;
  try {
    url = new URL(initial);
  } catch {
    throw new Error('URL is not valid.');
  }
  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect += 1) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error('Only http:// and https:// URLs are allowed.');
    }
    if (url.username || url.password) {
      throw new Error('URLs with embedded credentials are not allowed.');
    }
    await assertPublicHost(url.hostname);
    const response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(20_000),
      headers: {
        'user-agent': 'my-marimo-agent/0.5 (+local agent web_fetch)',
        accept: 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.5'
      }
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) throw new Error(`Redirect (HTTP ${response.status}) without a location.`);
      if (redirect === MAX_REDIRECTS) throw new Error('Too many redirects.');
      url = new URL(location, url);
      continue;
    }
    if (!response.ok) {
      throw new Error(`Fetch failed (HTTP ${response.status}).`);
    }
    const contentType = response.headers.get('content-type') ?? '';
    if (!isTextContentType(contentType)) {
      throw new Error(`Unsupported content type for web_fetch: ${contentType || 'unknown'}`);
    }
    const declared = Number(response.headers.get('content-length') ?? 0);
    if (declared > MAX_FETCH_BYTES) {
      throw new Error(`Page is too large (${declared} bytes).`);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.byteLength > MAX_FETCH_BYTES) {
      throw new Error(`Page is too large (${bytes.byteLength} bytes).`);
    }
    const raw = bytes.toString('utf8');
    const text = /html/i.test(contentType) || /<\/?[a-z][\s\S]*>/i.test(raw.slice(0, 500))
      ? htmlToText(raw)
      : decodeHtmlEntities(raw).trim();
    const bounded = Math.min(Math.max(Math.trunc(maxChars) || MAX_TEXT_CHARS, 200), MAX_TEXT_CHARS);
    return {
      url: initial,
      finalUrl: url.toString(),
      contentType,
      text: text.slice(0, bounded),
      truncated: text.length > bounded
    };
  }
  throw new Error('Too many redirects.');
}

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

function decodeDuckDuckGoUrl(href: string): string {
  let candidate = decodeHtmlEntities(href.trim());
  if (candidate.startsWith('//')) candidate = `https:${candidate}`;
  try {
    const parsed = new URL(candidate);
    if (/(^|\.)duckduckgo\.com$/i.test(parsed.hostname) && parsed.pathname.startsWith('/l/')) {
      const target = parsed.searchParams.get('uddg');
      if (target) return target;
    }
    return parsed.toString();
  } catch {
    return candidate;
  }
}

export async function searchWeb(query: string, limit = 5): Promise<WebSearchResult[]> {
  const trimmed = query.trim();
  if (!trimmed) throw new Error('Search query is required.');
  const bounded = Math.min(Math.max(Math.trunc(limit) || 5, 1), 8);
  const url = `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(trimmed)}`;
  const response = await fetch(url, {
    signal: AbortSignal.timeout(20_000),
    headers: {
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
      accept: 'text/html'
    }
  });
  if (!response.ok) {
    throw new Error(`Web search failed (HTTP ${response.status}).`);
  }
  const html = await response.text();
  const linkRegex = /<a\b([^>]*class=['"]result-link['"][^>]*)>([\s\S]*?)<\/a>/gi;
  const snippetRegex = /<td\b[^>]*class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/gi;
  const snippets: string[] = [];
  let snippetMatch: RegExpExecArray | null;
  while ((snippetMatch = snippetRegex.exec(html)) !== null) {
    snippets.push(htmlToText(snippetMatch[1]).replace(/\s+/g, ' ').trim());
  }
  const results: WebSearchResult[] = [];
  let linkMatch: RegExpExecArray | null;
  while ((linkMatch = linkRegex.exec(html)) !== null && results.length < bounded) {
    const attributes = linkMatch[1];
    const hrefMatch = attributes.match(/href=["']([^"']+)["']/i);
    if (!hrefMatch) continue;
    const target = decodeDuckDuckGoUrl(hrefMatch[1]);
    if (!/^https?:\/\//i.test(target)) continue;
    const title = htmlToText(linkMatch[2]).replace(/\s+/g, ' ').trim();
    if (!title) continue;
    results.push({
      title,
      url: target,
      snippet: snippets[results.length] ?? ''
    });
  }
  return results;
}
