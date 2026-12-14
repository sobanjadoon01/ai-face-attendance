import { useCallback, useEffect, useRef, useState } from "react";
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import axios from "axios";
import { QRCodeSVG } from "qrcode.react";
import BrandLogo from "./components/BrandLogo.jsx";

const configuredApiUrl = import.meta.env.VITE_API_URL;
const isLocalApiUrl = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/i.test(configuredApiUrl || "");
const API_URL = import.meta.env.PROD && (!configuredApiUrl || isLocalApiUrl)
  ? "https://face-attendence-system-m51y.onrender.com"
  : configuredApiUrl || "http://localhost:5000";
const AUTH_INVALID_EVENT = "faceattend:auth-invalid";
const assetUrl = (value) => {
  if (!value) return "";
  try {
    return new URL(value, `${API_URL.replace(/\/+$/, "")}/`).href;
  } catch {
    return "";
  }
};

function getTokenExpiry(token) {
  try {
    const encodedPayload = token.split(".")[1];
    if (!encodedPayload) return null;
    const normalizedPayload = encodedPayload.replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(atob(normalizedPayload.padEnd(Math.ceil(normalizedPayload.length / 4) * 4, "=")));
    return Number.isFinite(payload.exp) ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

function hasValidTokenExpiry(token) {
  const expiry = getTokenExpiry(token);
  return expiry !== null && expiry > Date.now();
}

function getFriendlyErrorMessage(error, fallback = "Something went wrong. Please try again.") {
  const status = error.response?.status;
  const message = error.response?.data?.message;

  if (status === 403 && /outside the campus/i.test(message || "")) {
    return "You are out of the university campus. Check in while you are on campus.";
  }
  if (status === 403 && /invalid admin secret code/i.test(message || "")) {
    return "Admin secret code is incorrect.";
  }
  if (status === 403 && /professor enrollment qr/i.test(message || "")) {
    return "A valid professor enrollment QR is required to create a student account.";
  }
  if (status === 403 && /join this professor's course|student is not enrolled/i.test(message || "")) {
    return "Join this professor's course before checking in.";
  }
  if (status === 400 && /enrollment invite is invalid or expired/i.test(message || "")) {
    return "This enrollment QR is invalid or expired. Ask your professor for a new one.";
  }
  if (/qr code is invalid or expired/i.test(message || "")) {
    return "This QR code is invalid or expired. Ask your professor for an active QR code.";
  }
  if (status === 401 && /invalid email or password/i.test(message || "")) {
    return "Email or password is incorrect.";
  }
  if (status === 409 && /attendance already marked present/i.test(message || "")) {
    return "Attendance has already been recorded for this session.";
  }
  if (!error.response) {
    if (error.isAxiosError || error.request) {
      return "Unable to connect to the server. Check your internet connection and try again.";
    }
    return error.message || fallback;
  }
  if (status === 401) return "Your session has expired. Please sign in again.";
  if (status === 403) return "You are not allowed to complete this request.";
  if (status >= 500) return fallback;
  if (typeof message === "string" && message.trim() && !/request failed with status code|internal server error|mongodb|mongoose|cast to objectid|e11000/i.test(message)) {
    return message;
  }
  return fallback;
}

function isAuthEntryRequest(url) {
  return /\/api\/auth\/(?:login|register)(?:\?|$)/.test(url || "");
}

const api = axios.create({ baseURL: API_URL });
api.interceptors.request.use((config) => {
  const token = localStorage.getItem("token");
  if (token && !isAuthEntryRequest(config.url)) {
    if (!hasValidTokenExpiry(token)) {
      window.dispatchEvent(new Event(AUTH_INVALID_EVENT));
      return Promise.reject(new Error("Authentication required"));
    }
    config.headers.Authorization = `Bearer ${token}`;
    config._authToken = token;
  }
  return config;
});
api.interceptors.response.use((response) => response, (error) => {
  const status = error.response?.status;
  const isLocationRejection = error.config?.url?.includes("/api/qr/verify-location");
  const isAdminCodeRejection = ["/api/admin/accounts", "/api/invites"]
    .some((path) => error.config?.url?.includes(path))
    && /invalid admin secret code/i.test(error.response?.data?.message || "");
  if (
    error.config?._authToken
    && error.config._authToken === localStorage.getItem("token")
    && (status === 401 || (status === 403 && !isLocationRejection && !isAdminCodeRejection))
  ) {
    window.dispatchEvent(new Event(AUTH_INVALID_EVENT));
  }
  return Promise.reject(error);
});

function getLocationErrorMessage(error) {
  if (error.code === 1) return "Location permission denied. Allow location access and try again.";
  if (error.code === 2) return "Location is unavailable. Check your device location settings.";
  if (error.code === 3) return "Location request timed out. Try again.";
  return getFriendlyErrorMessage(error, "Location verification failed. Please try again.");
}

function ErrorPopup({ message, onClose }) {
  useEffect(() => {
    if (!message) return undefined;
    const timer = window.setTimeout(onClose, 7000);
    return () => window.clearTimeout(timer);
  }, [message, onClose]);

  if (!message) return null;
  return (
    <div className="error-toast" role="alert">
      <span>{message}</span>
      <button type="button" onClick={onClose} aria-label="Dismiss error">Dismiss</button>
    </div>
  );
}

async function verifySessionLocation(qrToken) {
  if (!navigator.geolocation) throw new Error("Geolocation is unavailable in this browser.");
  let position;
  try {
    position = await new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 0
      });
    });
  } catch (error) {
    throw new Error(getLocationErrorMessage(error));
  }
  try {
    const { data } = await api.post("/api/qr/verify-location", {
      qrToken,
      lat: position.coords.latitude,
      lng: position.coords.longitude
    });
    return data;
  } catch (error) {
    throw new Error(getLocationErrorMessage(error));
  }
}

