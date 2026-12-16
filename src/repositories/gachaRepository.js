import prisma from "../config/db.js";
import crypto from "crypto";
import { AppError } from "../utils/appError.js";
import { getOrSetCache } from "../utils/memoryCache.js";
import { addCurrencyInTx, spendCurrencyInTx } from "./economyRepository.js";

const GACHA_CATALOG_TTL_MS = 2 * 60 * 1000;

export function findActiveBanner() {
  return getOrSetCache("gacha:active_banner", GACHA_CATALOG_TTL_MS, () =>
    prisma.gacha_banners.findFirst({
      where: { is_active: true },
      orderBy: { id: "asc" },
      include: {
        gacha_rewards: {
          orderBy: { id: "asc" },
        },
        gacha_milestones: {
          orderBy: { pulls_required: "asc" },
        },
      },
    }),
  );
}

export async function findPlayerGachaSnapshot(playerId, bannerId) {
  const [player, state, claims] = await Promise.all([
    prisma.players.findUnique({
      where: { id: playerId },
      select: { coins: true, rau: true, gacha_tickets: true },
    }),
    prisma.player_gacha_state.findUnique({
      where: {
        player_id_banner_id: {
          player_id: playerId,
          banner_id: bannerId,
        },
      },
    }),
    prisma.gacha_milestone_claims.findMany({
      where: {
        player_id: playerId,
        banner_id: bannerId,
      },
      select: { pulls_required: true },
    }),
  ]);

  return { player, state, claims };
}

export function findAppConfigByKey(key) {
  return getOrSetCache(`config:${key}`, GACHA_CATALOG_TTL_MS, () =>
    prisma.app_config.findUnique({
      where: { key },
    }),
  );
}

export function buyGachaTicketsInTx({
  playerId,
  currency,
  quantity,
  totalCost,
  idempotencyKey = null,
}) {
  return prisma.$transaction(async (tx) => {
    const spent = await spendCurrencyInTx(tx, {
      playerId,
      currency,
      amount: totalCost,
      reason: "buy_gacha_tickets",
      refType: "gacha_ticket",
      refId: String(quantity),
      idempotencyKey,
    });

    if (!spent) {
      throw new AppError("Không đủ số dư để mua vé quay!", 400);
    }

    const updatedPlayer = await tx.players.update({
      where: { id: playerId },
      data: {
        gacha_tickets: { increment: quantity },
        updated_at: new Date(),
      },
      select: { gacha_tickets: true },
    });

    await tx.currency_transactions.create({
      data: {
        player_id: playerId,
        currency: "gacha_tickets",
        delta: BigInt(quantity),
        balance_after: BigInt(updatedPlayer.gacha_tickets),
        reason: "buy_gacha_tickets",
        ref_type: "gacha_ticket",
        ref_id: String(quantity),
        idempotency_key: idempotencyKey ? `${idempotencyKey}:tickets` : null,
      },
    });

    return {
      quantity,
      totalCost,
      currency,
      gachaTickets: updatedPlayer.gacha_tickets,
      transactionId: spent.transactionId,
      balance: {
        coins: spent.coins,
        rau: spent.rau,
      },
    };
  });
}

