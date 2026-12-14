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
  if (
    error.config?._authToken
    && error.config._authToken === localStorage.getItem("token")
    && (status === 401 || (status === 403 && !isLocationRejection))
  ) {
    window.dispatchEvent(new Event(AUTH_INVALID_EVENT));
  }
  return Promise.reject(error);
});

function getLocationErrorMessage(error) {
  if (error.response?.data?.message) return error.response.data.message;
  if (error.code === 1) return "Location permission denied. Allow location access and try again.";
  if (error.code === 2) return "Location is unavailable. Check your device location settings.";
  if (error.code === 3) return "Location request timed out. Try again.";
  return error.message || "Location verification failed";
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

  const saveAuth = useCallback((data) => {
    localStorage.setItem("token", data.token);
    localStorage.setItem("user", JSON.stringify(data.user));
    setUser(data.user);
    setLoading(false);
  }, []);

  const logout = useCallback(() => {
    localStorage.removeItem("token");
    localStorage.removeItem("user");
    setUser(null);
    setLoading(false);
    if (window.location.pathname !== "/login") navigate("/login", { replace: true });
  }, [navigate]);

  useEffect(() => {
    window.addEventListener(AUTH_INVALID_EVENT, logout);
    return () => window.removeEventListener(AUTH_INVALID_EVENT, logout);
  }, [logout]);

  useEffect(() => {
    const token = localStorage.getItem("token");
    const expiry = token ? getTokenExpiry(token) : null;
    if (expiry === null) return undefined;
    const timer = window.setTimeout(logout, Math.max(expiry - Date.now(), 0));
    return () => window.clearTimeout(timer);
  }, [user, logout]);

  useEffect(() => {
    const token = localStorage.getItem("token");
    if (!token) {
      localStorage.removeItem("user");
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
        localStorage.setItem("user", JSON.stringify(data.user));
        setUser(data.user);
      })
      .catch((error) => {
        if (!active || localStorage.getItem("token") !== token) return;
        localStorage.removeItem("user");
        const status = error.response?.status;
        if (status === 401 || status === 403 || !hasValidTokenExpiry(token)) logout();
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => { active = false; };
  }, [logout]);

  return { user, loading, setLoading, saveAuth, logout };
}

function Layout({ user, logout, children }) {
  return (
    <div className="app">
      <header>
        <Link className="brand" to="/"><BrandLogo /><span>FaceAttend</span></Link>
        {user && (
          <nav>
            {user.role === "admin" ? <Link to="/admin">Admin Portal</Link> : <Link to="/student">My Attendance</Link>}
            <span className="user-name">{user.fullName}</span>
            <span className="role-badge">{user.role === "admin" ? "Admin" : "Student"}</span>
            <button className="logout-button" onClick={logout}>Logout</button>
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
      setError(err.response?.data?.message || "Login failed");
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
        {error && <p className="error">{error}</p>}
        <form onSubmit={submit}>
          <label>Email<input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></label>
          <label>Password<input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required /></label>
          <button type="submit">Login</button>
        </form>
        <p className="auth-switch">New to FaceAttend? <Link to="/register">Create an account</Link></p>
      </section>
    </div>
  );
}

function Register() {
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const [role, setRole] = useState("student");
  const [form, setForm] = useState({ fullName: "", studentId: "", department: "", field: "", semester: "", email: "", phone: "", password: "", adminSecretCode: "" });
  const [face, setFace] = useState(null);
  const [error, setError] = useState("");

  async function submit(event) {
    event.preventDefault();
    setError("");
    const data = new FormData();
    Object.entries(form).forEach(([key, value]) => data.append(key, value));
    data.append("role", role);
    data.append("invite", search.get("invite") || "");
    if (face) data.append("faceImage", face);
    try {
      await api.post("/api/auth/register", data, { headers: { "Content-Type": "multipart/form-data" } });
      navigate("/login");
    } catch (err) {
      setError(err.response?.data?.message || "Registration failed");
    }
  }

  return (
    <div className="auth-layout register-layout">
      <aside className="auth-panel">
        <div className="auth-brand"><BrandLogo /><span>FaceAttend</span></div>
        <div>
          <p className="eyebrow">GET STARTED</p>
          <h1>Make every class count.</h1>
          <p className="auth-tagline">Join your campus community and keep attendance simple.</p>
        </div>
        <p className="auth-panel-footnote">Quick setup · One account · Ready for class</p>
      </aside>
      <section className="card auth-card">
        <div className="auth-card-heading">
          <p className="eyebrow">CREATE YOUR ACCOUNT</p>
          <h2>Sign up for FaceAttend</h2>
          <p>Enter your details to get started.</p>
        </div>
        {search.get("invite") && <p className="notice">You are registering through a student enrollment link.</p>}
        {error && <p className="error">{error}</p>}
        <form onSubmit={submit}>
          <label>Register as
            <select value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="student">Student</option>
              <option value="admin">Admin (Professor)</option>
            </select>
          </label>
          {role === "admin" && <label>Admin Secret Code<input type="password" value={form.adminSecretCode} onChange={(e) => setForm({ ...form, adminSecretCode: e.target.value })} required /></label>}
          <label>Full Name<input value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} required /></label>
          {role === "student" && (
            <>
              <label>Student ID<input value={form.studentId} onChange={(e) => setForm({ ...form, studentId: e.target.value })} required /></label>
              <label>Department / Field<input value={form.department} onChange={(e) => setForm({ ...form, department: e.target.value, field: e.target.value })} required /></label>
              <label>Semester (optional)<input value={form.semester} onChange={(e) => setForm({ ...form, semester: e.target.value })} /></label>
              <label>Front-facing Face Photo<input type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => setFace(e.target.files?.[0] || null)} required /></label>
            </>
          )}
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
    Promise.all([api.get("/api/attendance/my"), api.get("/api/connections/my")])
      .then(([attendance, courses]) => {
        setRecords(attendance.data);
        setConnections(courses.data);
      })
      .catch((err) => setError(err.response?.data?.message || "Unable to load attendance"))
      .finally(() => setLoading(false));
  }, [user]);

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
    const locationCheck = verifySessionLocation(qrToken).then(
      (data) => ({ data }),
      (error) => ({ error })
    );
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
      setSelectedCourseId(data._id);
      connectionMessage = `Connected to ${data.professorId.fullName} — ${data.courseName}.`;
    } catch (err) {
      setScanError(err.response?.data?.message || "Unable to connect to this course");
    }
    try {
      const locationResult = await locationCheck;
      if (locationResult.error) throw locationResult.error;
      const location = locationResult.data;
      setScanMessage(`${connectionMessage ? `${connectionMessage} ` : ""}${location.message} (${Math.round(location.distanceMeters)} m from campus center).`);
    } catch (err) {
      setScanError((current) => [current, getLocationErrorMessage(err)].filter(Boolean).join(" "));
      if (connectionMessage) setScanMessage(connectionMessage);
    } finally {
      setJoining(false);
    }
  }, []);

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
      } catch (scanFailure) {
        if (!active) return;
        setScanning(false);
        setScanError(scanFailure.message || "Unable to start the camera. Check camera permissions and try again.");
      }
    }
    startScanner();
    return () => {
      active = false;
      controls?.stop();
    };
  }, [scanning]);

  const selectedCourse = connections.find((connection) => connection._id === selectedCourseId);
  const visibleRecords = selectedCourse
    ? records.filter((record) => {
      const session = record.sessionId;
      const sessionProfessorId = session?.createdBy?._id || session?.createdBy;
      return String(sessionProfessorId) === String(selectedCourse.professorId?._id || selectedCourse.professorId)
        && (session?.className || session?.title) === selectedCourse.courseName;
    })
    : records;
  const profileImage = assetUrl(user.faceImageUrl);
  const initials = user.fullName.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase();

  return (
    <section>
      <div className="page-heading">
        <div><p className="eyebrow">STUDENT DASHBOARD</p><h1>My Attendance</h1><p>Review your courses, attendance and class check-ins.</p></div>
        <button onClick={() => { setScanError(""); setScanMessage(""); setScanning((value) => !value); }}>
          {scanning ? "Stop QR Scanner" : "Scan Course QR"}
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="student-dashboard">
        <aside className="card student-sidebar">
          <h2>Connected Courses</h2>
          <button className={`course-link ${!selectedCourseId ? "selected" : ""}`} onClick={() => setSelectedCourseId("")}>
            <span>All attendance</span><span className="course-count">{records.length}</span>
          </button>
          {connections.map((connection) => (
            <button className={`course-link ${selectedCourseId === connection._id ? "selected" : ""}`} key={connection._id} onClick={() => setSelectedCourseId(connection._id)}>
              <span><strong>{connection.professorId?.fullName || "Professor"}</strong><small>{connection.courseName}</small></span>
            </button>
          ))}
          {!loading && !connections.length && <p className="muted">Scan a professor's active course QR to connect.</p>}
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
          {scanError && <p className="error">{scanError}</p>}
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
      {!token && <p className="error">Missing QR token.</p>}
      {error && <p className="error">{error}</p>}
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
  const [remaining, setRemaining] = useState("");
  const [error, setError] = useState("");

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
      .catch((err) => setError(err.response?.data?.message || "Unable to load admin data"));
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
    } catch (err) { setError(err.response?.data?.message || "Unable to create session"); }
  }

  async function createInvite() {
    try {
      const { data } = await api.post("/api/invites", { validityMinutes: 60 });
      setEnrollment(data);
    } catch (err) { setError(err.response?.data?.message || "Unable to create enrollment QR"); }
  }

  async function openStudent(student) {
    setSelected(student);
    setHistory([]);
    setHistoryLoading(true);
    try {
      const { data } = await api.get(`/api/students/${student._id}/attendance`);
      setHistory(data);
    } catch (err) {
      setError(err.response?.data?.message || "Unable to load student attendance");
    } finally {
      setHistoryLoading(false);
    }
  }

  async function mark(sessionId, studentId, status) {
    const remarks = status === "Leave" ? window.prompt("Leave remark (optional)") || "" : "";
    await api.put(`/api/attendance/${sessionId}/${studentId}`, { status, remarks });
    if (selected) openStudent(selected);
  }

  async function markAbsent() {
    if (!qr?._id) return setError("Generate or select a class session first.");
    const { data } = await api.post(`/api/attendance/mark-remaining-absent/${qr._id}`);
    setError(""); alert(`${data.marked} absent record(s) added.`);
  }

  async function endSession() {
    if (!qr?._id) return;
    await api.post(`/api/sessions/${qr._id}/end`);
    setQr((current) => current ? { ...current, isActive: false } : current);
    setStudents(null);
    setSessions(null);
    fetchAdminData()
      .then(([studentRes, sessionRes]) => {
        setStudents(studentRes.data);
        setSessions(sessionRes.data);
      })
      .catch((err) => setError(err.response?.data?.message || "Unable to load admin data"));
  }

  return (
    <section>
      <div className="page-heading">
        <div><p className="eyebrow">ADMIN DASHBOARD</p><h1>Admin Portal</h1><p>Manage student enrollment and class attendance sessions.</p></div>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="grid">
        <div className="card">
          <h2>Enrollment QR</h2>
          <button onClick={createInvite}>Generate Student Registration QR</button>
          {enrollment && <div className="qr-box"><div className="qr-code-card"><QRCodeSVG value={enrollment.url} size={180} /></div><p><a href={enrollment.url} target="_blank" rel="noreferrer">Open registration link</a></p></div>}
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
