const { collections } = require("../config/db");
const { ApiError } = require("./helpers");

function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function normalizeCouponCode(code) {
  return String(code || "").trim().toUpperCase();
}

function shapeCoupon(coupon) {
  if (!coupon) return null;
  return {
    ...coupon,
    _id: String(coupon._id),
    code: normalizeCouponCode(coupon.code),
    minSubtotal: Number(coupon.minSubtotal) || 0,
    maxDiscount:
      coupon.maxDiscount === null || coupon.maxDiscount === undefined
        ? null
        : Number(coupon.maxDiscount),
    expiresAt: coupon.expiresAt || null,
    usageLimit:
      coupon.usageLimit === null || coupon.usageLimit === undefined
        ? null
        : Number(coupon.usageLimit),
    usedCount: Number(coupon.usedCount) || 0,
    active: coupon.active !== false,
  };
}

// `subtotal` here is the amount payable before the coupon is applied
// (the sum of effective/flash item prices), not the regular-price sum.
function computeCouponDiscount(coupon, subtotal) {
  const base = round2(subtotal);
  let discount =
    coupon.type === "percent"
      ? (base * Number(coupon.value)) / 100
      : Number(coupon.value);
  if (coupon.maxDiscount !== null && coupon.maxDiscount !== undefined) {
    discount = Math.min(discount, Number(coupon.maxDiscount));
  }
  discount = Math.min(discount, base);
  discount = round2(Math.max(0, discount));
  if (discount > base) discount = base;
  return { discount, total: round2(base - discount) };
}

async function applyCoupon(code, subtotal) {
  const normalized = normalizeCouponCode(code);
  if (!normalized) throw new ApiError(400, "Coupon code is required.");
  const base = Number(subtotal);
  if (!Number.isFinite(base) || base < 0) {
    throw new ApiError(400, "A valid subtotal is required.");
  }

  const coupon = await collections.coupons().findOne({ code: normalized });
  if (!coupon) throw new ApiError(404, "Coupon code not found.");
  if (coupon.active === false) {
    throw new ApiError(400, "This coupon is no longer active.");
  }
  if (coupon.expiresAt && new Date(coupon.expiresAt) <= new Date()) {
    throw new ApiError(400, "This coupon has expired.");
  }
  if (
    coupon.usageLimit !== null &&
    coupon.usageLimit !== undefined &&
    (Number(coupon.usedCount) || 0) >= Number(coupon.usageLimit)
  ) {
    throw new ApiError(400, "This coupon has reached its usage limit.");
  }
  const minSubtotal = Number(coupon.minSubtotal) || 0;
  if (round2(base) < minSubtotal) {
    throw new ApiError(
      400,
      `This coupon requires a minimum subtotal of $${minSubtotal.toFixed(2)}.`,
    );
  }

  const { discount, total } = computeCouponDiscount(coupon, base);
  return {
    coupon: shapeCoupon(coupon),
    code: normalized,
    type: coupon.type,
    value: Number(coupon.value),
    discount,
    total,
  };
}

module.exports = {
  round2,
  normalizeCouponCode,
  shapeCoupon,
  computeCouponDiscount,
  applyCoupon,
};
