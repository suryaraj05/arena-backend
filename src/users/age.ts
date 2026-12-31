const KOLKATA = 'Asia/Kolkata';

export function kolkataToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: KOLKATA,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function isValidDob(dob: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
    return false;
  }
  const [year, month, day] = dob.split('-').map(Number);
  const utc = new Date(Date.UTC(year!, month! - 1, day!));
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month! - 1 &&
    utc.getUTCDate() === day
  );
}

export function eighteenthBirthday(dob: string): string {
  const [year, month, day] = dob.split('-').map(Number);
  const y = year! + 18;
  const candidate = new Date(Date.UTC(y, month! - 1, day!));
  if (candidate.getUTCMonth() !== month! - 1) {
    return `${y}-03-01`;
  }
  return `${String(y).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function isAtLeast18(dob: string, today: string = kolkataToday()): boolean {
  return today >= eighteenthBirthday(dob);
}
