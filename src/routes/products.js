const express = require("express");
const { collections } = require("../config/db");
const {
  verifyToken,
  optionalAuth,
  verifyAdmin,
  verifySeller,
} = require("../middleware/auth");
const {
  ApiError,
  idFilter,
  pagination,
  pageMeta,
  slugify,
  publicProduct,
  escapeRegex,
  requireFields,
} = require("../utils/helpers");

const router = express.Router();

const SORTS = {
  "price-asc": { effectivePrice: 1 },
  "price-desc": { effectivePrice: -1 },
  recent: { createdAt: -1 },
  popular: { totalSales: -1, ratingAvg: -1 },
  rating: { ratingAvg: -1, ratingCount: -1 },
};

function buildMatch(query, { publicOnly = true } = {}) {
  const match = {};
  if (publicOnly) match.status = "approved";
  if (query.category && query.category !== "all")
    match.category = query.category;
  if (query.fileType && query.fileType !== "all")
    match.fileType = query.fileType;
  if (query.rating) match.ratingAvg = { $gte: Number(query.rating) || 0 };
  if (query.q) {
    const rx = new RegExp(escapeRegex(query.q.trim()), "i");
    match.$or = [
      { name: rx },
      { description: rx },
      { shortDescription: rx },
      { tags: rx },
      { sellerName: rx },
      { category: rx },
    ];
  }
  return match;
}

async function listProducts(req, match, opts = {}) {
  const { page, limit, skip } = pagination(req);
  const sort = SORTS[req.query.sort] || SORTS.recent;
  const priceMatch = {};
  if (req.query.minPrice) priceMatch.$gte = Number(req.query.minPrice);
  if (req.query.maxPrice) priceMatch.$lte = Number(req.query.maxPrice);

  const pipeline = [
    { $match: match },
    {
      $addFields: {
        effectivePrice: {
          $cond: [
            {
              $and: [
                { $gt: ["$flashPrice", 0] },
                { $lt: ["$flashPrice", "$price"] },
                { $gt: ["$flashEndsAt", new Date()] },
              ],
            },
            "$flashPrice",
            {
              $cond: [
                {
                  $and: [
                    { $gt: ["$discountPrice", 0] },
                    { $lt: ["$discountPrice", "$price"] },
                  ],
                },
                "$discountPrice",
                "$price",
              ],
            },
          ],
        },
      },
    },
  ];
  if (Object.keys(priceMatch).length)
    pipeline.push({ $match: { effectivePrice: priceMatch } });
  pipeline.push({
    $facet: {
      data: [{ $sort: sort }, { $skip: skip }, { $limit: limit }],
      total: [{ $count: "count" }],
    },
  });

  const [result] = await collections.products().aggregate(pipeline).toArray();
  const total = result.total[0]?.count || 0;
  return {
    data: result.data.map((p) => publicProduct(p, opts)),
    meta: pageMeta(total, page, limit),
  };
}

router.get("/", async (req, res, next) => {
  try {
    const { data, meta } = await listProducts(req, buildMatch(req.query));
    res.json({ success: true, data, meta });
  } catch (err) {
    next(err);
  }
});

router.get("/featured", async (req, res, next) => {
  try {
    const limit = Math.min(12, parseInt(req.query.limit, 10) || 6);
    const products = await collections
      .products()
      .find({ status: "approved" })
      .sort({ ratingAvg: -1, totalSales: -1, createdAt: -1 })
      .limit(limit)
      .toArray();
    res.json({ success: true, data: products.map(publicProduct) });
  } catch (err) {
    next(err);
  }
});

router.get("/flash-sale", async (req, res, next) => {
  try {
    const limit = Math.min(60, Math.max(1, parseInt(req.query.limit, 10) || 24));
    const products = await collections
      .products()
      .find({
        status: "approved",
        flashPrice: { $gt: 0 },
        flashEndsAt: { $gt: new Date() },
        $expr: { $lt: ["$flashPrice", "$price"] },
      })
      .sort({ flashEndsAt: 1 })
      .limit(limit)
      .toArray();
    res.json({ success: true, data: products.map(publicProduct) });
  } catch (err) {
    next(err);
  }
});

