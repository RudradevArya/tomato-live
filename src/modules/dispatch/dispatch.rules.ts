export function surgeIsOn(readyOrders: number, onlineRiders: number): boolean {
  return onlineRiders > 0 && readyOrders > onlineRiders;
}

export function rankRiders<T extends { distanceKm: number; spare: number }>(riders: T[], surge: boolean): T[] {
  return [...riders].sort((left, right) => {
    if (surge && left.spare !== right.spare) return right.spare - left.spare;
    return left.distanceKm - right.distanceKm;
  });
}