function useAuth() {
  const navigate = useNavigate();
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(() => Boolean(localStorage.getItem("token")));
  const [error, setError] = useState("");

  const saveAuth = useCallback((data) => {
    localStorage.setItem("token", data.token);
    setUser(data.user);
    setError("");
    setLoading(false);
  }, []);

  const logout = useCallback((message = "") => {
    localStorage.removeItem("token");
    localStorage.removeItem("user");
    setUser(null);
    setError(message);
    setLoading(false);
    if (window.location.pathname !== "/login") navigate("/login", { replace: true });
  }, [navigate]);

  const clearError = useCallback(() => setError(""), []);

  useEffect(() => {
    const handleAuthInvalid = () => logout("Your session has expired or is no longer authorized. Please sign in again.");
    window.addEventListener(AUTH_INVALID_EVENT, handleAuthInvalid);
    return () => window.removeEventListener(AUTH_INVALID_EVENT, handleAuthInvalid);
  }, [logout]);

  useEffect(() => {
    const token = localStorage.getItem("token");
    const expiry = token ? getTokenExpiry(token) : null;
    if (expiry === null) return undefined;
    const timer = window.setTimeout(
      () => logout("Your session has expired. Please sign in again."),
      Math.max(expiry - Date.now(), 0)
    );
    return () => window.clearTimeout(timer);
  }, [user, logout]);

  useEffect(() => {
    const token = localStorage.getItem("token");
    localStorage.removeItem("user");
    if (!token) {
      return undefined;
    }

    let active = true;
    api.get("/api/auth/me")
      .then(({ data }) => {
        if (!active || localStorage.getItem("token") !== token) return;
        if (!data.user) {
          logout();
          return;
        }
        setUser(data.user);
      })
      .catch((error) => {
        if (!active || localStorage.getItem("token") !== token) return;
        localStorage.removeItem("user");
        const status = error.response?.status;
        if (status === 401) logout("Your session has expired. Please sign in again.");
        else if (status === 403) logout("Your session is no longer authorized. Please sign in again.");
        else if (!hasValidTokenExpiry(token)) logout("Your session has expired. Please sign in again.");
        else setError(getFriendlyErrorMessage(error, "Unable to verify your session."));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => { active = false; };
  }, [logout]);

  return { user, loading, setLoading, saveAuth, logout, error, clearError };
}

function Layout({ user, logout, children }) {
  const location = useLocation();
  const showUserNav = !["/login", "/register"].includes(location.pathname);
  return (
    <div className="app">
      <header>
        <Link className="brand" to="/"><BrandLogo /><span>FaceAttend</span></Link>
        {user && showUserNav && (
          <nav>
            {user.role === "admin" ? <Link to="/admin">Admin Portal</Link> : <Link to="/student">My Attendance</Link>}
            <span className="user-name">{user.fullName}</span>
            <button className="logout-button" onClick={() => logout()}>Logout</button>
          </nav>
        )}
      </header>
      <main>{children}</main>
    </div>
  );
}

function Login({ auth }) {
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const [form, setForm] = useState({ email: "", password: "" });
  const [error, setError] = useState("");

  async function submit(event) {
    event.preventEvent?.();
    event.preventDefault();
    setError("");
    try {
      const { data } = await api.post("/api/auth/login", form);
      auth.saveAuth(data);
      const redirect = localStorage.getItem("redirect") || (data.user.role === "admin" ? "/admin" : "/student");
      localStorage.removeItem("redirect");
      navigate(search.get("redirect") || redirect, { replace: true });
    } catch (err) {
      setError(getFriendlyErrorMessage(err, "Login failed. Please try again."));
    }
  }

  return (
    <div className="auth-layout">
      <aside className="auth-panel">
        <div className="auth-brand"><BrandLogo /><span>FaceAttend</span></div>
        <div>
          <p className="eyebrow">SMART CAMPUS ATTENDANCE</p>
          <h1>Smart attendance for your campus.</h1>
          <p className="auth-tagline">A simpler, secure way to keep every class on track.</p>
        </div>
        <p className="auth-panel-footnote">Face verification · Live sessions · Campus-ready</p>
      </aside>
      <section className="card auth-card">
        <div className="auth-card-heading">
          <p className="eyebrow">WELCOME BACK</p>
          <h2>Sign in to FaceAttend</h2>
          <p>Use your campus account to continue.</p>
        </div>
        <ErrorPopup message={error} onClose={() => setError("")} />
        <form onSubmit={submit}>
          <label>Email<input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></label>
          <label>Password<input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required /></label>
          <button type="submit">Login</button>
        </form>
        <p className="auth-switch">Student access is provided through a professor's enrollment QR.</p>
      </section>
    </div>
  );
}

function Register() {
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const [form, setForm] = useState({ fullName: "", studentId: "", department: "", field: "", semester: "", email: "", phone: "", password: "" });
  const [face, setFace] = useState(null);
  const [error, setError] = useState("");

  async function submit(event) {
    event.preventDefault();
    setError("");
    const data = new FormData();
    Object.entries(form).forEach(([key, value]) => data.append(key, value));
    data.append("role", "student");
    data.append("invite", search.get("invite") || "");
    if (face) data.append("faceImage", face);
    try {
      await api.post("/api/auth/register", data, { headers: { "Content-Type": "multipart/form-data" } });
      navigate("/login");
    } catch (err) {
      setError(getFriendlyErrorMessage(err, "Registration failed. Please try again."));
    }
  }

  return (
    <div className="auth-layout register-layout">
      <aside className="auth-panel">
        <div className="auth-brand"><BrandLogo /><span>FaceAttend</span></div>
        <div>
          <p className="eyebrow">STUDENT ACCESS</p>
          <h1>Join your professor's course.</h1>
          <p className="auth-tagline">Use your professor's enrollment QR to create your student account.</p>
        </div>
        <p className="auth-panel-footnote">Secure enrollment · Course-based access</p>
      </aside>
      <section className="card auth-card">
        <div className="auth-card-heading">
          <p className="eyebrow">{search.get("invite") ? "STUDENT ENROLLMENT" : "STUDENT ACCOUNT ACCESS"}</p>
          <h2>{search.get("invite") ? "Complete your enrollment" : "Student details"}</h2>
          <p>{search.get("invite") ? "Enter your details to join this course." : "A professor's enrollment QR is required to create a new account."}</p>
        </div>
        {!search.get("invite") && <p className="notice">Existing students can use this form to replace a face photo with their account details.</p>}
        <ErrorPopup message={error} onClose={() => setError("")} />
        <form onSubmit={submit}>
          <label>Full Name<input value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} required /></label>
          <label>Student ID<input value={form.studentId} onChange={(e) => setForm({ ...form, studentId: e.target.value })} required /></label>
          <label>Department / Field<input value={form.department} onChange={(e) => setForm({ ...form, department: e.target.value, field: e.target.value })} required /></label>
          <label>Semester (optional)<input value={form.semester} onChange={(e) => setForm({ ...form, semester: e.target.value })} /></label>
          <label>Front-facing Face Photo<input type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => setFace(e.target.files?.[0] || null)} required /></label>
          <label>Email<input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></label>
          <label>Phone (optional)<input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></label>
          <label>Password<input type="password" minLength="6" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required /></label>
          <button type="submit">Sign Up</button>
        </form>
        <p className="auth-switch">Already registered? <Link to="/login">Log in</Link></p>
      </section>
    </div>
  );
}

