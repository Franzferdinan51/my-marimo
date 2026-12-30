import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { CERTS_DIR, LAN_DEVICES_PATH } from './config.js';

const execFileAsync = promisify(execFile);

export const LAN_CERT_PATH = path.join(CERTS_DIR, 'lan-cert.pem');
export const LAN_KEY_PATH = path.join(CERTS_DIR, 'lan-key.pem');
export const LAN_CA_CERT_PATH = path.join(CERTS_DIR, 'lan-ca.pem');
export const LAN_CA_KEY_PATH = path.join(CERTS_DIR, 'lan-ca-key.pem');
const LAN_SAN_MARKER_PATH = path.join(CERTS_DIR, 'lan-cert-san.json');
export const LAN_COOKIE_NAME = 'marimo_lan_token';

let tailscaleDnsName: string | null = null;

export function getTailscaleDnsName(): string | null {
  return tailscaleDnsName;
}

/** Detect this machine's Tailscale MagicDNS hostname for LAN HTTPS URLs/SANs/origins. */
export async function refreshTailscaleInfo(): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('tailscale', ['status', '--json'], { timeout: 2500 });
    const parsed = JSON.parse(stdout) as { Self?: { DNSName?: string } };
    const raw = parsed.Self?.DNSName?.trim().replace(/\.$/, '').toLowerCase() ?? '';
    tailscaleDnsName = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(raw) && raw.includes('.') ? raw : null;
  } catch {
    tailscaleDnsName = null;
  }
  return tailscaleDnsName;
}

export const LAN_ADMIN_PREFIXES = [
  '/api/runtime/',
  '/api/lan/toggle',
  '/api/lan/pair/start',
  '/api/lan/devices',
  '/api/voices',
  // Host-only management surfaces: paired LAN devices must never install plugins
  // or skills, schedule automations, run agents, or change approval state.
  '/api/plugins',
  '/api/clawhub',
  '/api/approvals',
  '/api/agent',
  '/api/automations',
  '/api/skills',
  '/api/checkpoints'
];

const LAN_MCP_TOGGLE_RE = /^\/api\/mcp\/servers\/[^/]+\/toggle$/;

export function isLanAdminRoute(method: string, pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  if (LAN_ADMIN_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return true;
  }
  if (normalized === '/api/mcp' || normalized.startsWith('/api/mcp/')) {
    const upper = method.toUpperCase();
    if (upper === 'GET' && normalized === '/api/mcp') return false;
    if (upper === 'POST' && normalized === '/api/mcp/refresh') return false;
    if (upper === 'POST' && LAN_MCP_TOGGLE_RE.test(normalized)) return false;
    return true;
  }
  return false;
}

export interface PairedDeviceRecord {
  id: string;
  name: string;
  tokenHash: string;
  createdAt: string;
  lastSeenAt: string;
}

export interface PairedDevicePublic {
  id: string;
  name: string;
  createdAt: string;
  lastSeenAt: string;
}

export interface ActivePairingPin {
  pin: string;
  expiresAt: string;
}

const VIRTUAL_IFACE_RE = /^(docker|veth|br-|virbr|tun|tap|wg|cni|flannel|kube|podman|vboxnet|vmnet|tailscale)/i;

export function scoreLanCandidate(ifaceName: string, address: string): number {
  let score = 0;
  if (VIRTUAL_IFACE_RE.test(ifaceName)) score -= 50;
  if (/^(wlan|wl|wi-?fi|en0|eth|enp|eno)/i.test(ifaceName)) score += 20;
  if (address.startsWith('192.168.')) score += 30;
  else if (address.startsWith('10.')) score += address.startsWith('10.0.2.') ? 0 : 20;
  else if (/^172\.(1[6-9]|2\d|3[01])\./.test(address)) {
    score += address.startsWith('172.17.') ? -20 : 5;
  }
  return score;
}

export function getLanIps(): string[] {
  const ifaces = os.networkInterfaces();
  const candidates: Array<{ address: string; score: number }> = [];
  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === 'IPv4' && !info.internal) {
        if (!candidates.some((c) => c.address === info.address)) {
          candidates.push({ address: info.address, score: scoreLanCandidate(name, info.address) });
        }
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates.map((c) => c.address);
}

