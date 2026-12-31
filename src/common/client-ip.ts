import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

export function anonymousClientKey(
  cfConnectingIp: string | undefined,
  fallbackIp: string | undefined,
): string {
  const candidate = firstHeaderValue(cfConnectingIp);
  if (candidate && isIP(candidate)) {
    return normalizeClientIp(candidate);
  }
  if (fallbackIp && isIP(stripBrackets(fallbackIp))) {
    return normalizeClientIp(fallbackIp);
  }
  return fallbackIp?.trim() || 'unknown';
}

export function trustedProxyClientIp(
  providedSecret: string | undefined,
  providedIp: string | undefined,
  expectedSecret: string | undefined,
): string | undefined {
  if (!expectedSecret || expectedSecret.length < 32) {
    return undefined;
  }
  if (!providedSecret || !secretsMatch(providedSecret, expectedSecret)) {
    return undefined;
  }
  const candidate = firstHeaderValue(providedIp);
  if (candidate && isIP(candidate)) {
    return candidate;
  }
  return undefined;
}

function secretsMatch(provided: string, expected: string): boolean {
  const left = createHash('sha256').update(provided).digest();
  const right = createHash('sha256').update(expected).digest();
  return timingSafeEqual(left, right);
}

export function normalizeClientIp(ip: string): string {
  const value = stripBrackets(ip.trim());
  const mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  const mappedIpv4 = mapped?.[1];
  if (mappedIpv4 && isIP(mappedIpv4) === 4) {
    return mappedIpv4;
  }
  if (isIP(value) === 6) {
    return `${ipv6Prefix64(value)}/64`;
  }
  return value;
}

function firstHeaderValue(header: string | undefined): string | undefined {
  const value = header?.split(',')[0]?.trim();
  return value ? stripBrackets(value) : undefined;
}

function stripBrackets(value: string): string {
  return value.replace(/^\[|\]$/g, '');
}

function ipv6Prefix64(ip: string): string {
  const parts = expandIpv6(ip);
  return parts
    .slice(0, 4)
    .map((part) => part.padStart(4, '0'))
    .join(':');
}

function expandIpv6(ip: string): string[] {
  let value = ip.toLowerCase();
  const dotted = value.match(/:(\d+\.\d+\.\d+\.\d+)$/);
  const dottedIpv4 = dotted?.[1];
  if (dottedIpv4) {
    const octets = dottedIpv4.split('.').map(Number);
    const high = (((octets[0] ?? 0) << 8) | (octets[1] ?? 0)).toString(16);
    const low = (((octets[2] ?? 0) << 8) | (octets[3] ?? 0)).toString(16);
    value = `${value.slice(0, -dottedIpv4.length)}${high}:${low}`;
  }

  const [head, tail] = value.split('::');
  const headParts = head ? head.split(':') : [];
  if (!value.includes('::')) {
    return headParts;
  }
  const tailParts = tail ? tail.split(':') : [];
  const missing = 8 - headParts.length - tailParts.length;
  return [...headParts, ...Array(Math.max(missing, 0)).fill('0'), ...tailParts];
}
