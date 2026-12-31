import prisma from "../src/config/db.js";
import {
  HIDDEN_VIOLATION_PLACEHOLDER,
  sanitizeHistoricalChatText,
  warmModerationConfigCache,
} from "../src/utils/chatModeration.js";

/**
 * Script quét và dọn sạch các tin nhắn cũ vi phạm quy định cộng đồng trong bảng chat_messages.
 * Mặc định chạy ở chế độ DRY-RUN (chỉ thống kê, không sửa DB).
 * Chạy thực tế: node scripts/cleanupViolatingChatMessages.js --apply
 */
async function main() {
  const apply = process.argv.includes("--apply");
  const remoteConfig = await warmModerationConfigCache();

  const rows = await prisma.chat_messages.findMany({
    where: {
      text: { not: null },
    },
    select: {
      id: true,
      conversation_id: true,
      sender_id: true,
      text: true,
      created_at: true,
    },
    orderBy: { id: "asc" },
  });

  const violatingIds = [];
  for (const row of rows) {
    if (!row.text || row.text === HIDDEN_VIOLATION_PLACEHOLDER) continue;
    const check = sanitizeHistoricalChatText(row.text, remoteConfig);
    if (check.hidden) {
      violatingIds.push(row.id);
    }
  }

  console.log(
    `[ChatCleanup] Scanned ${rows.length} messages. Found ${violatingIds.length} violating historical messages.`,
  );

  if (!apply) {
    console.log(
      "[ChatCleanup] DRY-RUN complete. Re-run with --apply to redact violating messages in DB.",
    );
    return;
  }

  if (violatingIds.length === 0) {
    console.log("[ChatCleanup] Nothing to update.");
    return;
  }

  const updated = await prisma.chat_messages.updateMany({
    where: { id: { in: violatingIds } },
    data: { text: HIDDEN_VIOLATION_PLACEHOLDER },
  });

  console.log(
    `[ChatCleanup] Redacted ${updated.count} violating messages to "${HIDDEN_VIOLATION_PLACEHOLDER}".`,
  );
}

main()
  .catch((err) => {
    console.error("[ChatCleanup] Error:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
