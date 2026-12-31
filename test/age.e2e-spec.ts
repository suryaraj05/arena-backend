import { eighteenthBirthday, isAtLeast18 } from '../src/users/age';

describe('age', () => {
  it('counts a 29 February birthday from 1 March in a non-leap year', () => {
    expect(eighteenthBirthday('2008-02-29')).toBe('2026-03-01');
    expect(isAtLeast18('2008-02-29', '2026-02-28')).toBe(false);
    expect(isAtLeast18('2008-02-29', '2026-03-01')).toBe(true);
  });

  it('keeps 29 February when the 18th year is a leap year', () => {
    expect(eighteenthBirthday('2006-02-29')).toBe('2024-02-29');
    expect(isAtLeast18('2006-02-29', '2024-02-29')).toBe(true);
  });
});
