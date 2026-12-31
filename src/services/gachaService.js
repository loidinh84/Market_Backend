import { AppError } from "../utils/appError.js";
import crypto from "crypto";
import * as economyRepo from "../repositories/economyRepository.js";
import * as gachaRepo from "../repositories/gachaRepository.js";

const DUPLICATE_CHARACTER_COINS = 1200;
const DUPLICATE_SKIN_COINS = 400;
// Đảm bảo giá vé luôn cao hơn EV tiền mặt (~145 Vàng/lượt) để triệt tiêu tuyệt đối vòng lặp sinh lời vô hạn
export const DEFAULT_GACHA_TICKET_PRICE = { coins: 300, rau: 20 };
export const MIN_SAFE_GACHA_TICKET_PRICE = { coins: 250, rau: 15 };
const LOCKED_SKIN_REFS = new Set(["hat_pink", "skin_night_violet"]);

export function resolveEffectiveTicketPriceMap(rawConfig) {
  const src =
    rawConfig && typeof rawConfig === "object"
      ? rawConfig
      : DEFAULT_GACHA_TICKET_PRICE;
  const rawCoins = Number(src.coins);
  const rawRau = Number(src.rau);
  return {
    coins:
      Number.isInteger(rawCoins) && rawCoins > 0
        ? Math.max(MIN_SAFE_GACHA_TICKET_PRICE.coins, rawCoins)
        : DEFAULT_GACHA_TICKET_PRICE.coins,
    rau:
      Number.isInteger(rawRau) && rawRau > 0
        ? Math.max(MIN_SAFE_GACHA_TICKET_PRICE.rau, rawRau)
        : DEFAULT_GACHA_TICKET_PRICE.rau,
  };
}

function getEligibleGachaRewards(rewards) {
  if (!Array.isArray(rewards)) return [];
  // Lọc bỏ trang phục đang tạm khóa trên client để người chơi không tốn bảo hiểm 50 lượt vào đồ chưa dùng được
  const filtered = rewards.filter(
    (r) => !(r.reward_type === "skin" && LOCKED_SKIN_REFS.has(String(r.reward_ref || ""))),
  );
  return filtered.length > 0 ? filtered : rewards;
}

export async function getGachaStatus(playerId) {
  const banner = await gachaRepo.findActiveBanner();
  if (!banner) {
    throw new AppError("Hiện chưa có sự kiện quay thưởng nào!", 404);
  }

  const [{ player, state, claims }, ticketPriceConfig] = await Promise.all([
    gachaRepo.findPlayerGachaSnapshot(playerId, banner.id),
    gachaRepo.findAppConfigByKey("gacha_ticket_price"),
  ]);

  if (!player) {
    throw new AppError("Không tìm thấy hồ sơ người chơi!", 404);
  }

  const activeRewards = getEligibleGachaRewards(banner.gacha_rewards);
  const totalWeight = activeRewards.reduce(
    (sum, r) => sum + r.weight,
    0,
  );
  const claimedSet = new Set(claims.map((c) => c.pulls_required));

  return {
    banner: {
      id: banner.id,
      name: banner.name,
      pityMax: banner.pity_max,
      milestoneTarget: banner.milestone_target,
      rewards: activeRewards.map((r) => ({
        id: r.id,
        rarity: r.rarity,
        rewardType: r.reward_type,
        rewardRef: r.reward_ref,
        amount: r.amount,
        dropRatePercent:
          totalWeight > 0
            ? Number(((r.weight / totalWeight) * 100).toFixed(2))
            : 0,
      })),
      milestones: banner.gacha_milestones.map((m) => ({
        pullsRequired: m.pulls_required,
        reward: m.reward,
        claimed: claimedSet.has(m.pulls_required),
      })),
    },
    ticketPrice: resolveEffectiveTicketPriceMap(ticketPriceConfig?.value),
    playerState: {
      gachaTickets: player.gacha_tickets,
      pityCount: state?.pity_count ?? 0,
      milestoneProgress: state?.milestone_progress ?? 0,
      balance: {
        coins: Number(player.coins),
        rau: Number(player.rau),
      },
    },
  };
}

