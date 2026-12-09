import "dotenv/config";
import prisma from "../src/config/db.js";

const BANNER_ID = 1;

// Tổng weight = 1000 (= 100.0%) để dễ tính nhẩm & cân bằng tỉ lệ
const GACHA_REWARDS = [
  // Common (55%)
  {
    rarity: "Common",
    reward_type: "coins",
    reward_ref: null,
    amount: 150,
    weight: 300,
  },
  {
    rarity: "Common",
    reward_type: "item",
    reward_ref: "item_tra_da",
    amount: 2,
    weight: 250,
  },

  // Uncommon (25%)
  {
    rarity: "Uncommon",
    reward_type: "coins",
    reward_ref: null,
    amount: 400,
    weight: 130,
  },
  {
    rarity: "Uncommon",
    reward_type: "item",
    reward_ref: "item_bua_x2",
    amount: 2,
    weight: 120,
  },

  // Rare (12%)
  {
    rarity: "Rare",
    reward_type: "rau",
    reward_ref: null,
    amount: 15,
    weight: 70,
  },
  {
    rarity: "Rare",
    reward_type: "item",
    reward_ref: "gift_loc_cho",
    amount: 1,
    weight: 50,
  },

  // Epic (6%)
  {
    rarity: "Epic",
    reward_type: "skin",
    reward_ref: "hat_pink",
    amount: 1,
    weight: 35,
  },
  {
    rarity: "Epic",
    reward_type: "item",
    reward_ref: "item_the_doi_ten",
    amount: 1,
    weight: 25,
  },

  // Legendary (2% — và đảm bảo 100% khi chạm Pity 50!)
  {
    rarity: "Legendary",
    reward_type: "character",
    reward_ref: "3",
    amount: 1,
    weight: 10,
  },
  {
    rarity: "Legendary",
    reward_type: "skin",
    reward_ref: "skin_night_violet",
    amount: 1,
    weight: 10,
  },
];

const GACHA_MILESTONES = [
  { pulls_required: 1, reward: { coins: 500 } },
  { pulls_required: 5, reward: { gachaTickets: 1 } },
  { pulls_required: 10, reward: { rau: 30 } },
  { pulls_required: 15, reward: { itemId: "item_the_doi_ten", amount: 1 } },
  { pulls_required: 30, reward: { gachaTickets: 5, rau: 50 } },
];

async function main() {
  // 1. Nạp cấu hình nâng cấp nhân vật vào bảng app_config (Remote Config)
  await prisma.app_config.upsert({
    where: { key: "character_upgrade_config" },
    update: {
      value: {
        damage: { cost: 500, perLevel: 5, maxStat: 100 },
        health: { cost: 300, perLevel: 10, maxLevel: 50 },
        defense: { cost: 800, perLevel: 5, maxStat: 100 },
      },
      updated_at: new Date(),
    },
    create: {
      key: "character_upgrade_config",
      value: {
        damage: { cost: 500, perLevel: 5, maxStat: 100 },
        health: { cost: 300, perLevel: 10, maxLevel: 50 },
        defense: { cost: 800, perLevel: 5, maxStat: 100 },
      },
    },
  });

  // 2. Upsert Banner Gacha #1
  await prisma.gacha_banners.upsert({
    where: { id: BANNER_ID },
    update: {
      name: "Vòng Quay Chợ Phiên",
      pity_max: 50,
      milestone_target: 30,
      is_active: true,
    },
    create: {
      id: BANNER_ID,
      name: "Vòng Quay Chợ Phiên",
      pity_max: 50,
      milestone_target: 30,
      is_active: true,
    },
  });

  // 3. Chỉ chèn gacha_rewards nếu banner này chưa có phần thưởng (tránh nhân bản & giữ khóa ngoại gacha_history)
  const existingRewards = await prisma.gacha_rewards.count({
    where: { banner_id: BANNER_ID },
  });
  if (existingRewards === 0) {
    await prisma.gacha_rewards.createMany({
      data: GACHA_REWARDS.map((r) => ({
        banner_id: BANNER_ID,
        ...r,
      })),
    });
  }

  // 4. Upsert 5 mốc thưởng tích lũy (1 / 5 / 10 / 15 / 30 lượt)
  for (const m of GACHA_MILESTONES) {
    await prisma.gacha_milestones.upsert({
      where: {
        banner_id_pulls_required: {
          banner_id: BANNER_ID,
          pulls_required: m.pulls_required,
        },
      },
      update: { reward: m.reward },
      create: {
        banner_id: BANNER_ID,
        pulls_required: m.pulls_required,
        reward: m.reward,
      },
    });
  }

  console.log(
    "Seed completed: app_config + Gacha banner #1 (10 rewards, 5 milestones)",
  );
  await prisma.seasons.upsert({
    where: { id: 1 },
    update: {
      name: "Mùa 1: Chợ Tết Bùng Nổ",
      starts_at: new Date("2026-01-01T00:00:00.000Z"),
      ends_at: new Date("2027-12-31T23:59:59.000Z"),
    },
    create: {
      id: 1,
      name: "Mùa 1: Chợ Tết Bùng Nổ",
      starts_at: new Date("2026-01-01T00:00:00.000Z"),
      ends_at: new Date("2027-12-31T23:59:59.000Z"),
    },
  });
}

main()
  .catch((err) => {
    console.error("Seed failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