export function getAllowedLanOrigins(port: number): Set<string> {
  const set = new Set<string>();
  for (const ip of getLanIps()) {
    set.add(`https://${ip}:${port}`);
  }
  const dnsName = getTailscaleDnsName();
  if (dnsName) {
    // Allow Tailscale MagicDNS over the LAN port and over Tailscale Serve (443).
    set.add(`https://${dnsName}:${port}`);
    set.add(`https://${dnsName}`);
  }
  return set;
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function parseCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

export function extractTokenFromRequest(req: IncomingMessage): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }
  return parseCookieValue(req.headers.cookie, LAN_COOKIE_NAME);
}

export async function ensureLanCertificate(): Promise<{ cert: Buffer; key: Buffer; certPath: string }> {
  await fs.mkdir(CERTS_DIR, { recursive: true });
  await refreshTailscaleInfo();

  const ips = getLanIps();
  const tailscaleDns = getTailscaleDnsName();
  const sanParts = ['DNS:localhost', 'IP:127.0.0.1'];
  if (tailscaleDns) sanParts.push(`DNS:${tailscaleDns}`);
  sanParts.push(...ips.map((ip) => `IP:${ip}`));
  const sanEntries = sanParts.join(',');

  let markerMatches = false;
  try {
    markerMatches = (await fs.readFile(LAN_SAN_MARKER_PATH, 'utf8')).trim() === sanEntries;
  } catch {
    markerMatches = false;
  }

  let haveCa = false;
  try {
    const [caCert, caKey] = await Promise.all([
      fs.readFile(LAN_CA_CERT_PATH),
      fs.readFile(LAN_CA_KEY_PATH)
    ]);
    haveCa = caCert.length > 0 && caKey.length > 0;
  } catch {
    haveCa = false;
  }

  if (haveCa && markerMatches) {
    try {
      const [cert, key] = await Promise.all([
        fs.readFile(LAN_CERT_PATH),
        fs.readFile(LAN_KEY_PATH)
      ]);
      if (cert.length > 0 && key.length > 0) {
        return { cert, key, certPath: LAN_CERT_PATH };
      }
    } catch {
      // Fall through and regenerate the leaf certificate.
    }
  }

  const tmpDir = await fs.mkdtemp(path.join(CERTS_DIR, '.certgen-'));
  const caKeyTmp = path.join(tmpDir, 'ca-key.pem');
  const caCertTmp = path.join(tmpDir, 'ca-cert.pem');
  const leafKeyTmp = path.join(tmpDir, 'leaf-key.pem');
  const leafCsrTmp = path.join(tmpDir, 'leaf.csr');
  const leafCertTmp = path.join(tmpDir, 'leaf-cert.pem');
  const extFile = path.join(tmpDir, 'leaf-ext.cnf');
  const caKeyPath = haveCa ? LAN_CA_KEY_PATH : caKeyTmp;
  const caCertPath = haveCa ? LAN_CA_CERT_PATH : caCertTmp;

  try {
    await fs.writeFile(
      extFile,
      [
        'basicConstraints=critical,CA:FALSE',
        'keyUsage=critical,digitalSignature',
        'extendedKeyUsage=serverAuth',
        `subjectAltName=${sanEntries}`,
        'subjectKeyIdentifier=hash',
        'authorityKeyIdentifier=keyid,issuer',
        ''
      ].join('\n')
    );
    // Long-lived local root CA. The user installs/trusts this on phones once.
    if (!haveCa) {
      await execFileAsync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'ec',
          '-pkeyopt',
          'ec_paramgen_curve:prime256v1',
          '-nodes',
          '-keyout',
          caKeyTmp,
          '-out',
          caCertTmp,
          '-days',
          '3650',
          '-sha256',
          '-subj',
          '/CN=My Marimo Local CA',
          '-addext',
          'basicConstraints=critical,CA:TRUE',
          '-addext',
          'keyUsage=critical,keyCertSign,cRLSign',
          '-addext',
          'subjectKeyIdentifier=hash'
        ],
        { timeout: 10_000 }
      );
      await Promise.all([
        fs.copyFile(caCertTmp, LAN_CA_CERT_PATH),
        fs.copyFile(caKeyTmp, LAN_CA_KEY_PATH)
      ]);
      await fs.chmod(LAN_CA_KEY_PATH, 0o600).catch(() => {});
    }
    // Server leaf certificate: <=398 days, serverAuth EKU, SAN with LAN IPs.
    await execFileAsync(
      'openssl',
      [
        'req',
        '-new',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:prime256v1',
        '-nodes',
        '-keyout',
        leafKeyTmp,
        '-out',
        leafCsrTmp,
        '-subj',
        '/CN=My Marimo Local'
      ],
      { timeout: 10_000 }
    );
    await execFileAsync(
      'openssl',
      [
        'x509',
        '-req',
        '-in',
        leafCsrTmp,
        '-CA',
        caCertPath,
        '-CAkey',
        caKeyPath,
        '-CAcreateserial',
        '-out',
        leafCertTmp,
        '-days',
        '397',
        '-sha256',
        '-extfile',
        extFile
      ],
      { timeout: 10_000 }
    );
    await Promise.all([
      fs.copyFile(leafKeyTmp, LAN_KEY_PATH),
      fs.copyFile(leafCertTmp, LAN_CERT_PATH)
    ]);
    await fs.writeFile(LAN_SAN_MARKER_PATH, sanEntries);
    await Promise.all([
      fs.chmod(LAN_CA_KEY_PATH, 0o600).catch(() => {}),
      fs.chmod(LAN_KEY_PATH, 0o600).catch(() => {})
    ]);
  } catch (err) {
    throw new Error(
      `Could not generate LAN certificate (is openssl installed?): ${err instanceof Error ? err.message : String(err)}`
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }

  const [cert, key] = await Promise.all([
    fs.readFile(LAN_CERT_PATH),
    fs.readFile(LAN_KEY_PATH)
  ]);
  return { cert, key, certPath: LAN_CERT_PATH };
}