export async function buyGachaTickets({
  playerId,
  currency,
  quantity,
  idempotencyKey = null,
}) {
  if (idempotencyKey) {
    const existingTx =
      await economyRepo.findTransactionByIdempotencyKey(idempotencyKey);
    if (existingTx) {
      if (existingTx.player_id !== playerId) {
        throw new AppError("Giao dịch không hợp lệ!", 409);
      }
      return {
        alreadyProcessed: true,
        quantity: Number(existingTx.ref_id),
        transactionId: existingTx.id.toString(),
        balanceAfter: Number(existingTx.balance_after),
      };
    }
  }

  const priceConfig = await gachaRepo.findAppConfigByKey("gacha_ticket_price");
  const effectivePriceMap = resolveEffectiveTicketPriceMap(priceConfig?.value);
  const unitPrice = effectivePriceMap?.[currency];

  if (!Number.isInteger(unitPrice) || unitPrice <= 0) {
    throw new AppError("Loại tiền này hiện không hỗ trợ mua vé quay!", 400);
  }

  const totalCost = unitPrice * quantity;

  try {
    return await gachaRepo.buyGachaTicketsInTx({
      playerId,
      currency,
      quantity,
      totalCost,
      idempotencyKey,
    });
  } catch (err) {
    if (err?.code === "P2002" && idempotencyKey) {
      const existingTx =
        await economyRepo.findTransactionByIdempotencyKey(idempotencyKey);
      if (existingTx && existingTx.player_id === playerId) {
        return {
          alreadyProcessed: true,
          quantity: Number(existingTx.ref_id),
          transactionId: existingTx.id.toString(),
          balanceAfter: Number(existingTx.balance_after),
        };
      }
    }
    throw err;
  }
}

function pickWeightedReward(pool) {
  const totalWeight = pool.reduce((sum, r) => sum + r.weight, 0);
  let roll = crypto.randomInt(0, totalWeight);

  for (const reward of pool) {
    roll -= reward.weight;
    if (roll < 0) {
      return reward;
    }
  }
  return pool[pool.length - 1];
}

function rollBatchRewards({ currentPity, pityMax, rewards, count }) {
  const legendaryPool = rewards.filter((r) => r.rarity === "Legendary");
  const pulls = [];
  let pity = currentPity;

  for (let i = 0; i < count; i++) {
    const pityBefore = pity;
    const triggeredPity = legendaryPool.length > 0 && pityBefore + 1 >= pityMax;

    const reward = triggeredPity
      ? pickWeightedReward(legendaryPool)
      : pickWeightedReward(rewards);

    pity = reward.rarity === "Legendary" ? 0 : pityBefore + 1;
    pulls.push({ reward, pityBefore, triggeredPity });
  }

  return { pulls, nextPity: pity };
}

export async function pullGacha({ playerId, count, idempotencyKey = null }) {
  if (idempotencyKey) {
    const existingTx =
      await economyRepo.findTransactionByIdempotencyKey(idempotencyKey);
    if (existingTx) {
      if (existingTx.player_id !== playerId) {
        throw new AppError("Giao dịch không hợp lệ!", 409);
      }
      return {
        alreadyProcessed: true,
        batchId: existingTx.ref_id,
        transactionId: existingTx.id.toString(),
      };
    }
  }

  const banner = await gachaRepo.findActiveBanner();
  if (!banner || banner.gacha_rewards.length === 0) {
    throw new AppError("Banner quay thưởng hiện chưa sẵn sàng!", 404);
  }

  try {
    return await gachaRepo.executeGachaPullInTx({
      playerId,
      bannerId: banner.id,
      count,
      rollBatchFn: (currentPity) =>
        rollBatchRewards({
          currentPity,
          pityMax: banner.pity_max,
          rewards: getEligibleGachaRewards(banner.gacha_rewards),
          count,
        }),
      duplicateCharacterCoins: DUPLICATE_CHARACTER_COINS,
      duplicateSkinCoins: DUPLICATE_SKIN_COINS,
      idempotencyKey,
    });
  } catch (err) {
    if (err?.code === "P2002" && idempotencyKey) {
      const existingTx =
        await economyRepo.findTransactionByIdempotencyKey(idempotencyKey);
      if (existingTx && existingTx.player_id === playerId) {
        return {
          alreadyProcessed: true,
          batchId: existingTx.ref_id,
          transactionId: existingTx.id.toString(),
        };
      }
    }
    throw err;
  }
}

export async function claimGachaMilestone({ playerId, pullsRequired }) {
  const banner = await gachaRepo.findActiveBanner();
  if (!banner) {
    throw new AppError("Hiện chưa có sự kiện quay thưởng nào!", 404);
  }

  return gachaRepo.claimGachaMilestoneInTx({
    playerId,
    bannerId: banner.id,
    pullsRequired,
  });
}

export async function getGachaHistory({ playerId, page = 1, limit = 20 }) {
  const { items, total } = await gachaRepo.findPlayerGachaHistory({
    playerId,
    page,
    limit,
  });

  const totalPages = Math.ceil(total / limit);

  return {
    items: items.map((h) => ({
      id: h.id.toString(),
      bannerId: h.banner_id,
      batchId: h.batch_id,
      rewardId: h.reward_id,
      rarity: h.rarity,
      rewardType: h.gacha_rewards.reward_type,
      rewardRef: h.gacha_rewards.reward_ref,
      amount: h.gacha_rewards.amount,
      pityBefore: h.pity_before,
      createdAt: h.created_at,
    })),
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasMore: page < totalPages,
    },
  };
}
