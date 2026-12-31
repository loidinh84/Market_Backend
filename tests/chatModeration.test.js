import test from "node:test";
import assert from "node:assert/strict";
import {
  HIDDEN_VIOLATION_PLACEHOLDER,
  evaluateChatText,
  evaluateDisplayName,
  sanitizeHistoricalChatText,
} from "../src/utils/chatModeration.js";

test("chatModeration: allows everyday Vietnamese chat without false positives", () => {
  const safeMessages = [
    "Các bạn ơi vào tổ đội 2vs2 nào!",
    "Buổi tối nay chợ đông vui quá, củ cải lớn nhanh ghê",
    "Tôi bị lộn đường ra cổng Nam rồi, chi viện giúp nhé",
    "Đeo kính vào nhìn rõ đoàn VIP chưa bạn?",
    "Chú Tư bán cá trâu thật sự, giữ cổng quá chắc",
    "Đánh hay quá bạn ơi, làm ván nữa nhé!",
    "Cần đổi 5 trà thảo mộc lấy 3 ớt hiểm ở chợ phiên",
    "Đi học về vào chơi 1 trận giải trí",
    "Pass phòng là 482915 nhé các bạn",
  ];

  for (const msg of safeMessages) {
    const res = evaluateChatText(msg);
    assert.equal(res.ok, true, `Expected safe message to pass: "${msg}" (got ${res.reason})`);
    assert.equal(res.action, "allow");
    assert.equal(res.moderated, false);
  }
});

test("chatModeration: hard-blocks explicit Vietnamese and English profanity by default", () => {
  const badMessages = [
    "địt mẹ mày chơi ngu thế",
    "con cặc gì vậy",
    "vãi lồn thật",
    "óc chó đánh chán vcl",
    "đm thằng này phá game",
    "súc vật mất dạy",
    "rác rưởi phế vật",
    "fuck you noob",
    "bitch team",
  ];

  for (const msg of badMessages) {
    const res = evaluateChatText(msg);
    assert.equal(res.ok, false, `Expected profanity to be blocked: "${msg}"`);
    assert.equal(res.action, "block");
    assert.equal(res.moderated, true);
  }
});

test("chatModeration: catches obfuscated, spaced, leetspeak, and elongated evasions", () => {
  const evasionMessages = [
    "d i t m e may",
    "l o n that su",
    "c a c gi day",
    "v c l luon",
    "f u c k you",
    "k u b e t uy tin",
    "d.m may choi chan",
    "l0n c4c",
    "looooon qua",
    "lồồồn",
    "địịịt",
  ];

  for (const msg of evasionMessages) {
    const res = evaluateChatText(msg);
    assert.equal(res.ok, false, `Expected evasion to be blocked: "${msg}"`);
    assert.equal(res.action, "block");
    assert.equal(res.moderated, true);
  }
});

test("chatModeration: blocks URLs, phone numbers, Zalo/Telegram/MoMo scams, and gambling", () => {
  const scamMessages = [
    "Vào https://kubet88.com nhận quà",
    "ib zalo 0912 345 678 bán vàng giá rẻ",
    "Liên hệ 0987.654.321 nhận nạp chiết khấu",
    "Nhắn telegram @shopacc mua acc VIP",
    "Chuyển khoản momo mình cày thuê cho",
    "sunwin tài xỉu nổ hũ uy tín",
  ];

  for (const msg of scamMessages) {
    const res = evaluateChatText(msg);
    assert.equal(res.ok, false, `Expected scam/link to be blocked: "${msg}"`);
    assert.equal(res.action, "block");
    assert.equal(res.moderated, true);
  }
});

test("chatModeration: supports optional admin mask mode for tier 2 while still blocking tier 1", () => {
  const maskCfg = {
    mode: "mask",
    maxMessageLength: 300,
    extraBlockedPhrases: [],
    extraCensoredWords: [],
  };

  const masked = evaluateChatText("chơi ngu quá đi", maskCfg);
  assert.equal(masked.ok, true);
  assert.equal(masked.action, "mask");
  assert.ok(masked.text.includes("***"));

  const stillBlocked = evaluateChatText("địt mẹ mày", maskCfg);
  assert.equal(stillBlocked.ok, false);
  assert.equal(stillBlocked.action, "block");
});

test("chatModeration: rejects inappropriate display names", () => {
  assert.equal(evaluateDisplayName("Tiểu Thương Chợ Mới").ok, true);
  assert.equal(evaluateDisplayName("óc chó 123").ok, false);
  assert.equal(evaluateDisplayName("d.m.pro").ok, false);
});

test("chatModeration: retro-sanitizes historical violating messages while keeping safe history intact", () => {
  const safe = sanitizeHistoricalChatText("Các bạn ơi vào làm ván 2vs2 nhé!");
  assert.equal(safe.hidden, false);
  assert.equal(safe.text, "Các bạn ơi vào làm ván 2vs2 nhé!");

  const badList = [
    "địt mẹ mày",
    "ib zalo 0912345678 mua vàng",
    "d i t m e",
    "*** ***",
    "óc chó đánh chán vcl",
  ];
  for (const oldMsg of badList) {
    const res = sanitizeHistoricalChatText(oldMsg);
    assert.equal(res.hidden, true, `Expected historical message to be hidden: "${oldMsg}"`);
    assert.equal(res.text, HIDDEN_VIOLATION_PLACEHOLDER);
  }
});
