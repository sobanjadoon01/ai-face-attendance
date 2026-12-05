const mongoose = require("mongoose");

const schema = new mongoose.Schema({
  studentId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  sessionId: { type: mongoose.Schema.Types.ObjectId, ref: "Session", required: true },
  qrToken: { type: String, required: true },
  lat: { type: Number, required: true },
  lng: { type: Number, required: true },
  isInCampus: { type: Boolean, required: true },
  verifiedAt: { type: Date, default: Date.now },
  expiresAt: { type: Date, required: true }
});

schema.index({ studentId: 1, sessionId: 1 }, { unique: true });

module.exports = mongoose.model("QrCheckin", schema);
