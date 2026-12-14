const fs = require("fs");
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });
const crypto = require("crypto");
const express = require("express");
const cors = require("cors");
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const multer = require("multer");
const { spawnSync } = require("child_process");

const User = require("./models/User");
const EnrollmentInvite = require("./models/EnrollmentInvite");
const Session = require("./models/Session");
const CourseConnection = require("./models/CourseConnection");
const QrCheckin = require("./models/QrCheckin");
const Attendance = require("./models/Attendance");
const { auth, requireRole, serviceAuth } = require("./middleware/auth");
const { haversineMeters } = require("./utils/geo");
const { serveFaceImage, storeFaceImage } = require("./utils/faceImages");

const configuredClientUrl = process.env.CLIENT_URL;
const isProduction = process.env.NODE_ENV === "production" || process.env.RENDER === "true";
const clientUrl = isProduction && (!configuredClientUrl || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/i.test(configuredClientUrl))
  ? "https://aceattendencesystem.vercel.app"
  : configuredClientUrl || "http://localhost:5173";

const app = express();
app.use(cors({ origin: clientUrl, credentials: true }));
app.use(express.json({ limit: "2mb" }));

const uploadsDir = process.env.UPLOADS_DIR ? path.resolve(process.env.UPLOADS_DIR) : path.join(__dirname, "uploads");
const facesDir = path.join(uploadsDir, "faces");
const attendanceDir = path.join(uploadsDir, "attendance");
fs.mkdirSync(facesDir, { recursive: true });
fs.mkdirSync(attendanceDir, { recursive: true });
app.get("/uploads/faces/:filename", (req, res, next) => {
  serveFaceImage(mongoose, req.params.filename, res, next);
});
app.use("/uploads", express.static(uploadsDir));

const faceStorage = multer.diskStorage({
  destination: facesDir,
  filename: (_req, file, cb) => {
    const safeType = (file.mimetype || "").split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "jpg";
    cb(null, `${Date.now()}-${crypto.randomBytes(6).toString("hex")}.${safeType}`);
  }
});
const attendanceStorage = multer.diskStorage({
  destination: attendanceDir,
  filename: (_req, file, cb) => {
    const ext = (file.originalname.match(/\.[a-z0-9]+$/i) || [".jpg"])[0];
    cb(null, `${Date.now()}-${crypto.randomBytes(8).toString("hex")}${ext}`);
  }
});
const imageFilter = (_req, file, cb) => {
  cb(null, /^image\/(jpeg|png|jpg|webp)$/.test(file.mimetype));
};
const faceUpload = multer({ storage: faceStorage, fileFilter: imageFilter, limits: { fileSize: 8 * 1024 * 1024 } });
const attendanceUpload = multer({ storage: attendanceStorage, fileFilter: imageFilter, limits: { fileSize: 12 * 1024 * 1024 } });

function signToken(user) {
  return jwt.sign({ sub: user._id, role: user.role }, process.env.JWT_SECRET, { expiresIn: "7d" });
}

function verifyAdminCode(code) {
  const configuredCode = process.env.ADMIN_SECRET_CODE;
  if (typeof code !== "string" || typeof configuredCode !== "string" || !configuredCode) return false;
  const supplied = Buffer.from(code);
  const expected = Buffer.from(configuredCode);
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}

function publicUser(user) {
  return {
    id: user._id, fullName: user.fullName, studentId: user.studentId,
    department: user.department, field: user.field, semester: user.semester,
    email: user.email, phone: user.phone, role: user.role, faceImageUrl: user.faceImageUrl
  };
}

function faceDetectImage(imagePath) {
  const script = path.join(__dirname, "..", "face-service", "detect_face.py");
  const python = process.env.PYTHON_EXECUTABLE || "python";
  const result = spawnSync(python, [script, imagePath], { encoding: "utf8", timeout: 15000 });
  if (result.error) return { ok: false, message: "Face validation service unavailable. Install Python OpenCV dependencies." };
  if ((result.stderr || "").includes("No module named 'cv2'")) return { ok: true };
  if (result.status !== 0) return { ok: false, message: (result.stderr || "No clear face detected").trim() };
  return { ok: true };
}

