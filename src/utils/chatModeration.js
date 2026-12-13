import prisma from "../config/db.js";

const MAX_MESSAGE_LENGTH = 300;
const MIN_INTERVAL_MS = 600;
const WORLD_MIN_INTERVAL_MS = 1500;
const RATE_WINDOW_MS = 30 * 1000;
const MAX_MESSAGES_PER_WINDOW = 15;
const WORLD_MAX_MESSAGES_PER_WINDOW = 8;
const REPEAT_WINDOW_MS = 20 * 1000;
const MAX_IDENTICAL_REPEATS = 3;
const VIOLATION_WINDOW_MS = 5 * 60 * 1000;
const VIOLATIONS_FOR_MUTE = 5;
const AUTO_MUTE_MS = 2 * 60 * 1000;
const CONFIG_CACHE_TTL_MS = 60 * 1000;
const PLAYER_STATE_IDLE_TTL_MS = 15 * 60 * 1000;
const PLAYER_STATE_SWEEP_INTERVAL_MS = 5 * 60 * 1000;

// Trạng thái chống spam / auto-mute theo playerId trong RAM
const playerChatStates = new Map();

// Dọn định kỳ trạng thái chat của người chơi không còn hoạt động để tránh phình RAM
const playerStateSweepTimer = setInterval(() => {
  const now = Date.now();
  for (const [playerId, state] of playerChatStates.entries()) {
    const idleFor = now - (state.lastActivityAt || 0);
    if (idleFor > PLAYER_STATE_IDLE_TTL_MS && state.mutedUntil <= now) {
      playerChatStates.delete(playerId);
    }
  }
}, PLAYER_STATE_SWEEP_INTERVAL_MS);
playerStateSweepTimer.unref?.();

// Bộ lọc động từ bảng app_config (key = "chat_moderation_config")
let cachedRemoteConfig = null;
let remoteConfigLoadedAt = 0;

// ============================================================================
// 1. TIER 1 — CHẶN TUYỆT ĐỐI (Không gửi, không lưu DB — tuân thủ G1 & CH Play)
// ============================================================================

const EXTERNAL_URL_REGEX =
  /(?:https?:\/\/|www\.)\S+|\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:com|net|org|vn|io|me|xyz|club|bet|vip|cc|tv|gg|ly|top|win|info|site|online|click)(?:\/[^\s]*)?\b/i;

const SEVERE_BLOCK_PHRASES_FOLDED = [
  // Cá cược / cờ bạc / nhà cái / lừa đảo / hack
  "kubet",
  "sunwin",
  "go88",
  "hitclub",
  "789club",
  "rikvip",
  "b52club",
  "manclub",
  "jun88",
  "f8bet",
  "hi88",
  "shbet",
  "new88",
  "mb66",
  "qq88",
  "nha cai",
  "tai xiu",
  "ca do",
  "lo de",
  "xoc dia",
  "co bac",
  "hack vang",
  "hack rau",
  "hack game",
  "hack kim cuong",
  "tool hack",
  "mod menu",
  "nap lau",
  "mua acc",
  "ban acc",
  "shop acc",
  // Kích động tự hại / thù ghét cực đoan
  "kill yourself",
  "tu tu di",
  "di chet di",
  "nigger",
  "nigga",
  "faggot",
];

const SEVERE_BLOCK_TOKENS_FOLDED = new Set(["kys", "nigger", "nigga", "faggot"]);

// ============================================================================
// 2. TIER 2 — TỪ NGỮ THÔ TỤC / XÚC PHẠM (Che tự động thành ***)
//    Tách rõ có dấu vs không dấu để KHÔNG dính lỗi chặn nhầm tiếng Việt
//    (VD: "các bạn", "buổi tối", "củ cải lớn", "lộn đường", "đeo kính", "Bùi", "phở", "con đi học")
// ============================================================================

