import { NextFunction, Request, Response } from 'express';

export function proxyProbeMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  const xff = req.header('x-forwarded-for') ?? '';
  const cf = req.header('cf-connecting-ip') ?? '';
  console.log(
    JSON.stringify({
      probe: 'proxy',
      requestId: req.requestId,
      path: req.path,
      ip: maskAddr(req.ip),
      ips: (req.ips ?? []).map((value) => maskAddr(value)),
      xff: maskList(xff),
      cf: maskAddr(cf),
      ipEqualsCf: Boolean(req.ip && cf && req.ip === cf),
      ipEqualsRightmostXff: Boolean(
        req.ip && rightmost(xff) && req.ip === rightmost(xff),
      ),
    }),
  );
  next();
}

function maskList(header: string): string[] {
  if (!header.trim()) {
    return [];
  }
  return header.split(',').map((part) => maskAddr(part.trim()));
}

function rightmost(header: string): string {
  const parts = header
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? '';
}

function maskAddr(value: string | undefined): string {
  if (!value) {
    return '(none)';
  }
  if (value.includes(':')) {
    const parts = value.split(':').filter((part) => part.length > 0);
    return `${parts.slice(0, 2).join(':')}:…`;
  }
  const octets = value.split('.');
  if (octets.length === 4) {
    return `${octets[0]}.${octets[1]}.x.x`;
  }
  return '(unparsed)';
}
