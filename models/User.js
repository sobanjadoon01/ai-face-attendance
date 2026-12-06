const mongoose = require("mongoose");

const userSchema = new mongoose.Schema({
  fullName: { type: String, required: true, trim: true },
  studentId: { type: String, sparse: true, unique: true, trim: true },
  department: { type: String, trim: true },
  field: { type: String, trim: true },
  semester: { type: String, trim: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  phone: { type: String, trim: true },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: ["student", "admin"], default: "student" },
  faceImageUrl: { type: String, default: "" },
  faceEncoding: { type: [Number], default: undefined },
  isActive: { type: Boolean, default: true },
  createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model("User", userSchema);
