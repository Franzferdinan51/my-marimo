import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import net from 'node:net';
import zlib from 'node:zlib';

const MAX_FETCH_BYTES = 1_500_000;
const MAX_TEXT_CHARS = 8_000;
const MAX_REDIRECTS = 4;

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

function parseIpv6Hextets(raw: string): number[] | null {
  let address = raw.toLowerCase().split('%')[0];
  if (!address.includes(':')) return null;
  if (address.includes('.')) {
    const lastColon = address.lastIndexOf(':');
    const tail = address.slice(lastColon + 1);
    if (net.isIP(tail) !== 4) return null;
    const octets = tail.split('.').map(Number);
    address = `${address.slice(0, lastColon + 1)}${((octets[0] << 8) | octets[1]).toString(16)}:${(
      (octets[2] << 8) |
      octets[3]
    ).toString(16)}`;
  }
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 ? missing !== 0 : missing < 0) return null;
  const parts = [...left, ...Array.from({ length: halves.length === 2 ? missing : 0 }, () => '0'), ...right];
  if (parts.length !== 8) return null;
  const hextets = parts.map((part) => (/^[0-9a-f]{1,4}$/.test(part) ? Number.parseInt(part, 16) : Number.NaN));
  return hextets.some((value) => Number.isNaN(value)) ? null : hextets;
}

function ipv4FromIPv6Hextets(high: number, low: number): string {
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

function isPrivateIpv6(ip: string): boolean {
  const hextets = parseIpv6Hextets(ip);
  if (!hextets) return true;
  const [h0, h1, h2, h3, h4, h5, h6, h7] = hextets;
  // Unspecified (::) and loopback (::1)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0 && h6 === 0 && h7 <= 1) {
    return true;
  }
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && (h5 === 0xffff || h5 === 0)) {
    return isPrivateIpv4(ipv4FromIPv6Hextets(h6, h7));
  }
  // Unique local (fc00::/7), link-local (fe80::/10), deprecated site-local (fec0::/10)
  if ((h0 & 0xfe00) === 0xfc00) return true;
  if ((h0 & 0xffc0) === 0xfe80) return true;
  if ((h0 & 0xffc0) === 0xfec0) return true;
  // Multicast (ff00::/8)
  if ((h0 & 0xff00) === 0xff00) return true;
  // NAT64 well-known (64:ff9b::/96) and local-use (64:ff9b:1::/48)
  if (h0 === 0x0064 && h1 === 0xff9b) {
    if (h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) return isPrivateIpv4(ipv4FromIPv6Hextets(h6, h7));
    if (h2 === 0x0001) return true;
  }
  // 6to4 (2002::/16) and Teredo (2001:0::/32) can embed arbitrary IPv4 and
  // bypass simple range checks, so refuse them entirely.
  if (h0 === 0x2002) return true;
  if (h0 === 0x2001 && h1 === 0x0000) return true;
  // Documentation prefix (2001:db8::/32) is not routable.
  if (h0 === 0x2001 && h1 === 0x0db8) return true;
  return false;
}

export function isPrivateAddress(address: string): boolean {
  const cleaned = address.trim().replace(/^\[|\]$/g, '');
  const family = net.isIP(cleaned);
  if (family === 4) return isPrivateIpv4(cleaned);
  if (family === 6) return isPrivateIpv6(cleaned);
  return true;
}

interface PublicTarget {
  host: string;
  addresses: Array<{ address: string; family: 4 | 6 }>;
}

function normalizeHostname(hostname: string): string {
  return hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
}

async function resolvePublicTarget(hostname: string): Promise<PublicTarget> {
  const host = normalizeHostname(hostname);
  if (!host) throw new Error('URL has no host.');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa')
  ) {
    throw new Error('Local and private hosts are not allowed for web_fetch.');
  }
  if (net.isIP(host)) {
    if (isPrivateAddress(host)) {
      throw new Error('Local, private, or link-local addresses are not allowed for web_fetch.');
    }
    return {
      host,
      addresses: [{ address: host, family: net.isIP(host) as 4 | 6 }]
    };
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
  return {
    host,
    addresses: records.map((record) => ({
      address: record.address,
      family: record.family === 6 ? 6 : 4
    }))
  };
}

