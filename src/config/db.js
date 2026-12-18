const { MongoClient } = require("mongodb");

let client;
let db;

async function connectDB() {
  if (db) return db;
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error("MONGODB_URI is missing. Copy .env.example to .env and fill it in.");
  }
  client = new MongoClient(uri);
  await client.connect();
  db = client.db(process.env.DB_NAME || "pixelmart");
  console.log(`MongoDB connected: ${db.databaseName}`);
  return db;
}

function getDB() {
  if (!db) throw new Error("Database not connected yet");
  return db;
}

// Six domain collections (+ Better Auth's own user/session/account/verification).
// Wishlist lives as an embedded array on the user document, so the
// six-collection design stays unchanged.
const collections = {
  users: () => getDB().collection("user"),
  sessions: () => getDB().collection("session"),
  products: () => getDB().collection("products"),
  categories: () => getDB().collection("categories"),
  orders: () => getDB().collection("orders"),
  payments: () => getDB().collection("payments"),
  reviews: () => getDB().collection("reviews"),
  sellerApplications: () => getDB().collection("sellerApplications"),
};

async function ensureIndexes() {
  const c = collections;
  await Promise.all([
    c.products().createIndex({ status: 1, createdAt: -1 }),
    c.products().createIndex({ status: 1, category: 1 }),
    c.products().createIndex({ status: 1, totalSales: -1 }),
    c.products().createIndex({ sellerId: 1, status: 1 }),
    c.products().createIndex({ name: "text", description: "text", tags: "text" }),
    c.orders().createIndex({ buyerId: 1, createdAt: -1 }),
    c.orders().createIndex({ status: 1, createdAt: -1 }),
    c.orders().createIndex({ stripeSessionId: 1 }, { sparse: true }),
    c.payments().createIndex({ transactionId: 1 }, { sparse: true }),
    c.payments().createIndex({ status: 1, createdAt: -1 }),
    c.reviews().createIndex({ productId: 1, status: 1, createdAt: -1 }),
    c.reviews().createIndex({ buyerId: 1, productId: 1 }, { unique: true }),
    c.sellerApplications().createIndex({ userId: 1 }, { unique: true }),
    c.sellerApplications().createIndex({ status: 1, createdAt: -1 }),
    c.categories().createIndex({ slug: 1 }, { unique: true }),
    // The unique email index is owned by Better Auth (user_email_uidx).
    c.users().createIndex({ role: 1, status: 1 }),
  ]);
}

module.exports = { connectDB, getDB, collections, ensureIndexes };
