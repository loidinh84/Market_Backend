import { AppError } from "../utils/appError.js";
import * as friendRepo from "../repositories/friendRepository.js";
import * as playerRepo from "../repositories/playerRepository.js";
import { isPlayerOnline, sendToPlayer } from "../realtime/wsServer.js";
import { isPlayerInBattle } from "../realtime/battleRoomManager.js";
import { getPairAffinitiesForPlayer } from "./affinityService.js";
import { notifyFriendRequestReceived } from "./pushNotificationService.js";

function formatPeer(p) {
  const online = isPlayerOnline(p.id);
  return {
    playerId: p.id,
    playerCode: p.player_code,
    displayName: p.display_name,
    avatarStyleIndex: p.avatar_style_index,
    level: p.level,
    rankTier: p.rank_tier,
    rankPoints: p.rank_points,
    isOnline: online,
    isInMatch: online ? isPlayerInBattle(p.id) : false,
  };
}

function getRelationshipLabel(row, viewerId) {
  if (!row || row.status === "rejected") return "none";
  if (row.status === "accepted") return "accepted";
  if (row.status === "blocked") return "blocked";
  return row.requested_by === viewerId ? "pending_sent" : "pending_received";
}

export async function searchPlayers({ viewerId, query, limit = 20 }) {
  const candidates = await friendRepo.searchPlayersByQuery({
    viewerId,
    query,
    limit,
  });

  const candidateIds = candidates.map((c) => c.id);
  const rels = await friendRepo.findRelationshipsWithCandidates(
    viewerId,
    candidateIds,
  );

  const relMap = new Map();
  for (const r of rels) {
    const otherId = r.player_low === viewerId ? r.player_high : r.player_low;
    relMap.set(otherId, r);
  }

  return candidates
    .filter((c) => relMap.get(c.id)?.status !== "blocked")
    .map((c) => ({
      ...formatPeer(c),
      relationshipStatus: getRelationshipLabel(relMap.get(c.id), viewerId),
    }));
}

export async function getFriendsOverview(playerId) {
  const rows = await friendRepo.findAllPlayerFriendships(playerId);

  const friends = [];
  const incomingRequests = [];
  const outgoingRequests = [];
  const blocked = [];

  for (const row of rows) {
    const peer =
      row.player_low === playerId
        ? row.players_friendships_player_highToplayers
        : row.players_friendships_player_lowToplayers;

    if (!peer) continue;

    const entry = {
      ...formatPeer(peer),
      status: row.status,
      createdAt: row.created_at,
      respondedAt: row.responded_at,
    };

    if (row.status === "accepted") {
      friends.push(entry);
    } else if (row.status === "pending") {
      if (row.requested_by === playerId) {
        outgoingRequests.push(entry);
      } else {
        incomingRequests.push(entry);
      }
    } else if (row.status === "blocked" && row.requested_by === playerId) {
      blocked.push(entry);
    }
  }

  if (friends.length > 0) {
    const acceptedFriendIds = friends.map((f) => f.playerId);
    const affinityMap = await getPairAffinitiesForPlayer(
      playerId,
      acceptedFriendIds,
    );
    for (const friend of friends) {
      const affinity = affinityMap.get(friend.playerId) ?? {
        affinityPoints: 0,
        affinityLevel: 0,
      };
      friend.affinityPoints = affinity.affinityPoints;
      friend.affinityLevel = affinity.affinityLevel;
    }
  }

  return {
    friends,
    incomingRequests,
    outgoingRequests,
    blocked,
  };
}

