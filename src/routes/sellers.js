const express = require("express");
const { collections } = require("../config/db");
const { verifyToken, verifyAdmin } = require("../middleware/auth");
const { ApiError, idFilter, requireFields } = require("../utils/helpers");

const router = express.Router();

function shapeApplication(app) {
  return app
    ? { ...app, _id: String(app._id), userId: String(app.userId) }
    : null;
}

router.post("/apply", verifyToken, async (req, res, next) => {
  try {
    if (req.user.role === "seller")
      throw new ApiError(400, "You are already a seller.");
    if (req.user.role === "admin")
      throw new ApiError(400, "Admins cannot apply as sellers.");
    requireFields(req.body, ["storeName", "storeDescription"]);

    const existing = await collections
      .sellerApplications()
      .findOne({ userId: req.user.id });
    if (existing && existing.status === "pending") {
      throw new ApiError(
        400,
        "Your seller application is already pending review.",
      );
    }
    if (existing && existing.status === "approved") {
      throw new ApiError(
        400,
        "Your seller application has already been approved.",
      );
    }

    const application = {
      userId: req.user.id,
      name: req.user.name,
      email: req.user.email,
      image: req.user.image,
      storeName: String(req.body.storeName).trim(),
      storeDescription: String(req.body.storeDescription).trim(),
      portfolio: String(req.body.portfolio || "").trim(),
      experience: String(req.body.experience || "").trim(),
      productTypes: String(req.body.productTypes || "").trim(),
      status: "pending",
      adminNote: "",
      updatedAt: new Date(),
    };

    if (existing) {
      await collections
        .sellerApplications()
        .updateOne({ userId: req.user.id }, { $set: application });
    } else {
      application.createdAt = new Date();
      await collections.sellerApplications().insertOne(application);
    }
    res.status(201).json({
      success: true,
      message: "Seller application submitted. The admin will review it soon.",
      data: shapeApplication(application),
    });
  } catch (err) {
    next(err);
  }
});

router.get("/my-application", verifyToken, async (req, res, next) => {
  try {
    const application = await collections
      .sellerApplications()
      .findOne({ userId: req.user.id });
    res.json({ success: true, data: shapeApplication(application) });
  } catch (err) {
    next(err);
  }
});

router.get("/admin/all", verifyToken, verifyAdmin, async (req, res, next) => {
  try {
    const filter = {};
    if (req.query.status && req.query.status !== "all")
      filter.status = req.query.status;
    const applications = await collections
      .sellerApplications()
      .find(filter)
      .sort({ createdAt: -1 })
      .toArray();
    res.json({ success: true, data: applications.map(shapeApplication) });
  } catch (err) {
    next(err);
  }
});

router.patch(
  "/admin/:id/approve",
  verifyToken,
  verifyAdmin,
  async (req, res, next) => {
    try {
      const application = await collections
        .sellerApplications()
        .findOne(idFilter(req.params.id));
      if (!application) throw new ApiError(404, "Application not found.");
      if (application.status !== "pending") {
        throw new ApiError(400, "Only pending applications can be approved.");
      }
      await collections
        .sellerApplications()
        .updateOne(idFilter(req.params.id), {
          $set: { status: "approved", adminNote: "", updatedAt: new Date() },
        });
      await collections.users().updateOne(idFilter(application.userId), {
        $set: {
          role: "seller",
          storeName: application.storeName,
          storeDescription: application.storeDescription,
          updatedAt: new Date(),
        },
      });
      res.json({
        success: true,
        message: "Seller approved. The user is now a Seller.",
      });
    } catch (err) {
      next(err);
    }
  },
);

router.patch(
  "/admin/:id/reject",
  verifyToken,
  verifyAdmin,
  async (req, res, next) => {
    try {
      const application = await collections
        .sellerApplications()
        .findOne(idFilter(req.params.id));
      if (!application) throw new ApiError(404, "Application not found.");
      await collections
        .sellerApplications()
        .updateOne(idFilter(req.params.id), {
          $set: {
            status: "rejected",
            adminNote: String(req.body.note || "").trim(),
            updatedAt: new Date(),
          },
        });
      res.json({ success: true, message: "Seller application rejected." });
    } catch (err) {
      next(err);
    }
  },
);

module.exports = router;
