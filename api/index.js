// Vercel serverless entry. Locally / on Render use `npm start` (src/server.js).
const app = require("../src/app");
const { connectDB, ensureIndexes } = require("../src/config/db");

let ready = null;

module.exports = async (req, res) => {
  try {
    if (!ready) {
      ready = connectDB().then(() => ensureIndexes());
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
