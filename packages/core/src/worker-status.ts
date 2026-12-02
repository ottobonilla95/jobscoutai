// The systemd timer checks every hour. Allow a missed tick before warning;
// the short per-run lease timeout does not describe scheduler availability.
export const workerCheckGraceMs = 2 * 60 * 60_000;

export function workerCheckedRecently(heartbeat: string | null, now = Date.now()) {
  if (!heartbeat) return false;
  const checkedAt = Date.parse(heartbeat);
  return Number.isFinite(checkedAt) && checkedAt <= now && now - checkedAt < workerCheckGraceMs;
}
