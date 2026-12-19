const express = require("express");
const Stripe = require("stripe");
const { collections } = require("../config/db");
const { verifyToken, verifyAdmin } = require("../middleware/auth");
const {
  ApiError,
  idFilter,
  pagination,
  pageMeta,
  effectivePrice,
  escapeRegex,
} = require("../utils/helpers");

const router = express.Router();
const paymentsRouter = express.Router();

function getStripe() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key || key.includes("your_stripe")) return null;
  return new Stripe(key);
}

function shapeOrder(order) {
  return { ...order, _id: String(order._id), buyerId: String(order.buyerId) };
}

function shapePayment(p) {
  return {
    ...p,
    _id: String(p._id),
    orderId: String(p.orderId),
    buyerId: String(p.buyerId),
  };
}

async function markOrderPaid(order, session) {
  const transactionId =
    (typeof session.payment_intent === "string" && session.payment_intent) ||
    session.id;

  const claimed = await collections.orders().findOneAndUpdate(
    { ...idFilter(order._id), status: { $ne: "paid" } },
    {
      $set: {
        status: "paid",
        paymentStatus: "paid",
        transactionId,
        paidAt: new Date(),
        updatedAt: new Date(),
      },
    },
    { returnDocument: "after" },
  );
  if (!claimed) return collections.orders().findOne(idFilter(order._id));

  const existingPayment = await collections
    .payments()
    .findOne({ transactionId });
  if (!existingPayment) {
    await collections.payments().insertOne({
      orderId: String(order._id),
      buyerId: String(order.buyerId),
      buyerName: order.buyerName,
      buyerEmail: order.buyerEmail,
      gateway: "Stripe",
      transactionId,
      stripeSessionId: session.id,
      amount: order.total,
      currency: "USD",
      status: "paid",
      validation: {
        paymentStatus: session.payment_status,
        customerEmail: session.customer_details?.email || order.buyerEmail,
        mode: session.mode,
      },
      validatedAt: new Date(),
      createdAt: new Date(),
    });
  }

  await Promise.all(
    order.items.map((item) =>
      collections
        .products()
        .updateOne(idFilter(item.productId), { $inc: { totalSales: 1 } }),
    ),
  );

  return collections.orders().findOne(idFilter(order._id));
}

async function recordUnsuccessfulPayment(order, session, status) {
  const transactionId = session.id;
  const exists = await collections.payments().findOne({ transactionId });
  if (exists) return;
  await collections.payments().insertOne({
    orderId: String(order._id),
    buyerId: String(order.buyerId),
    buyerName: order.buyerName,
    buyerEmail: order.buyerEmail,
    gateway: "Stripe",
    transactionId,
    stripeSessionId: session.id,
    amount: order.total,
    currency: "USD",
    status,
    validation: {
      paymentStatus: session.payment_status,
      customerEmail: session.customer_details?.email || order.buyerEmail,
      mode: session.mode,
    },
    validatedAt: new Date(),
    createdAt: new Date(),
  });
}

router.post("/checkout", verifyToken, async (req, res, next) => {
  try {
    const productIds = Array.isArray(req.body.productIds)
      ? [...new Set(req.body.productIds.map(String))]
      : [];
    if (!productIds.length) throw new ApiError(400, "Your cart is empty.");

    const stripe = getStripe();
    if (!stripe) {
      throw new ApiError(
        503,
        "Payment gateway is not configured yet. Add STRIPE_SECRET_KEY to the server .env file.",
      );
    }

    const products = [];
    for (const id of productIds) {
      const product = await collections.products().findOne(idFilter(id));
      if (!product || product.status !== "approved") {
        throw new ApiError(
          400,
          "One of the products in your cart is no longer available.",
        );
      }
      if (String(product.sellerId) === req.user.id) {
        throw new ApiError(400, "You cannot purchase your own product.");
      }
      products.push(product);
    }

    const owned = await collections.orders().findOne({
      buyerId: req.user.id,
      status: "paid",
      "items.productId": { $in: productIds },
    });
    if (owned) {
      const ownedIds = owned.items.map((i) => String(i.productId));
      const dup = products.find((p) => ownedIds.includes(String(p._id)));
      if (dup)
        throw new ApiError(
          400,
          `You already own "${dup.name}". Find it in My Purchases.`,
        );
    }

    const items = products.map((p) => ({
      productId: String(p._id),
      name: p.name,
      thumbnail: p.thumbnail,
      category: p.category,
      sellerId: String(p.sellerId),
      sellerName: p.sellerName,
      regularPrice: Number(p.price),
      price: effectivePrice(p),
      quantity: 1,
    }));
    const subtotal = items.reduce((sum, i) => sum + i.regularPrice, 0);
    const total = items.reduce((sum, i) => sum + i.price, 0);
    const discount = Math.round((subtotal - total) * 100) / 100;

    const order = {
      buyerId: req.user.id,
      buyerName: req.user.name,
      buyerEmail: req.user.email,
      items,
      subtotal: Math.round(subtotal * 100) / 100,
      discount,
      total: Math.round(total * 100) / 100,
      status: "pending",
      paymentStatus: "unpaid",
      gateway: "Stripe",
      downloads: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const inserted = await collections.orders().insertOne(order);
    const orderId = String(inserted.insertedId);

    const clientUrl = (process.env.CLIENT_URL || "http://localhost:3000")
      .split(",")[0]
      .trim()
      .replace(/\/$/, "");
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      customer_email: req.user.email,
      line_items: items.map((item) => ({
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: Math.round(item.price * 100),
          product_data: {
            name: item.name,
            images: item.thumbnail ? [item.thumbnail] : [],
          },
        },
      })),
      metadata: { orderId, buyerId: req.user.id },
      success_url: `${clientUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${clientUrl}/payment/cancelled?order_id=${orderId}`,
    });

    await collections
      .orders()
      .updateOne(idFilter(orderId), { $set: { stripeSessionId: session.id } });

    res.json({ success: true, data: { orderId, url: session.url } });
  } catch (err) {
    next(err);
  }
});

