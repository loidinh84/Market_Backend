import express from "express";
import { Router } from "express";
import { authLimiter } from "../middlewares/rateLimitMiddleware.js";
import * as authService from "../services/authenService.js";

const router = Router();
const APP_NAME = "Clash Of Turf";
const CONTACT_EMAIL = process.env.CONTACT_EMAIL || "dinhhoangloibt@gmail.com";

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
    body { font-family: system-ui, -apple-system, sans-serif; background: #f6f4ef; color: #241c14; margin: 0; padding: 24px 16px; line-height: 1.65; }
    .card { max-width: 780px; margin: 0 auto; background: #ffffff; border: 1px solid #e4dccb; border-radius: 16px; padding: 28px; box-shadow: 0 6px 24px rgba(0,0,0,0.06); }
    h1 { margin-top: 0; color: #165c42; font-size: 1.7rem; }
    h2 { color: #2a4d3e; font-size: 1.12rem; margin-top: 24px; border-bottom: 1px solid #eee7d8; padding-bottom: 6px; }
    ul { padding-left: 20px; }
    li { margin-bottom: 6px; }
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
      ${APP_NAME} · <a href="/privacy">Chính sách quyền riêng tư</a> · <a href="/terms">Điều khoản &amp; Quy tắc cộng đồng</a> · <a href="/delete-account">Xóa tài khoản</a>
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

      <div class="note">
        <strong>Cam kết phi thương mại:</strong> ${APP_NAME} là trò chơi hoàn toàn <strong>miễn phí</strong>, <strong>không chứa quảng cáo</strong> và <strong>không có giao dịch nạp tiền thật / mua hàng trong ứng dụng (IAP)</strong>. Mọi tiền tệ và vật phẩm trong trò chơi chỉ là dữ liệu giải trí ảo, không có giá trị quy đổi ra tiền mặt hay hiện vật.
      </div>

      <h2>1. Dữ liệu chúng tôi thu thập</h2>
      <ul>
        <li><strong>Thông tin tài khoản:</strong> Tên đăng nhập, mật khẩu (được băm bảo mật), địa chỉ email hoặc mã định danh liên kết Google (nếu người chơi chọn đăng nhập Google), và tên hiển thị trong game.</li>
        <li><strong>Dữ liệu tiến trình chơi:</strong> Hồ sơ người chơi, cấp độ, điểm xếp hạng, nhân vật/trang phục/vật phẩm ảo sở hữu, danh sách bạn bè, cài đặt quyền riêng tư và lịch sử trận đấu.</li>
        <li><strong>Tin nhắn cộng đồng &amp; kiểm duyệt an toàn:</strong> Tin nhắn gửi trong kênh Thế Giới, Tổ Đội và trò chuyện bạn bè được lưu trữ và kiểm duyệt tự động nhằm chặn ngôn từ thô tục, lừa đảo, cá cược hoặc liên kết độc hại, đồng thời phục vụ xử lý báo cáo vi phạm / chặn người dùng.</li>
        <li><strong>Mã thiết bị nhận thông báo đẩy (tùy chọn):</strong> Nếu bạn cấp quyền thông báo trên thiết bị Android, ứng dụng có thể đồng bộ mã thông báo Firebase Cloud Messaging (FCM Device Token) để gửi thông báo sự kiện, lời mời kết bạn hoặc giao dịch trong game. Bạn có thể tắt thông báo bất kỳ lúc nào trong phần <em>Cài đặt</em> của ứng dụng hoặc cài đặt hệ điều hành.</li>
        <li><strong>Dữ liệu chúng tôi KHÔNG thu thập:</strong> Vị trí GPS, danh bạ điện thoại, ảnh/video/tệp cá nhân, micro, camera, mã nhận dạng quảng cáo (Advertising ID) hay bất kỳ thông tin thẻ ngân hàng/thanh toán nào.</li>
      </ul>

      <h2>2. Mục đích sử dụng</h2>
      <ul>
        <li>Lưu trữ và đồng bộ tiến trình tài khoản giữa các thiết bị.</li>
        <li>Vận hành ghép trận trực tuyến (1v1 &amp; 2v2), bảng xếp hạng mùa giải, kết bạn, trò chuyện có kiểm duyệt và trao đổi vật phẩm ảo.</li>
        <li>Gửi thông báo liên quan trực tiếp đến hoạt động trong game (khi người chơi cho phép).</li>
        <li>Bảo vệ an toàn tài khoản, chống gian lận và ngăn chặn quấy rối/spam.</li>
      </ul>

      <h2>3. Chia sẻ dữ liệu &amp; Bảo mật</h2>
      <p>Chúng tôi <strong>không bán</strong> và <strong>không chia sẻ</strong> dữ liệu cá nhân cho bên thứ ba phục vụ quảng cáo hoặc tiếp thị. Mọi kết nối giữa ứng dụng và máy chủ đều được mã hóa trong quá trình truyền tải (HTTPS / WSS).</p>

      <h2>4. Quyền riêng tư của trẻ em</h2>
      <p>${APP_NAME} hướng tới đối tượng người chơi từ <strong>13 tuổi trở lên</strong> và không cố ý thu thập dữ liệu cá nhân của trẻ em dưới 13 tuổi. Nếu bạn là phụ huynh và phát hiện trẻ dưới 13 tuổi đã tạo tài khoản, vui lòng liên hệ email bên dưới để chúng tôi xóa ngay lập tức.</p>

      <h2>5. Lưu trữ &amp; Quyền xóa tài khoản</h2>
      <p>Bạn có thể xóa vĩnh viễn tài khoản bất cứ lúc nào trực tiếp trong ứng dụng (<em>Cài đặt → Xóa tài khoản</em>) hoặc qua trang <a href="/delete-account">Yêu cầu xóa tài khoản</a>. Khi xác nhận xóa, toàn bộ thông tin tài khoản, email, liên kết Google, mã thông báo thiết bị (FCM token), cài đặt riêng tư, danh sách bạn bè và tiến trình chơi sẽ bị xóa hoặc ẩn danh vĩnh viễn.</p>

      <h2>6. Liên hệ</h2>
      <p>Mọi thắc mắc về quyền riêng tư hoặc yêu cầu hỗ trợ xóa dữ liệu vui lòng liên hệ: <a href="mailto:${escapeHtml(CONTACT_EMAIL)}">${escapeHtml(CONTACT_EMAIL)}</a>.</p>
      `,
    ),
  );
});

router.get("/terms", (_req, res) => {
  res.type("html").send(
    renderPage(
      "Điều khoản sử dụng & Quy tắc cộng đồng",
      `
      <h1>Điều khoản sử dụng &amp; Quy tắc cộng đồng — ${APP_NAME}</h1>
      <p><strong>Cập nhật lần cuối:</strong> 2026</p>

      <h2>1. Trò chơi miễn phí &amp; Vật phẩm ảo</h2>
      <ul>
        <li>${APP_NAME} được cung cấp hoàn toàn miễn phí, không bán vật phẩm bằng tiền thật và không tích hợp quảng cáo.</li>
        <li>Tất cả tiền tệ và vật phẩm trong trò chơi chỉ có giá trị sử dụng bên trong ứng dụng, không thể mua bán, quy đổi thành tiền mặt hoặc tài sản ngoài đời thực.</li>
      </ul>

      <h2>2. Quy tắc ứng xử cộng đồng (UGC)</h2>
      <p>Khi sử dụng tính năng đặt tên, trò chuyện (Thế Giới, Tổ Đội, Bạn Bè) và trao đổi vật phẩm ảo, người chơi cam kết KHÔNG:</p>
      <ul>
        <li>Sử dụng ngôn từ thù ghét, quấy rối, xúc phạm danh dự hoặc đe dọa người chơi khác.</li>
        <li>Quảng bá cá cược, đánh bạc, lừa đảo, nội dung 18+ hoặc phát tán đường dẫn độc hại.</li>
        <li>Lợi dụng lỗi hệ thống, phần mềm can thiệp hoặc phá trận làm ảnh hưởng trải nghiệm chung.</li>
      </ul>

      <h2>3. Kiểm duyệt, Chặn &amp; Báo cáo vi phạm</h2>
      <p>Ứng dụng trang bị bộ lọc ngôn từ tự động cùng các nút <strong>Chặn người chơi</strong> và <strong>Báo cáo vi phạm</strong> ngay trong khung trò chuyện và sau trận đấu. Tài khoản vi phạm có thể bị cảnh cáo, tạm tắt quyền trò chuyện hoặc khóa vĩnh viễn.</p>

      <h2>4. Liên hệ hỗ trợ</h2>
      <p>Mọi báo cáo vi phạm hoặc góp ý vui lòng gửi về: <a href="mailto:${escapeHtml(CONTACT_EMAIL)}">${escapeHtml(CONTACT_EMAIL)}</a>.</p>
      `,
    ),
  );
});

function renderDeleteAccountPage({ status = null, message = "" } = {}) {
  const alertHtml =
    status === "ok"
      ? `<div class="alert-ok"><strong>Đã xóa tài khoản thành công!</strong> Tài khoản, thông tin liên kết, mã thông báo thiết bị (FCM token) và dữ liệu cá nhân của bạn đã được xóa vĩnh viễn khỏi hệ thống.</div>`
      : status === "err"
        ? `<div class="alert-err">${escapeHtml(message)}</div>`
        : "";

  const formHtml =
    status === "ok"
      ? ""
      : `
      <h2>Cách 1 — Xóa ngay bằng Tên đăng nhập &amp; Mật khẩu</h2>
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
      </form>

      <h2>Cách 2 — Đối với tài khoản đăng nhập bằng Google (không có mật khẩu riêng)</h2>
      <ul>
        <li><strong>Xóa tức thì trong ứng dụng:</strong> Mở ${APP_NAME} → <em>Cài đặt → Xóa tài khoản</em> → nhập chữ <code>XOA</code> để xác nhận xóa ngay lập tức.</li>
        <li><strong>Xóa qua email (nếu bạn đã gỡ ứng dụng):</strong> Gửi email từ đúng địa chỉ Gmail đã liên kết tới <a href="mailto:${escapeHtml(CONTACT_EMAIL)}?subject=Yeu%20cau%20xoa%20tai%20khoan%20Clash%20Of%20Turf">${escapeHtml(CONTACT_EMAIL)}</a> kèm mã người chơi (nếu nhớ). Chúng tôi sẽ xác minh và xóa vĩnh viễn trong vòng <strong>7 ngày làm việc</strong>.</li>
      </ul>`;

  return renderPage(
    "Xóa tài khoản",
    `
    <h1>Yêu cầu xóa tài khoản — ${APP_NAME}</h1>
    ${alertHtml}

    <div class="note">
      <strong>Lưu ý:</strong> Nếu bạn chỉ muốn gỡ game khỏi điện thoại mà vẫn muốn giữ lại tiến trình chơi cho lần tải sau, bạn <strong>không cần</strong> xóa tài khoản.
    </div>

    <h2>Dữ liệu bị xóa khi xác nhận</h2>
    <ul>
      <li>Thông tin đăng nhập, email, liên kết Google và toàn bộ phiên đăng nhập.</li>
      <li>Mã thiết bị nhận thông báo đẩy (FCM token) và các thiết lập quyền riêng tư cá nhân.</li>
      <li>Toàn bộ hồ sơ người chơi, tiến trình game, vật phẩm/tài nguyên ảo đã sở hữu, danh sách bạn bè, hội thoại riêng và các giao dịch đang mở.</li>
    </ul>

    <h2>Dữ liệu ẩn danh giữ lại</h2>
    <ul>
      <li>Lịch sử trận đấu đã hoàn tất và tin nhắn cũ trong kênh chung được giữ dưới danh tính ẩn danh (<em>"Người chơi đã xóa"</em>, không gắn với bất kỳ danh tính cá nhân nào) để không làm sai lệch lịch sử thi đấu của đối thủ hoặc ngữ cảnh xử lý vi phạm.</li>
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
