const mongoose = require("mongoose");

const schema = new mongoose.Schema({
  studentId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  professorId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  courseName: { type: String, required: true, trim: true },
  sessionId: { type: mongoose.Schema.Types.ObjectId, ref: "Session", required: true },
  connectedAt: { type: Date, default: Date.now }
});

schema.index({ studentId: 1, professorId: 1, courseName: 1 }, { unique: true });

module.exports = mongoose.model("CourseConnection", schema);