router.get("/trending", async (req, res, next) => {
  try {
    const limit = Math.min(12, parseInt(req.query.limit, 10) || 8);
    const products = await collections
      .products()
      .find({ status: "approved" })
      .sort({ totalSales: -1, ratingAvg: -1 })
      .limit(limit)
      .toArray();
    res.json({ success: true, data: products.map(publicProduct) });
  } catch (err) {
    next(err);
  }
});

router.get("/recent", async (req, res, next) => {
  try {
    const limit = Math.min(12, parseInt(req.query.limit, 10) || 8);
    const products = await collections
      .products()
      .find({ status: "approved" })
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();
    res.json({ success: true, data: products.map(publicProduct) });
  } catch (err) {
    next(err);
  }
});

router.get("/creators", async (req, res, next) => {
  try {
    const limit = Math.min(12, parseInt(req.query.limit, 10) || 6);
    const creators = await collections
      .products()
      .aggregate([
        { $match: { status: "approved" } },
        {
          $group: {
            _id: "$sellerId",
            sellerName: { $first: "$sellerName" },
            productCount: { $sum: 1 },
            totalSales: { $sum: "$totalSales" },
          },
        },
        { $sort: { productCount: -1, totalSales: -1 } },
        { $limit: limit },
      ])
      .toArray();

    const enriched = await Promise.all(
      creators.map(async (c) => {
        const user = await collections.users().findOne(idFilter(c._id));
        return {
          sellerId: String(c._id),
          name: user?.storeName || user?.name || c.sellerName || "Creator",
          image: user?.image || "",
          bio: user?.storeDescription || user?.bio || "",
          productCount: c.productCount,
          totalSales: c.totalSales || 0,
        };
      }),
    );
    res.json({ success: true, data: enriched });
  } catch (err) {
    next(err);
  }
});

router.get("/mine/list", verifyToken, verifySeller, async (req, res, next) => {
  try {
    const match = { sellerId: req.user.id };
    if (req.query.status && req.query.status !== "all")
      match.status = req.query.status;
    if (req.query.q) match.name = new RegExp(escapeRegex(req.query.q), "i");
    const { data, meta } = await listProducts(req, match, {
      includeFileKey: true,
    });
    res.json({ success: true, data, meta });
  } catch (err) {
    next(err);
  }
});

router.get("/admin/all", verifyToken, verifyAdmin, async (req, res, next) => {
  try {
    const match = buildMatch(req.query, { publicOnly: false });
    if (req.query.status && req.query.status !== "all")
      match.status = req.query.status;
    const { data, meta } = await listProducts(req, match);
    res.json({ success: true, data, meta });
  } catch (err) {
    next(err);
  }
});

router.get("/:id", optionalAuth, async (req, res, next) => {
  try {
    const product = await collections
      .products()
      .findOne(idFilter(req.params.id));
    if (!product) throw new ApiError(404, "Product not found.");
    const isOwner = req.user && String(product.sellerId) === req.user.id;
    const isAdmin = req.user && req.user.role === "admin";
    if (product.status !== "approved" && !isOwner && !isAdmin) {
      throw new ApiError(404, "Product not found.");
    }
    const related = await collections
      .products()
      .find({
        status: "approved",
        category: product.category,
        _id: { $ne: product._id },
      })
      .sort({ totalSales: -1 })
      .limit(4)
      .toArray();
    res.json({
      success: true,
      data: publicProduct(product, {
        includeFileKey: Boolean(isOwner || isAdmin),
      }),
      related: related.map(publicProduct),
    });
  } catch (err) {
    next(err);
  }
});

const ALLOWED_FILE_TYPES = [
  "ZIP",
  "PDF",
  "FIG",
  "PSD",
  "AI",
  "SKETCH",
  "XD",
  "EPUB",
  "MP4",
  "PNG",
  "SVG",
  "DOCX",
  "PPTX",
  "OTHER",
];

function validateProductBody(body) {
  requireFields(body, [
    "name",
    "category",
    "shortDescription",
    "description",
    "thumbnail",
    "fileKey",
    "price",
    "fileType",
    "fileSize",
  ]);
  const price = Number(body.price);
  if (!(price > 0)) throw new ApiError(400, "Price must be greater than 0.");
  const discountPrice = body.discountPrice ? Number(body.discountPrice) : 0;
  if (discountPrice < 0 || (discountPrice > 0 && discountPrice >= price)) {
    throw new ApiError(
      400,
      "Discount price must be lower than the regular price.",
    );
  }
  const fileType = String(body.fileType).toUpperCase();
  if (!ALLOWED_FILE_TYPES.includes(fileType)) {
    throw new ApiError(
      400,
      `File type must be one of: ${ALLOWED_FILE_TYPES.join(", ")}`,
    );
  }
  return { price, discountPrice, fileType };
}

