export const PLACEMENT_POINTS = [12, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0, 0] as const;

export type RankedResult = {
  registrationId: string;
  squadName: string;
  lobby: number | null;
  placement: number;
  kills: number;
  adminTieBreak: number | null;
  points: number;
  killPoints: number;
};

export function scoreResult(placement: number, kills: number): {
  points: number;
  killPoints: number;
} {
  const placementPoints = PLACEMENT_POINTS[placement - 1] ?? 0;
  return { points: placementPoints + kills, killPoints: kills };
}

export function compareResults(a: RankedResult, b: RankedResult): number {
  if (b.points !== a.points) return b.points - a.points;
  if (b.killPoints !== a.killPoints) return b.killPoints - a.killPoints;
  if (a.placement !== b.placement) return a.placement - b.placement;
  const aTie = a.adminTieBreak ?? Number.MAX_SAFE_INTEGER;
  const bTie = b.adminTieBreak ?? Number.MAX_SAFE_INTEGER;
  if (aTie !== bTie) return aTie - bTie;
  return a.squadName.localeCompare(b.squadName);
}

export function stillTied(a: RankedResult, b: RankedResult): boolean {
  return (
    a.points === b.points &&
    a.killPoints === b.killPoints &&
    a.placement === b.placement &&
    a.adminTieBreak == null &&
    b.adminTieBreak == null
  );
}
