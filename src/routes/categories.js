const express = require("express");
const { collections } = require("../config/db");
const { verifyToken, verifyAdmin } = require("../middleware/auth");
const {
  ApiError,
  idFilter,
  slugify,
  requireFields,
} = require("../utils/helpers");

const router = express.Router();

router.get("/", async (req, res, next) => {
  try {
    const filter = req.query.all === "1" ? {} : { isActive: { $ne: false } };
    const categories = await collections
      .categories()
      .find(filter)
      .sort({ name: 1 })
      .toArray();

    const counts = await collections
      .products()
      .aggregate([
        { $match: { status: "approved" } },
        { $group: { _id: "$category", count: { $sum: 1 } } },
      ])
      .toArray();
    const countMap = Object.fromEntries(counts.map((c) => [c._id, c.count]));
    res.json({
      success: true,
      data: categories.map((c) => ({
        ...c,
        _id: String(c._id),
        productCount: countMap[c.name] || 0,
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.post("/", verifyToken, verifyAdmin, async (req, res, next) => {
  try {
    requireFields(req.body, ["name"]);
    const category = {
      name: String(req.body.name).trim(),
      slug: slugify(req.body.name),
      description: String(req.body.description || "").trim(),
      image: String(req.body.image || "").trim(),
      isActive: req.body.isActive !== false,
      createdAt: new Date(),
    };
    const result = await collections.categories().insertOne(category);
    res.status(201).json({
      success: true,
      message: "Category created.",
      data: { ...category, _id: String(result.insertedId) },
    });
  } catch (err) {
    if (err.code === 11000)
      return next(
        new ApiError(400, "A category with this name already exists."),
      );
    next(err);
  }
});

router.put("/:id", verifyToken, verifyAdmin, async (req, res, next) => {
  try {
    const fields = { updatedAt: new Date() };
    if (req.body.name) {
      fields.name = String(req.body.name).trim();
      fields.slug = slugify(req.body.name);
    }
    if (req.body.description !== undefined)
      fields.description = String(req.body.description).trim();
    if (req.body.image !== undefined)
      fields.image = String(req.body.image).trim();
    if (req.body.isActive !== undefined)
      fields.isActive = Boolean(req.body.isActive);
    const result = await collections
      .categories()
      .updateOne(idFilter(req.params.id), { $set: fields });
    if (!result.matchedCount) throw new ApiError(404, "Category not found.");
    res.json({ success: true, message: "Category updated." });
  } catch (err) {
    next(err);
  }
});

router.delete("/:id", verifyToken, verifyAdmin, async (req, res, next) => {
  try {
    const result = await collections
      .categories()
      .deleteOne(idFilter(req.params.id));
    if (!result.deletedCount) throw new ApiError(404, "Category not found.");
    res.json({ success: true, message: "Category deleted." });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
