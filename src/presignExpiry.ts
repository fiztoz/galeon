/**
 * Expiry maths for shared (presigned) links.
 *
 * A history entry stores when the link was made and how long it was valid for.
 * What a person needs is what is left now, and the exact moment it stops working.
 */

export interface PresignExpiry {
  /** When the link stops working. */
  expiresAt: Date;
  /** Whole seconds left; 0 once expired. */
  secondsLeft: number;
  expired: boolean;
}

export const presignExpiry = (
  createdAt: string,
  expiresInSeconds: number,
  nowMs: number = Date.now(),
): PresignExpiry => {
  const expiresAtMs = new Date(createdAt).getTime() + expiresInSeconds * 1000;
  const secondsLeft = Math.max(0, Math.floor((expiresAtMs - nowMs) / 1000));
  return { expiresAt: new Date(expiresAtMs), secondsLeft, expired: secondsLeft === 0 };
};

/** Time left in its two largest units: "2d 4h", "3h 15m", "12m", "under 1m". */
export const formatTimeLeft = (seconds: number): string => {
  if (seconds < 60) return 'under 1m';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${minutes}m`;
};