function productFields(body, validated) {
  return {
    name: String(body.name).trim(),
    slug: slugify(body.name),
    category: String(body.category).trim(),
    shortDescription: String(body.shortDescription).trim(),
    description: String(body.description).trim(),
    thumbnail: String(body.thumbnail).trim(),
    previewImages: Array.isArray(body.previewImages)
      ? body.previewImages.filter(Boolean).map(String)
      : [],

    fileKey: String(body.fileKey).trim(),
    price: validated.price,
    discountPrice: validated.discountPrice,
    tags: Array.isArray(body.tags)
      ? body.tags.map((t) => String(t).trim()).filter(Boolean)
      : String(body.tags || "")
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
    fileType: validated.fileType,
    fileSize: String(body.fileSize).trim(),
    updatedAt: new Date(),
  };
}

router.post("/", verifyToken, verifySeller, async (req, res, next) => {
  try {
    const validated = validateProductBody(req.body);
    const category = await collections
      .categories()
      .findOne({ name: req.body.category, isActive: { $ne: false } });
    if (!category) throw new ApiError(400, "Please choose an active category.");

    const product = {
      ...productFields(req.body, validated),
      sellerId: req.user.id,
      sellerName: req.user.raw.storeName || req.user.name,
      sellerEmail: req.user.email,
      status: "pending",
      rejectionReason: "",
      flashPrice: null,
      flashEndsAt: null,
      totalSales: 0,
      ratingAvg: 0,
      ratingCount: 0,
      createdAt: new Date(),
    };
    const result = await collections.products().insertOne(product);
    res.status(201).json({
      success: true,
      message: "Product submitted for admin approval.",
      data: publicProduct({ ...product, _id: result.insertedId }),
    });
  } catch (err) {
    next(err);
  }
});

const IMPORTANT_FIELDS = [
  "name",
  "category",
  "description",
  "thumbnail",
  "fileKey",
  "price",
  "fileType",
];

router.put("/:id", verifyToken, verifySeller, async (req, res, next) => {
  try {
    const product = await collections
      .products()
      .findOne(idFilter(req.params.id));
    if (!product) throw new ApiError(404, "Product not found.");
    const isOwner = String(product.sellerId) === req.user.id;
    if (!isOwner && req.user.role !== "admin") {
      throw new ApiError(403, "You can only update your own products.");
    }
    const merged = { ...product, ...req.body };
    const validated = validateProductBody(merged);
    const fields = productFields(merged, validated);

    const importantChanged = IMPORTANT_FIELDS.some(
      (f) => String(req.body[f] ?? product[f]) !== String(product[f]),
    );
    if (
      isOwner &&
      req.user.role !== "admin" &&
      importantChanged &&
      ["approved", "rejected"].includes(product.status)
    ) {
      fields.status = "pending";
      fields.rejectionReason = "";
    }
    await collections
      .products()
      .updateOne(idFilter(req.params.id), { $set: fields });
    const updated = await collections
      .products()
      .findOne(idFilter(req.params.id));
    res.json({
      success: true,
      message: "Product updated.",
      data: publicProduct(updated),
    });
  } catch (err) {
    next(err);
  }
});

router.patch(
  "/:id/archive",
  verifyToken,
  verifySeller,
  async (req, res, next) => {
    try {
      const product = await collections
        .products()
        .findOne(idFilter(req.params.id));
      if (!product) throw new ApiError(404, "Product not found.");
      if (
        String(product.sellerId) !== req.user.id &&
        req.user.role !== "admin"
      ) {
        throw new ApiError(403, "You can only archive your own products.");
      }
      await collections
        .products()
        .updateOne(idFilter(req.params.id), {
          $set: { status: "archived", updatedAt: new Date() },
        });
      res.json({ success: true, message: "Product archived." });
    } catch (err) {
      next(err);
    }
  },
);

