function escapeHtml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function money(value) {
  return `$${(Number(value) || 0).toFixed(2)}`;
}

// Sends the order-confirmation email through Resend when RESEND_API_KEY is
// configured. Without a key this is a silent no-op, and it never throws:
// email problems must not affect the payment flow.
async function sendOrderPaidEmail(order) {
  try {
    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey || !order || !order.buyerEmail) return;

    const orderId = String(order._id);
    const items = Array.isArray(order.items) ? order.items : [];
    const itemLines = items.map(
      (item) => `- ${item.name} — ${money(item.price)}`,
    );
    const couponLine =
      Number(order.couponDiscount) > 0
        ? `Coupon ${order.couponCode || ""} discount: -${money(order.couponDiscount)}`
        : null;

    const text = [
      `Hi ${order.buyerName || "there"},`,
      "",
      "Thank you for your purchase on PixelMart. Your payment was successful.",
      "",
      `Order ID: ${orderId}`,
      "Items:",
      ...itemLines,
      ...(couponLine ? [couponLine] : []),
      `Total paid: ${money(order.total)}`,
      "",
      "You can download your products anytime from My Purchases on PixelMart.",
    ].join("\n");

    const html = [
      `<p>Hi ${escapeHtml(order.buyerName || "there")},</p>`,
      "<p>Thank you for your purchase on PixelMart. Your payment was successful.</p>",
      `<p><strong>Order ID:</strong> ${escapeHtml(orderId)}</p>`,
      "<ul>",
      ...items.map(
        (item) =>
          `<li>${escapeHtml(item.name)} — ${money(item.price)}</li>`,
      ),
      "</ul>",
      ...(couponLine ? [`<p>${escapeHtml(couponLine)}</p>`] : []),
      `<p><strong>Total paid: ${money(order.total)}</strong></p>`,
      "<p>You can download your products anytime from My Purchases on PixelMart.</p>",
    ].join("\n");

    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({
        from: process.env.EMAIL_FROM || "PixelMart <onboarding@resend.dev>",
        to: order.buyerEmail,
        subject: `Your PixelMart order ${orderId} is confirmed`,
        text,
        html,
      }),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      console.error(
        `Order confirmation email failed (${response.status}): ${detail.slice(0, 300)}`,
      );
    }
  } catch (err) {
    console.error("Order confirmation email failed:", err.message);
  }
}

module.exports = { sendOrderPaidEmail };