export async function sendFriendRequest({ playerId, targetPlayerId }) {
  if (playerId === targetPlayerId) {
    throw new AppError("Không thể tự gửi lời mời kết bạn cho chính mình!", 400);
  }

  const [sender, target, existing] = await Promise.all([
    friendRepo.findPlayerById(playerId),
    friendRepo.findPlayerById(targetPlayerId),
    friendRepo.findFriendshipPair(playerId, targetPlayerId),
  ]);

  if (!target) {
    throw new AppError("Không tìm thấy người chơi này!", 404);
  }

  const isReplyingIncomingRequest =
    existing &&
    existing.status === "pending" &&
    existing.requested_by !== playerId;
  if (!isReplyingIncomingRequest) {
    const targetPrivacy = await playerRepo.getPlayerPrivacySettings(targetPlayerId);
    if (!targetPrivacy.allowFriendRequests) {
      throw new AppError(
        "Người chơi đang tắt nhận lời mời kết bạn.",
        403,
      );
    }
  }

  if (existing) {
    if (existing.status === "blocked") {
      throw new AppError(
        "Không thể gửi lời mời kết bạn tới người chơi này!",
        403,
      );
    }
    if (existing.status === "accepted") {
      throw new AppError("Hai bạn đã là bạn bè rồi!", 409);
    }
    if (existing.status === "pending") {
      if (existing.requested_by === playerId) {
        throw new AppError("Bạn đã gửi lời mời kết bạn trước đó rồi!", 409);
      }

      const accepted = await friendRepo.updateFriendshipStatus({
        playerA: playerId,
        playerB: targetPlayerId,
        status: "accepted",
        respondedAt: new Date(),
      });
      sendToPlayer(targetPlayerId, "friend_request_accepted", {
        byPlayerId: playerId,
        byDisplayName: sender?.display_name ?? "Người chơi",
        byPlayerCode: sender?.player_code ?? "",
      });
      return {
        targetPlayerId,
        status: accepted.status,
        autoAccepted: true,
      };
    }

    const reopened = await friendRepo.updateFriendshipStatus({
      playerA: playerId,
      playerB: targetPlayerId,
      status: "pending",
      requestedBy: playerId,
      respondedAt: null,
    });
    sendToPlayer(targetPlayerId, "friend_request_received", {
      fromPlayerId: playerId,
      fromDisplayName: sender?.display_name ?? "Người chơi",
      fromPlayerCode: sender?.player_code ?? "",
    });
    void notifyFriendRequestReceived({
      recipientPlayerId: targetPlayerId,
      senderName: sender?.display_name ?? "Người chơi",
      senderPlayerId: playerId,
    }).catch((err) => {
      console.warn("[FCM] Lỗi gửi push friend_request:", err?.message || err);
    });
    return {
      targetPlayerId,
      status: reopened.status,
      autoAccepted: false,
    };
  }

  const created = await friendRepo.createFriendship({
    playerA: playerId,
    playerB: targetPlayerId,
    requestedBy: playerId,
  });

  sendToPlayer(targetPlayerId, "friend_request_received", {
    fromPlayerId: playerId,
    fromDisplayName: sender?.display_name ?? "Người chơi",
    fromPlayerCode: sender?.player_code ?? "",
  });
  void notifyFriendRequestReceived({
    recipientPlayerId: targetPlayerId,
    senderName: sender?.display_name ?? "Người chơi",
    senderPlayerId: playerId,
  }).catch((err) => {
    console.warn("[FCM] Lỗi gửi push friend_request:", err?.message || err);
  });

  return {
    targetPlayerId,
    status: created.status,
    autoAccepted: false,
  };
}

export async function respondFriendRequest({
  playerId,
  targetPlayerId,
  action,
}) {
  const existing = await friendRepo.findFriendshipPair(
    playerId,
    targetPlayerId,
  );

  if (!existing || existing.status !== "pending") {
    throw new AppError("Không tìm thấy lời mời kết bạn đang chờ!", 404);
  }

  if (existing.requested_by === playerId) {
    throw new AppError("Bạn không thể tự duyệt lời mời do mình gửi!", 400);
  }

  const nextStatus = action === "accept" ? "accepted" : "rejected";
  const [updated, responder] = await Promise.all([
    friendRepo.updateFriendshipStatus({
      playerA: playerId,
      playerB: targetPlayerId,
      status: nextStatus,
      respondedAt: new Date(),
    }),
    nextStatus === "accepted"
      ? friendRepo.findPlayerById(playerId)
      : Promise.resolve(null),
  ]);

  if (nextStatus === "accepted") {
    sendToPlayer(targetPlayerId, "friend_request_accepted", {
      byPlayerId: playerId,
      byDisplayName: responder?.display_name ?? "Người chơi",
      byPlayerCode: responder?.player_code ?? "",
    });
  }

  return {
    targetPlayerId,
    status: updated.status,
    respondedAt: updated.responded_at,
  };
}

export async function blockPlayer({ playerId, targetPlayerId }) {
  if (playerId === targetPlayerId) {
    throw new AppError("Không thể tự chặn chính mình!", 400);
  }

  const target = await friendRepo.findPlayerById(targetPlayerId);
  if (!target) {
    throw new AppError("Không tìm thấy người chơi này!", 404);
  }

  const blocked = await friendRepo.upsertBlockedFriendship({
    blockerId: playerId,
    targetId: targetPlayerId,
  });

  return {
    targetPlayerId,
    status: blocked.status,
  };
}

export async function removeFriendship({ playerId, targetPlayerId }) {
  const existing = await friendRepo.findFriendshipPair(
    playerId,
    targetPlayerId,
  );

  if (!existing) {
    throw new AppError("Không tìm thấy mối quan hệ bạn bè!", 404);
  }

  if (existing.status === "blocked" && existing.requested_by !== playerId) {
    throw new AppError("Không thể thực hiện thao tác này!", 403);
  }

  await friendRepo.deleteFriendshipPair(playerId, targetPlayerId);

  return {
    targetPlayerId,
    removed: true,
  };
}