router.post("/verify-payment", verifyToken, async (req, res, next) => {
  try {
    const sessionId = String(req.body.sessionId || "");
    if (!sessionId) throw new ApiError(400, "Missing Stripe session ID.");
    const stripe = getStripe();
    if (!stripe) throw new ApiError(503, "Payment gateway is not configured.");

    const session = await stripe.checkout.sessions.retrieve(sessionId);
    const orderId = session.metadata?.orderId;
    if (!orderId)
      throw new ApiError(
        400,
        "This payment session is not linked to an order.",
      );
    const order = await collections.orders().findOne(idFilter(orderId));
    if (!order) throw new ApiError(404, "Order not found.");
    if (String(order.buyerId) !== req.user.id && req.user.role !== "admin") {
      throw new ApiError(403, "This order does not belong to you.");
    }

    if (session.payment_status !== "paid") {
      if (order.status !== "paid") {
        await collections.orders().updateOne(idFilter(orderId), {
          $set: {
            status: "failed",
            paymentStatus: session.payment_status,
            updatedAt: new Date(),
          },
        });
        await recordUnsuccessfulPayment(order, session, "failed");
      }
      throw new ApiError(400, "Payment was not completed.");
    }

    const paidOrder = await markOrderPaid(order, session);
    res.json({
      success: true,
      message: "Payment verified.",
      data: shapeOrder(paidOrder),
    });
  } catch (err) {
    next(err);
  }
});

async function stripeWebhook(req, res) {
  const stripe = getStripe();
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!stripe || !secret) return res.status(503).json({ received: false });
  let event;
  try {
    event = stripe.webhooks.constructEvent(
      req.body,
      req.headers["stripe-signature"],
      secret,
    );
  } catch (err) {
    return res.status(400).send(`Webhook signature error: ${err.message}`);
  }
  try {
    if (event.type === "checkout.session.completed") {
      const session = event.data.object;
      const orderId = session.metadata?.orderId;
      if (orderId && session.payment_status === "paid") {
        const order = await collections.orders().findOne(idFilter(orderId));
        if (order) await markOrderPaid(order, session);
      }
    }
    res.json({ received: true });
  } catch (err) {
    console.error("Webhook handling failed:", err);
    res.status(500).json({ received: false });
  }
}

router.post("/:id/cancel", verifyToken, async (req, res, next) => {
  try {
    const order = await collections.orders().findOne(idFilter(req.params.id));
    if (!order) throw new ApiError(404, "Order not found.");
    if (String(order.buyerId) !== req.user.id) {
      throw new ApiError(403, "This order does not belong to you.");
    }
    if (order.status === "pending") {
      await collections.orders().updateOne(
        { ...idFilter(order._id), status: "pending" },
        {
          $set: {
            status: "cancelled",
            paymentStatus: "unpaid",
            updatedAt: new Date(),
          },
        },
      );
    }
    res.json({ success: true, message: "Order cancelled." });
  } catch (err) {
    next(err);
  }
});

router.get("/mine", verifyToken, async (req, res, next) => {
  try {
    const { page, limit, skip } = pagination(req, 10);
    const filter = { buyerId: req.user.id };
    const [data, total] = await Promise.all([
      collections
        .orders()
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .toArray(),
      collections.orders().countDocuments(filter),
    ]);
    res.json({
      success: true,
      data: data.map(shapeOrder),
      meta: pageMeta(total, page, limit),
    });
  } catch (err) {
    next(err);
  }
});

