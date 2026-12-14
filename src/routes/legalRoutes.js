import express from "express";
import { Router } from "express";
import { authLimiter } from "../middlewares/rateLimitMiddleware.js";
import * as authService from "../services/authenService.js";

const router = Router();
const APP_NAME = "Clash Of Turf";
const CONTACT_EMAIL = "dinhhoangloibt@gmail.com";

function escapeHtml(text) {
  return String(text ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderPage(title, bodyHtml) {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)} — ${APP_NAME}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #f6f4ef; color: #241c14; margin: 0; padding: 24px 16px; line-height: 1.6; }
    .card { max-width: 760px; margin: 0 auto; background: #ffffff; border: 1px solid #e4dccb; border-radius: 16px; padding: 28px; box-shadow: 0 6px 24px rgba(0,0,0,0.06); }
    h1 { margin-top: 0; color: #165c42; font-size: 1.75rem; }
    h2 { color: #2a4d3e; font-size: 1.15rem; margin-top: 24px; border-bottom: 1px solid #eee7d8; padding-bottom: 6px; }
    ul { padding-left: 20px; }
    .note { background: #fff8e6; border-left: 4px solid #e0a122; padding: 12px 16px; border-radius: 8px; margin: 16px 0; }
    .alert-ok { background: #e8f8ef; border-left: 4px solid #1e8e5a; padding: 12px 16px; border-radius: 8px; margin: 16px 0; color: #125436; }
    .alert-err { background: #fdecec; border-left: 4px solid #c93030; padding: 12px 16px; border-radius: 8px; margin: 16px 0; color: #7f1919; }
    label { display: block; font-weight: 600; margin-top: 14px; margin-bottom: 6px; }
    input[type="text"], input[type="password"] { width: 100%; box-sizing: border-box; padding: 11px 12px; border: 1px solid #cfc5b4; border-radius: 8px; font-size: 1rem; }
    .check-row { display: flex; gap: 10px; align-items: flex-start; margin-top: 16px; font-size: 0.95rem; }
    button { margin-top: 20px; background: #c93030; color: #fff; border: none; border-radius: 10px; padding: 12px 22px; font-size: 1rem; font-weight: 700; cursor: pointer; }
    button:hover { background: #a82424; }
    a { color: #165c42; font-weight: 600; }
    .footer { margin-top: 28px; font-size: 0.88rem; color: #6e6459; }
  </style>
</head>
<body>
  <div class="card">
    ${bodyHtml}
    <div class="footer">
      ${APP_NAME} · <a href="/privacy">Chính sách quyền riêng tư</a> · <a href="/delete-account">Xóa tài khoản</a>
    </div>
  </div>
</body>
</html>`;
}

router.get("/privacy", (_req, res) => {
  res.type("html").send(
    renderPage(
      "Chính sách quyền riêng tư",
      `
      <h1>Chính sách quyền riêng tư — ${APP_NAME}</h1>
      <p><strong>Cập nhật lần cuối:</strong> 2026</p>

      <h2>1. Dữ liệu chúng tôi thu thập</h2>
      <ul>
        <li><strong>Thông tin tài khoản:</strong> Tên đăng nhập, thông tin liên kết tài khoản (nếu có) và tên hiển thị trong game.</li>
        <li><strong>Dữ liệu tiến trình chơi:</strong> Hồ sơ người chơi, cấp độ, thứ hạng, vật phẩm/tài nguyên sở hữu, danh sách bạn bè và lịch sử trận đấu.</li>
        <li><strong>Tin nhắn cộng đồng & kiểm duyệt an toàn:</strong> Tin nhắn bạn gửi trong kênh Thế Giới, Tổ Đội và trò chuyện với bạn bè sẽ được lưu lại, tự động lọc/chặn ngôn từ vi phạm (cá cược, lừa đảo, liên kết ngoài, ngôn từ thô tục) và phục vụ xử lý báo cáo vi phạm / chặn người dùng.</li>
        <li><strong>Dữ liệu chúng tôi KHÔNG thu thập:</strong> Vị trí GPS, danh bạ điện thoại, ảnh/video cá nhân, micro hay thông tin thẻ ngân hàng/thanh toán.</li>
      </ul>

      <h2>2. Mục đích sử dụng</h2>
      <ul>
        <li>Lưu trữ tiến trình tài khoản để bạn có thể đăng nhập lại sau khi gỡ hoặc đổi thiết bị.</li>
        <li>Ghép trận trực tuyến, hiển thị bảng xếp hạng mùa giải, kết bạn, trò chuyện có kiểm duyệt ngôn ngữ và trao đổi vật phẩm trong Chợ phiên.</li>
        <li>Bảo mật tài khoản, phòng chống gian lận, ngăn chặn hành vi quấy rối/spam.</li>
      </ul>

      <h2>3. Chia sẻ dữ liệu & Bảo mật</h2>
      <p>Chúng tôi <strong>không bán</strong> và không chia sẻ dữ liệu cá nhân cho bên thứ ba phục vụ quảng cáo. Mọi kết nối giữa ứng dụng và máy chủ đều được mã hóa.</p>

      <h2>4. Quyền xóa tài khoản</h2>
      <p>Bạn có thể xóa vĩnh viễn tài khoản bất cứ lúc nào trực tiếp trong ứng dụng (<em>Cài đặt → Xóa tài khoản</em>) hoặc trực tuyến tại trang <a href="/delete-account">Yêu cầu xóa tài khoản</a>.</p>

      <h2>5. Liên hệ</h2>
      <p>Mọi thắc mắc về quyền riêng tư vui lòng liên hệ: <a href="mailto:${escapeHtml(CONTACT_EMAIL)}">${escapeHtml(CONTACT_EMAIL)}</a>.</p>
      `,
    ),
  );
});

function renderDeleteAccountPage({ status = null, message = "" } = {}) {
  const alertHtml =
    status === "ok"
      ? `<div class="alert-ok"><strong>Đã xóa tài khoản thành công!</strong> Tài khoản và dữ liệu cá nhân của bạn đã được xóa vĩnh viễn khỏi hệ thống.</div>`
      : status === "err"
        ? `<div class="alert-err">${escapeHtml(message)}</div>`
        : "";

  const formHtml =
    status === "ok"
      ? ""
      : `
      <form method="POST" action="/delete-account">
        <label for="username">Tên đăng nhập</label>
        <input id="username" name="username" type="text" required autocomplete="username" placeholder="Nhập tên đăng nhập của bạn" />

        <label for="password">Mật khẩu xác nhận</label>
        <input id="password" name="password" type="password" required autocomplete="current-password" placeholder="Nhập mật khẩu để xác nhận" />

        <label class="check-row">
          <input type="checkbox" name="confirm" value="yes" required />
          <span>Tôi hiểu rằng việc xóa tài khoản là <strong>vĩnh viễn và không thể khôi phục</strong>.</span>
        </label>

        <button type="submit">Xóa vĩnh viễn tài khoản</button>
      </form>`;

  return renderPage(
    "Xóa tài khoản",
    `
    <h1>Yêu cầu xóa tài khoản — ${APP_NAME}</h1>
    ${alertHtml}

    <div class="note">
      <strong>Lưu ý:</strong> Nếu bạn chỉ muốn gỡ game khỏi điện thoại mà vẫn muốn giữ lại tiến trình chơi cho lần tải sau, bạn <strong>không cần</strong> xóa tài khoản. Với tài khoản đăng nhập bằng Google, bạn có thể xóa trực tiếp trong game (<em>Cài đặt → Xóa tài khoản</em>) hoặc liên hệ <a href="mailto:${escapeHtml(CONTACT_EMAIL)}">${escapeHtml(CONTACT_EMAIL)}</a>.
    </div>

    <h2>Dữ liệu bị xóa khi xác nhận</h2>
    <ul>
      <li>Thông tin đăng nhập và toàn bộ phiên đăng nhập.</li>
      <li>Toàn bộ hồ sơ người chơi, tiến trình game, vật phẩm/tài nguyên đã sở hữu, danh sách bạn bè, hội thoại riêng và các giao dịch đang mở.</li>
    </ul>

    <h2>Dữ liệu ẩn danh giữ lại</h2>
    <ul>
      <li>Lịch sử trận đấu đã hoàn tất và tin nhắn cũ trong kênh chung được giữ dưới danh tính ẩn danh (<em>"Người chơi đã xóa"</em>, không gắn với danh tính cá nhân) để không làm sai lệch lịch sử thi đấu của đối thủ hoặc ngữ cảnh xử lý vi phạm.</li>
    </ul>

    ${formHtml}
    `,
  );
}

router.get("/delete-account", (_req, res) => {
  res.type("html").send(renderDeleteAccountPage());
});

router.post(
  "/delete-account",
  authLimiter,
  express.urlencoded({ extended: false, limit: "16kb" }),
  async (req, res) => {
    try {
      const { username, password, confirm } = req.body ?? {};
      if (confirm !== "yes") {
        return res
          .status(400)
          .type("html")
          .send(
            renderDeleteAccountPage({
              status: "err",
              message:
                "Bạn cần tick xác nhận hiểu rõ việc xóa tài khoản không thể hoàn tác.",
            }),
          );
      }

      await authService.deleteAccountByCredentials({ username, password });
      return res
        .status(200)
        .type("html")
        .send(renderDeleteAccountPage({ status: "ok" }));
    } catch (err) {
      return res
        .status(err.statusCode || 400)
        .type("html")
        .send(
          renderDeleteAccountPage({
            status: "err",
            message:
              err.message || "Không thể xóa tài khoản, vui lòng kiểm tra lại!",
          }),
        );
    }
  },
);

export default router;