export interface TailscaleCertificate {
  cert: Buffer;
  key: Buffer;
}

const LAN_TS_CERT_PATH = path.join(CERTS_DIR, 'lan-tailscale-cert.pem');
const LAN_TS_KEY_PATH = path.join(CERTS_DIR, 'lan-tailscale-key.pem');

function tailscaleCertUsable(certPem: Buffer, keyPem: Buffer, hostname: string): boolean {
  try {
    const x509 = new crypto.X509Certificate(certPem);
    const expiresAt = new Date(x509.validTo).getTime();
    if (!Number.isFinite(expiresAt) || expiresAt - Date.now() < 14 * 24 * 60 * 60 * 1000) {
      return false;
    }
    if (!x509.subjectAltName?.split(',').map((part) => part.trim()).includes(`DNS:${hostname}`)) {
      return false;
    }
    const certPub = x509.publicKey.export({ type: 'spki', format: 'der' });
    const keyPub = crypto
      .createPublicKey(crypto.createPrivateKey(keyPem))
      .export({ type: 'spki', format: 'der' });
    return certPub.equals(keyPub);
  } catch {
    return false;
  }
}

/**
 * Fetch (or reuse) a Let's Encrypt certificate from Tailscale for the host's
 * MagicDNS name. Returns null when Tailscale HTTPS is unavailable, in which
 * case the local CA certificate remains the fallback.
 */
export async function ensureTailscaleCertificate(): Promise<TailscaleCertificate | null> {
  await refreshTailscaleInfo();
  const hostname = getTailscaleDnsName();
  if (!hostname) return null;

  try {
    const [certPem, keyPem] = await Promise.all([
      fs.readFile(LAN_TS_CERT_PATH),
      fs.readFile(LAN_TS_KEY_PATH)
    ]);
    if (tailscaleCertUsable(certPem, keyPem, hostname)) {
      return { cert: certPem, key: keyPem };
    }
  } catch {
    // Fetch a fresh Tailscale certificate below.
  }

  await fs.mkdir(CERTS_DIR, { recursive: true });
  const tmpDir = await fs.mkdtemp(path.join(CERTS_DIR, '.tscert-'));
  const certTmp = path.join(tmpDir, 'cert.pem');
  const keyTmp = path.join(tmpDir, 'key.pem');
  try {
    await execFileAsync(
      'tailscale',
      ['cert', '--cert-file', certTmp, '--key-file', keyTmp, hostname],
      { timeout: 20_000 }
    );
    const [certPem, keyPem] = await Promise.all([fs.readFile(certTmp), fs.readFile(keyTmp)]);
    if (!tailscaleCertUsable(certPem, keyPem, hostname)) return null;
    await Promise.all([
      fs.copyFile(certTmp, LAN_TS_CERT_PATH),
      fs.copyFile(keyTmp, LAN_TS_KEY_PATH)
    ]);
    await fs.chmod(LAN_TS_KEY_PATH, 0o600).catch(() => {});
    return { cert: certPem, key: keyPem };
  } catch {
    return null;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export interface TailscaleServeInfo {
  enabled: boolean;
  url: string | null;
  target: string | null;
}

const TAILSCALE_SERVE_MARKER_PATH = path.join(CERTS_DIR, 'tailscale-serve.json');

function findServe443Target(stdout: string): string | null {
  try {
    const parsed = JSON.parse(stdout) as {
      Web?: Record<string, { Handlers?: Record<string, { Proxy?: unknown }> }>;
    };
    const web = parsed.Web;
    if (!web || typeof web !== 'object') return null;
    for (const [key, entry] of Object.entries(web)) {
      if (!key.endsWith(':443')) continue;
      for (const handler of Object.values(entry?.Handlers ?? {})) {
        if (handler && typeof handler.Proxy === 'string') return handler.Proxy;
      }
    }
  } catch {
    // Ignore malformed status output.
  }
  return null;
}

async function readServe443Target(): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('tailscale', ['serve', 'status', '--json'], {
      timeout: 5000
    });
    return findServe443Target(stdout);
  } catch {
    return null;
  }
}

