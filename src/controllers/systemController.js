import * as systemService from "../services/systemService.js";

export async function bootstrap(req, res) {
  const data = await systemService.getBootstrap();
  res.status(200).json({ success: true, data });
}
