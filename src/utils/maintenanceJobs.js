import prisma from "../config/db.js";

const STARTUP_DELAY_MS = 5 * 1000;
const CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 giờ
const STALE_MATCH_AGE_MS = 2 * 60 * 60 * 1000; // 2 giờ
const EXPIRED_TOKEN_GRACE_MS = 24 * 60 * 60 * 1000; // 1 ngày
const REVOKED_TOKEN_GRACE_MS = 7 * 24 * 60 * 60 * 1000; // 7 ngày

export async function runMaintenanceCleanup() {
  const now = Date.now();
  const expiredBefore = new Date(now - EXPIRED_TOKEN_GRACE_MS);
  const revokedBefore = new Date(now - REVOKED_TOKEN_GRACE_MS);
  const staleMatchBefore = new Date(now - STALE_MATCH_AGE_MS);

  try {
    const [deletedTokens, closedMatches] = await Promise.all([
      prisma.refresh_tokens.deleteMany({
        where: {
          OR: [
            { expires_at: { lt: expiredBefore } },
            { revoked_at: { lt: revokedBefore } },
          ],
        },
      }),
      prisma.matches.updateMany({
        where: {
          ended_at: null,
          started_at: { lt: staleMatchBefore },
        },
        data: {
          ended_at: new Date(now),
          winner_team: null,
        },
      }),
    ]);

    if (deletedTokens.count > 0 || closedMatches.count > 0) {
      console.log(
        `[Maintenance] Cleaned ${deletedTokens.count} expired refresh_tokens, closed ${closedMatches.count} stale open matches.`,
      );
    }

    return {
      deletedTokens: deletedTokens.count,
      closedMatches: closedMatches.count,
    };
  } catch (err) {
    console.error("[Maintenance] Cleanup failed:", err?.message || err);
    return null;
  }
}

export function startMaintenanceJobs() {
  const startupTimer = setTimeout(() => {
    runMaintenanceCleanup();
  }, STARTUP_DELAY_MS);
  startupTimer.unref?.();

  const periodicTimer = setInterval(() => {
    runMaintenanceCleanup();
  }, CLEANUP_INTERVAL_MS);
  periodicTimer.unref?.();

  return function stopMaintenanceJobs() {
    clearTimeout(startupTimer);
    clearInterval(periodicTimer);
  };
}