export function executeGachaPullInTx({
  playerId,
  bannerId,
  count,
  rollBatchFn,
  duplicateCharacterCoins,
  duplicateSkinCoins,
  idempotencyKey = null,
}) {
  return prisma.$transaction(
    async (tx) => {
      const consumed = await tx.players.updateMany({
        where: {
          id: playerId,
          gacha_tickets: { gte: count },
        },
        data: {
          gacha_tickets: { decrement: count },
          updated_at: new Date(),
        },
      });

      if (consumed.count === 0) {
        throw new AppError(`Bạn cần ít nhất ${count} vé quay!`, 400);
      }

      // Khóa dòng trạng thái pity/milestone bằng FOR UPDATE để chống race condition khi quay song song
      await tx.$executeRaw`
        INSERT INTO player_gacha_state (player_id, banner_id, pity_count, milestone_progress)
        VALUES (${playerId}::uuid, ${bannerId}, 0, 0)
        ON CONFLICT (player_id, banner_id) DO NOTHING
      `;
      const lockedStates = await tx.$queryRaw`
        SELECT pity_count, milestone_progress
        FROM player_gacha_state
        WHERE player_id = ${playerId}::uuid AND banner_id = ${bannerId}
        FOR UPDATE
      `;
      const state = lockedStates[0] ?? null;

      const [playerAfterSpend, ownedChars, ownedSkins] =
        await Promise.all([
          tx.players.findUnique({
            where: { id: playerId },
            select: { coins: true, rau: true, gacha_tickets: true },
          }),
          tx.player_characters.findMany({
            where: { player_id: playerId },
            select: { character_id: true },
          }),
          tx.player_skins.findMany({
            where: { player_id: playerId },
            select: { skin_id: true },
          }),
        ]);

      const batchId = crypto.randomUUID();
      const currentPity = state?.pity_count ?? 0;
      const currentMilestone = state?.milestone_progress ?? 0;

      await tx.currency_transactions.create({
        data: {
          player_id: playerId,
          currency: "gacha_tickets",
          delta: -BigInt(count),
          balance_after: BigInt(playerAfterSpend.gacha_tickets),
          reason: "gacha_pull",
          ref_type: "gacha_batch",
          ref_id: batchId,
          idempotency_key: idempotencyKey,
        },
      });

      const { pulls, nextPity } = rollBatchFn(currentPity);
      const nextMilestone = currentMilestone + count;

      const ownedCharSet = new Set(ownedChars.map((c) => c.character_id));
      const ownedSkinSet = new Set(ownedSkins.map((s) => s.skin_id));

      let bonusCoins = 0;
      let bonusRau = 0;
      let bonusTickets = 0;
      const itemMap = new Map();
      const newCharacterIds = [];
      const newSkinIds = [];
      const results = [];

      for (const p of pulls) {
        const { reward, pityBefore, triggeredPity } = p;
        let isDuplicate = false;
        let convertedToCoins = 0;

        if (reward.reward_type === "coins") {
          bonusCoins += reward.amount;
        } else if (reward.reward_type === "rau") {
          bonusRau += reward.amount;
        } else if (reward.reward_type === "gacha_ticket") {
          bonusTickets += reward.amount;
        } else if (reward.reward_type === "item") {
          itemMap.set(
            reward.reward_ref,
            (itemMap.get(reward.reward_ref) ?? 0) + reward.amount,
          );
        } else if (reward.reward_type === "character") {
          const charId = Number(reward.reward_ref);
          if (!ownedCharSet.has(charId)) {
            ownedCharSet.add(charId);
            newCharacterIds.push(charId);
          } else {
            isDuplicate = true;
            convertedToCoins = duplicateCharacterCoins;
            bonusCoins += convertedToCoins;
          }
        } else if (reward.reward_type === "skin") {
          const skinId = reward.reward_ref;
          if (!ownedSkinSet.has(skinId)) {
            ownedSkinSet.add(skinId);
            newSkinIds.push(skinId);
          } else {
            isDuplicate = true;
            convertedToCoins = duplicateSkinCoins;
            bonusCoins += convertedToCoins;
          }
        }

        results.push({
          rewardId: reward.id,
          rarity: reward.rarity,
          rewardType: reward.reward_type,
          rewardRef: reward.reward_ref,
          amount: reward.amount,
          pityBefore,
          triggeredPity,
          isDuplicate,
          convertedToCoins,
        });
      }

      if (newCharacterIds.length > 0) {
        await tx.player_characters.createMany({
          data: newCharacterIds.map((character_id) => ({
            player_id: playerId,
            character_id,
          })),
          skipDuplicates: true,
        });
      }

      if (newSkinIds.length > 0) {
        await tx.player_skins.createMany({
          data: newSkinIds.map((skin_id) => ({
            player_id: playerId,
            skin_id,
          })),
          skipDuplicates: true,
        });
      }

      for (const [itemId, qty] of itemMap.entries()) {
        await tx.player_inventory.upsert({
          where: {
            player_id_item_id: {
              player_id: playerId,
              item_id: itemId,
            },
          },
          update: {
            quantity: { increment: qty },
            last_received_at: new Date(),
          },
          create: {
            player_id: playerId,
            item_id: itemId,
            quantity: qty,
            last_received_at: new Date(),
          },
        });
      }

      let latestCoins = Number(playerAfterSpend.coins);
      let latestRau = Number(playerAfterSpend.rau);
      let latestTickets = playerAfterSpend.gacha_tickets;

      if (bonusCoins > 0) {
        const resCoins = await addCurrencyInTx(tx, {
          playerId,
          currency: "coins",
          amount: bonusCoins,
          reason: "gacha_reward",
          refType: "gacha_batch",
          refId: batchId,
          idempotencyKey: idempotencyKey ? `${idempotencyKey}:coins` : null,
        });
        latestCoins = resCoins.coins;
        latestRau = resCoins.rau;
      }

      if (bonusRau > 0) {
        const resRau = await addCurrencyInTx(tx, {
          playerId,
          currency: "rau",
          amount: bonusRau,
          reason: "gacha_reward",
          refType: "gacha_batch",
          refId: batchId,
          idempotencyKey: idempotencyKey ? `${idempotencyKey}:rau` : null,
        });
        latestCoins = resRau.coins;
        latestRau = resRau.rau;
      }

      if (bonusTickets > 0) {
        const pTickets = await tx.players.update({
          where: { id: playerId },
          data: {
            gacha_tickets: { increment: bonusTickets },
            updated_at: new Date(),
          },
          select: { gacha_tickets: true },
        });
        latestTickets = pTickets.gacha_tickets;
      }

      await tx.gacha_history.createMany({
        data: pulls.map((p) => ({
          player_id: playerId,
          banner_id: bannerId,
          batch_id: batchId,
          reward_id: p.reward.id,
          rarity: p.reward.rarity,
          pity_before: p.pityBefore,
        })),
      });

      await tx.player_gacha_state.upsert({
        where: {
          player_id_banner_id: {
            player_id: playerId,
            banner_id: bannerId,
          },
        },
        update: {
          pity_count: nextPity,
          milestone_progress: nextMilestone,
        },
        create: {
          player_id: playerId,
          banner_id: bannerId,
          pity_count: nextPity,
          milestone_progress: nextMilestone,
        },
      });

      return {
        batchId,
        bannerId,
        count,
        results,
        playerState: {
          gachaTickets: latestTickets,
          pityCount: nextPity,
          milestoneProgress: nextMilestone,
          balance: {
            coins: latestCoins,
            rau: latestRau,
          },
        },
      };
    },
    { timeout: 15000 },
  );
}

