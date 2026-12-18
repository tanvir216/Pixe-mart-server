const express = require("express");
const { collections } = require("../config/db");
const { verifyToken, verifyAdmin } = require("../middleware/auth");
const {
  ApiError,
  idFilter,
  pagination,
  pageMeta,
  publicUser,
  publicProduct,
  escapeRegex,
} = require("../utils/helpers");

const router = express.Router();
const ROLES = ["admin", "seller", "buyer"];

// Current user (role/status always read fresh from MongoDB).
router.get("/me", verifyToken, async (req, res, next) => {
  try {
    res.json({ success: true, data: publicUser(req.user.raw) });
  } catch (err) {
    next(err);
  }
});

// Update permitted profile fields only. Role/status can never be self-edited.
router.put("/me", verifyToken, async (req, res, next) => {
  try {
    const allowed = ["name", "image", "phone", "bio"];
    if (req.user.role === "seller") allowed.push("storeName", "storeDescription");
    const fields = { updatedAt: new Date() };
    for (const key of allowed) {
      if (req.body[key] !== undefined) fields[key] = String(req.body[key]).trim();
    }
    await collections.users().updateOne(idFilter(req.user.id), { $set: fields });
    const updated = await collections.users().findOne(idFilter(req.user.id));
    res.json({ success: true, message: "Profile updated.", data: publicUser(updated) });
  } catch (err) {
    next(err);
  }
});

// ---- Wishlist (optional feature; embedded array on the user document) ----
router.get("/me/wishlist", verifyToken, async (req, res, next) => {
  try {
    const ids = Array.isArray(req.user.raw.wishlist) ? req.user.raw.wishlist.map(String) : [];
    const products = [];
    for (const id of ids) {
      const product = await collections.products().findOne(idFilter(id));
      if (product && product.status === "approved") products.push(publicProduct(product));
    }
    res.json({ success: true, data: products });
  } catch (err) {
    next(err);
  }
});

router.post("/me/wishlist/:productId", verifyToken, async (req, res, next) => {
  try {
    const product = await collections.products().findOne(idFilter(req.params.productId));
    if (!product || product.status !== "approved") throw new ApiError(404, "Product not found.");
    // $addToSet prevents duplicate wishlist entries.
    await collections
      .users()
      .updateOne(idFilter(req.user.id), { $addToSet: { wishlist: String(product._id) } });
    res.json({ success: true, message: "Added to wishlist." });
  } catch (err) {
    next(err);
  }
});

router.delete("/me/wishlist/:productId", verifyToken, async (req, res, next) => {
  try {
    await collections
      .users()
      .updateOne(idFilter(req.user.id), { $pull: { wishlist: String(req.params.productId) } });
    res.json({ success: true, message: "Removed from wishlist." });
  } catch (err) {
    next(err);
  }
});

// Public seller profile + approved listings.
router.get("/seller/:id", async (req, res, next) => {
  try {
    const user = await collections.users().findOne(idFilter(req.params.id));
    if (!user || user.role !== "seller") throw new ApiError(404, "Seller not found.");
    const products = await collections
      .products()
      .find({ sellerId: String(user._id), status: "approved" })
      .sort({ createdAt: -1 })
      .toArray();
    res.json({
      success: true,
      data: {
        sellerId: String(user._id),
        name: user.storeName || user.name,
        ownerName: user.name,
        image: user.image || "",
        bio: user.storeDescription || user.bio || "",
        productCount: products.length,
        totalSales: products.reduce((sum, p) => sum + (p.totalSales || 0), 0),
        joinedAt: user.createdAt || null,
      },
      products: products.map(publicProduct),
    });
  } catch (err) {
    next(err);
  }
});

// ---- Admin user management ----
router.get("/admin/all", verifyToken, verifyAdmin, async (req, res, next) => {
  try {
    const { page, limit, skip } = pagination(req);
    const filter = {};
    if (req.query.role && req.query.role !== "all") filter.role = req.query.role;
    if (req.query.status && req.query.status !== "all") filter.status = req.query.status;
    if (req.query.q) {
      const rx = new RegExp(escapeRegex(req.query.q.trim()), "i");
      filter.$or = [{ name: rx }, { email: rx }];
    }
    const [data, total] = await Promise.all([
      collections.users().find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
      collections.users().countDocuments(filter),
    ]);
    res.json({ success: true, data: data.map(publicUser), meta: pageMeta(total, page, limit) });
  } catch (err) {
    next(err);
  }
});

async function guardLastAdmin(targetUser, action) {
  if (targetUser.role !== "admin") return;
  const activeAdmins = await collections
    .users()
    .countDocuments({ role: "admin", status: { $ne: "blocked" } });
  if (activeAdmins <= 1) {
    throw new ApiError(400, `Cannot ${action} the only active admin account.`);
  }
}

router.patch("/admin/:id/role", verifyToken, verifyAdmin, async (req, res, next) => {
  try {
    const role = String(req.body.role || "");
    if (!ROLES.includes(role)) throw new ApiError(400, `Role must be one of: ${ROLES.join(", ")}`);
    const target = await collections.users().findOne(idFilter(req.params.id));
    if (!target) throw new ApiError(404, "User not found.");
    if (role !== "admin") await guardLastAdmin(target, "demote");
    await collections
      .users()
      .updateOne(idFilter(req.params.id), { $set: { role, updatedAt: new Date() } });
    res.json({ success: true, message: `Role updated to ${role}.` });
  } catch (err) {
    next(err);
  }
});

router.patch("/admin/:id/block", verifyToken, verifyAdmin, async (req, res, next) => {
  try {
    if (String(req.params.id) === req.user.id) {
      throw new ApiError(400, "You cannot block your own account.");
    }
    const target = await collections.users().findOne(idFilter(req.params.id));
    if (!target) throw new ApiError(404, "User not found.");
    await guardLastAdmin(target, "block");
    await collections
      .users()
      .updateOne(idFilter(req.params.id), { $set: { status: "blocked", updatedAt: new Date() } });
    // Kill live sessions so the block takes effect immediately.
    const { toObjectId } = require("../utils/helpers");
    const oid = toObjectId(req.params.id);
    await collections.sessions().deleteMany({
      $or: [{ userId: String(req.params.id) }, ...(oid ? [{ userId: oid }] : [])],
    });
    res.json({ success: true, message: "User blocked." });
  } catch (err) {
    next(err);
  }
});

router.patch("/admin/:id/unblock", verifyToken, verifyAdmin, async (req, res, next) => {
  try {
    const result = await collections
      .users()
      .updateOne(idFilter(req.params.id), { $set: { status: "active", updatedAt: new Date() } });
    if (!result.matchedCount) throw new ApiError(404, "User not found.");
    res.json({ success: true, message: "User unblocked." });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
