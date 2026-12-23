const express = require("express");
const { collections } = require("../config/db");
const { verifyToken, verifyAdmin } = require("../middleware/auth");
const { ApiError, idFilter } = require("../utils/helpers");
const {
  applyCoupon,
  normalizeCouponCode,
  shapeCoupon,
} = require("../utils/coupons");

const router = express.Router();

function optionalNumber(value, field, { min, integer = false } = {}) {
  if (value === undefined || value === null || value === "") return null;
  const num = Number(value);
  if (!Number.isFinite(num)) {
    throw new ApiError(400, `${field} must be a number.`);
  }
  if (integer && !Number.isInteger(num)) {
    throw new ApiError(400, `${field} must be a whole number.`);
  }
  if (min !== undefined && num < min) {
    throw new ApiError(400, `${field} must be at least ${min}.`);
  }
  return num;
}

router.post("/validate", verifyToken, async (req, res, next) => {
  try {
    const { code, type, value, discount, total } = await applyCoupon(
      req.body.code,
      req.body.subtotal,
    );
    res.json({
      success: true,
      data: { code, type, value, discount, total },
    });
  } catch (err) {
    next(err);
  }
});

router.get("/admin/all", verifyToken, verifyAdmin, async (req, res, next) => {
  try {
    const coupons = await collections
      .coupons()
      .find({})
      .sort({ createdAt: -1 })
      .toArray();
    res.json({ success: true, data: coupons.map(shapeCoupon) });
  } catch (err) {
    next(err);
  }
});

router.post("/admin", verifyToken, verifyAdmin, async (req, res, next) => {
  try {
    const code = normalizeCouponCode(req.body.code);
    if (!code) throw new ApiError(400, "Coupon code is required.");
    if (!/^[A-Z0-9][A-Z0-9_-]{0,49}$/.test(code)) {
      throw new ApiError(
        400,
        "Coupon code may only contain letters, numbers, hyphens and underscores.",
      );
    }
    const type = String(req.body.type || "").trim();
    if (!["percent", "fixed"].includes(type)) {
      throw new ApiError(400, 'Coupon type must be "percent" or "fixed".');
    }
    const value = Number(req.body.value);
    if (!Number.isFinite(value) || value <= 0) {
      throw new ApiError(400, "Coupon value must be greater than 0.");
    }
    if (type === "percent" && value > 100) {
      throw new ApiError(400, "Percentage coupon value cannot exceed 100.");
    }
    const minSubtotal =
      optionalNumber(req.body.minSubtotal, "Minimum subtotal", { min: 0 }) ??
      0;
    const maxDiscount = optionalNumber(req.body.maxDiscount, "Max discount", {
      min: 0.01,
    });
    const usageLimit = optionalNumber(req.body.usageLimit, "Usage limit", {
      min: 1,
      integer: true,
    });

    let expiresAt = null;
    if (req.body.expiresAt) {
      expiresAt = new Date(req.body.expiresAt);
      if (Number.isNaN(expiresAt.getTime())) {
        throw new ApiError(400, "Expiry date is not a valid date.");
      }
    }

    const existing = await collections.coupons().findOne({ code });
    if (existing) {
      throw new ApiError(400, "A coupon with this code already exists.");
    }

    const coupon = {
      code,
      type,
      value,
      minSubtotal,
      maxDiscount,
      expiresAt,
      usageLimit,
      usedCount: 0,
      active:
        req.body.active === undefined
          ? true
          : req.body.active === true || req.body.active === "true",
      createdAt: new Date(),
    };
    const result = await collections.coupons().insertOne(coupon);
    res.status(201).json({
      success: true,
      message: "Coupon created.",
      data: shapeCoupon({ ...coupon, _id: result.insertedId }),
    });
  } catch (err) {
    if (err.code === 11000) {
      return next(
        new ApiError(400, "A coupon with this code already exists."),
      );
    }
    next(err);
  }
});

router.delete(
  "/admin/:id",
  verifyToken,
  verifyAdmin,
  async (req, res, next) => {
    try {
      const result = await collections
        .coupons()
        .deleteOne(idFilter(req.params.id));
      if (!result.deletedCount) throw new ApiError(404, "Coupon not found.");
      res.json({ success: true, message: "Coupon deleted." });
    } catch (err) {
      next(err);
    }
  },
);

module.exports = router;
