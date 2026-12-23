// Vercel serverless entry. Locally / on Render use `npm start` (src/server.js).
const app = require("../src/app");
const { connectDB } = require("../src/config/db");

// Cache the connection promise so warm invocations reuse the same
// MongoDB connection instead of reconnecting on every request.
// Indexes are NOT created here: they already exist in the database
// (created by the seed / local server start), and re-checking them on
// every cold start only makes the first request slower.
let ready = null;

module.exports = async (req, res) => {
  try {
    if (!ready) {
      ready = connectDB();
    }
    await ready;
  } catch (err) {
    ready = null;
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ success: false, message: `Database error: ${err.message}` }));
  }
  return app(req, res);
};
