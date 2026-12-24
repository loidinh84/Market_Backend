import prisma from "../config/db.js";

export function findUserByUsername(username) {
  return prisma.users.findFirst({
    where: {
      username: { equals: username, mode: "insensitive" },
    },
    include: {
      players: true,
    },
  });
}

export function findUserByGoogleSub(googleSub) {
  return prisma.users.findUnique({
    where: { google_sub: googleSub },
    include: {
      players: true,
    },
  });
}

export function createGoogleUserWithStarterData({
  googleSub,
  email,
  displayName,
  playerCode,
}) {
  return prisma.$transaction(async (tx) => {
    const user = await tx.users.create({
      data: {
        google_sub: googleSub,
        email: email || null,
        username: null,
        password_hash: null,
        last_login_at: new Date(),
      },
    });

    const player = await tx.players.create({
      data: {
        id: user.id,
        player_code: playerCode,
        display_name: displayName,
        coins: 0,
        rau: 0,
        gacha_tickets: 0,
        selected_character_id: 0,
        equipped_skin_id: "outfit_default",
      },
    });

    await tx.player_characters.create({
      data: {
        player_id: user.id,
        character_id: 0,
      },
    });

    await tx.player_skins.create({
      data: {
        player_id: user.id,
        skin_id: "outfit_default",
      },
    });

    await tx.player_match_preferences.create({
      data: {
        player_id: user.id,
        map_id: "map_cho_dau_moi",
      },
    });

    await tx.player_one_time_claims.create({
      data: {
        player_id: user.id,
        claim_key: "onboarding_name_pending",
      },
    });

    return { user, player };
  });
}

export function isPlayerCodeTaken(playerCode) {
  return prisma.players.findUnique({
    where: { player_code: playerCode },
    select: { id: true },
  });
}

export function createUserWithStarterData({
  username,
  passwordHash,
  displayName,
  playerCode,
}) {
  return prisma.$transaction(async (tx) => {
    const user = await tx.users.create({
      data: {
        username,
        password_hash: passwordHash,
      },
    });

    const player = await tx.players.create({
      data: {
        id: user.id,
        player_code: playerCode,
        display_name: displayName,
        coins: 0,
        rau: 0,
        gacha_tickets: 0,
        selected_character_id: 0,
        equipped_skin_id: "outfit_default",
      },
    });

    await tx.player_characters.create({
      data: {
        player_id: user.id,
        character_id: 0,
      },
    });

    await tx.player_skins.create({
      data: {
        player_id: user.id,
        skin_id: "outfit_default",
      },
    });

    await tx.player_match_preferences.create({
      data: {
        player_id: user.id,
        map_id: "map_cho_dau_moi",
      },
    });

    await tx.player_one_time_claims.create({
      data: {
        player_id: user.id,
        claim_key: "onboarding_name_pending",
      },
    });

    return { user, player };
  });
}

export function saveRefreshToken({ userId, tokenHash, deviceInfo, expiresAt }) {
  return prisma.refresh_tokens.create({
    data: {
      user_id: userId,
      token_hash: tokenHash,
      device_info: deviceInfo,
      expires_at: expiresAt,
    },
  });
}

export function updateLastLogin(userId) {
  return prisma.users.update({
    where: { id: userId },
    data: { last_login_at: new Date() },
  });
}

export function findUserById(userId) {
  return prisma.users.findUnique({
    where: { id: userId },
    include: {
      players: true,
    },
  });
}

export function findRefreshTokenByHash(tokenHash) {
  return prisma.refresh_tokens.findUnique({
    where: { token_hash: tokenHash },
    include: {
      users: {
        include: {
          players: true,
        },
      },
    },
  });
}

export function rotateRefreshToken({
  oldTokenId,
  userId,
  newTokenHash,
  deviceInfo,
  expiresAt,
}) {
  return prisma.$transaction(async (tx) => {
    const updated = await tx.refresh_tokens.updateMany({
      where: {
        id: oldTokenId,
        revoked_at: null,
      },
      data: {
        revoked_at: new Date(),
      },
    });

    if (updated.count === 0) return false;

    await tx.refresh_tokens.create({
      data: {
        user_id: userId,
        token_hash: newTokenHash,
        device_info: deviceInfo,
        expires_at: expiresAt,
      },
    });
    return true;
  });
}

export function revokeRefreshTokenHash(tokenHash) {
  return prisma.refresh_tokens.updateMany({
    where: {
      token_hash: tokenHash,
      revoked_at: null,
    },
    data: {
      revoked_at: new Date(),
    },
  });
}

export function anonymizeAndDeleteAccountInTx(userId) {
  const now = new Date();
  const anonymizedUsername = `del_${userId.replace(/-/g, "").slice(0, 12)}`;

  return prisma.$transaction(async (tx) => {
    await tx.refresh_tokens.updateMany({
      where: { user_id: userId, revoked_at: null },
      data: { revoked_at: now },
    });

    await tx.market_listings.updateMany({
      where: { seller_id: userId, status: "open" },
      data: { status: "cancelled" },
    });

    await tx.friendships.deleteMany({
      where: {
        OR: [{ player_low: userId }, { player_high: userId }],
      },
    });

    await tx.conversation_members.deleteMany({
      where: { player_id: userId },
    });

    await tx.player_characters.deleteMany({
      where: { player_id: userId },
    });

    await tx.player_skins.deleteMany({
      where: { player_id: userId },
    });

    await tx.player_inventory.deleteMany({
      where: { player_id: userId },
    });

    await tx.player_match_preferences.deleteMany({
      where: { player_id: userId },
    });

    await tx.player_gacha_state.deleteMany({
      where: { player_id: userId },
    });

    await tx.player_one_time_claims.deleteMany({
      where: { player_id: userId },
    });

    await tx.season_reward_claims.deleteMany({
      where: { player_id: userId },
    });

    await tx.player_device_tokens.deleteMany({
      where: { player_id: userId },
    });

    await tx.app_config.deleteMany({
      where: {
        key: {
          in: [`player_privacy:${userId}`, `player_avatar_frame:${userId}`],
        },
      },
    });

    await tx.players.update({
      where: { id: userId },
      data: {
        display_name: "Người chơi đã xóa",
        avatar_style_index: 0,
        level: 1,
        exp: 0,
        coins: 0,
        rau: 0,
        gacha_tickets: 0,
        rank_tier: 0,
        rank_points: 0,
        highest_rank_tier: 0,
        selected_character_id: 0,
        equipped_skin_id: "outfit_default",
        updated_at: now,
      },
    });

    await tx.users.update({
      where: { id: userId },
      data: {
        username: anonymizedUsername,
        password_hash: "DELETED",
        email: null,
        google_sub: null,
        status: "banned",
      },
    });
  });
}
