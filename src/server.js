require("dotenv").config();
const app = require("./app");
const { connectDB, ensureIndexes } = require("./config/db");

const PORT = process.env.PORT || 5000;

async function start() {
  try {
    await connectDB();
    await ensureIndexes();
    app.listen(PORT, () => {
      console.log(`PixelMart server running on port ${PORT}`);
    });
  } catch (err) {
    console.error("Failed to start server:", err.message);
    process.exit(1);
  }
}

start();
