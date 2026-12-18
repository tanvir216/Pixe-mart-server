const express = require("express");
const { collections } = require("../config/db");
const {
  verifyToken,
  verifyAdmin,
  verifySeller,
} = require("../middleware/auth");
const {
  ApiError,
  idFilter,
  pagination,
  pageMeta,
  requireFields,
} = require("../utils/helpers");

const router = express.Router();

function shapeReview(r) {
  return {
    ...r,
    _id: String(r._id),
    productId: String(r.productId),
    buyerId: String(r.buyerId),
  };
}

async function refreshProductRating(productId) {
  const [agg] = await collections
    .reviews()
    .aggregate([
      { $match: { productId: String(productId), status: "active" } },
      { $group: { _id: null, avg: { $avg: "$rating" }, count: { $sum: 1 } } },
    ])
    .toArray();
  await collections.products().updateOne(idFilter(productId), {
    $set: {
      ratingAvg: agg ? Math.round(agg.avg * 10) / 10 : 0,
      ratingCount: agg ? agg.count : 0,
    },
  });
}

async function hasPurchased(buyerId, productId) {
  const order = await collections.orders().findOne({
    buyerId: String(buyerId),
    status: "paid",
    "items.productId": String(productId),
  });
  return Boolean(order);
}


router.get("/featured", async (req, res, next) => {
  try {
    const limit = Math.min(12, parseInt(req.query.limit, 10) || 6);
    const reviews = await collections
      .reviews()
      .find({ status: "active" })
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();
    res.json({ success: true, data: reviews.map(shapeReview) });
  } catch (err) {
    next(err);
  }
});

router.get("/product/:productId", async (req, res, next) => {
  try {
    const { page, limit, skip } = pagination(req, 10);
    const filter = {
      productId: String(req.params.productId),
      status: "active",
    };
    const [data, total] = await Promise.all([
      collections
        .reviews()
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .toArray(),
      collections.reviews().countDocuments(filter),
    ]);
    res.json({
      success: true,
      data: data.map(shapeReview),
      meta: pageMeta(total, page, limit),
    });
  } catch (err) {
    next(err);
  }
});

// Buyer: my reviews.
router.get("/mine", verifyToken, async (req, res, next) => {
  try {
    const reviews = await collections
      .reviews()
      .find({ buyerId: req.user.id })
      .sort({ createdAt: -1 })
      .toArray();
    res.json({ success: true, data: reviews.map(shapeReview) });
  } catch (err) {
    next(err);
  }
});

// Seller: reviews on own products (read-only), filter by product/rating.
router.get("/seller", verifyToken, verifySeller, async (req, res, next) => {
  try {
    const ownProducts = await collections
      .products()
      .find({ sellerId: req.user.id }, { projection: { _id: 1 } })
      .toArray();
    const ids = ownProducts.map((p) => String(p._id));
    const filter = { productId: { $in: ids }, status: "active" };
    if (req.query.productId) filter.productId = String(req.query.productId);
    if (req.query.rating) filter.rating = Number(req.query.rating);
    const reviews = await collections
      .reviews()
      .find(filter)
      .sort({ createdAt: -1 })
      .toArray();
    res.json({ success: true, data: reviews.map(shapeReview) });
  } catch (err) {
    next(err);
  }
});

// Admin: all reviews.
router.get("/admin/all", verifyToken, verifyAdmin, async (req, res, next) => {
  try {
    const { page, limit, skip } = pagination(req);
    const filter = {};
    if (req.query.status && req.query.status !== "all")
      filter.status = req.query.status;
    const [data, total] = await Promise.all([
      collections
        .reviews()
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .toArray(),
      collections.reviews().countDocuments(filter),
    ]);
    res.json({
      success: true,
      data: data.map(shapeReview),
      meta: pageMeta(total, page, limit),
    });
  } catch (err) {
    next(err);
  }
});

// Create: verified purchasers only, one per product, never own product.
router.post("/", verifyToken, async (req, res, next) => {
  try {
    requireFields(req.body, ["productId", "rating", "comment"]);
    const rating = Number(req.body.rating);
    if (!(rating >= 1 && rating <= 5))
      throw new ApiError(400, "Rating must be between 1 and 5.");

    const product = await collections
      .products()
      .findOne(idFilter(req.body.productId));
    if (!product) throw new ApiError(404, "Product not found.");
    if (String(product.sellerId) === req.user.id) {
      throw new ApiError(403, "Sellers cannot review their own products.");
    }
    if (!(await hasPurchased(req.user.id, product._id))) {
      throw new ApiError(
        403,
        "Only verified purchasers can review this product.",
      );
    }
    const existing = await collections.reviews().findOne({
      buyerId: req.user.id,
      productId: String(product._id),
    });
    if (existing)
      throw new ApiError(
        400,
        "You have already reviewed this product. You can update it instead.",
      );

    const review = {
      productId: String(product._id),
      productName: product.name,
      productThumbnail: product.thumbnail,
      buyerId: req.user.id,
      reviewerName: req.user.name,
      reviewerImage: req.user.image,
      rating,
      comment: String(req.body.comment).trim(),
      status: "active",
      moderationReason: "",
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const result = await collections.reviews().insertOne(review);
    await refreshProductRating(product._id);
    res.status(201).json({
      success: true,
      message: "Review published.",
      data: shapeReview({ ...review, _id: result.insertedId }),
    });
  } catch (err) {
    if (err.code === 11000)
      return next(new ApiError(400, "You have already reviewed this product."));
    next(err);
  }
});

router.put("/:id", verifyToken, async (req, res, next) => {
  try {
    const review = await collections.reviews().findOne(idFilter(req.params.id));
    if (!review) throw new ApiError(404, "Review not found.");
    if (String(review.buyerId) !== req.user.id) {
      throw new ApiError(403, "You can only update your own reviews.");
    }
    if (review.status === "removed") {
      throw new ApiError(
        400,
        "This review was removed by an admin and cannot be edited.",
      );
    }
    const fields = { updatedAt: new Date() };
    if (req.body.rating !== undefined) {
      const rating = Number(req.body.rating);
      if (!(rating >= 1 && rating <= 5))
        throw new ApiError(400, "Rating must be between 1 and 5.");
      fields.rating = rating;
    }
    if (req.body.comment !== undefined)
      fields.comment = String(req.body.comment).trim();
    await collections
      .reviews()
      .updateOne(idFilter(req.params.id), { $set: fields });
    await refreshProductRating(review.productId);
    res.json({ success: true, message: "Review updated." });
  } catch (err) {
    next(err);
  }
});

router.delete("/:id", verifyToken, async (req, res, next) => {
  try {
    const review = await collections.reviews().findOne(idFilter(req.params.id));
    if (!review) throw new ApiError(404, "Review not found.");
    const isOwner = String(review.buyerId) === req.user.id;
    const isAdmin = req.user.role === "admin";
    if (!isOwner && !isAdmin)
      throw new ApiError(403, "You can only delete your own reviews.");

    if (isAdmin && !isOwner) {
      const reason = String(req.body?.reason || "").trim();
      if (!reason)
        throw new ApiError(
          400,
          "A moderation reason is required to remove a review.",
        );
      await collections.reviews().updateOne(idFilter(req.params.id), {
        $set: {
          status: "removed",
          moderationReason: reason,
          updatedAt: new Date(),
        },
      });
    } else {
      await collections.reviews().deleteOne(idFilter(req.params.id));
    }
    await refreshProductRating(review.productId);
    res.json({ success: true, message: "Review removed." });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