function Protected({ user, loading, role, children }) {
  if (loading) return null;
  if (!user) return <Navigate to="/login" replace />;
  if (role && user.role !== role) return <Navigate to={user.role === "admin" ? "/admin" : "/student"} replace />;
  return children;
}

function StudentAttendance({ user }) {
  const [records, setRecords] = useState([]);
  const [connections, setConnections] = useState([]);
  const [selectedCourseId, setSelectedCourseId] = useState("");
  const [error, setError] = useState("");
  const [scanError, setScanError] = useState("");
  const [scanMessage, setScanMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [joining, setJoining] = useState(false);
  const [profileImageError, setProfileImageError] = useState(false);
  const videoRef = useRef(null);
  const joinQrRef = useRef(null);

  useEffect(() => {
    let active = true;
    const attendanceUrl = selectedCourseId
      ? `/api/attendance/my?connectionId=${encodeURIComponent(selectedCourseId)}`
      : "/api/attendance/my";
    Promise.all([api.get(attendanceUrl), api.get("/api/connections/my")])
      .then(([attendance, courses]) => {
        if (!active) return;
        setRecords(attendance.data);
        setConnections(courses.data);
      })
      .catch((err) => {
        if (active) setError(getFriendlyErrorMessage(err, "Unable to load attendance."));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [user, selectedCourseId]);

  function selectCourse(connectionId) {
    if (connectionId === selectedCourseId) return;
    setError("");
    setLoading(true);
    setSelectedCourseId(connectionId);
  }

  const joinWithQr = useCallback(async (value) => {
    setScanError("");
    setScanMessage("");
    let qrToken = value.trim();
    try {
      qrToken = new URL(qrToken).searchParams.get("token") || "";
    } catch {
      // The scanner may return a raw token instead of a URL.
    }
    if (!qrToken) {
      setScanError("This QR code does not contain a session token.");
      return;
    }
    setJoining(true);
    let connectionMessage = "";
    try {
      const { data } = await api.post("/api/connections", { qrToken });
      setConnections((items) => {
        const key = (item) => `${item.professorId?._id || item.professorId}:${item.courseName}`;
        const connectionKey = key(data);
        const existing = items.find((item) => key(item) === connectionKey);
        const sessions = [data.joinedSession, ...(existing?.sessions || [])]
          .filter((session, index, list) => list.findIndex((entry) => entry._id === session._id) === index);
        return [{ ...existing, ...data, sessions }, ...items.filter((item) => key(item) !== connectionKey)];
      });
      if (data._id !== selectedCourseId) setLoading(true);
      setSelectedCourseId(data._id);
      connectionMessage = `Connected to ${data.professorId.fullName} — ${data.courseName}.`;
      const location = await verifySessionLocation(qrToken);
      setScanMessage(`${connectionMessage ? `${connectionMessage} ` : ""}${location.message} (${Math.round(location.distanceMeters)} m from campus center).`);
    } catch (err) {
      setScanError(connectionMessage
        ? getLocationErrorMessage(err)
        : getFriendlyErrorMessage(err, "Unable to connect to this course."));
      if (connectionMessage) setScanMessage(connectionMessage);
    } finally {
      setJoining(false);
    }
  }, [selectedCourseId]);

  useEffect(() => {
    joinQrRef.current = joinWithQr;
  }, [joinWithQr]);

  useEffect(() => {
    if (!scanning || !videoRef.current) return undefined;
    let active = true;
    let controls;
    async function startScanner() {
      try {
        const { BrowserMultiFormatReader } = await import("@zxing/browser");
        if (!active) return;
        const reader = new BrowserMultiFormatReader();
        controls = await reader.decodeFromVideoDevice(undefined, videoRef.current, (result, _error, scannerControls) => {
          controls = scannerControls || controls;
          if (!active || !result) return;
          active = false;
          controls?.stop();
          setScanning(false);
          joinQrRef.current?.(result.getText());
        });
        if (!active) controls.stop();
      } catch {
        if (!active) return;
        setScanning(false);
        setScanError("Unable to start the camera. Check camera permissions and try again.");
      }
    }
    startScanner();
    return () => {
      active = false;
      controls?.stop();
    };
  }, [scanning]);

  const selectedCourse = connections.find((connection) => connection._id === selectedCourseId);
  const visibleRecords = records;
  const profileImage = assetUrl(user.faceImageUrl);
  const initials = user.fullName.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase();

  return (
    <section>
      <div className="page-heading">
        <div><p className="eyebrow">STUDENT DASHBOARD</p><h1>My Attendance</h1><p>Review your courses, attendance and class check-ins.</p></div>
        <button onClick={() => { setScanError(""); setScanMessage(""); setScanning((value) => !value); }}>
          {scanning ? "Stop QR Scanner" : "Scan to Join Course"}
        </button>
      </div>
      <ErrorPopup
        message={[error, scanError].filter(Boolean).join(" ")}
        onClose={() => { setError(""); setScanError(""); }}
      />
      <div className="student-dashboard">
        <aside className="card student-sidebar">
          <h2>Joined Professors / Courses</h2>
          <button className={`course-link ${!selectedCourseId ? "selected" : ""}`} onClick={() => selectCourse("")}>
            <span>All attendance</span>
          </button>
          {connections.map((connection) => (
            <button className={`course-link ${selectedCourseId === connection._id ? "selected" : ""}`} key={connection._id} onClick={() => selectCourse(connection._id)}>
              <span><strong>{connection.professorId?.fullName || "Professor"}</strong><small>{connection.courseName}</small></span>
            </button>
          ))}
          {!loading && !connections.length && <p className="muted">Scan a professor's active course QR to join.</p>}
        </aside>
        <div className="student-content">
          {scanning && (
            <section className="card scanner-card">
              <div><h2>Scan a Course QR</h2><p>Point your camera at a professor's active session QR code.</p></div>
              <video ref={videoRef} className="qr-scanner-video" autoPlay muted playsInline />
              {joining && <p className="muted">Connecting to course and verifying location...</p>}
              <button className="secondary" onClick={() => setScanning(false)}>Cancel scanning</button>
            </section>
          )}
          {scanMessage && <p className="notice">{scanMessage}</p>}

          <section className="card personal-details">
            <div className="profile-image">
              {profileImage && !profileImageError
                ? <img src={profileImage} alt={`${user.fullName}'s profile`} onError={() => setProfileImageError(true)} />
                : <span aria-label="Profile image unavailable">{initials || "S"}</span>}
            </div>
            <div className="profile-information">
              <p className="eyebrow">PERSONAL DETAILS</p>
              <h2>{user.fullName}</h2>
              <div className="profile-fields">
                <p><strong>Student ID</strong>{user.studentId || "—"}</p>
                <p><strong>Email</strong>{user.email || "—"}</p>
                <p><strong>Department / Field</strong>{user.department || user.field || "—"}</p>
                <p><strong>Semester</strong>{user.semester || "—"}</p>
              </div>
            </div>
          </section>

          {selectedCourse && (
            <section className="card course-details">
              <p className="eyebrow">CONNECTED COURSE</p>
              <h2>{selectedCourse.courseName}</h2>
              <p>Professor: <strong>{selectedCourse.professorId?.fullName || "Professor"}</strong></p>
              <h3>Course Sessions</h3>
              {selectedCourse.sessions?.length
                ? <ul className="course-sessions">{selectedCourse.sessions.map((session) => (
                  <li key={session._id}>
                    <span>{session.title || session.className}</span>
                    <small>{new Date(session.createdAt).toLocaleString()} · {session.isActive && new Date(session.expiresAt) > new Date() ? "Live" : "Ended"}</small>
                  </li>
                ))}</ul>
                : <p className="muted">No sessions are listed for this course yet.</p>}
            </section>
          )}

          <section className="card attendance-card">
            <div className="section-heading"><h2>{selectedCourse ? `${selectedCourse.courseName} Attendance` : "Attendance History"}</h2></div>
            <div className="table-wrap">
              <table><thead><tr><th>Date</th><th>Time</th><th>Class</th><th>Status</th><th>Location</th><th>Snapshot</th></tr></thead>
                <tbody>{loading ? <tr><td colSpan="6" className="table-message">Loading...</td></tr> : visibleRecords.map((record) => (
                  <tr key={record._id}>
                    <td>{record.date}</td><td>{record.time}</td>
                    <td>{record.sessionId?.title || record.sessionId?.className || "-"}</td>
                    <td><AttendanceStatus status={record.status} /></td>
                    <td>{record.location?.isInCampus ? "In campus" : "Not recorded"}{record.location?.distanceMeters != null && ` (${Math.round(record.location.distanceMeters)} m)`}</td>
                    <td>{record.capturedImageUrl ? <a href={API_URL + record.capturedImageUrl} target="_blank" rel="noreferrer"><img className="thumb" src={API_URL + record.capturedImageUrl} alt="Attendance snapshot" /></a> : "-"}</td>
                  </tr>
                ))}{!loading && !visibleRecords.length && !error && <tr><td colSpan="6" className="table-message">{selectedCourse ? "No attendance has been recorded for this course yet." : "Abhi koi record nahi hai."}</td></tr>}</tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
    </section>
  );
}

function AttendanceStatus({ status }) {
  return <span className={`status ${status.toLowerCase()}`}>{status}</span>;
}

function QRCheckin({ user, authLoading }) {
  const [search] = useSearchParams();
  const token = search.get("token");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [missingTokenDismissed, setMissingTokenDismissed] = useState(false);
  const [loading, setLoading] = useState(false);
  const automaticCheckinToken = useRef("");

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      const redirect = `/qr-checkin?token=${encodeURIComponent(token || "")}`;
      localStorage.setItem("redirect", redirect);
    }
  }, [authLoading, user, token]);

  const verify = useCallback(async () => {
    setLoading(true); setError(""); setMessage("");
    try {
      const data = await verifySessionLocation(token);
      setMessage(`${data.message} (${Math.round(data.distanceMeters)} m from campus center)`);
    } catch (err) {
      setError(getLocationErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (authLoading || !user) return;
    if (!token || automaticCheckinToken.current === token) return;
    automaticCheckinToken.current = token;
    verify();
  }, [authLoading, user, token, verify]);

  if (authLoading) return null;
  if (!user) return <Navigate to={`/login?redirect=${encodeURIComponent(`/qr-checkin?token=${token || ""}`)}`} replace />;

  return (
    <section className="card narrow">
      <h1>Class Check-in</h1>
      <ErrorPopup
        message={!token && !missingTokenDismissed ? "Missing QR token." : error}
        onClose={() => {
          setError("");
          if (!token) setMissingTokenDismissed(true);
        }}
      />
      {message && <p className="notice">{message}</p>}
      <button disabled={!token || loading} onClick={verify}>{loading ? "Verifying..." : error ? "Try Location Check-in Again" : "Verify My Campus Location"}</button>
    </section>
  );
}

function AdminPortal({ user }) {
  const [students, setStudents] = useState(null);
  const [selected, setSelected] = useState(null);
  const [history, setHistory] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [sessions, setSessions] = useState(null);
  const [className, setClassName] = useState("");
  const [minutes, setMinutes] = useState(10);
  const [qr, setQr] = useState(null);
  const [enrollment, setEnrollment] = useState(null);
  const [inviteSessionId, setInviteSessionId] = useState("");
  const [inviteAdminCode, setInviteAdminCode] = useState("");
  const [remaining, setRemaining] = useState("");
  const [error, setError] = useState("");
  const [accountForm, setAccountForm] = useState({ fullName: "", email: "", password: "", adminCode: "" });
  const [accountMessage, setAccountMessage] = useState("");
  const [accountSaving, setAccountSaving] = useState(false);

  const loading = !error && (students === null || sessions === null);

  function fetchAdminData() {
    return Promise.all([api.get("/api/students"), api.get("/api/sessions")]);
  }

  useEffect(() => {
    fetchAdminData()
      .then(([studentRes, sessionRes]) => {
        setStudents(studentRes.data);
        setSessions(sessionRes.data);
      })
      .catch((err) => setError(getFriendlyErrorMessage(err, "Unable to load admin data.")));
  }, [setError, setSessions, setStudents]);

  useEffect(() => {
    if (!qr?.expiresAt) {
      setRemaining("");
      return undefined;
    }
    const update = () => {
      const seconds = Math.max(0, Math.ceil((new Date(qr.expiresAt).getTime() - Date.now()) / 1000));
      setRemaining(`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`);
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [qr]);

  async function createSession(event) {
    event.preventDefault();
    try {
      const { data } = await api.post("/api/sessions", { title: className, validityMinutes: minutes });
      setQr(data); setSessions((items) => [data, ...(items || [])]); setClassName("");
    } catch (err) { setError(getFriendlyErrorMessage(err, "Unable to create session.")); }
  }

  async function createInvite() {
    const sessionId = inviteSessionId || sessions?.[0]?._id;
    if (!sessionId) {
      setError("Create a class session before generating an enrollment QR.");
      return;
    }
    if (!inviteAdminCode) {
      setError("Enter the admin code to generate an enrollment QR.");
      return;
    }
    try {
      const { data } = await api.post("/api/invites", { validityMinutes: 60, sessionId, adminCode: inviteAdminCode });
      setEnrollment(data);
    } catch (err) {
      setError(getFriendlyErrorMessage(err, "Unable to create enrollment QR."));
    } finally {
      setInviteAdminCode("");
    }
  }

  async function createAdminAccount(event) {
    event.preventDefault();
    setError("");
    setAccountMessage("");
    setAccountSaving(true);
    try {
      await api.post("/api/admin/accounts", accountForm);
      setAccountMessage("Account created. The new account can now sign in.");
      setAccountForm({ fullName: "", email: "", password: "", adminCode: "" });
    } catch (err) {
      setError(getFriendlyErrorMessage(err, "Unable to create the account."));
    } finally {
      setAccountForm((current) => ({ ...current, password: "", adminCode: "" }));
      setAccountSaving(false);
    }
  }

  async function openStudent(student) {
    setSelected(student);
    setHistory([]);
    setHistoryLoading(true);
    try {
      const { data } = await api.get(`/api/students/${student._id}/attendance`);
      setHistory(data);
    } catch (err) {
      setError(getFriendlyErrorMessage(err, "Unable to load student attendance."));
    } finally {
      setHistoryLoading(false);
    }
  }

  async function mark(sessionId, studentId, status) {
    const remarks = status === "Leave" ? window.prompt("Leave remark (optional)") || "" : "";
    try {
      await api.put(`/api/attendance/${sessionId}/${studentId}`, { status, remarks });
      if (selected) openStudent(selected);
    } catch (err) {
      setError(getFriendlyErrorMessage(err, "Unable to update attendance."));
    }
  }

  async function markAbsent() {
    if (!qr?._id) return setError("Generate or select a class session first.");
    try {
      const { data } = await api.post(`/api/attendance/mark-remaining-absent/${qr._id}`);
      setError(""); alert(`${data.marked} absent record(s) added.`);
    } catch (err) {
      setError(getFriendlyErrorMessage(err, "Unable to update attendance."));
    }
  }

  async function endSession() {
    if (!qr?._id) return;
    try {
      await api.post(`/api/sessions/${qr._id}/end`);
      setQr((current) => current ? { ...current, isActive: false } : current);
      setStudents(null);
      setSessions(null);
      fetchAdminData()
        .then(([studentRes, sessionRes]) => {
          setStudents(studentRes.data);
          setSessions(sessionRes.data);
        })
        .catch((err) => setError(getFriendlyErrorMessage(err, "Unable to load admin data.")));
    } catch (err) {
      setError(getFriendlyErrorMessage(err, "Unable to end the session."));
    }
  }

  return (
    <section>
      <div className="page-heading">
        <div><p className="eyebrow">ADMIN DASHBOARD</p><h1>Admin Portal</h1><p>Manage student enrollment and class attendance sessions.</p></div>
      </div>
      <ErrorPopup message={error} onClose={() => setError("")} />
      <div className="grid">
        <div className="card">
          <h2>Enrollment QR</h2>
          <label>Course
            <select
              value={inviteSessionId || sessions?.[0]?._id || ""}
              onChange={(event) => setInviteSessionId(event.target.value)}
              disabled={!sessions?.length}
            >
              {!sessions?.length && <option value="">Create a class session first</option>}
              {(sessions || []).map((session) => (
                <option key={session._id} value={session._id}>{session.className || session.title}</option>
              ))}
            </select>
          </label>
          <label>Admin Code<input type="password" autoComplete="off" value={inviteAdminCode} onChange={(event) => setInviteAdminCode(event.target.value)} required /></label>
          <button onClick={createInvite} disabled={!sessions?.length || !inviteAdminCode}>Generate Student Enrollment QR</button>
          {enrollment && <div className="qr-box"><div className="qr-code-card"><QRCodeSVG value={enrollment.url} size={180} /></div><p>{enrollment.courseName}</p><p><a href={enrollment.url} target="_blank" rel="noreferrer">Open enrollment link</a></p></div>}
        </div>
        <div className="card">
          <h2>Create administrator account</h2>
          <p className="muted">Requires the configured account code. Student accounts continue to join through course enrollment QR codes.</p>
          <form onSubmit={createAdminAccount}>
            <label>Full name<input value={accountForm.fullName} onChange={(event) => setAccountForm({ ...accountForm, fullName: event.target.value })} required /></label>
            <label>Email<input type="email" value={accountForm.email} onChange={(event) => setAccountForm({ ...accountForm, email: event.target.value })} required /></label>
            <label>Password<input type="password" minLength="6" autoComplete="new-password" value={accountForm.password} onChange={(event) => setAccountForm({ ...accountForm, password: event.target.value })} required /></label>
            <label>Admin Code<input type="password" autoComplete="off" value={accountForm.adminCode} onChange={(event) => setAccountForm({ ...accountForm, adminCode: event.target.value })} required /></label>
            <button type="submit" disabled={accountSaving}>{accountSaving ? "Creating..." : "Create account"}</button>
          </form>
          {accountMessage && <p className="notice" role="status">{accountMessage}</p>}
        </div>
        <div className="card">
          <h2>Class Attendance QR</h2>
          <form onSubmit={createSession}>
            <label>Class title<input value={className} onChange={(e) => setClassName(e.target.value)} required /></label>
            <label>Validity (minutes)<input type="number" min="1" max="180" value={minutes} onChange={(e) => setMinutes(e.target.value)} required /></label>
            <button type="submit">Generate QR</button>
          </form>
          {qr && <div className="qr-box">
            <p className="qr-session-title">{qr.title}</p>
            <p className="qr-session-professor">Professor: {user.fullName}</p>
            <div className="qr-code-card"><QRCodeSVG value={qr.qrUrl} size={180} /></div>
            <p className="muted">Students can scan this active QR from their dashboard to connect to this course.</p>
            <p className="qr-countdown-label">Time remaining</p>
            <p className="qr-countdown">{remaining || "00:00"}</p>
            <p className="muted">Expires: {new Date(qr.expiresAt).toLocaleString()}</p>
            {qr.isActive !== false && <button className="danger" onClick={endSession}>End Session</button>}
          </div>}
        </div>
      </div>

      <div className="grid">
        <div className="card">
          <h2>Students</h2>
          <div className="table-wrap">
            <table><thead><tr><th>Student ID</th><th>Name</th><th>Field</th><th>Email</th></tr></thead>
              <tbody>{loading ? <tr><td colSpan="4" className="table-message">Loading...</td></tr> : (students || []).map((student) => (
                <tr className={`clickable ${selected?._id === student._id ? "selected" : ""}`} key={student._id} onClick={() => openStudent(student)}>
                  <td>{student.studentId}</td><td>{student.fullName}</td><td>{student.field || student.department}</td><td>{student.email}</td>
                </tr>
              ))}{!loading && !(students || []).length && !error && <tr><td colSpan="4" className="table-message">Abhi koi record nahi hai.</td></tr>}</tbody>
            </table>
          </div>
        </div>
        {selected && (
          <div className="card">
            <h2>{selected.fullName} — Attendance</h2>
            {qr && <div className="actions"><button onClick={() => mark(qr._id, selected._id, "Present")}>Mark Present</button><button onClick={() => mark(qr._id, selected._id, "Leave")}>Mark Leave</button></div>}
            <div className="table-wrap"><table><thead><tr><th>Date</th><th>Time</th><th>Class</th><th>Status</th><th>Location</th><th>Snapshot</th></tr></thead>
              <tbody>{historyLoading ? <tr><td colSpan="6" className="table-message">Loading...</td></tr> : history.map((record) => <tr key={record._id}><td>{record.date}</td><td>{record.time}</td><td>{record.sessionId?.title || "-"}</td><td><AttendanceStatus status={record.status} /></td><td>{record.location?.isInCampus ? "In campus" : "-"} {record.location?.distanceMeters != null ? `(${Math.round(record.location.distanceMeters)} m)` : ""}</td><td>{record.capturedImageUrl ? <a href={API_URL + record.capturedImageUrl} target="_blank" rel="noreferrer"><img className="thumb" src={API_URL + record.capturedImageUrl} alt="Snapshot" /></a> : "-"}</td></tr>)}{!historyLoading && !history.length && <tr><td colSpan="6" className="table-message">Abhi koi record nahi hai.</td></tr>}</tbody>
            </table></div>
          </div>
        )}
      </div>
      {qr && <button className="secondary" onClick={markAbsent}>Mark Remaining Students Absent</button>}
      <div className="section-heading"><h2>Recent Sessions</h2><p>Previously created class attendance sessions.</p></div>
      <div className="table-wrap"><table><thead><tr><th>Class</th><th>Created</th><th>Expires</th><th>Status</th></tr></thead><tbody>{loading ? <tr><td colSpan="4" className="table-message">Loading...</td></tr> : (sessions || []).map((session) => <tr key={session._id}><td>{session.title}</td><td>{new Date(session.createdAt).toLocaleString()}</td><td>{new Date(session.expiresAt).toLocaleString()}</td><td><span className={`session-status ${session.isActive ? "active" : "ended"}`}>{session.isActive ? "Active" : "Ended"}</span></td></tr>)}{!loading && !(sessions || []).length && !error && <tr><td colSpan="4" className="table-message">Abhi koi record nahi hai.</td></tr>}</tbody></table></div>
    </section>
  );
}

function App() {
  const auth = useAuth();
  return (
    <Layout user={auth.user} logout={auth.logout}>
      <ErrorPopup message={auth.error} onClose={auth.clearError} />
      <Routes>
        <Route path="/" element={auth.loading ? null : <Navigate to={auth.user ? (auth.user.role === "admin" ? "/admin" : "/student") : "/login"} replace />} />
        <Route path="/login" element={<Login auth={auth} />} />
        <Route path="/register" element={<Register />} />
        <Route path="/student" element={<Protected user={auth.user} loading={auth.loading} role="student"><StudentAttendance user={auth.user} /></Protected>} />
        <Route path="/admin" element={<Protected user={auth.user} loading={auth.loading} role="admin"><AdminPortal user={auth.user} /></Protected>} />
        <Route path="/qr-checkin" element={<QRCheckin user={auth.user} authLoading={auth.loading} />} />
      </Routes>
    </Layout>
  );
}

export default function AppRoot() {
  return <BrowserRouter><App /></BrowserRouter>;
}
