const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });
const mongoose = require("mongoose");

function hasMongoPlaceholders(value) {
  return /<[^>]+>/.test(value);
}

function classifyMongoError(error) {
  const message = String(error?.message || "").toLowerCase();
  const name = String(error?.name || "").toLowerCase();

  if (name.includes("mongoauthentication") || message.includes("authentication failed") || message.includes("bad auth")) {
    return "authentication";
  }
  if (message.includes("whitelist") || message.includes("ip") || message.includes("network is unreachable") ||
      message.includes("connect ecconnrefused") || message.includes("econnrefused")) {
    return "network/whitelist";
  }
  if (message.includes("querysrv") || message.includes("enotfound") || message.includes("dns")) {
    return "DNS";
  }
  return "other";
}

async function testDatabaseConnection() {
  const mongoUrl = process.env.MONGO_URL;

  if (!mongoUrl) {
    console.error("MONGO_URL is missing. Copy backend/.env.example to backend/.env and add your connection URL.");
    process.exit(1);
  }

  if (hasMongoPlaceholders(mongoUrl)) {
    console.error("MONGO_URL still contains placeholder values. Replace it in backend/.env.");
    process.exit(1);
  }

  for (const key of ["JWT_SECRET", "ADMIN_SECRET_CODE", "SERVICE_API_KEY"]) {
    if (!process.env[key] || process.env[key].trim() === "") {
      console.error(`${key} is missing. Set it in backend/.env.`);
      process.exit(1);
    }
  }

  const dbName = process.env.DB_NAME || "face_attendance_db";

  try {
    await mongoose.connect(mongoUrl, { dbName, serverSelectionTimeoutMS: 10000 });
    await mongoose.connection.db.admin().ping();
    console.log(`MongoDB connection successful. Database: ${dbName}`);
  } catch (error) {
    console.error(`MongoDB connection failed: ${classifyMongoError(error)} error`);
    console.error("Actual Error Name:", error?.name);
    console.error("Actual Error Message:", error?.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

testDatabaseConnection();