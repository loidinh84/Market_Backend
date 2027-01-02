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

  // Epic (6% — thay trang phục đang khóa bằng tài nguyên & thẻ hữu dụng)
  {
    rarity: "Epic",
    reward_type: "rau",
    reward_ref: null,
    amount: 35,
    weight: 35,
  },
  {
    rarity: "Epic",
    reward_type: "item",
    reward_ref: "item_the_doi_ten",
    amount: 1,
    weight: 25,
  },

  // Legendary (2% — và đảm bảo 100% nhận Tiểu thương hiếm khi chạm Pity 50!)
  {
    rarity: "Legendary",
    reward_type: "character",
    reward_ref: "3",
    amount: 1,
    weight: 10,
  },
  {
    rarity: "Legendary",
    reward_type: "character",
    reward_ref: "5",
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

const SHOP_ITEM_PRICES = {
  item_tra_da: { coins: 150 },
  item_gio_hang: { coins: 250 },
  item_nuoc_mia: { coins: 200 },
  item_bua_x2: { rau: 80 },
  item_hat_giong: { coins: 400 },
  item_giap_noi: { rau: 120 },
  item_boost_ccd: { coins: 180 },
  item_boost_cct: { coins: 200 },
  item_boost_spawn: { coins: 220 },
  item_the_doi_ten: { coins: 500 },
};

const STICKER_PACK_COUNTS = [
  { id: "vit_non_la", name: "Vịt Nón Lá", count: 8 },
  { id: "cu_cai_cho", name: "Củ Cải Chợ", count: 8 },
  { id: "capybara", name: "Capybara", count: 24 },
  { id: "duck", name: "Vịt Vàng", count: 20 },
  { id: "pochacco", name: "Pochacco", count: 6 },
];

const CHAT_MODERATION_CONFIG = {
  mode: "block",
  maxMessageLength: 300,
  extraBlockedPhrases: [],
  extraCensoredWords: [],
};

const GACHA_TICKET_PRICE = {
  coins: 300,
  rau: 20,
};

const DEFAULT_GIFTCODES = {
  CHOXUAN2026: { coins: 2000, rau: 0, gachaTickets: 0, active: true },
  TANTHU2026: { coins: 1000, rau: 50, gachaTickets: 1, active: true },
  CHOMOI2026: { coins: 1500, rau: 30, gachaTickets: 1, active: true },
};

// Nhân vật bổ sung được đồng bộ tự động qua seed (id >= 5 tránh xung đột code với 0..4 sẵn có trong DB)
const EXTRA_CHARACTERS = [
  {
    id: 5,
    code: "ong_chin_ban_kem",
    name: "Ông Chín Bán Kem",
    role: "Khống chế",
    base_damage: 22,
    base_health: 230,
    base_defense: 18,
    spawn_cost_red: 2,
    spawn_cost_white: 3,
    cooldown_ms: 5500,
    price_coins: 4200,
    price_rau: 300,
    is_default: false,
  },
];

// Bản đồ bổ sung (riêng cho chế độ 2v2 Ngã Tư 4 hướng)
const EXTRA_MAPS = [
  {
    id: "map_2v2_cho_phien",
    name: "Ngã Tư Chợ Phiên",
    allow_in_ranked: true,
    is_coming_soon: false,
    sort_order: 100,
  },
];

// Đồng bộ tên & mô tả mới cho bộ vật phẩm chiến thuật (giữ nguyên id để tương thích dữ liệu cũ)
const ITEM_CATALOG_METADATA = [
  {
    id: "item_tra_da",
    name: "Bình Trà Thảo Mộc",
    description:
      "Ấm trà thảo mộc thanh nhiệt hồi ngay 45% Máu và hóa giải toàn bộ đóng băng, làm chậm, suy yếu cho đội hình đang trên sân.",
  },
  {
    id: "item_gio_hang",
    name: "Trống Thúc Chợ",
    description:
      "Hồi trống chợ vang dội thúc toàn quân xung phong, tăng 35% tốc chạy và 20% tốc độ ra đòn trong 14 giây.",
  },
  {
    id: "item_nuoc_mia",
    name: "Ớt Hiểm Cay Nồng",
    description:
      "Vị cay bùng lửa giúp toàn bộ tiểu thương phe ta tăng mạnh 30% sát thương đòn đánh trong 16 giây.",
  },
  {
    id: "item_bua_x2",
    name: "Lộc Vàng Thần Tài",
    description:
      "Thỉnh lộc khai trương: nhận ngay 60 Tiền lẻ tức thì và nhân đôi toàn bộ Tiền lẻ thu được trong 20 giây.",
  },
  {
    id: "item_hat_giong",
    name: "Gánh Bội Thu",
    description:
      "Gánh rau củ đầy ắp: thu hoạch tức thì 4 Củ cải Đỏ, 2 Củ cải Trắng và tăng +60% tốc sinh cả 2 loại trong 10 giây.",
  },
  {
    id: "item_giap_noi",
    name: "Chiêng Đồng Hộ Chợ",
    description:
      "Tiếng chiêng đồng cổ tạo kết giới giảm 30% sát thương nhận trong 14 giây và lập tức gia cố +220 Máu cho Chợ Ta.",
  },
  {
    id: "item_the_doi_ten",
    name: "Lệnh Bài Đổi Danh",
    description:
      "Lệnh bài khắc tên giúp bạn đổi danh hiệu hiển thị mới trong Hồ Sơ Tiểu Thương (tốn 1 Lệnh bài mỗi lần đổi).",
  },
  {
    id: "gift_tan_thu",
    name: "Túi Quà Tân Thủ",
    description:
      "Phần quà chào mừng tiểu thương mới ra chợ. Mở ngay để nhận Vàng, Rau sạch và Bình Trà Thảo Mộc!",
  },
  {
    id: "gift_loc_cho",
    name: "Túi Lộc Phiên Chợ",
    description:
      "Mở ra để nhận ngẫu nhiên Vàng, Rau sạch hoặc vật phẩm chiến thuật hỗ trợ giao tranh.",
  },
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
  let banner = await prisma.gacha_banners.findFirst({
    orderBy: { id: "asc" },
  });
  if (banner) {
    banner = await prisma.gacha_banners.update({
      where: { id: banner.id },
      data: {
        name: "Vòng Quay Chợ Phiên",
        pity_max: 50,
        milestone_target: 30,
        is_active: true,
      },
    });
  } else {
    banner = await prisma.gacha_banners.create({
      data: {
        name: "Vòng Quay Chợ Phiên",
        pity_max: 50,
        milestone_target: 30,
        is_active: true,
      },
    });
  }
  const bannerId = banner.id;

  // 3. Chỉ chèn gacha_rewards nếu banner này chưa có phần thưởng
  const existingRewards = await prisma.gacha_rewards.count({
    where: { banner_id: bannerId },
  });
  if (existingRewards === 0) {
    await prisma.gacha_rewards.createMany({
      data: GACHA_REWARDS.map((r) => ({
        banner_id: bannerId,
        ...r,
      })),
    });
  }

  // 4. Upsert 5 mốc thưởng tích lũy (1 / 5 / 10 / 15 / 30 lượt)
  for (const m of GACHA_MILESTONES) {
    await prisma.gacha_milestones.upsert({
      where: {
        banner_id_pulls_required: {
          banner_id: bannerId,
          pulls_required: m.pulls_required,
        },
      },
      update: { reward: m.reward },
      create: {
        banner_id: bannerId,
        pulls_required: m.pulls_required,
        reward: m.reward,
      },
    });
  }

  // 5. Tìm hoặc tạo Mùa giải #1
  const existingSeason = await prisma.seasons.findFirst({
    orderBy: { id: "asc" },
  });
  const seasonData = {
    name: "Mùa 1: Chợ Tết Bùng Nổ",
    starts_at: new Date("2026-01-01T00:00:00.000Z"),
    ends_at: new Date("2027-12-31T23:59:59.000Z"),
  };
  if (existingSeason) {
    await prisma.seasons.update({
      where: { id: existingSeason.id },
      data: seasonData,
    });
  } else {
    await prisma.seasons.create({ data: seasonData });
  }

  // 6. Nạp bảng giá vật phẩm tiêu hao vào app_config
  await prisma.app_config.upsert({
    where: { key: "shop_item_prices" },
    update: {
      value: SHOP_ITEM_PRICES,
      updated_at: new Date(),
    },
    create: {
      key: "shop_item_prices",
      value: SHOP_ITEM_PRICES,
    },
  });

  // 7. Nạp cấu hình kiểm duyệt chat, giá vé quay và giftcode mặc định
  await prisma.app_config.upsert({
    where: { key: "chat_moderation_config" },
    update: {},
    create: {
      key: "chat_moderation_config",
      value: CHAT_MODERATION_CONFIG,
    },
  });

  await prisma.app_config.upsert({
    where: { key: "gacha_ticket_price" },
    update: {},
    create: {
      key: "gacha_ticket_price",
      value: GACHA_TICKET_PRICE,
    },
  });

  await prisma.app_config.upsert({
    where: { key: "giftcodes" },
    update: {},
    create: {
      key: "giftcodes",
      value: DEFAULT_GIFTCODES,
    },
  });

  // 8. Nạp danh mục gói nhãn dán & 50 nhãn dán khớp GameCatalog.cs
  for (const pack of STICKER_PACK_COUNTS) {
    await prisma.sticker_packs.upsert({
      where: { id: pack.id },
      update: { name: pack.name },
      create: { id: pack.id, name: pack.name },
    });

    const stickerRows = [];
    for (let i = 1; i <= pack.count; i++) {
      const code = `${pack.id}_${String(i).padStart(2, "0")}`;
      stickerRows.push({ id: code, pack_id: pack.id });
    }
    await prisma.stickers.createMany({
      data: stickerRows,
      skipDuplicates: true,
    });
  }

  // 9. Khởi tạo sẵn 1 kênh Chat Thế Giới mặc định (kind = 'world') nếu chưa có
  const existingWorld = await prisma.chat_conversations.findFirst({
    where: { kind: "world" },
    select: { id: true },
  });
  if (!existingWorld) {
    await prisma.chat_conversations.create({
      data: {
        kind: "world",
        match_id: null,
        dm_low: null,
        dm_high: null,
      },
    });
  }

  // 10. Upsert nhân vật mới (Ông Chín Bán Kem - Id 5) vào catalog characters
  for (const ch of EXTRA_CHARACTERS) {
    await prisma.characters.upsert({
      where: { id: ch.id },
      update: {
        name: ch.name,
        role: ch.role,
        base_damage: ch.base_damage,
        base_health: ch.base_health,
        base_defense: ch.base_defense,
        spawn_cost_red: ch.spawn_cost_red,
        spawn_cost_white: ch.spawn_cost_white,
        cooldown_ms: ch.cooldown_ms,
        price_coins: ch.price_coins,
        price_rau: ch.price_rau,
        is_default: ch.is_default,
      },
      create: ch,
    });
  }

  // 11. Upsert bản đồ 2v2 chuyên biệt (Ngã Tư Chợ Phiên) & ẩn các bản đồ mẫu trùng scene
  for (const mp of EXTRA_MAPS) {
    await prisma.maps.upsert({
      where: { id: mp.id },
      update: {
        name: mp.name,
        allow_in_ranked: mp.allow_in_ranked,
        is_coming_soon: mp.is_coming_soon,
        sort_order: mp.sort_order,
      },
      create: mp,
    });
  }
  await prisma.maps.updateMany({
    where: {
      id: {
        in: [
          "map_cho_ben_thanh",
          "map_cho_noi_cai_rang",
          "map_pho_co_hoi_an",
          "map_cho_dong_xuan",
          "map_cho_dem_da_lat",
        ],
      },
    },
    data: {
      allow_in_ranked: false,
      is_coming_soon: true,
    },
  });

  // 12. Đồng bộ tên & mô tả mới cho danh mục vật phẩm đã tồn tại trong bảng items
  for (const it of ITEM_CATALOG_METADATA) {
    await prisma.items.updateMany({
      where: { id: it.id },
      data: {
        name: it.name,
        description: it.description,
      },
    });
  }
}



main()
  .catch((err) => {
    console.error("Seed failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