router.get("/admin/all", verifyToken, verifyAdmin, async (req, res, next) => {
  try {
    const { page, limit, skip } = pagination(req);
    const filter = {};
    if (req.query.status && req.query.status !== "all")
      filter.status = req.query.status;
    if (req.query.q) {
      const rx = new RegExp(escapeRegex(req.query.q.trim()), "i");
      filter.$or = [
        { buyerEmail: rx },
        { buyerName: rx },
        { transactionId: rx },
      ];
      // Partial Order ID search too, not only the exact full ID.
      filter.$or.push({
        $expr: {
          $regexMatch: {
            input: { $toString: "$_id" },
            regex: escapeRegex(req.query.q.trim()),
            options: "i",
          },
        },
      });
    }
    const [data, total] = await Promise.all([
      collections
        .orders()
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .toArray(),
      collections.orders().countDocuments(filter),
    ]);
    res.json({
      success: true,
      data: data.map(shapeOrder),
      meta: pageMeta(total, page, limit),
    });
  } catch (err) {
    next(err);
  }
});

router.get("/:id", verifyToken, async (req, res, next) => {
  try {
    const order = await collections.orders().findOne(idFilter(req.params.id));
    if (!order) throw new ApiError(404, "Order not found.");
    const isBuyer = String(order.buyerId) === req.user.id;
    const isSellerInOrder = order.items.some(
      (i) => String(i.sellerId) === req.user.id,
    );
    if (!isBuyer && !isSellerInOrder && req.user.role !== "admin") {
      throw new ApiError(403, "You do not have access to this order.");
    }
    if (isSellerInOrder && !isBuyer && req.user.role !== "admin") {
      const {
        buyerEmail,
        buyerId,
        transactionId,
        stripeSessionId,
        downloads,
        ...rest
      } = shapeOrder(order);
      return res.json({
        success: true,
        data: {
          ...rest,
          items: order.items.filter((i) => String(i.sellerId) === req.user.id),
        },
      });
    }
    res.json({ success: true, data: shapeOrder(order) });
  } catch (err) {
    next(err);
  }
});

router.get("/:id/download/:productId", verifyToken, async (req, res, next) => {
  try {
    const order = await collections.orders().findOne(idFilter(req.params.id));
    if (!order) throw new ApiError(404, "Order not found.");
    if (String(order.buyerId) !== req.user.id) {
      throw new ApiError(
        403,
        "You can only download products from your own orders.",
      );
    }
    if (order.status !== "paid")
      throw new ApiError(403, "This order has not been paid yet.");
    const item = order.items.find(
      (i) => String(i.productId) === String(req.params.productId),
    );
    if (!item)
      throw new ApiError(404, "This product is not part of the order.");
    const product = await collections
      .products()
      .findOne(idFilter(req.params.productId));
    if (!product)
      throw new ApiError(404, "Product file is no longer available.");

    const downloads = Array.isArray(order.downloads) ? order.downloads : [];
    const existing = downloads.find(
      (d) => String(d.productId) === String(req.params.productId),
    );
    if (existing) {
      existing.count = (existing.count || 0) + 1;
      existing.lastAccessedAt = new Date();
    } else {
      downloads.push({
        productId: String(req.params.productId),
        productName: item.name,
        count: 1,
        lastAccessedAt: new Date(),
      });
    }
    await collections
      .orders()
      .updateOne(idFilter(order._id), { $set: { downloads } });

    const isUrl = /^https?:\/\//i.test(product.fileKey);
    res.json({
      success: true,
      data: {
        productName: product.name,
        fileType: product.fileType,
        fileSize: product.fileSize,
        downloadUrl: isUrl ? product.fileKey : null,
        storageKey: isUrl ? null : product.fileKey,
      },
    });
  } catch (err) {
    next(err);
  }
});

paymentsRouter.get(
  "/admin/all",
  verifyToken,
  verifyAdmin,
  async (req, res, next) => {
    try {
      const { page, limit, skip } = pagination(req);
      const filter = {};
      if (req.query.status && req.query.status !== "all")
        filter.status = req.query.status;
      if (req.query.q) {
        const rx = new RegExp(escapeRegex(req.query.q.trim()), "i");
        filter.$or = [
          { transactionId: rx },
          { buyerEmail: rx },
          { stripeSessionId: rx },
        ];
      }
      const [data, total] = await Promise.all([
        collections
          .payments()
          .find(filter)
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit)
          .toArray(),
        collections.payments().countDocuments(filter),
      ]);
      res.json({
        success: true,
        data: data.map(shapePayment),
        meta: pageMeta(total, page, limit),
      });
    } catch (err) {
      next(err);
    }
  },
);

module.exports = { ordersRouter: router, paymentsRouter, stripeWebhook };
