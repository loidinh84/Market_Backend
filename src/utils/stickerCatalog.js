import prisma from "../config/db.js";
import { invalidateCache } from "./memoryCache.js";

// Bộ nhãn dán nguyên bản của Clash Of Turf (khớp 100% với GameCatalog.cs trên client)
export const REQUIRED_STICKER_PACKS = [
  { id: "vit_non_la", name: "Vịt Nón Lá", count: 8 },
  { id: "cu_cai_cho", name: "Bé Củ Cải", count: 8 },
];

// Các gói nhãn dán bên thứ ba đã loại bỏ vì lý do bản quyền
const REMOVED_STICKER_PACK_IDS = ["pochacco"];

let ensureStickersPromise = null;

export async function ensureRequiredStickers(db = prisma) {
  if (!db?.sticker_packs?.upsert || !db?.stickers?.createMany) return;
  if (db === prisma && ensureStickersPromise) {
    return ensureStickersPromise;
  }

  const run = (async () => {
    for (const pack of REQUIRED_STICKER_PACKS) {
      await db.sticker_packs.upsert({
        where: { id: pack.id },
        update: { name: pack.name },
        create: { id: pack.id, name: pack.name },
      });

      const stickerRows = [];
      for (let i = 1; i <= pack.count; i++) {
        const code = `${pack.id}_${String(i).padStart(2, "0")}`;
        stickerRows.push({ id: code, pack_id: pack.id });
      }
      await db.stickers.createMany({
        data: stickerRows,
        skipDuplicates: true,
      });
    }

    // Dọn an toàn nhãn dán bản quyền cũ chưa bị tham chiếu bởi tin nhắn nào (tránh lỗi khóa ngoại)
    if (db.stickers.deleteMany && db.sticker_packs.deleteMany) {
      for (const removedPackId of REMOVED_STICKER_PACK_IDS) {
        await db.stickers.deleteMany({
          where: {
            pack_id: removedPackId,
            chat_messages: { none: {} },
          },
        });
        await db.sticker_packs.deleteMany({
          where: {
            id: removedPackId,
            stickers: { none: {} },
          },
        });
      }
    }

    invalidateCache("catalog:stickers_map");
  })();

  if (db === prisma) {
    ensureStickersPromise = run.catch((err) => {
      ensureStickersPromise = null;
      throw err;
    });
    return ensureStickersPromise;
  }

  return run;
}
