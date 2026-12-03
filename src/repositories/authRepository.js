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
