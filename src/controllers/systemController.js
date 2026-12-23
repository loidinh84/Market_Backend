import * as systemService from "../services/systemService.js";

export async function bootstrap(req, res) {
  const data = await systemService.getBootstrap();
  res.status(200).json({ success: true, data });
}

export async function onlineStats(_req, res) {
  const data = systemService.getOnlineStats();
  res.status(200).json({ success: true, data });
}

export async function notifyPlayer(req, res) {
  const data = await systemService.dispatchAdminPlayerNotice(req.body ?? {});
  res.status(200).json({ success: true, data });
}

export async function broadcastNotification(req, res) {
  const data = await systemService.dispatchAdminBroadcast(req.body ?? {});
  res.status(200).json({ success: true, data });
}

export async function forceCloseMatch(req, res) {
  const matchId = String(req.params.matchId ?? "").trim();
  const reason =
    String(req.body?.reason ?? "").trim() ||
    "Trận đấu đã bị Ban Quản Trị ngắt.";
  const data = systemService.forceCloseActiveMatch(matchId, reason);
  res.status(200).json({ success: true, data });
}