function serveTargetsPort(target: string | null, port: number): boolean {
  if (!target) return false;
  try {
    const url = new URL(target);
    return (
      (url.hostname === '127.0.0.1' || url.hostname === 'localhost') &&
      url.port === String(port)
    );
  } catch {
    return false;
  }
}

export async function getTailscaleServeInfo(port: number): Promise<TailscaleServeInfo> {
  const hostname = getTailscaleDnsName();
  const target = await readServe443Target();
  const enabled = Boolean(hostname && serveTargetsPort(target, port));
  return { enabled, url: enabled && hostname ? `https://${hostname}` : null, target };
}

/**
 * Point Tailscale Serve's HTTPS :443 handler at this LAN HTTPS port when nothing
 * else already owns :443. Keeps the direct :9530 MagicDNS URL working too.
 */
export async function ensureTailscaleServe(port: number): Promise<TailscaleServeInfo> {
  const hostname = getTailscaleDnsName();
  if (!hostname) return { enabled: false, url: null, target: null };
  const existing = await readServe443Target();
  if (existing && !serveTargetsPort(existing, port)) {
    let owned = false;
    try {
      const marker = JSON.parse(await fs.readFile(TAILSCALE_SERVE_MARKER_PATH, 'utf8')) as {
        hostname?: string;
        target?: string;
      };
      // Only take over an existing :443 handler if it is still exactly the
      // target we previously pointed there. A different handler means someone
      // else now owns :443 and must not be overwritten using a stale marker.
      owned = marker.hostname === hostname && marker.target === existing;
    } catch {
      owned = false;
    }
    if (!owned) return { enabled: false, url: null, target: existing };
  }
  if (!serveTargetsPort(existing, port)) {
    await execFileAsync(
      'tailscale',
      ['serve', '--bg', '--https=443', `https+insecure://127.0.0.1:${port}`],
      { timeout: 15_000 }
    );
  }
  const target = await readServe443Target();
  const enabled = serveTargetsPort(target, port);
  if (enabled) {
    await fs.mkdir(CERTS_DIR, { recursive: true }).catch(() => {});
    await fs.writeFile(
      TAILSCALE_SERVE_MARKER_PATH,
      `${JSON.stringify({ hostname, port, target }, null, 2)}\n`,
      'utf8'
    ).catch(() => {});
    return { enabled: true, url: `https://${hostname}`, target };
  }
  return { enabled: false, url: null, target };
}

export async function readLanCaCertificate(): Promise<string> {
  await ensureLanCertificate();
  return fs.readFile(LAN_CA_CERT_PATH, 'utf8');
}

