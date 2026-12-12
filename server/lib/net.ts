import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';

/** True for loopback, private, link-local, CGNAT and other non-public IP literals. */
export function isPrivateIp(ip: string): boolean {
  const host = ip.replace(/^\[|\]$/g, '').toLowerCase();
  const v = isIP(host);
  if (v === 4) {
    const [a, b] = host.split('.').map(Number);
    return (
      a === 10 || a === 127 || a === 0 || a >= 224 ||
      (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (v === 6) {
    if (host.startsWith('::ffff:')) return isPrivateIp(host.slice(7)) || !isIP(host.slice(7));
    return host === '::1' || host === '::' || /^(fc|fd|fe8|fe9|fea|feb)/.test(host);
  }
  return false;
}

/** Hostnames that must never be reached from the server. */
export function isPrivateHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || /\.(localhost|local|internal)$/.test(host)) return true;
  return isIP(host) ? isPrivateIp(host) : false;
}

const resolved = new Map<string, { ok: boolean; at: number }>();

/** Resolve a hostname and check every address is public (guards against DNS tricks). */
export async function isPublicHost(hostname: string): Promise<boolean> {
  if (isPrivateHostname(hostname)) return false;
  if (isIP(hostname.replace(/^\[|\]$/g, ''))) return true;
  const hit = resolved.get(hostname);
  if (hit && Date.now() - hit.at < 60_000) return hit.ok;
  let ok = false;
  try {
    const addrs = await lookup(hostname, { all: true });
    ok = addrs.length > 0 && addrs.every((a) => !isPrivateIp(a.address));
  } catch {
    ok = false;
  }
  resolved.set(hostname, { ok, at: Date.now() });
  return ok;
}
