import { z } from "zod";
import * as marketService from "../services/marketService.js";

const ASSET_TYPES = ["Item", "Gold", "Rau"];

const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  mine: z.enum(["true", "false"]).optional(),
});

const listingParamsSchema = z.object({
  listingId: z.string().regex(/^\d+$/, "Mã sạp hàng không hợp lệ!"),
});

const createListingSchema = z
  .object({
    giveType: z.enum(ASSET_TYPES),
    giveItemId: z.string().trim().min(1).nullable().optional(),
    giveAmount: z.number().int().min(1).max(1000000),
    receiveType: z.enum(ASSET_TYPES),
    receiveItemId: z.string().trim().min(1).nullable().optional(),
    receiveAmount: z.number().int().min(1).max(1000000),
  })
  .superRefine((data, ctx) => {
    if (data.giveType === "Item" && !data.giveItemId) {
      ctx.addIssue({
        code: "custom",
        path: ["giveItemId"],
        message: "Vui lòng chọn vật phẩm rao bán!",
      });
    }
    if (data.receiveType === "Item" && !data.receiveItemId) {
      ctx.addIssue({
        code: "custom",
        path: ["receiveItemId"],
        message: "Vui lòng chọn vật phẩm muốn nhận!",
      });
    }
  });

export async function getListings(req, res) {
  const { page, limit, mine } = listQuerySchema.parse(req.query);
  const data = await marketService.listOpenListings({
    viewerPlayerId: req.user.id,
    onlyMine: mine === "true",
    page,
    limit,
  });
  res.status(200).json({ success: true, data });
}

export async function createListing(req, res) {
  const body = createListingSchema.parse(req.body);
  const data = await marketService.createListing({
    sellerId: req.user.id,
    ...body,
  });
  res.status(201).json({ success: true, data });
}

export async function cancelListing(req, res) {
  const { listingId } = listingParamsSchema.parse(req.params);
  const data = await marketService.cancelListing({
    listingId,
    sellerId: req.user.id,
  });
  res.status(200).json({ success: true, data });
}

export async function buyListing(req, res) {
  const { listingId } = listingParamsSchema.parse(req.params);
  const data = await marketService.buyListing({
    listingId,
    buyerId: req.user.id,
  });
  res.status(200).json({ success: true, data });
}
