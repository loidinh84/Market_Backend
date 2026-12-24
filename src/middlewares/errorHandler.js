import { AppError } from "../utils/appError.js";

export function errorHandler(err, req, res, next) {
  if (err.name === "ZodError") {
    return res.status(400).json({
      success: false,
      message: "Dữ liệu không hợp lệ!",
      error: err.issues.map((issue) => ({
        field: issue.path.join("."),
        message: issue.message,
      })),
    });
  }

  if (err instanceof AppError) {
    return res.status(err.statusCode).json({
      success: false,
      message: err.message,
    });
  }

  if (err.code === "P2002") {
    return res.status(409).json({
      success: false,
      message: "Dữ liệu đã tồn tại",
    });
  }

  console.error("Unhandled Error: ", err);
  return res.status(500).json({
    success: false,
    message: "Hệ thống đang bận, vui lòng thử lại sau!",
  });
}

export default errorHandler;
