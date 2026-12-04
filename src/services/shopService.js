import { AppError } from "../utils/appError.js";
import * as economyRepo from "../repositories/economyRepository.js";
import * as shopRepo from "../repositories/shopRepository.js";

export async function buyCharacter({
  playerId,
  characterId,
  currency,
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
        characterId,
        transactionId: existingTx.id.toString(),
        balanceAfter: Number(existingTx.balance_after),
      };
    }
  }
  const character = await shopRepo.findCharacterCatalogById(characterId);
  if (!character) {
    throw new AppError("Không tìm thấy nhân vật!", 404);
  }

  if (character.is_default) {
    throw new AppError("Nhân vật mặc định đã được mở khóa sẵn!", 409);
  }

  const price =
    currency === "coins" ? character.price_coins : character.price_rau;

  if (price === null || price <= 0) {
    throw new AppError("Nhân vật này không bán bằng loại tiền đã chọn!", 400);
  }

  return shopRepo.buyCharacterInTx({
    playerId,
    characterId,
    currency,
    price,
    idempotencyKey,
  });
}

async function checkIdempotency(playerId, idempotencyKey) {
  if (!idempotencyKey) return null;

  const existingTx =
    await economyRepo.findTransactionByIdempotencyKey(idempotencyKey);
  if (!existingTx) return null;

  if (existingTx.player_id !== playerId) {
    throw new AppError("Giao dịch không hợp lệ!", 409);
  }

  return existingTx;
}

export async function buySkin({
  playerId,
  skinId,
  currency,
  idempotencyKey = null,
}) {
  const existingTx = await checkIdempotency(playerId, idempotencyKey);
  if (existingTx) {
    return {
      alreadyProcessed: true,
      skinId,
      transactionId: existingTx.id.toString(),
      balanceAfter: Number(existingTx.balance_after),
    };
  }

  const skin = await shopRepo.findSkinCatalogById(skinId);
  if (!skin) {
    throw new AppError("Không tìm thấy trang phục!", 404);
  }

  if (skin.is_default) {
    throw new AppError("Trang phục mặc định đã được mở khóa sẵn!", 409);
  }

  const price = currency === "coins" ? skin.price_coins : skin.price_rau;
  if (price === null || price <= 0) {
    throw new AppError("Trang phục này không bán bằng loại tiền đã chọn!", 400);
  }

  return shopRepo.buySkinInTx({
    playerId,
    skinId,
    currency,
    price,
    idempotencyKey,
  });
}
