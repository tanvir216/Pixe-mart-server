const express = require("express");
const { collections } = require("../config/db");
const { verifyToken, verifyAdmin, verifySeller } = require("../middleware/auth");

const router = express.Router();
const COMMISSION_RATE = 0.1; // platform keeps 10%, seller earns 90%

function lastSixMonths() {
  const months = [];
  const now = new Date();
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months.push({
      key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`,
      label: d.toLocaleString("en-US", { month: "short" }),
      sales: 0,
      revenue: 0,
      earnings: 0,
      users: 0,
    });
  }
  return months;
}

function shapeOrder(o) {
  return { ...o, _id: String(o._id), buyerId: String(o.buyerId) };
}

// ---------------- Buyer overview ----------------
router.get("/buyer", verifyToken, async (req, res, next) => {
  try {
    const buyerId = req.user.id;
    const [stats] = await collections
      .orders()
      .aggregate([
        { $match: { buyerId, status: "paid" } },
        {
          $group: {
            _id: null,
            totalPurchases: { $sum: 1 },
            totalSpent: { $sum: "$total" },
            downloadableProducts: { $sum: { $size: "$items" } },
          },
        },
      ])
      .toArray();
    const totalReviews = await collections.reviews().countDocuments({ buyerId });
    const recentPurchases = await collections
      .orders()
      .find({ buyerId })
      .sort({ createdAt: -1 })
      .limit(5)
      .toArray();
    const recentDownloads = recentPurchases
      .flatMap((o) =>
        (o.downloads || []).map((d) => ({ ...d, orderId: String(o._id) }))
      )
      .sort((a, b) => new Date(b.lastAccessedAt) - new Date(a.lastAccessedAt))
      .slice(0, 5);

    res.json({
      success: true,
      data: {
        totalPurchases: stats?.totalPurchases || 0,
        totalSpent: Math.round((stats?.totalSpent || 0) * 100) / 100,
        downloadableProducts: stats?.downloadableProducts || 0,
        totalReviews,
        recentPurchases: recentPurchases.map(shapeOrder),
        recentDownloads,
      },
    });
  } catch (err) {
    next(err);
  }
});

// ---------------- Seller overview / sales / earnings ----------------
async function sellerSalesItems(sellerId) {
  const orders = await collections
    .orders()
    .find({ status: "paid", "items.sellerId": sellerId })
    .sort({ createdAt: -1 })
    .toArray();
  const items = [];
  for (const order of orders) {
    for (const item of order.items) {
      if (String(item.sellerId) !== sellerId) continue;
      const gross = Number(item.price) || 0;
      items.push({
        orderId: String(order._id),
        productId: String(item.productId),
        productName: item.name,
        thumbnail: item.thumbnail,
        buyerName: order.buyerName,
        buyerEmail: order.buyerEmail,
        purchaseDate: order.paidAt || order.createdAt,
        quantity: 1,
        grossSale: gross,
        commission: Math.round(gross * COMMISSION_RATE * 100) / 100,
        netEarnings: Math.round(gross * (1 - COMMISSION_RATE) * 100) / 100,
      });
    }
  }
  return items;
}

router.get("/seller", verifyToken, verifySeller, async (req, res, next) => {
  try {
    const sellerId = req.user.id;
    const [productStats] = await collections
      .products()
      .aggregate([
        { $match: { sellerId } },
        {
          $group: {
            _id: null,
            totalProducts: { $sum: 1 },
            approved: { $sum: { $cond: [{ $eq: ["$status", "approved"] }, 1, 0] } },
            pending: { $sum: { $cond: [{ $eq: ["$status", "pending"] }, 1, 0] } },
            rejected: { $sum: { $cond: [{ $eq: ["$status", "rejected"] }, 1, 0] } },
            archived: { $sum: { $cond: [{ $eq: ["$status", "archived"] }, 1, 0] } },
            avgRating: { $avg: "$ratingAvg" },
          },
        },
      ])
      .toArray();

    const sales = await sellerSalesItems(sellerId);
    const gross = sales.reduce((s, i) => s + i.grossSale, 0);
    const commission = gross * COMMISSION_RATE;
    const net = gross - commission;

    const months = lastSixMonths();
    for (const sale of sales) {
      const d = new Date(sale.purchaseDate);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      const bucket = months.find((m) => m.key === key);
      if (bucket) {
        bucket.sales += 1;
        bucket.revenue += sale.grossSale;
        bucket.earnings += sale.netEarnings;
      }
    }

    const bestSelling = await collections
      .products()
      .find({ sellerId })
      .sort({ totalSales: -1 })
      .limit(5)
      .toArray();

    res.json({
      success: true,
      data: {
        totalProducts: productStats?.totalProducts || 0,
        approvedProducts: productStats?.approved || 0,
        pendingProducts: productStats?.pending || 0,
        rejectedProducts: productStats?.rejected || 0,
        archivedProducts: productStats?.archived || 0,
        averageRating: productStats?.avgRating
          ? Math.round(productStats.avgRating * 10) / 10
          : 0,
        totalSales: sales.length,
        grossSales: Math.round(gross * 100) / 100,
        commission: Math.round(commission * 100) / 100,
        netEarnings: Math.round(net * 100) / 100,
        monthly: months,
        bestSelling: bestSelling.map((p) => ({
          _id: String(p._id),
          name: p.name,
          thumbnail: p.thumbnail,
          price: p.price,
          discountPrice: p.discountPrice,
          totalSales: p.totalSales || 0,
          ratingAvg: p.ratingAvg || 0,
          status: p.status,
        })),
        recentSales: sales.slice(0, 5),
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get("/seller/sales", verifyToken, verifySeller, async (req, res, next) => {
  try {
    const sales = await sellerSalesItems(req.user.id);
    res.json({ success: true, data: sales });
  } catch (err) {
    next(err);
  }
});

router.get("/seller/earnings", verifyToken, verifySeller, async (req, res, next) => {
  try {
    const sales = await sellerSalesItems(req.user.id);
    const gross = sales.reduce((s, i) => s + i.grossSale, 0);
    const months = lastSixMonths();
    for (const sale of sales) {
      const d = new Date(sale.purchaseDate);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      const bucket = months.find((m) => m.key === key);
      if (bucket) {
        bucket.revenue += sale.grossSale;
        bucket.earnings += sale.netEarnings;
        bucket.sales += 1;
      }
    }
    res.json({
      success: true,
      data: {
        commissionRate: COMMISSION_RATE,
        totalGross: Math.round(gross * 100) / 100,
        totalCommission: Math.round(gross * COMMISSION_RATE * 100) / 100,
        totalNet: Math.round(gross * (1 - COMMISSION_RATE) * 100) / 100,
        monthly: months,
        history: sales,
      },
    });
  } catch (err) {
    next(err);
  }
});

// ---------------- Admin overview ----------------
router.get("/admin", verifyToken, verifyAdmin, async (req, res, next) => {
  try {
    const [userStats] = await collections
      .users()
      .aggregate([
        {
          $group: {
            _id: null,
            totalUsers: { $sum: 1 },
            totalSellers: { $sum: { $cond: [{ $eq: ["$role", "seller"] }, 1, 0] } },
            totalBuyers: { $sum: { $cond: [{ $eq: ["$role", "buyer"] }, 1, 0] } },
            blocked: { $sum: { $cond: [{ $eq: ["$status", "blocked"] }, 1, 0] } },
          },
        },
      ])
      .toArray();

    const [productStats] = await collections
      .products()
      .aggregate([
        {
          $group: {
            _id: null,
            totalProducts: { $sum: 1 },
            pendingApprovals: { $sum: { $cond: [{ $eq: ["$status", "pending"] }, 1, 0] } },
            approved: { $sum: { $cond: [{ $eq: ["$status", "approved"] }, 1, 0] } },
          },
        },
      ])
      .toArray();

    const [orderStats] = await collections
      .orders()
      .aggregate([
        { $match: { status: "paid" } },
        { $group: { _id: null, totalOrders: { $sum: 1 }, grossRevenue: { $sum: "$total" } } },
      ])
      .toArray();
    const totalOrdersAll = await collections.orders().countDocuments({});
    const pendingSellerApplications = await collections
      .sellerApplications()
      .countDocuments({ status: "pending" });

    // Monthly revenue + registrations (aggregation pipeline).
    const months = lastSixMonths();
    const monthlyOrders = await collections
      .orders()
      .aggregate([
        { $match: { status: "paid" } },
        {
          $group: {
            _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
            revenue: { $sum: "$total" },
            sales: { $sum: 1 },
          },
        },
      ])
      .toArray();
    for (const row of monthlyOrders) {
      const bucket = months.find((m) => m.key === row._id);
      if (bucket) {
        bucket.revenue = Math.round(row.revenue * 100) / 100;
        bucket.sales = row.sales;
      }
    }
    const monthlyUsers = await collections
      .users()
      .aggregate([
        {
          $group: {
            _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
            users: { $sum: 1 },
          },
        },
      ])
      .toArray();
    for (const row of monthlyUsers) {
      const bucket = months.find((m) => m.key === row._id);
      if (bucket) bucket.users = row.users;
    }

    const categoryDistribution = await collections
      .products()
      .aggregate([
        { $match: { status: "approved" } },
        { $group: { _id: "$category", value: { $sum: 1 } } },
        { $sort: { value: -1 } },
      ])
      .toArray();

    const recentOrders = await collections
      .orders()
      .find({})
      .sort({ createdAt: -1 })
      .limit(5)
      .toArray();

    res.json({
      success: true,
      data: {
        totalUsers: userStats?.totalUsers || 0,
        totalSellers: userStats?.totalSellers || 0,
        totalBuyers: userStats?.totalBuyers || 0,
        blockedUsers: userStats?.blocked || 0,
        totalProducts: productStats?.totalProducts || 0,
        approvedProducts: productStats?.approved || 0,
        pendingApprovals: productStats?.pendingApprovals || 0,
        pendingSellerApplications,
        totalOrders: totalOrdersAll,
        paidOrders: orderStats?.totalOrders || 0,
        grossRevenue: Math.round((orderStats?.grossRevenue || 0) * 100) / 100,
        platformCommission: Math.round((orderStats?.grossRevenue || 0) * COMMISSION_RATE * 100) / 100,
        monthly: months,
        categoryDistribution: categoryDistribution.map((c) => ({ name: c._id, value: c.value })),
        recentOrders: recentOrders.map(shapeOrder),
      },
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
