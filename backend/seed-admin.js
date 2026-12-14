require("dotenv").config();
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const User = require("./models/User");

async function seedAdmin() {
  const { MONGO_URL, DB_NAME, ADMIN_NAME, ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
  if (!MONGO_URL || !ADMIN_NAME?.trim() || !ADMIN_EMAIL?.trim() || !ADMIN_PASSWORD) {
    throw new Error("Set MONGO_URL, ADMIN_NAME, ADMIN_EMAIL and ADMIN_PASSWORD before seeding.");
  }
  if (ADMIN_PASSWORD.length < 12) {
    throw new Error("ADMIN_PASSWORD must be at least 12 characters.");
  }

  await mongoose.connect(MONGO_URL, { dbName: DB_NAME || "face_attendance_db" });
  const email = ADMIN_EMAIL.trim().toLowerCase();
  const admins = await User.find({ role: "admin" }).sort({ createdAt: 1 });
  if (admins.length > 1) {
    throw new Error("Multiple administrator records exist. Resolve them manually before seeding.");
  }

  if (admins.length === 1) {
    const existing = admins[0];
    if (existing.email !== email) {
      throw new Error("ADMIN_EMAIL must match the existing administrator's email.");
    }
    if (!existing.isActive) {
      throw new Error("The existing administrator is inactive; review the account manually.");
    }
    if (!existing.isSystemAdmin) {
      existing.isSystemAdmin = true;
      await existing.save();
    }
    console.log("Existing administrator designated as system owner.");
    return;
  }

  if (await User.exists({ email })) {
    throw new Error("ADMIN_EMAIL is already assigned to a non-administrator account.");
  }
  await User.create({
    fullName: ADMIN_NAME.trim(),
    email,
    passwordHash: await bcrypt.hash(ADMIN_PASSWORD, 12),
    role: "admin",
    isSystemAdmin: true
  });
  console.log("System administrator created.");
}

seedAdmin()
  .catch((error) => {
    console.error(`Admin seed failed: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect();
  });
