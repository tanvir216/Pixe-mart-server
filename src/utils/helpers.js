const { ObjectId } = require("mongodb");

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function toObjectId(id) {
  return ObjectId.isValid(id) ? new ObjectId(id) : null;
}

// Match a document whose _id may be stored as ObjectId or string.
function idFilter(id) {
  const oid = toObjectId(id);
  return oid ? { $or: [{ _id: oid }, { _id: String(id) }] } : { _id: String(id) };
}

function pagination(req, defaultLimit = 12) {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(60, Math.max(1, parseInt(req.query.limit, 10) || defaultLimit));
  return { page, limit, skip: (page - 1) * limit };
}

function pageMeta(total, page, limit) {
  return { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) };
}

function slugify(text) {
  return String(text || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function effectivePrice(product) {
  const price = Number(product.price) || 0;
  const discount = Number(product.discountPrice) || 0;
  return discount > 0 && discount < price ? discount : price;
}

// Public product shape: never expose the private digital file key,
// except to the owning seller / admin who need it to edit the product.
function publicProduct(product, { includeFileKey = false } = {}) {
  if (!product) return null;
  const { fileKey, ...rest } = product;
  return {
    ...rest,
    ...(includeFileKey ? { fileKey } : {}),
    _id: String(product._id),
    effectivePrice: effectivePrice(product),
    ratingAvg: Number(product.ratingAvg) || 0,
    ratingCount: Number(product.ratingCount) || 0,
    totalSales: Number(product.totalSales) || 0,
  };
}

function publicUser(user) {
  if (!user) return null;
  return {
    _id: String(user._id),
    name: user.name || "",
    email: user.email || "",
    image: user.image || "",
    role: user.role || "buyer",
    status: user.status || "active",
    phone: user.phone || "",
    bio: user.bio || "",
    storeName: user.storeName || "",
    storeDescription: user.storeDescription || "",
    wishlist: Array.isArray(user.wishlist) ? user.wishlist.map(String) : [],
    createdAt: user.createdAt || null,
  };
}

function escapeRegex(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function requireFields(body, fields) {
  const missing = fields.filter(
    (f) => body[f] === undefined || body[f] === null || String(body[f]).trim() === ""
  );
  if (missing.length) {
    throw new ApiError(400, `Missing required field(s): ${missing.join(", ")}`);
  }
}

module.exports = {
  ApiError,
  toObjectId,
  idFilter,
  pagination,
  pageMeta,
  slugify,
  effectivePrice,
  publicProduct,
  publicUser,
  escapeRegex,
  requireFields,
};
