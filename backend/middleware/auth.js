const jwt = require("jsonwebtoken");
const User = require("../models/User");

async function auth(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : null;
    if (!token) return res.status(401).json({ message: "Authentication required" });
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(payload.sub);
    if (!user || !user.isActive) return res.status(401).json({ message: "User unavailable" });
    req.user = user;
    next();
  } catch {
    return res.status(401).json({ message: "Invalid or expired token" });
  }
}

function requireRole(role) {
  return (req, res, next) => {
    if (req.user.role !== role || (role === "admin" && req.user.isSystemAdmin !== true)) {
      return res.status(403).json({ message: "Forbidden" });
    }
    next();
  };
}

function serviceAuth(req, res, next) {
  if (req.headers["x-service-key"] !== process.env.SERVICE_API_KEY) {
    return res.status(401).json({ message: "Invalid service key" });
  }
  next();
}

module.exports = { auth, requireRole, serviceAuth };