interface FetchHopResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

function requestPinned(
  url: URL,
  target: PublicTarget
): Promise<FetchHopResult> {
  return new Promise((resolve, reject) => {
    const isHttps = url.protocol === 'https:';
    const pinLookup: LookupFunction = (_hostname, options, callback) => {
      const opts = options as { all?: boolean; family?: number | string };
      const requestedFamily =
        typeof opts.family === 'number'
          ? opts.family
          : typeof opts.family === 'string' && /^[46]$/.test(opts.family)
            ? Number(opts.family)
            : undefined;
      const candidates = target.addresses.filter(
        (entry) => !requestedFamily || entry.family === requestedFamily
      );
      const usable = candidates.length > 0 ? candidates : target.addresses;
      if (opts.all) {
        callback(null, usable);
      } else {
        callback(null, usable[0].address, usable[0].family);
      }
    };
    const request = (isHttps ? https : http).request(
      {
        protocol: url.protocol,
        hostname: target.host,
        port: url.port || (isHttps ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: {
          host: url.host,
          'user-agent': 'my-marimo-agent/0.5 (+local agent web_fetch)',
          accept: 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.5',
          'accept-encoding': 'identity'
        },
        lookup: pinLookup
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          response.resume();
          resolve({ status, headers: response.headers, body: Buffer.alloc(0) });
          return;
        }
        const declared = Number(response.headers['content-length'] ?? 0);
        if (Number.isFinite(declared) && declared > MAX_FETCH_BYTES) {
          response.resume();
          reject(new Error(`Page is too large (${declared} bytes).`));
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        response.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > MAX_FETCH_BYTES) {
            response.destroy(new Error(`Page is too large (${total} bytes).`));
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => {
          resolve({ status, headers: response.headers, body: Buffer.concat(chunks) });
        });
        response.on('error', reject);
      }
    );
    request.setTimeout(20_000, () => {
      request.destroy(new Error('web_fetch timed out.'));
    });
    request.on('error', reject);
    request.end();
  });
}

function decodeContentEncoding(body: Buffer, encodingHeader: string | string[] | undefined): Buffer {
  const encoding = (Array.isArray(encodingHeader) ? encodingHeader.join(',') : encodingHeader ?? '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (!encoding || encoding === 'identity') return body;
  try {
    if (encoding === 'gzip' || encoding === 'x-gzip') {
      return zlib.gunzipSync(body, { maxOutputLength: MAX_FETCH_BYTES });
    }
    if (encoding === 'deflate') {
      return zlib.inflateSync(body, { maxOutputLength: MAX_FETCH_BYTES });
    }
    if (encoding === 'br') {
      return zlib.brotliDecompressSync(body, { maxOutputLength: MAX_FETCH_BYTES });
    }
  } catch {
    throw new Error('web_fetch could not decode the response body safely.');
  }
  throw new Error(`Unsupported content encoding for web_fetch: ${encoding}`);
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
    // Resolve and vet every hop, then pin the HTTP lookup to the vetted
    // addresses so a second DNS answer cannot redirect the socket to localhost.
    const target = await resolvePublicTarget(url.hostname);
    const response = await requestPinned(url, target);
    if (response.status >= 300 && response.status < 400) {
      const rawLocation = response.headers.location;
      const location = Array.isArray(rawLocation) ? rawLocation[0] : rawLocation;
      if (!location) throw new Error(`Redirect (HTTP ${response.status}) without a location.`);
      if (redirect === MAX_REDIRECTS) throw new Error('Too many redirects.');
      url = new URL(location, url);
      continue;
    }
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Fetch failed (HTTP ${response.status}).`);
    }
    const contentType = String(response.headers['content-type'] ?? '');
    if (!isTextContentType(contentType)) {
      throw new Error(`Unsupported content type for web_fetch: ${contentType || 'unknown'}`);
    }
    const bytes = decodeContentEncoding(response.body, response.headers['content-encoding']);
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
