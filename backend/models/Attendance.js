const mongoose = require("mongoose");

const schema = new mongoose.Schema({
  studentId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  sessionId: { type: mongoose.Schema.Types.ObjectId, ref: "Session", required: true },
  date: { type: String, required: true },
  time: { type: String, required: true },
  status: { type: String, enum: ["Present", "Absent", "Leave"], required: true },
  markedBy: { type: String, enum: ["ai_system", "admin", "professor"], required: true },
  capturedImageUrl: { type: String, default: "" },
  location: {
    lat: Number,
    lng: Number,
    distanceMeters: Number,
    isInCampus: Boolean
  },
  remarks: { type: String, default: "" }
}, { timestamps: true });

schema.index({ studentId: 1, sessionId: 1 }, { unique: true });

module.exports = mongoose.model("Attendance", schema);
