const express = require("express");
const cors = require("cors");
const productsRouter = require("./routes/products");
const categoriesRouter = require("./routes/categories");
const reviewsRouter = require("./routes/reviews");
const usersRouter = require("./routes/users");
const sellersRouter = require("./routes/sellers");
const dashboardRouter = require("./routes/dashboard");
const aiRouter = require("./routes/ai");
const { ordersRouter, paymentsRouter, stripeWebhook } = require("./routes/orders");
const { notFound, errorHandler } = require("./middleware/error");

const app = express();

// CORS: allow the deployed client (+ localhost during development).
const allowedOrigins = (process.env.CLIENT_URL || "http://localhost:3000")
  .split(",")
  .map((o) => o.trim().replace(/\/$/, ""));
app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      const clean = origin.replace(/\/$/, "");
      if (allowedOrigins.includes(clean) || /^http:\/\/localhost:\d+$/.test(clean)) {
        return callback(null, true);
      }
      return callback(new Error(`CORS blocked for origin: ${origin}`));
    },
    credentials: true,
  })
);

// Stripe webhook needs the raw body — mount it before the JSON parser.
app.post("/api/orders/webhook", express.raw({ type: "application/json" }), stripeWebhook);

app.use(express.json({ limit: "2mb" }));

app.get("/", (req, res) => {
  res.json({ success: true, message: "PixelMart API is running.", version: "1.0.0" });
});
app.get("/api/health", (req, res) => {
  res.json({ success: true, status: "ok", time: new Date().toISOString() });
});

app.use("/api/products", productsRouter);
app.use("/api/categories", categoriesRouter);
app.use("/api/reviews", reviewsRouter);
app.use("/api/users", usersRouter);
app.use("/api/sellers", sellersRouter);
app.use("/api/orders", ordersRouter);
app.use("/api/payments", paymentsRouter);
app.use("/api/dashboard", dashboardRouter);
app.use("/api/ai", aiRouter);

app.use(notFound);
app.use(errorHandler);

module.exports = app;
