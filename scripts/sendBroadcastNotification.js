import "dotenv/config";
import {
  broadcastToAllPlayers,
  isFcmConfigured,
} from "../src/services/pushNotificationService.js";

function parseArgs(argv) {
  const parsed = {
    title: "",
    body: "",
    category: "event",
    topic: "all_players",
    giftcode: "",
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--title" && next) {
      parsed.title = next;
      i += 1;
    } else if (arg === "--body" && next) {
      parsed.body = next;
      i += 1;
    } else if (arg === "--category" && next) {
      parsed.category = next;
      i += 1;
    } else if (arg === "--topic" && next) {
      parsed.topic = next;
      i += 1;
    } else if (arg === "--giftcode" && next) {
      parsed.giftcode = next;
      i += 1;
    }
  }

  return parsed;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (!args.title || !args.body) {
    console.log("Cách dùng:");
    console.log(
      '  npm run notify:broadcast -- --title "🎁 Giftcode mới!" --body "Nhập mã CHO2026 nhận 500 Vàng & 2 Vé Rương!" --category giftcode --giftcode CHO2026',
    );
    console.log("");
    console.log("Tham số:");
    console.log("  --title     Tiêu đề thông báo (bắt buộc)");
    console.log("  --body      Nội dung thông báo (bắt buộc)");
    console.log("  --category  event | giftcode | season | maintenance (mặc định: event)");
    console.log("  --topic     FCM topic (mặc định: all_players)");
    console.log("  --giftcode  Mã giftcode đính kèm vào payload data (tùy chọn)");
    process.exit(1);
  }

  if (!isFcmConfigured()) {
    console.error(
      "[Broadcast] Chưa cấu hình biến môi trường Firebase (FIREBASE_SERVICE_ACCOUNT_JSON hoặc FIREBASE_PROJECT_ID / FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY) trong .env!",
    );
    process.exit(1);
  }

  const extraData = {};
  if (args.giftcode) {
    extraData.giftcode = args.giftcode.trim().toUpperCase();
  }

  const result = await broadcastToAllPlayers({
    title: args.title.trim(),
    body: args.body.trim(),
    category: args.category.trim(),
    topic: args.topic.trim(),
    data: extraData,
  });

  if (result.ok) {
    console.log(
      `[Broadcast] Đã gửi thành công tới topic "${result.topic}" (channel: ${result.channelId})`,
    );
    console.log(`[Broadcast] FCM Message ID: ${result.messageName}`);
  } else {
    console.error("[Broadcast] Gửi thất bại:", result);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("[Broadcast] Lỗi:", err);
  process.exit(1);
});