// Cụm từ có dấu tiếng Việt (so khớp chính xác chữ thường giữ nguyên dấu)
const ACCENTED_PHRASES = [
  "địt mẹ",
  "địt cụ",
  "địt con",
  "địt bố",
  "đụ má",
  "đụ mẹ",
  "đụ con",
  "vãi lồn",
  "vãi cặc",
  "vãi đái",
  "xàm lồn",
  "hâm lồn",
  "mặt lồn",
  "ngu lồn",
  "cái lồn",
  "con lồn",
  "con cặc",
  "cái cặc",
  "đầu buồi",
  "hòn dái",
  "bú cu",
  "mẹ mày",
  "má mày",
  "cha mày",
  "chết mẹ",
  "đéo mẹ",
  "đồ chó",
  "con chó",
  "thằng chó",
  "óc chó",
  "súc vật",
  "mất dạy",
  "khốn nạn",
  "bố láo",
  "con đĩ",
  "con điếm",
  "con phò",
  "đồ ngu",
  "ngu vãi",
];

// Từ đơn CÓ DẤU tiếng Việt (không nhầm với từ bình thường)
const ACCENTED_TOKENS = new Set([
  "lồn",
  "lòn",
  "lồz",
  "cặc",
  "cặt",
  "kặc",
  "địt",
  "đỵt",
  "đụ",
  "đéo",
  "đĩ",
  "đỉ",
  "điếm",
  "buồi",
  "dái",
  "cứt",
  "nứng",
  "chịch",
  "xoạc",
  "phò",
  "đm",
  "đmm",
  "đcm",
  "đcmm",
  "đkm",
  "đkmm",
]);

// Cụm từ KHÔNG DẤU / lóng an toàn (đã kiểm duyệt để không đụng câu tiếng Việt thông thường)
const FOLDED_PHRASES = [
  "dit me",
  "dit cu",
  "dit con",
  "dit bo",
  "du ma",
  "du me",
  "vai lon",
  "cai lon",
  "con lon",
  "xam lon",
  "ham lon",
  "mat lon",
  "ngu lon",
  "nhu lon",
  "an lon",
  "cho lon",
  "con cac",
  "cai cac",
  "vai cac",
  "nhu cac",
  "dau cac",
  "an cac",
  "dau buoi",
  "cai buoi",
  "nhu buoi",
  "bu cu",
  "oc cho",
  "suc vat",
  "mat day",
  "khon nan",
  "bo lao",
  "chet me",
  "me may",
  "thang cho",
  "con cho",
  "con diem",
  "ngu vcl",
  "ngu vl",
  "ngu vkl",
  "ngu vc",
  "deo me",
  "deo co",
  "deo biet",
  "deo them",
  "deo can",
  "deo hieu",
  "deo tin",
  "deo choi",
  "son of a bitch",
  "fuck you",
  "fuck off",
  "mother fucker",
];

// Từ đơn KHÔNG DẤU / viết tắt / tiếng Anh (không trùng từ thường trong game)
const FOLDED_TOKENS = new Set([
  // Tiếng Việt viết tắt / lóng không trùng từ thường
  "dm",
  "dmm",
  "dcm",
  "dcmm",
  "dkm",
  "dkmm",
  "vcl",
  "vkl",
  "vl",
  "vcc",
  "clm",
  "clgt",
  "sml",
  "cc",
  "cl",
  "dit",
  "dyt",
  "ditme",
  "dume",
  "duma",
  "cak",
  "kac",
  "loz",
  "cave",
  "xoac",
  // Tiếng Anh thô tục
  "fuck",
  "fck",
  "fuk",
  "fucker",
  "fucking",
  "fking",
  "motherfucker",
  "shit",
  "bullshit",
  "bitch",
  "asshole",
  "bastard",
  "dick",
  "cock",
  "pussy",
  "cunt",
  "whore",
  "slut",
  "retard",
  "stfu",
  "gtfo",
  "wtf",
]);

