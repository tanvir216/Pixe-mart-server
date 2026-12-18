const { collections } = require("../config/db");
const { ApiError, idFilter, toObjectId } = require("../utils/helpers");

/**
 * How Better Auth authentication is verified by this Express backend
 * -----------------------------------------------------------------
 * The Next.js client runs Better Auth (MongoDB adapter + JWT plugin).
 * After login the client asks Better Auth for a short-lived JWT
 * (GET /api/auth/token) and sends it to this API as
 * "Authorization: Bearer <jwt>".
 *
 * verifyToken verifies that JWT against the client's public JWKS
 * (CLIENT_URL/api/auth/jwks) using `jose`. If the value is not a JWT,
 * it is treated as a Better Auth session token and looked up in the
 * shared MongoDB `session` collection (expiry checked).
 *
 * In both cases the user is then re-loaded from MongoDB, so role and
 * blocked status always come from the database — never from anything
 * the client sends. verifyAdmin / verifySeller / verifyBuyer are
 * reusable role middlewares built on top of verifyToken.
 */

// CLIENT_URL may hold several comma-separated origins (for CORS); Better Auth
// lives on the first one.
function authBase() {
  const first = (process.env.CLIENT_URL || "http://localhost:3000").split(",")[0].trim();
  return first.replace(/\/$/, "");
}

let jwks = null;
async function getJWKS() {
  if (!jwks) {
    const { createRemoteJWKSet } = await import("jose");
    const base = authBase();
    jwks = createRemoteJWKSet(new URL(`${base}/api/auth/jwks`));
  }
  return jwks;
}

async function userFromJwt(token) {
  const { jwtVerify } = await import("jose");
  const base = authBase();
  const { payload } = await jwtVerify(token, await getJWKS(), {
    issuer: base,
    audience: base,
  });
  const userId = payload.sub || payload.id;
  if (userId) {
    const user = await collections.users().findOne(idFilter(userId));
    if (user) return user;
  }
  if (payload.email) {
    return collections.users().findOne({ email: payload.email });
  }
  return null;
}

async function userFromSessionToken(token) {
  const session = await collections.sessions().findOne({ token });
  if (!session) return null;
  if (session.expiresAt && new Date(session.expiresAt) < new Date()) {
    throw new ApiError(401, "Session expired. Please log in again.");
  }
  const uid = session.userId;
  const oid = toObjectId(uid);
  return collections
    .users()
    .findOne(oid ? { $or: [{ _id: oid }, { _id: String(uid) }] } : { _id: uid });
}

async function resolveUser(req) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) return null;

  let user = null;
  if (token.split(".").length === 3) {
    try {
      user = await userFromJwt(token);
    } catch (err) {
      if (err instanceof ApiError) throw err;
      // Not a verifiable JWT — fall through to the session-token lookup.
    }
  }
  if (!user) user = await userFromSessionToken(token);
  if (!user) return null;

  return {
    id: String(user._id),
    name: user.name || "",
    email: user.email || "",
    image: user.image || "",
    role: user.role || "buyer",
    status: user.status || "active",
    raw: user,
  };
}

async function verifyToken(req, res, next) {
  try {
    const user = await resolveUser(req);
    if (!user) return next(new ApiError(401, "Unauthorized. Please log in."));
    if (user.status === "blocked") {
      return next(
        new ApiError(403, "Your account has been blocked by the admin. Please contact support.")
      );
    }
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

// Attaches req.user when a valid token is present, but never blocks guests.
async function optionalAuth(req, res, next) {
  try {
    const user = await resolveUser(req);
    if (user && user.status !== "blocked") req.user = user;
  } catch (_) {
    /* guest */
  }
  next();
}

function verifyRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return next(new ApiError(401, "Unauthorized. Please log in."));
    if (!roles.includes(req.user.role)) {
      return next(new ApiError(403, `Forbidden. This action requires role: ${roles.join(" or ")}.`));
    }
    next();
  };
}

const verifyAdmin = verifyRole("admin");
const verifySeller = verifyRole("seller", "admin");
const verifyBuyer = verifyRole("buyer", "admin");

module.exports = { verifyToken, optionalAuth, verifyRole, verifyAdmin, verifySeller, verifyBuyer };
