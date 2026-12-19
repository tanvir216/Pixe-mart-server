const express = require("express");
const { collections } = require("../config/db");
const { ApiError, publicProduct, escapeRegex } = require("../utils/helpers");

const router = express.Router();

const rateBuckets = new Map();
function aiRateLimit(req, res, next) {
  const ip = req.ip || req.headers["x-forwarded-for"] || "unknown";
  const now = Date.now();
  const bucket = (rateBuckets.get(ip) || []).filter((t) => now - t < 60000);
  if (bucket.length >= 20) {
    return next(
      new ApiError(
        429,
        "Too many AI requests. Please wait a minute and try again.",
      ),
    );
  }
  bucket.push(now);
  rateBuckets.set(ip, bucket);
  next();
}

router.post("/recommend", aiRateLimit, async (req, res, next) => {
  try {
    const query = String(req.body.query || "").trim();
    if (!query)
      throw new ApiError(
        400,
        "Tell us what kind of digital product you are looking for.",
      );
    if (query.length > 500)
      throw new ApiError(400, "Please keep your request under 500 characters.");

    const words = query
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2);
    let candidates = [];
    if (words.length) {
      const rx = new RegExp(words.map(escapeRegex).join("|"), "i");
      candidates = await collections
        .products()
        .find({
          status: "approved",
          $or: [
            { name: rx },
            { description: rx },
            { shortDescription: rx },
            { tags: rx },
            { category: rx },
          ],
        })
        .sort({ totalSales: -1, ratingAvg: -1 })
        .limit(30)
        .toArray();
    }
    if (candidates.length < 6) {
      const extra = await collections
        .products()
        .find({ status: "approved" })
        .sort({ totalSales: -1, ratingAvg: -1 })
        .limit(30)
        .toArray();
      const seen = new Set(candidates.map((p) => String(p._id)));
      for (const p of extra) if (!seen.has(String(p._id))) candidates.push(p);
    }
    candidates = candidates.slice(0, 30);
    if (!candidates.length) {
      return res.json({
        success: true,
        data: [],
        source: "empty",
        message: "No products are available yet.",
      });
    }

    const fallback = () =>
      candidates.slice(0, 6).map((p) => ({
        product: publicProduct(p),
        reason: `Matches your search in ${p.category} with a ${p.ratingAvg || 0}/5 rating from ${p.ratingCount || 0} review(s).`,
      }));

    const apiKey = process.env.AI_API_KEY;
    if (!apiKey || apiKey.includes("your_ai")) {
      return res.json({
        success: true,
        data: fallback(),
        source: "smart-ranking",
        message:
          "AI key not configured on the server; showing best matches from marketplace data.",
      });
    }

    try {
      const baseUrl = (
        process.env.AI_BASE_URL || "https://api.openai.com/v1"
      ).replace(/\/$/, "");
      const model = process.env.AI_MODEL || "gpt-4o-mini";
      const catalog = candidates.map((p) => ({
        id: String(p._id),
        name: p.name,
        category: p.category,
        price: p.discountPrice > 0 ? p.discountPrice : p.price,
        rating: p.ratingAvg || 0,
        sales: p.totalSales || 0,
        tags: p.tags || [],
        summary: p.shortDescription,
      }));

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          temperature: 0.4,
          response_format: { type: "json_object" },
          messages: [
            {
              role: "system",
              content:
                'You are PixelMart\'s product recommendation assistant. Choose up to 6 products from the catalog that best match the user\'s request. Reply with JSON only: {"recommendations":[{"id":"product id","reason":"one short sentence"}]}. Only use ids from the catalog.',
            },
            {
              role: "user",
              content: `User request: ${query}\n\nCatalog:\n${JSON.stringify(catalog)}`,
            },
          ],
        }),
      });
      clearTimeout(timeout);

      if (!response.ok)
        throw new Error(`AI provider responded ${response.status}`);
      const payload = await response.json();
      const content = payload.choices?.[0]?.message?.content || "{}";
      const parsed = JSON.parse(content);
      const picks = Array.isArray(parsed.recommendations)
        ? parsed.recommendations
        : [];
      const byId = new Map(candidates.map((p) => [String(p._id), p]));
      const data = picks
        .filter((pick) => byId.has(String(pick.id)))
        .slice(0, 6)
        .map((pick) => ({
          product: publicProduct(byId.get(String(pick.id))),
          reason: String(pick.reason || "Recommended for your request."),
        }));

      if (!data.length)
        throw new Error("AI returned no usable recommendations");
      return res.json({ success: true, data, source: "ai" });
    } catch (aiErr) {
      console.error("AI recommendation failed, using fallback:", aiErr.message);
      return res.json({
        success: true,
        data: fallback(),
        source: "smart-ranking",
        message:
          "The AI service is busy right now; showing best matches from marketplace data.",
      });
    }
  } catch (err) {
    next(err);
  }
});

module.exports = router;