// Biểu thức phát hiện cố tình chèn ký tự phân tách để lách bộ lọc (VD: d.i.t, d-m, f*ck, l_o_n, v.c.l)
const OBFUSCATED_PATTERNS = [
  /(?<![\p{L}\p{N}])[dđ][\s._*+\-/\\|~]+[i1!|y][\s._*+\-/\\|~]+t(?![\p{L}\p{N}])/giu,
  /(?<![\p{L}\p{N}])[dđ][\s._*+\-/\\|~]+[ck]?[\s._*+\-/\\|~]*m+(?![\p{L}\p{N}])/giu,
  /(?<![\p{L}\p{N}])v[\s._*+\-/\\|~]+[ck][\s._*+\-/\\|~]+l(?![\p{L}\p{N}])/giu,
  /(?<![\p{L}\p{N}])l[\s._*+\-/\\|~]*[o0ôồ*@#][\s._*+\-/\\|~]*[nz](?![\p{L}\p{N}])/giu,
  /(?<![\p{L}\p{N}])c[\s._*+\-/\\|~]*[a4ăặ*@#][\s._*+\-/\\|~]*[ck](?![\p{L}\p{N}])/giu,
  /(?<![\p{L}\p{N}])f[\s._*+\-/\\|~]*[u*@#][\s._*+\-/\\|~]*c[\s._*+\-/\\|~]*k(?:er|ing)?(?![\p{L}\p{N}])/giu,
  /(?<![\p{L}\p{N}])s[\s._*+\-/\\|~]*h[\s._*+\-/\\|~]*[i1!*@#][\s._*+\-/\\|~]*t(?![\p{L}\p{N}])/giu,
  /(?<![\p{L}\p{N}])b[\s._*+\-/\\|~]*[i1!*@#][\s._*+\-/\\|~]*t[\s._*+\-/\\|~]*c[\s._*+\-/\\|~]*h(?![\p{L}\p{N}])/giu,
];

// Danh sách từ tiếng Việt bình thường có thể gần giống pattern obfuscated/leetspeak
const SAFE_EXACT_WORDS = new Set([
  "lon",
  "lớn",
  "lộn",
  "lởn",
  "lơn",
  "các",
  "cạc",
  "cách",
  "củ",
  "cũ",
  "cụ",
  "bùi",
  "buổi",
  "bưởi",
  "đeo",
  "đèo",
  "dẻo",
  "đủ",
  "dù",
  "dự",
  "dữ",
  "dài",
  "đại",
  "đãi",
  "đài",
  "phở",
  "phố",
  "chích",
  "nướng",
  "nung",
  "cắt",
  "cất",
  "class",
  "pass",
  "assassin",
  "skill",
]);

function stripInvisibleChars(raw) {
  return String(raw ?? "")
    .normalize("NFC")
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, "")
    .replace(/\r?\n+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function foldVietnamese(str) {
  return String(str ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase();
}

function normalizeLeetToken(token) {
  return foldVietnamese(token)
    .replace(/0/g, "o")
    .replace(/[1!|]/g, "i")
    .replace(/3/g, "e")
    .replace(/[4@]/g, "a")
    .replace(/[5$]/g, "s")
    .replace(/7/g, "t");
}

function collapseRepeats(str) {
  return str.replace(/(.)\1{2,}/g, "$1");
}

function collapseAllDoubleLetters(str) {
  return str.replace(/(.)\1+/g, "$1");
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildWordBoundaryRegex(phrase) {
  const escaped = escapeRegex(phrase).replace(/\s+/g, "\\s+");
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "giu");
}

async function getRemoteModerationConfig() {
  const now = Date.now();
  if (cachedRemoteConfig && now - remoteConfigLoadedAt < CONFIG_CACHE_TTL_MS) {
    return cachedRemoteConfig;
  }

  try {
    const row = await prisma.app_config.findUnique({
      where: { key: "chat_moderation_config" },
    });
    const val = row?.value && typeof row.value === "object" ? row.value : {};
    cachedRemoteConfig = {
      mode: val.mode === "block" ? "block" : "mask",
      maxMessageLength:
        Number.isInteger(val.maxMessageLength) &&
        val.maxMessageLength >= 50 &&
        val.maxMessageLength <= 500
          ? val.maxMessageLength
          : MAX_MESSAGE_LENGTH,
      extraBlockedPhrases: Array.isArray(val.extraBlockedPhrases)
        ? val.extraBlockedPhrases
            .filter((s) => typeof s === "string" && s.trim().length >= 2)
            .map((s) => foldVietnamese(s.trim()))
        : [],
      extraCensoredWords: Array.isArray(val.extraCensoredWords)
        ? val.extraCensoredWords
            .filter((s) => typeof s === "string" && s.trim().length >= 2)
            .map((s) => s.trim().toLowerCase())
        : [],
    };
  } catch {
    cachedRemoteConfig = cachedRemoteConfig ?? {
      mode: "mask",
      maxMessageLength: MAX_MESSAGE_LENGTH,
      extraBlockedPhrases: [],
      extraCensoredWords: [],
    };
  }
  remoteConfigLoadedAt = now;
  return cachedRemoteConfig;
}

function getOrCreatePlayerState(playerId, now = Date.now()) {
  let state = playerChatStates.get(playerId);
  if (!state) {
    state = {
      lastActivityAt: now,
      lastSentAt: 0,
      lastWorldSentAt: 0,
      recentSentTimestamps: [],
      recentWorldTimestamps: [],
      lastNormalizedText: "",
      identicalRepeatCount: 0,
      lastRepeatAt: 0,
      violationTimestamps: [],
      mutedUntil: 0,
    };
    playerChatStates.set(playerId, state);
  } else {
    state.lastActivityAt = now;
  }
  return state;
}

function recordViolationAndCheckMute(state, now) {
  state.violationTimestamps = state.violationTimestamps.filter(
    (ts) => now - ts <= VIOLATION_WINDOW_MS,
  );
  state.violationTimestamps.push(now);
  if (state.violationTimestamps.length >= VIOLATIONS_FOR_MUTE) {
    state.mutedUntil = now + AUTO_MUTE_MS;
    state.violationTimestamps = [];
    return true;
  }
  return false;
}

function buildFoldedIndexMap(original) {
  // Ánh xạ từng ký tự của chuỗi đã bỏ dấu sang chỉ số gốc để che đúng đoạn gốc
  const foldedChars = [];
  const startIdx = [];
  const endIdx = [];
  for (let i = 0; i < original.length; i++) {
    const ch = original[i];
    const folded = foldVietnamese(ch);
    for (let j = 0; j < folded.length; j++) {
      foldedChars.push(folded[j]);
      startIdx.push(i);
      endIdx.push(i + 1);
    }
  }
  return {
    foldedText: foldedChars.join(""),
    startIdx,
    endIdx,
  };
}

function mergeRanges(ranges) {
  if (ranges.length === 0) return [];
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const merged = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const [s, e] = sorted[i];
    const last = merged[merged.length - 1];
    if (s <= last[1]) {
      last[1] = Math.max(last[1], e);
    } else {
      merged.push([s, e]);
    }
  }
  return merged;
}

function applyMaskRanges(text, ranges) {
  const merged = mergeRanges(ranges);
  if (merged.length === 0) return text;
  let out = "";
  let cursor = 0;
  for (const [s, e] of merged) {
    out += text.slice(cursor, s);
    out += "***";
    cursor = e;
  }
  out += text.slice(cursor);
  return out;
}

/**
 * Kiểm tra & lọc nội dung văn bản thuần (không động tới rate-limit/state — dùng cho test hoặc kiểm duyệt trực tiếp).
 */
export function evaluateChatText(rawText, remoteConfig = null) {
  const cfg = remoteConfig ?? {
    mode: "mask",
    maxMessageLength: MAX_MESSAGE_LENGTH,
    extraBlockedPhrases: [],
    extraCensoredWords: [],
  };

  const cleaned = stripInvisibleChars(rawText);
  if (!cleaned) {
    return {
      ok: false,
      action: "block",
      text: "",
      moderated: false,
      reason: "empty",
      warningMessage: "Tin nhắn không được để trống!",
    };
  }

  if (cleaned.length > cfg.maxMessageLength) {
    return {
      ok: false,
      action: "block",
      text: cleaned,
      moderated: false,
      reason: "too_long",
      warningMessage: `Tin nhắn tối đa ${cfg.maxMessageLength} ký tự!`,
    };
  }

  // 1. Chặn liên kết ngoài / quảng cáo web
  if (EXTERNAL_URL_REGEX.test(cleaned)) {
    return {
      ok: false,
      action: "block",
      text: cleaned,
      moderated: true,
      reason: "external_link",
      warningMessage:
        "Không được gửi đường dẫn/liên kết ngoài trong khung chat!",
    };
  }

  const lowerOriginal = cleaned.toLowerCase();
  const { foldedText, startIdx, endIdx } = buildFoldedIndexMap(cleaned);

  // 2. Chặn tuyệt đối các cụm cá cược / hack / lừa đảo / tự hại / thù ghét
  const allSeverePhrases = [
    ...SEVERE_BLOCK_PHRASES_FOLDED,
    ...(cfg.extraBlockedPhrases || []),
  ];
  for (const phrase of allSeverePhrases) {
    if (!phrase) continue;
    const rx = buildWordBoundaryRegex(phrase);
    if (rx.test(foldedText)) {
      return {
        ok: false,
        action: "block",
        text: cleaned,
        moderated: true,
        reason: "prohibited_content",
        warningMessage:
          "Tin nhắn chứa nội dung bị cấm (cá cược, gian lận hoặc ngôn từ vi phạm quy định cộng đồng)!",
      };
    }
  }

  // Kiểm tra token severe sau leetspeak
  const wordRegex = /[\p{L}\p{N}*@$!|]+/gu;
  for (const match of cleaned.matchAll(wordRegex)) {
    const rawTok = match[0];
    const lowerTok = rawTok.toLowerCase();
    if (SAFE_EXACT_WORDS.has(lowerTok)) continue;
    const leet = collapseRepeats(normalizeLeetToken(rawTok));
    if (SEVERE_BLOCK_TOKENS_FOLDED.has(leet)) {
      return {
        ok: false,
        action: "block",
        text: cleaned,
        moderated: true,
        reason: "severe_slur",
        warningMessage:
          "Tin nhắn chứa ngôn từ xúc phạm nghiêm trọng và đã bị hệ thống từ chối!",
      };
    }
  }

  // 3. Phát hiện từ ngữ thô tục / lách luật (Tier 2)
  const maskRanges = [];

  // 3a. Cụm từ có dấu tiếng Việt
  for (const phrase of ACCENTED_PHRASES) {
    const rx = buildWordBoundaryRegex(phrase);
    for (const m of lowerOriginal.matchAll(rx)) {
      maskRanges.push([m.index, m.index + m[0].length]);
    }
  }

  // 3b. Cụm từ không dấu đã kiểm duyệt an toàn
  for (const phrase of FOLDED_PHRASES) {
    const rx = buildWordBoundaryRegex(phrase);
    for (const m of foldedText.matchAll(rx)) {
      const origS = startIdx[m.index];
      const origE = endIdx[m.index + m[0].length - 1];
      const origSlice = lowerOriginal.slice(origS, origE);
      // Tránh bắt nhầm nếu có chữ "các", "buổi", "lớn", "lộn", "đeo", "dù", "đủ"
      if (
        /(?<![\p{L}\p{N}])(?:các|buổi|lớn|lộn|đeo|đèo|dẻo|đủ|dù)(?![\p{L}\p{N}])/iu.test(
          origSlice,
        )
      ) {
        continue;
      }
      maskRanges.push([origS, origE]);
    }
  }

  // 3c. Cụm lách luật bằng dấu chấm / gạch ngang / dấu sao (d.m, d.i.t, f*ck, v.c.l...)
  for (const rx of OBFUSCATED_PATTERNS) {
    rx.lastIndex = 0;
    for (const m of cleaned.matchAll(rx)) {
      const sliceLower = m[0].toLowerCase();
      if (SAFE_EXACT_WORDS.has(sliceLower)) continue;
      maskRanges.push([m.index, m.index + m[0].length]);
    }
  }

  // 3d. Từ đơn có dấu, viết tắt, leetspeak và danh sách bổ sung từ app_config
  const extraWordSet = new Set(cfg.extraCensoredWords || []);
  for (const match of cleaned.matchAll(wordRegex)) {
    const rawTok = match[0];
    const tokStart = match.index;
    const tokEnd = tokStart + rawTok.length;
    const lowerTok = rawTok.toLowerCase();

    if (SAFE_EXACT_WORDS.has(lowerTok)) continue;

    if (ACCENTED_TOKENS.has(lowerTok) || extraWordSet.has(lowerTok)) {
      maskRanges.push([tokStart, tokEnd]);
      continue;
    }

    const foldedTok = foldVietnamese(lowerTok);
    const leetCollapsed = collapseRepeats(normalizeLeetToken(rawTok));
    const leetSqueezed = collapseAllDoubleLetters(normalizeLeetToken(rawTok));

    // Nếu token gốc có dấu tiếng Việt nhưng KHÔNG nằm trong ACCENTED_TOKENS thì không ép sang FOLDED_TOKENS
    // (VD: "đề", "về", "cồ", "mở", "bồ", "chợ" không bị ghép nhầm vào từ viết tắt không dấu)
    const hasDiacritic = lowerTok !== foldedTok;
    if (!hasDiacritic) {
      if (
        FOLDED_TOKENS.has(foldedTok) ||
        FOLDED_TOKENS.has(leetCollapsed) ||
        (leetSqueezed.length >= 3 && FOLDED_TOKENS.has(leetSqueezed)) ||
        extraWordSet.has(foldedTok)
      ) {
        maskRanges.push([tokStart, tokEnd]);
        continue;
      }

      // Kiểm tra riêng leetspeak có số/ký tự đặc biệt cho lon/cac (l0n, c4c, l*n, c*c)
      const hasObfuscationChar = /[013457@$!*|]/.test(rawTok);
      if (
        hasObfuscationChar &&
        (leetCollapsed === "lon" ||
          leetCollapsed === "cac" ||
          leetCollapsed === "buoi" ||
          leetCollapsed === "dit")
      ) {
        maskRanges.push([tokStart, tokEnd]);
      }
    }
  }

  if (maskRanges.length > 0) {
    if (cfg.mode === "block") {
      return {
        ok: false,
        action: "block",
        text: cleaned,
        moderated: true,
        reason: "profanity",
        warningMessage:
          "Tin nhắn chứa ngôn từ không phù hợp. Vui lòng giữ giao tiếp văn minh!",
      };
    }

    const maskedText = applyMaskRanges(cleaned, maskRanges);
    return {
      ok: true,
      action: "mask",
      text: maskedText,
      moderated: true,
      reason: "profanity_masked",
      warningMessage:
        "Một số từ ngữ không phù hợp đã được hệ thống tự động ẩn đi.",
    };
  }

  return {
    ok: true,
    action: "allow",
    text: cleaned,
    moderated: false,
    reason: null,
    warningMessage: null,
  };
}

/**
 * Kiểm duyệt trọn gói cho 1 lần gửi tin nhắn (Rate limit + Auto-mute + Lọc ngôn ngữ).
 */
export async function moderateChatMessage({
  playerId,
  text = null,
  isSticker = false,
  channel = "direct",
}) {
  const now = Date.now();
  const state = getOrCreatePlayerState(playerId, now);
  const isWorld = channel === "world";

  // 1. Kiểm tra đang bị khóa chat tạm thời do vi phạm liên tiếp
  if (state.mutedUntil > now) {
    const retryAfterSec = Math.max(1, Math.ceil((state.mutedUntil - now) / 1000));
    return {
      ok: false,
      action: "muted",
      statusCode: 429,
      retryAfterSec,
      warningMessage: `Bạn tạm thời bị hạn chế chat do vi phạm quy tắc ngôn ngữ nhiều lần. Vui lòng thử lại sau ${retryAfterSec} giây.`,
    };
  }

  // 2. Chống spam tốc độ gửi (kênh Thế Giới giới hạn chặt hơn để chống flood)
  const minInterval = isWorld ? WORLD_MIN_INTERVAL_MS : MIN_INTERVAL_MS;
  const lastTs = isWorld ? state.lastWorldSentAt : state.lastSentAt;
  if (now - lastTs < minInterval) {
    return {
      ok: false,
      action: "rate_limited",
      statusCode: 429,
      retryAfterSec: isWorld ? 2 : 1,
      warningMessage: isWorld
        ? "Kênh Thế Giới cần giãn cách 1.5 giây giữa mỗi tin nhắn!"
        : "Bạn gửi tin nhắn quá nhanh, vui lòng chậm lại một chút!",
    };
  }

  state.recentSentTimestamps = state.recentSentTimestamps.filter(
    (ts) => now - ts <= RATE_WINDOW_MS,
  );
  if (state.recentSentTimestamps.length >= MAX_MESSAGES_PER_WINDOW) {
    return {
      ok: false,
      action: "rate_limited",
      statusCode: 429,
      retryAfterSec: 5,
      warningMessage: "Bạn đang gửi quá nhiều tin nhắn liên tục. Vui lòng đợi vài giây!",
    };
  }

  if (isWorld) {
    state.recentWorldTimestamps = state.recentWorldTimestamps.filter(
      (ts) => now - ts <= RATE_WINDOW_MS,
    );
    if (state.recentWorldTimestamps.length >= WORLD_MAX_MESSAGES_PER_WINDOW) {
      return {
        ok: false,
        action: "rate_limited",
        statusCode: 429,
        retryAfterSec: 8,
        warningMessage:
          "Bạn đang gửi quá nhanh ở kênh Thế Giới (tối đa 8 tin/30 giây). Vui lòng đợi vài giây!",
      };
    }
  }

  // Nếu là sticker thuần thì chỉ cần vượt qua mute + rate limit
  if (isSticker && !text) {
    state.lastSentAt = now;
    state.recentSentTimestamps.push(now);
    if (isWorld) {
      state.lastWorldSentAt = now;
      state.recentWorldTimestamps.push(now);
    }
    return {
      ok: true,
      action: "allow",
      text: null,
      moderated: false,
      warningMessage: null,
    };
  }

  const remoteConfig = await getRemoteModerationConfig();
  const evalResult = evaluateChatText(text, remoteConfig);

  if (!evalResult.ok) {
    if (evalResult.moderated) {
      const triggeredMute = recordViolationAndCheckMute(state, now);
      if (triggeredMute) {
        const retryAfterSec = Math.ceil(AUTO_MUTE_MS / 1000);
        return {
          ok: false,
          action: "muted",
          statusCode: 429,
          retryAfterSec,
          warningMessage: `Tin nhắn bị chặn. Bạn đã vi phạm nhiều lần liên tiếp nên bị tạm khóa chat ${retryAfterSec} giây!`,
        };
      }
    }
    return {
      ok: false,
      action: "block",
      statusCode: 400,
      warningMessage: evalResult.warningMessage,
    };
  }

  // 3. Chống spam lặp đi lặp lại cùng 1 nội dung
  const normalizedForRepeat = foldVietnamese(evalResult.text);
  if (
    normalizedForRepeat === state.lastNormalizedText &&
    now - state.lastRepeatAt <= REPEAT_WINDOW_MS
  ) {
    state.identicalRepeatCount += 1;
    if (state.identicalRepeatCount >= MAX_IDENTICAL_REPEATS) {
      return {
        ok: false,
        action: "rate_limited",
        statusCode: 429,
        retryAfterSec: 10,
        warningMessage: "Vui lòng không gửi lặp lại cùng một tin nhắn liên tục!",
      };
    }
  } else {
    state.lastNormalizedText = normalizedForRepeat;
    state.identicalRepeatCount = 0;
  }
  state.lastRepeatAt = now;

  // Nếu bị che từ ngữ thô tục -> vẫn ghi nhận vi phạm nhẹ để chặn spam chửi tục liên tục
  let notice = evalResult.warningMessage;
  if (evalResult.moderated) {
    const triggeredMute = recordViolationAndCheckMute(state, now);
    if (triggeredMute) {
      notice =
        "Một số từ ngữ không phù hợp đã bị ẩn. Do vi phạm nhiều lần, bạn sẽ tạm bị hạn chế chat trong 2 phút.";
    }
  }

  state.lastSentAt = now;
  state.recentSentTimestamps.push(now);
  if (isWorld) {
    state.lastWorldSentAt = now;
    state.recentWorldTimestamps.push(now);
  }

  return {
    ok: true,
    action: evalResult.action,
    text: evalResult.text,
    moderated: evalResult.moderated,
    warningMessage: notice,
  };
}

/**
 * Kiểm tra tên hiển thị (đăng ký / đổi tên): chặn mọi từ thô tục, cá cược, URL và ký tự ẩn.
 */
export function evaluateDisplayName(rawName, remoteConfig = null) {
  const cleaned = stripInvisibleChars(rawName);
  if (cleaned.length < 2) {
    return {
      ok: false,
      cleaned,
      warningMessage: "Tên hiển thị cần tối thiểu 2 ký tự hợp lệ!",
    };
  }
  if (cleaned.length > 24) {
    return {
      ok: false,
      cleaned,
      warningMessage: "Tên hiển thị tối đa 24 ký tự!",
    };
  }

  const evalResult = evaluateChatText(cleaned, remoteConfig);
  if (!evalResult.ok || evalResult.moderated) {
    return {
      ok: false,
      cleaned,
      warningMessage:
        "Tên hiển thị chứa ngôn từ không phù hợp hoặc liên kết bị cấm. Vui lòng chọn tên khác!",
    };
  }

  return {
    ok: true,
    cleaned,
    warningMessage: null,
  };
}

export async function validateDisplayName(rawName) {
  const remoteConfig = await getRemoteModerationConfig();
  return evaluateDisplayName(rawName, remoteConfig);
}
