export function isUniqueViolation(err: unknown): boolean {
  return pgCode(err) === '23505';
}

export function isLockTimeout(err: unknown): boolean {
  return pgCode(err) === '55P03';
}

function pgCode(err: unknown): string | undefined {
  let current: unknown = err;
  for (let i = 0; i < 5 && current && typeof current === 'object'; i += 1) {
    if ('code' in current && typeof (current as { code?: unknown }).code === 'string') {
      return (current as { code: string }).code;
    }
    current = 'cause' in current ? (current as { cause?: unknown }).cause : undefined;
  }
  return undefined;
}
