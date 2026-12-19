const app = require("../src/app");
const { connectDB, ensureIndexes } = require("../src/config/db");

let ready = null;

module.exports = async (req, res) => {
  try {
    if (!ready) {
      ready = (async () => {
        await connectDB();
        try {
          await ensureIndexes();
        } catch (indexErr) {
          console.error("ensureIndexes failed:", indexErr.message);
        }
      })();
    }
    await ready;
  } catch (err) {
    ready = null;
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json");
    return res.end(
      JSON.stringify({
        success: false,
        message: `Database error: ${err.message}`,
      }),
    );
  }
  return app(req, res);
};
