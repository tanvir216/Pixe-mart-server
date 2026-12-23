const express = require("express");
const { collections } = require("../config/db");
const { verifyToken, verifyAdmin } = require("../middleware/auth");
const { ApiError, idFilter, requireFields } = require("../utils/helpers");

const router = express.Router();

function shapeQuestion(q) {
  return {
    ...q,
    _id: String(q._id),
    productId: String(q.productId),
    askedBy: String(q.askedBy),
    answer: q.answer || null,
    answeredBy: q.answeredBy ? String(q.answeredBy) : null,
    answererName: q.answererName || null,
    answeredAt: q.answeredAt || null,
  };
}

router.get("/product/:productId", async (req, res, next) => {
  try {
    const questions = await collections
      .questions()
      .find({ productId: String(req.params.productId) })
      .sort({ createdAt: -1 })
      .limit(200)
      .toArray();
    res.json({ success: true, data: questions.map(shapeQuestion) });
  } catch (err) {
    next(err);
  }
});

router.post("/", verifyToken, async (req, res, next) => {
  try {
    requireFields(req.body, ["productId", "question"]);
    const questionText = String(req.body.question).trim();
    if (questionText.length > 1000) {
      throw new ApiError(
        400,
        "Please keep your question under 1000 characters.",
      );
    }
    const product = await collections
      .products()
      .findOne(idFilter(req.body.productId));
    if (!product) throw new ApiError(404, "Product not found.");

    const question = {
      productId: String(product._id),
      question: questionText,
      askedBy: req.user.id,
      askerName: req.user.name,
      answer: null,
      answeredBy: null,
      answererName: null,
      createdAt: new Date(),
      answeredAt: null,
    };
    const result = await collections.questions().insertOne(question);
    res.status(201).json({
      success: true,
      message: "Question posted.",
      data: shapeQuestion({ ...question, _id: result.insertedId }),
    });
  } catch (err) {
    next(err);
  }
});

router.patch("/:id/answer", verifyToken, async (req, res, next) => {
  try {
    const answer = String(req.body.answer || "").trim();
    if (!answer) throw new ApiError(400, "An answer is required.");
    if (answer.length > 2000) {
      throw new ApiError(400, "Please keep your answer under 2000 characters.");
    }
    const question = await collections
      .questions()
      .findOne(idFilter(req.params.id));
    if (!question) throw new ApiError(404, "Question not found.");

    const product = await collections
      .products()
      .findOne(idFilter(question.productId));
    const isSeller =
      product && String(product.sellerId) === req.user.id;
    if (!isSeller && req.user.role !== "admin") {
      throw new ApiError(
        403,
        "Only the product's seller or an admin can answer this question.",
      );
    }

    const fields = {
      answer,
      answeredBy: req.user.id,
      answererName: req.user.name,
      answeredAt: new Date(),
    };
    await collections
      .questions()
      .updateOne(idFilter(req.params.id), { $set: fields });
    res.json({
      success: true,
      message: "Answer posted.",
      data: shapeQuestion({ ...question, ...fields }),
    });
  } catch (err) {
    next(err);
  }
});

router.delete("/:id", verifyToken, verifyAdmin, async (req, res, next) => {
  try {
    const result = await collections
      .questions()
      .deleteOne(idFilter(req.params.id));
    if (!result.deletedCount) throw new ApiError(404, "Question not found.");
    res.json({ success: true, message: "Question deleted." });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
