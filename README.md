# PixelMart — Server

Express + MongoDB API for PixelMart, a multi-vendor digital product marketplace. It powers product discovery, role-based dashboards, Stripe payments, secure downloads and AI product recommendations for the Next.js client in the separate `pixelmart-client` repository.

- **Live API URL:** https://pixe-mart-server.vercel.app/
- **Health check:** https://pixe-mart-server.vercel.app/api/health
- **Live client:** https://pixel-mart-client-rho.vercel.app/
- **Client repository:** https://github.com/tanvir216/Pixel-Mart-client

## Key Features

- Modular Express architecture (`config`, `middleware`, `routes`, `utils`)
- Server-side search, category/price/rating/file-type filtering, sorting and pagination (MongoDB aggregation with `$facet`)
- Role-based access control with reusable `verifyToken`, `verifyAdmin`, `verifySeller`, `verifyBuyer` middleware and ownership checks on every protected route
- Better Auth JWT verification: the client sends a short-lived JWT issued by Better Auth; this server verifies it against the client's JWKS (`CLIENT_URL/api/auth/jwks`) with `jose`, then loads the user fresh from MongoDB so role/blocked status can never be forged by the client. Better Auth session tokens are also accepted via the shared `session` collection.
- Stripe Checkout created and verified on the backend (success-page verification + webhook); orders are never marked paid without gateway verification
- Secure downloads: the private product file key is never exposed publicly and is released only to buyers with a paid order
- Seller sales/earnings with 10% platform commission / 90% seller earnings
- Admin moderation: users (role change, block/unblock), seller applications, products (approve/reject with reason/archive/delete), orders, payments, reviews
- AI product recommendations through Groq's OpenAI-compatible API (`AI_API_KEY` / `AI_BASE_URL` / `AI_MODEL` env), with graceful fallback ranking
- Admin-managed discount coupons (percent/fixed, validated and priced server-side at checkout), flash sales with countdown pricing, and product Q&A answered by sellers/admins
- Optional order confirmation emails through Resend (`RESEND_API_KEY` / `EMAIL_FROM` env), skipped silently when unconfigured
- MongoDB aggregation pipelines for all dashboard statistics and charts, plus indexes on frequently queried fields

## Collections

Domain collections: `products`, `categories`, `orders`, `payments`, `reviews`, `sellerApplications`, `coupons`, `questions` — plus Better Auth's own `user`, `session`, `account`, `verification` (and `jwks`). The wishlist is an embedded array on the user document.

## Tech Stack

Node.js · Express · MongoDB (native driver) · Stripe · jose (JWKS verification) · dotenv · CORS

## npm Packages Used

`express`, `mongodb`, `stripe`, `jose`, `cors`, `dotenv`

## Environment Variables

Copy `.env.example` to `.env` and fill in:

| Variable                                  | Purpose                                            |
| ----------------------------------------- | -------------------------------------------------- |
| `PORT`                                    | Server port (default `5000`)                       |
| `MONGODB_URI` / `DB_NAME`                 | MongoDB connection (same database as the client)   |
| `CLIENT_URL`                              | Deployed client URL (CORS, JWKS, Stripe redirects) |
| `STRIPE_SECRET_KEY`                       | Stripe test secret key                             |
| `STRIPE_WEBHOOK_SECRET`                   | Optional Stripe webhook signing secret             |
| `AI_API_KEY` / `AI_BASE_URL` / `AI_MODEL` | AI recommendation provider                         |
| `RESEND_API_KEY`                          | Optional Resend API key for order confirmation emails (emails are skipped when unset) |
| `EMAIL_FROM`                              | Optional sender for order emails (default `PixelMart <onboarding@resend.dev>`) |

## Run Locally

```bash
npm install
cp .env.example .env   # then fill in the values
npm run dev            # http://localhost:5000
```

Health check: `GET /api/health`

## Deploy

Deploy on Render/Railway/Vercel (Node). Set all environment variables, with `CLIENT_URL` set to the deployed client origin so CORS and JWKS verification work in production. In Stripe, add a webhook endpoint pointing to `<server-url>/api/orders/webhook` for `checkout.session.completed` (optional — the success page also verifies payment).