router.delete("/:id", verifyToken, verifySeller, async (req, res, next) => {
  try {
    const product = await collections
      .products()
      .findOne(idFilter(req.params.id));
    if (!product) throw new ApiError(404, "Product not found.");
    if (String(product.sellerId) !== req.user.id && req.user.role !== "admin") {
      throw new ApiError(403, "You can only delete your own products.");
    }

    if ((product.totalSales || 0) > 0) {
      await collections
        .products()
        .updateOne(idFilter(req.params.id), {
          $set: { status: "archived", updatedAt: new Date() },
        });
      return res.json({
        success: true,
        message:
          "This product has sales, so it was archived instead of deleted.",
      });
    }
    await collections.products().deleteOne(idFilter(req.params.id));
    res.json({ success: true, message: "Product deleted." });
  } catch (err) {
    next(err);
  }
});

router.patch(
  "/:id/approve",
  verifyToken,
  verifyAdmin,
  async (req, res, next) => {
    try {
      const result = await collections
        .products()
        .updateOne(idFilter(req.params.id), {
          $set: {
            status: "approved",
            rejectionReason: "",
            updatedAt: new Date(),
          },
        });
      if (!result.matchedCount) throw new ApiError(404, "Product not found.");
      res.json({ success: true, message: "Product approved." });
    } catch (err) {
      next(err);
    }
  },
);

router.patch(
  "/:id/reject",
  verifyToken,
  verifyAdmin,
  async (req, res, next) => {
    try {
      const reason = String(req.body.reason || "").trim();
      if (!reason) throw new ApiError(400, "A rejection reason is required.");
      const result = await collections
        .products()
        .updateOne(idFilter(req.params.id), {
          $set: {
            status: "rejected",
            rejectionReason: reason,
            updatedAt: new Date(),
          },
        });
      if (!result.matchedCount) throw new ApiError(404, "Product not found.");
      res.json({ success: true, message: "Product rejected." });
    } catch (err) {
      next(err);
    }
  },
);

router.patch(
  "/:id/flash",
  verifyToken,
  verifyAdmin,
  async (req, res, next) => {
    try {
      const product = await collections
        .products()
        .findOne(idFilter(req.params.id));
      if (!product) throw new ApiError(404, "Product not found.");

      const { flashPrice, flashEndsAt } = req.body || {};
      const clearing =
        flashPrice === null || flashPrice === 0 || flashPrice === "";
      if (flashPrice === undefined && flashEndsAt === undefined) {
        throw new ApiError(
          400,
          "Provide flashPrice and flashEndsAt, or set flashPrice to 0 to clear the flash sale.",
        );
      }

      let fields;
      if (clearing || (flashPrice === undefined && flashEndsAt === null)) {
        fields = { flashPrice: null, flashEndsAt: null, updatedAt: new Date() };
      } else {
        const price = Number(product.price) || 0;
        const parsedFlashPrice = Number(flashPrice);
        if (!Number.isFinite(parsedFlashPrice) || parsedFlashPrice <= 0) {
          throw new ApiError(400, "Flash price must be greater than 0.");
        }
        if (parsedFlashPrice >= price) {
          throw new ApiError(
            400,
            "Flash price must be lower than the regular price.",
          );
        }
        if (!flashEndsAt) {
          throw new ApiError(400, "Flash sale end time is required.");
        }
        const endsAt = new Date(flashEndsAt);
        if (Number.isNaN(endsAt.getTime())) {
          throw new ApiError(400, "Flash sale end time is not a valid date.");
        }
        if (endsAt <= new Date()) {
          throw new ApiError(
            400,
            "Flash sale end time must be in the future.",
          );
        }
        fields = {
          flashPrice: Math.round(parsedFlashPrice * 100) / 100,
          flashEndsAt: endsAt,
          updatedAt: new Date(),
        };
      }

      await collections
        .products()
        .updateOne(idFilter(req.params.id), { $set: fields });
      const updated = await collections
        .products()
        .findOne(idFilter(req.params.id));
      res.json({
        success: true,
        message:
          fields.flashPrice === null
            ? "Flash sale cleared."
            : "Flash sale updated.",
        data: publicProduct(updated),
      });
    } catch (err) {
      next(err);
    }
  },
);

module.exports = router;
