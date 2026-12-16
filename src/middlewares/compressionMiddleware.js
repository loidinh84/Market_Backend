import zlib from "zlib";

const MIN_COMPRESS_BYTES = 1024;
const COMPRESSIBLE_CONTENT_TYPE = /^(application\/json|text\/)/i;

/**
 * Middleware nén gzip nhẹ dùng sẵn `zlib` của Node.js (không cần thêm gói phụ thuộc),
 * giúp giảm ~70-80% dung lượng phản hồi JSON/HTML cho mạng di động.
 */
export function gzipCompression(req, res, next) {
  const acceptEncoding = String(req.headers["accept-encoding"] || "");
  if (!/\bgzip\b/i.test(acceptEncoding)) {
    next();
    return;
  }

  const originalSend = res.send.bind(res);

  res.send = function compressedSend(body) {
    if (
      res.headersSent ||
      res.statusCode === 204 ||
      res.statusCode === 304 ||
      res.getHeader("Content-Encoding") ||
      req.method === "HEAD" ||
      body === undefined ||
      body === null
    ) {
      return originalSend(body);
    }

    const contentType = String(res.getHeader("Content-Type") || "");
    if (contentType && !COMPRESSIBLE_CONTENT_TYPE.test(contentType)) {
      return originalSend(body);
    }

    const buffer = Buffer.isBuffer(body)
      ? body
      : typeof body === "string"
        ? Buffer.from(body, "utf8")
        : null;

    if (!buffer || buffer.length < MIN_COMPRESS_BYTES) {
      return originalSend(body);
    }

    try {
      const compressed = zlib.gzipSync(buffer, { level: zlib.constants.Z_BEST_SPEED });
      if (compressed.length >= buffer.length) {
        return originalSend(body);
      }
      res.setHeader("Content-Encoding", "gzip");
      res.setHeader("Vary", "Accept-Encoding");
      res.setHeader("Content-Length", String(compressed.length));
      return originalSend(compressed);
    } catch {
      return originalSend(body);
    }
  };

  next();
}