/** Build an unsigned iOS configuration profile that installs the local CA root. */
export function buildIosCaProfile(caCertPem: string): string {
  const der = new crypto.X509Certificate(caCertPem).raw;
  const base64 = der.toString('base64');
  const wrapped = base64.replace(/(.{64})/g, '$1\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>PayloadCertificateFileName</key>
      <string>my-marimo-local-ca.pem</string>
      <key>PayloadDescription</key>
      <string>My Marimo local HTTPS root certificate</string>
      <key>PayloadDisplayName</key>
      <string>My Marimo Local CA</string>
      <key>PayloadIdentifier</key>
      <string>local.marimo.ca.cert</string>
      <key>PayloadType</key>
      <string>com.apple.security.root</string>
      <key>PayloadUUID</key>
      <string>6D794D61-7269-6D6F-4C6F-63616C434101</string>
      <key>PayloadVersion</key>
      <integer>1</integer>
      <key>PayloadContent</key>
      <data>
${wrapped}
      </data>
    </dict>
  </array>
  <key>PayloadDisplayName</key>
  <string>My Marimo Local CA</string>
  <key>PayloadDescription</key>
  <string>Lets this iPhone trust your private My Marimo LAN HTTPS server and installed Home Screen app.</string>
  <key>PayloadIdentifier</key>
  <string>local.marimo.ca.profile</string>
  <key>PayloadType</key>
  <string>Configuration</string>
  <key>PayloadUUID</key>
  <string>6D794D61-7269-6D6F-4C6F-63616C434100</string>
  <key>PayloadVersion</key>
  <integer>1</integer>
</dict>
</plist>
`;
}

export class LanAuthManager {
  private activePin: { pin: string; expiresAtMs: number } | null = null;
  private devicesPath: string;

  constructor(devicesPath = LAN_DEVICES_PATH) {
    this.devicesPath = devicesPath;
  }

  startPairing(ttlMs = 5 * 60_000): ActivePairingPin {
    const pin = String(crypto.randomInt(100000, 1000000));
    const expiresAtMs = Date.now() + ttlMs;
    this.activePin = { pin, expiresAtMs };
    return { pin, expiresAt: new Date(expiresAtMs).toISOString() };
  }

  getActivePin(): ActivePairingPin | null {
    if (!this.activePin) return null;
    if (Date.now() > this.activePin.expiresAtMs) {
      this.activePin = null;
      return null;
    }
    return {
      pin: this.activePin.pin,
      expiresAt: new Date(this.activePin.expiresAtMs).toISOString()
    };
  }

  async loadDevices(): Promise<PairedDeviceRecord[]> {
    try {
      const raw = await fs.readFile(this.devicesPath, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? (parsed as PairedDeviceRecord[]) : [];
    } catch {
      return [];
    }
  }

  private async saveDevices(devices: PairedDeviceRecord[]): Promise<void> {
    await fs.mkdir(path.dirname(this.devicesPath), { recursive: true });
    const tmp = `${this.devicesPath}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(devices, null, 2)}\n`, 'utf8');
    await fs.rename(tmp, this.devicesPath);
  }

  async listDevices(): Promise<PairedDevicePublic[]> {
    const devices = await this.loadDevices();
    return devices.map(({ id, name, createdAt, lastSeenAt }) => ({
      id,
      name,
      createdAt,
      lastSeenAt
    }));
  }

  async verifyPin(
    pin: string,
    deviceName = 'Paired device'
  ): Promise<{ ok: true; token: string; device: PairedDevicePublic } | { ok: false; error: string }> {
    const active = this.activePin;
    if (!active || Date.now() > active.expiresAtMs) {
      this.activePin = null;
      return { ok: false, error: 'No active pairing PIN. Start pairing on the host machine.' };
    }
    const cleaned = pin.replace(/\D/g, '').trim();
    if (!safeEqual(cleaned, active.pin)) {
      return { ok: false, error: 'Incorrect pairing PIN.' };
    }

    this.activePin = null;
    const token = crypto.randomBytes(32).toString('base64url');
    const now = new Date().toISOString();
    const safeName = deviceName.trim().slice(0, 60) || 'Paired device';
    const record: PairedDeviceRecord = {
      id: `dev-${crypto.randomUUID().slice(0, 8)}`,
      name: safeName,
      tokenHash: hashToken(token),
      createdAt: now,
      lastSeenAt: now
    };
    const devices = await this.loadDevices();
    devices.push(record);
    await this.saveDevices(devices);
    return {
      ok: true,
      token,
      device: { id: record.id, name: record.name, createdAt: record.createdAt, lastSeenAt: record.lastSeenAt }
    };
  }

  async verifyRequestToken(req: IncomingMessage): Promise<PairedDevicePublic | null> {
    const token = extractTokenFromRequest(req);
    if (!token) return null;
    const incomingHash = hashToken(token);
    const devices = await this.loadDevices();
    const match = devices.find((d) => safeEqual(d.tokenHash, incomingHash));
    if (!match) return null;
    match.lastSeenAt = new Date().toISOString();
    await this.saveDevices(devices).catch(() => {});
    return { id: match.id, name: match.name, createdAt: match.createdAt, lastSeenAt: match.lastSeenAt };
  }

  async revokeDevice(id: string): Promise<boolean> {
    const devices = await this.loadDevices();
    const next = devices.filter((d) => d.id !== id);
    if (next.length === devices.length) return false;
    await this.saveDevices(next);
    return true;
  }
}