export function claimGachaMilestoneInTx({ playerId, bannerId, pullsRequired }) {
  return prisma.$transaction(async (tx) => {
    const milestone = await tx.gacha_milestones.findUnique({
      where: {
        banner_id_pulls_required: {
          banner_id: bannerId,
          pulls_required: pullsRequired,
        },
      },
    });

    if (!milestone) {
      throw new AppError("Không tìm thấy mốc thưởng này!", 404);
    }

    const state = await tx.player_gacha_state.findUnique({
      where: {
        player_id_banner_id: {
          player_id: playerId,
          banner_id: bannerId,
        },
      },
    });

    const currentProgress = state?.milestone_progress ?? 0;
    if (currentProgress < pullsRequired) {
      throw new AppError(
        `Bạn cần quay ít nhất ${pullsRequired} lượt (hiện tại: ${currentProgress})!`,
        400,
      );
    }

    try {
      await tx.gacha_milestone_claims.create({
        data: {
          player_id: playerId,
          banner_id: bannerId,
          pulls_required: pullsRequired,
        },
      });
    } catch (err) {
      if (err.code === "P2002") {
        throw new AppError("Bạn đã nhận phần thưởng mốc này rồi!", 409);
      }
      throw err;
    }

    const reward = milestone.reward ?? {};
    const refId = `${bannerId}:${pullsRequired}`;
    const keyPrefix = `gacha_milestone:${playerId}:${bannerId}:${pullsRequired}`;

    if (Number.isInteger(reward.coins) && reward.coins > 0) {
      await addCurrencyInTx(tx, {
        playerId,
        currency: "coins",
        amount: reward.coins,
        reason: "gacha_milestone",
        refType: "gacha_milestone",
        refId,
        idempotencyKey: `${keyPrefix}:coins`,
      });
    }

    if (Number.isInteger(reward.rau) && reward.rau > 0) {
      await addCurrencyInTx(tx, {
        playerId,
        currency: "rau",
        amount: reward.rau,
        reason: "gacha_milestone",
        refType: "gacha_milestone",
        refId,
        idempotencyKey: `${keyPrefix}:rau`,
      });
    }

    if (Number.isInteger(reward.gachaTickets) && reward.gachaTickets > 0) {
      const pTickets = await tx.players.update({
        where: { id: playerId },
        data: {
          gacha_tickets: { increment: reward.gachaTickets },
          updated_at: new Date(),
        },
        select: { gacha_tickets: true },
      });

      await tx.currency_transactions.create({
        data: {
          player_id: playerId,
          currency: "gacha_tickets",
          delta: BigInt(reward.gachaTickets),
          balance_after: BigInt(pTickets.gacha_tickets),
          reason: "gacha_milestone",
          ref_type: "gacha_milestone",
          ref_id: refId,
          idempotency_key: `${keyPrefix}:tickets`,
        },
      });
    }

    if (
      typeof reward.itemId === "string" &&
      Number.isInteger(reward.amount) &&
      reward.amount > 0
    ) {
      await tx.player_inventory.upsert({
        where: {
          player_id_item_id: {
            player_id: playerId,
            item_id: reward.itemId,
          },
        },
        update: {
          quantity: { increment: reward.amount },
          last_received_at: new Date(),
        },
        create: {
          player_id: playerId,
          item_id: reward.itemId,
          quantity: reward.amount,
          last_received_at: new Date(),
        },
      });
    }

    const latestPlayer = await tx.players.findUnique({
      where: { id: playerId },
      select: { coins: true, rau: true, gacha_tickets: true },
    });

    return {
      bannerId,
      pullsRequired,
      reward,
      playerState: {
        gachaTickets: latestPlayer.gacha_tickets,
        balance: {
          coins: Number(latestPlayer.coins),
          rau: Number(latestPlayer.rau),
        },
      },
    };
  });
}

export async function findPlayerGachaHistory({
  playerId,
  page = 1,
  limit = 20,
}) {
  const where = { player_id: playerId };
  const skip = (page - 1) * limit;

  const [items, total] = await Promise.all([
    prisma.gacha_history.findMany({
      where,
      include: {
        gacha_rewards: {
          select: {
            reward_type: true,
            reward_ref: true,
            amount: true,
          },
        },
      },
      orderBy: [{ created_at: "desc" }, { id: "desc" }],
      skip,
      take: limit,
    }),
    prisma.gacha_history.count({ where }),
  ]);

  return { items, total };
}