app.post("/api/auth/register", faceUpload.single("faceImage"), async (req, res) => {
  try {
    const { role = "student", adminSecretCode, invite, fullName, studentId, department, field, semester, email, phone, password } = req.body;
    if (!["student", "admin"].includes(role)) return res.status(400).json({ message: "Invalid role" });
    if (role === "admin") {
      if (await User.exists({ role: "admin", isActive: true })) {
        return res.status(403).json({ message: "Admin account setup is disabled" });
      }
      if (!verifyAdminCode(adminSecretCode)) {
        return res.status(403).json({ message: "Invalid admin secret code" });
      }
    }
    if (!fullName || !email || !password) return res.status(400).json({ message: "Full name, email and password are required" });
    if (role === "student" && (!studentId || !req.file)) {
      return res.status(400).json({ message: "Student ID and face photo are required" });
    }

    const existingUser = await User.findOne({ email: email.toLowerCase() });
    if (existingUser) {
      const canReplaceFaceImage = role === "student"
        && existingUser.role === "student"
        && existingUser.studentId === studentId
        && req.file
        && await bcrypt.compare(password, existingUser.passwordHash);
      if (!canReplaceFaceImage) return res.status(409).json({ message: "Email is already registered" });
      const detected = faceDetectImage(req.file.path);
      if (!detected.ok) return res.status(400).json({ message: detected.message });
      existingUser.faceImageUrl = await storeFaceImage(mongoose, req.file);
      await existingUser.save();
      return res.status(200).json({ token: signToken(existingUser), user: publicUser(existingUser) });
    }

    let enrollmentInvite;
    let enrollmentSession;
    if (role === "student") {
      if (!invite) return res.status(403).json({ message: "A professor enrollment QR is required to create a student account" });
      enrollmentInvite = await EnrollmentInvite.findOne({
        inviteToken: invite, isActive: true, expiresAt: { $gt: new Date() }
      });
      if (!enrollmentInvite) return res.status(400).json({ message: "Enrollment invite is invalid or expired" });
      const activeProfessor = await User.exists({
        _id: enrollmentInvite.createdBy,
        role: "admin",
        isActive: true
      });
      if (!activeProfessor) return res.status(400).json({ message: "Enrollment invite is not linked to an active professor" });
      enrollmentSession = await Session.findOne({
        _id: enrollmentInvite.sessionId,
        createdBy: enrollmentInvite.createdBy
      });
      if (!enrollmentSession) return res.status(400).json({ message: "Enrollment invite is not linked to a valid course" });
      const detected = faceDetectImage(req.file.path);
      if (!detected.ok) return res.status(400).json({ message: detected.message });
      if (await User.findOne({ studentId })) return res.status(409).json({ message: "Student ID is already registered" });
    }

    const faceImageUrl = req.file ? await storeFaceImage(mongoose, req.file) : "";
    const user = await User.create({
      fullName, studentId: role === "student" ? studentId : undefined,
      department: department || field || "", field: field || department || "", semester,
      email, phone, passwordHash: await bcrypt.hash(password, 12),
      role, faceImageUrl
    });
    if (role === "student") {
      await CourseConnection.create({
        studentId: user._id,
        professorId: enrollmentInvite.createdBy,
        courseName: enrollmentSession.className || enrollmentSession.title,
        sessionId: enrollmentSession._id
      });
    }
    res.status(201).json({ token: signToken(user), user: publicUser(user) });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.post("/api/auth/login", async (req, res) => {
  try {
    const { email, password } = req.body;
    const user = await User.findOne({ email: (email || "").toLowerCase() });
    if (!user || !(await bcrypt.compare(password || "", user.passwordHash))) {
      return res.status(401).json({ message: "Invalid email or password" });
    }
    res.json({ token: signToken(user), user: publicUser(user) });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.get("/api/auth/me", auth, (req, res) => res.json({ user: publicUser(req.user) }));

app.post("/api/admin/accounts", auth, requireRole("admin"), async (req, res) => {
  try {
    const { fullName, email, password, adminCode } = req.body;
    if (!verifyAdminCode(adminCode)) {
      return res.status(403).json({ message: "Invalid admin secret code" });
    }
    const normalizedEmail = String(email || "").trim().toLowerCase();
    const normalizedName = String(fullName || "").trim();
    if (!normalizedName || !normalizedEmail || typeof password !== "string" || password.length < 6) {
      return res.status(400).json({ message: "Full name, email and a password of at least 6 characters are required" });
    }
    if (await User.exists({ email: normalizedEmail })) {
      return res.status(409).json({ message: "Email is already registered" });
    }
    await User.create({
      fullName: normalizedName,
      email: normalizedEmail,
      passwordHash: await bcrypt.hash(password, 12),
      role: "admin"
    });
    res.status(201).json({ message: "Account created" });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: "Email is already registered" });
    res.status(500).json({ message: error.message });
  }
});

app.post("/api/invites", auth, requireRole("admin"), async (req, res) => {
  if (!verifyAdminCode(req.body.adminCode)) {
    return res.status(403).json({ message: "Invalid admin secret code" });
  }
  const session = await Session.findOne({
    _id: req.body.sessionId,
    createdBy: req.user._id
  });
  if (!session) return res.status(400).json({ message: "Select one of your class sessions" });
  const expiresAt = new Date(Date.now() + (Number(req.body.validityMinutes) || 60) * 60000);
  const invite = await EnrollmentInvite.create({
    inviteToken: crypto.randomBytes(24).toString("hex"),
    createdBy: req.user._id,
    sessionId: session._id,
    expiresAt
  });
  res.status(201).json({
    inviteToken: invite.inviteToken,
    expiresAt: invite.expiresAt,
    courseName: session.className || session.title,
    url: `${clientUrl}/register?invite=${invite.inviteToken}`
  });
});

app.post("/api/sessions", auth, requireRole("admin"), async (req, res) => {
  const title = req.body.title || req.body.className;
  const validityMinutes = Math.min(Math.max(Number(req.body.validityMinutes) || 10, 1), 180);
  if (!title) return res.status(400).json({ message: "Class title is required" });
  const session = await Session.create({
    title, className: title, createdBy: req.user._id,
    qrToken: crypto.randomBytes(24).toString("hex"),
    expiresAt: new Date(Date.now() + validityMinutes * 60000)
  });
  const qrParams = new URLSearchParams({
    token: session.qrToken,
    professor: req.user.fullName,
    course: session.className || session.title,
    session: session._id.toString()
  });
  res.status(201).json({
    ...session.toObject(),
    qrUrl: `${clientUrl}/qr-checkin?${qrParams.toString()}`
  });
});

app.get("/api/sessions", auth, requireRole("admin"), async (req, res) => {
  res.json(await Session.find({ createdBy: req.user._id }).sort({ createdAt: -1 }).limit(100));
});

app.post("/api/connections", auth, requireRole("student"), async (req, res) => {
  const qrToken = String(req.body.qrToken || "").trim();
  if (!qrToken) return res.status(400).json({ message: "A session QR token is required" });
  const session = await Session.findOne({ qrToken, isActive: true, expiresAt: { $gt: new Date() } });
  if (!session) return res.status(404).json({ message: "QR code is invalid or expired" });
  const courseName = session.className || session.title;
  const connection = await CourseConnection.findOneAndUpdate(
    { studentId: req.user._id, professorId: session.createdBy, courseName },
    { $set: { sessionId: session._id } },
    { upsert: true, new: true, setDefaultsOnInsert: true, runValidators: true }
  ).populate("professorId", "fullName email");
  res.json({ ...connection.toObject(), joinedSession: session });
});

app.get("/api/connections/my", auth, requireRole("student"), async (req, res) => {
  const connections = await CourseConnection.find({ studentId: req.user._id })
    .populate("professorId", "fullName email")
    .sort({ connectedAt: -1 });
  const results = await Promise.all(connections.map(async (connection) => ({
    ...connection.toObject(),
    sessions: await Session.find({
      createdBy: connection.professorId._id,
      $or: [{ className: connection.courseName }, { title: connection.courseName }]
    }).select("title className createdAt expiresAt isActive").sort({ createdAt: -1 }).limit(50)
  })));
  res.json(results);
});

app.post("/api/sessions/:id/end", auth, requireRole("admin"), async (req, res) => {
  const session = await Session.findOneAndUpdate(
    { _id: req.params.id, createdBy: req.user._id },
    { isActive: false },
    { new: true }
  );
  if (!session) return res.status(404).json({ message: "Session not found" });
  res.json(session);
});

app.post("/api/qr/verify-location", auth, requireRole("student"), async (req, res) => {
  const { qrToken, lat, lng } = req.body;
  if (!qrToken || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) {
    return res.status(400).json({ message: "QR token and GPS coordinates are required" });
  }
  const session = await Session.findOne({ qrToken, isActive: true, expiresAt: { $gt: new Date() } });
  if (!session) return res.status(404).json({ message: "QR code is invalid or expired" });
  const courseName = session.className || session.title;
  const membership = await CourseConnection.exists({
    studentId: req.user._id,
    professorId: session.createdBy,
    courseName
  });
  if (!membership) return res.status(403).json({ message: "Join this professor's course before checking in" });
  const distanceMeters = haversineMeters(Number(lat), Number(lng),
    Number(process.env.UNIV_LAT), Number(process.env.UNIV_LNG));
  const isInCampus = distanceMeters <= Number(process.env.UNIV_RADIUS_METERS || 500);
  if (!isInCampus) return res.status(403).json({ message: `You are outside the campus. Distance: ${Math.round(distanceMeters)} meters`, distanceMeters, isInCampus });
  await QrCheckin.findOneAndUpdate(
    { studentId: req.user._id, sessionId: session._id },
    { $set: { qrToken, lat: Number(lat), lng: Number(lng), isInCampus, expiresAt: session.expiresAt, verifiedAt: new Date() } },
    { upsert: true, new: true, runValidators: true }
  );
  res.json({ message: "Campus location verified", session, distanceMeters, isInCampus });
});

app.get("/api/students", auth, requireRole("admin"), async (req, res) => {
  const studentIds = await CourseConnection.distinct("studentId", { professorId: req.user._id });
  res.json(await User.find({ _id: { $in: studentIds }, role: "student", isActive: true })
    .select("-passwordHash").sort({ studentId: 1 }));
});

app.get("/api/students/:id/attendance", auth, async (req, res) => {
  if (req.user.role === "student" && req.user._id.toString() !== req.params.id) {
    return res.status(403).json({ message: "You can only view your own attendance" });
  }
  if (req.user.role !== "student" && req.user.role !== "admin") {
    return res.status(403).json({ message: "You are not allowed to view attendance" });
  }
  let sessionIds;
  if (req.user.role === "admin") {
    const connections = await CourseConnection.find({
      studentId: req.params.id,
      professorId: req.user._id
    }).select("courseName");
    if (!connections.length) return res.status(403).json({ message: "Student is not enrolled in your courses" });
    const courseConditions = connections.flatMap(({ courseName }) => [
      { className: courseName },
      { title: courseName }
    ]);
    sessionIds = await Session.distinct("_id", {
      createdBy: req.user._id,
      $or: courseConditions
    });
  }
  const records = await Attendance.find({
    studentId: req.params.id,
    ...(sessionIds ? { sessionId: { $in: sessionIds } } : {})
  }).populate("sessionId", "title className").sort({ createdAt: -1 });
  res.json(records);
});

app.get("/api/attendance/my", auth, requireRole("student"), async (req, res) => {
  let sessionFilter = {};
  if (req.query.connectionId) {
    if (!mongoose.isValidObjectId(req.query.connectionId)) {
      return res.status(400).json({ message: "Invalid course selection" });
    }
    const connection = await CourseConnection.findOne({
      _id: req.query.connectionId,
      studentId: req.user._id
    });
    if (!connection) return res.status(404).json({ message: "Course membership not found" });
    const sessions = await Session.find({
      createdBy: connection.professorId,
      $or: [{ className: connection.courseName }, { title: connection.courseName }]
    }).select("_id");
    sessionFilter = { sessionId: { $in: sessions.map(({ _id }) => _id) } };
  }
  const records = await Attendance.find({ studentId: req.user._id, ...sessionFilter })
    .populate({ path: "sessionId", select: "title className createdBy", populate: { path: "createdBy", select: "fullName" } })
    .sort({ createdAt: -1 });
  res.json(records);
});

app.put("/api/attendance/:sessionId/:studentId", auth, requireRole("admin"), async (req, res) => {
  const { status, remarks = "", lat, lng, distanceMeters, isInCampus } = req.body;
  if (!["Present", "Absent", "Leave"].includes(status)) return res.status(400).json({ message: "Invalid status" });
  const session = await Session.findOne({ _id: req.params.sessionId, createdBy: req.user._id });
  if (!session) return res.status(404).json({ message: "Session not found" });
  const membership = await CourseConnection.exists({
    studentId: req.params.studentId,
    professorId: req.user._id,
    courseName: session.className || session.title
  });
  if (!membership) return res.status(403).json({ message: "Student is not enrolled in this course" });
  const now = new Date();
  const record = await Attendance.findOneAndUpdate(
    { studentId: req.params.studentId, sessionId: req.params.sessionId },
    {
      $set: {
        date: now.toLocaleDateString("en-CA"),
        time: now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        status, markedBy: "admin", remarks,
        location: {
          lat: Number(lat) || 0, lng: Number(lng) || 0,
          distanceMeters: Number(distanceMeters) || 0,
          isInCampus: Boolean(isInCampus)
        }
      }
    },
    { upsert: true, new: true, setDefaultsOnInsert: true, runValidators: true }
  );
  res.json(record);
});

app.post("/api/attendance/mark-remaining-absent/:sessionId", auth, requireRole("admin"), async (req, res) => {
  const session = await Session.findOne({ _id: req.params.sessionId, createdBy: req.user._id });
  if (!session) return res.status(404).json({ message: "Session not found" });
  const studentIds = await CourseConnection.distinct("studentId", {
    professorId: req.user._id,
    courseName: session.className || session.title
  });
  const students = await User.find({ _id: { $in: studentIds }, role: "student", isActive: true }).select("_id");
  const now = new Date();
  let marked = 0;
  for (const student of students) {
    const result = await Attendance.updateOne(
      { studentId: student._id, sessionId: session._id },
      {
        $setOnInsert: {
          date: now.toLocaleDateString("en-CA"), time: now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          status: "Absent", markedBy: "admin", remarks: ""
        }
      },
      { upsert: true }
    );
    if (result.upsertedCount) marked++;
  }
  res.json({ marked });
});

app.get("/api/sessions/active", serviceAuth, async (_req, res) => {
  const sessions = await Session.find({ isActive: true, expiresAt: { $gt: new Date() } }).sort({ createdAt: -1 });
  res.json(sessions);
});

app.get("/api/students/faces", serviceAuth, async (_req, res) => {
  const students = await User.find({ role: "student", isActive: true, faceImageUrl: { $ne: "" } })
    .select("fullName studentId faceImageUrl faceEncoding");
  res.json(students.map((student) => ({
    studentId: student._id,
    fullName: student.fullName,
    rollNumber: student.studentId,
    faceImageUrl: student.faceImageUrl
  })));
});

app.get("/api/qr/checkins/active", serviceAuth, async (req, res) => {
  if (!req.query.sessionId) return res.status(400).json({ message: "sessionId is required" });
  const checkins = await QrCheckin.find({
    sessionId: req.query.sessionId, isInCampus: true, expiresAt: { $gt: new Date() }
  }).select("studentId lat lng verifiedAt expiresAt");
  res.json(checkins);
});

app.post("/api/attendance/ai-mark", serviceAuth, attendanceUpload.single("snapshot"), async (req, res) => {
  try {
    const { studentId, sessionId, lat, lng, isInCampus, distanceMeters } = req.body;
    if (!studentId || !sessionId || !req.file) return res.status(400).json({ message: "studentId, sessionId and snapshot are required" });
    const session = await Session.findOne({ _id: sessionId, isActive: true, expiresAt: { $gt: new Date() } });
    if (!session) return res.status(403).json({ message: "No active session found" });
    const membership = await CourseConnection.exists({
      studentId,
      professorId: session.createdBy,
      courseName: session.className || session.title
    });
    if (!membership) return res.status(403).json({ message: "Student is not enrolled in this course" });
    const checkin = await QrCheckin.findOne({
      studentId, sessionId, isInCampus: true, expiresAt: { $gt: new Date() }
    });
    if (!checkin) return res.status(403).json({ message: "No valid campus QR check-in found" });
    const existing = await Attendance.findOne({ studentId, sessionId });
    if (existing?.status === "Leave") return res.status(409).json({ message: "Existing Leave status was not overwritten" });
    if (existing?.status === "Present") return res.status(409).json({ message: "Attendance already marked Present" });
    const now = new Date();
    const record = await Attendance.create({
      studentId, sessionId,
      date: now.toLocaleDateString("en-CA"),
      time: now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      status: "Present", markedBy: "ai_system",
      capturedImageUrl: `/uploads/attendance/${req.file.filename}`,
      location: { lat: Number(lat), lng: Number(lng), distanceMeters: Number(distanceMeters), isInCampus: isInCampus === "true" }
    });
    res.status(201).json(record);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.get("/api/health", (_req, res) => res.json({ ok: true }));

async function start() {
  const requiredKeys = ["MONGO_URL", "JWT_SECRET", "ADMIN_SECRET_CODE", "SERVICE_API_KEY"];
  const missingKeys = requiredKeys.filter((key) => !process.env[key] || process.env[key].trim() === "");
  if (missingKeys.length) {
    throw new Error(`Missing required environment settings: ${missingKeys.join(", ")}`);
  }
  if (/127\.0\.0\.1|localhost/.test(process.env.MONGO_URL) || /<[^>]+>/.test(process.env.MONGO_URL)) {
    throw new Error("MONGO_URL must use an Atlas connection URL, not a local or placeholder URL");
  }
  const mongoUrl = process.env.MONGO_URL;
  await mongoose.connect(mongoUrl, { dbName: process.env.DB_NAME || "face_attendance_db" });
  const port = Number(process.env.PORT) || 5000;
  app.listen(port, () => console.log(`Attendance API listening on http://localhost:${port}`));
}

start().catch((error) => {
  const safeMessage = String(error.message).replace(/(mongodb(?:\+srv)?:\/\/[^:/]+:)[^@]+@/gi, "$1***@");
  if (/Missing required environment|MONGO_URL must use/i.test(safeMessage)) {
    console.error(`Configuration error: ${safeMessage}`);
  } else {
    console.error("MongoDB connection failed:", safeMessage);
  }
  process.exit(1);
});
