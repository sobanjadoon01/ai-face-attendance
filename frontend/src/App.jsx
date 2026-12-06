import { useEffect, useState } from "react";
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import axios from "axios";
import { QRCodeSVG } from "qrcode.react";
import BrandLogo from "./components/BrandLogo.jsx";

const API_URL = import.meta.env.VITE_API_URL || "http://localhost:5000";

const api = axios.create({ baseURL: API_URL });
api.interceptors.request.use((config) => {
  const token = localStorage.getItem("token");
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

function useAuth() {
  const [user, setUser] = useState(() => JSON.parse(localStorage.getItem("user") || "null"));
  const [loading, setLoading] = useState(false);

  function saveAuth(data) {
    localStorage.setItem("token", data.token);
    localStorage.setItem("user", JSON.stringify(data.user));
    setUser(data.user);
  }

  function logout() {
    localStorage.removeItem("token");
    localStorage.removeItem("user");
    setUser(null);
  }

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

function Protected({ user, role, children }) {
  if (!user) return <Navigate to="/login" replace />;
  if (role && user.role !== role) return <Navigate to={user.role === "admin" ? "/admin" : "/student"} replace />;
  return children;
}

function StudentAttendance({ user }) {
  const [records, setRecords] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    api.get("/api/attendance/my")
      .then(({ data }) => setRecords(data))
      .catch((err) => setError(err.response?.data?.message || "Unable to load attendance"))
      .finally(() => setLoading(false));
  }, [user]);
  return (
    <section>
      <div className="page-heading">
        <div><p className="eyebrow">STUDENT DASHBOARD</p><h1>My Attendance</h1><p>Review your attendance and class check-ins.</p></div>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="table-wrap">
        <table><thead><tr><th>Date</th><th>Time</th><th>Class</th><th>Status</th><th>Location</th><th>Snapshot</th></tr></thead>
          <tbody>{loading ? <tr><td colSpan="6" className="table-message">Loading...</td></tr> : records.map((record) => (
            <tr key={record._id}>
              <td>{record.date}</td><td>{record.time}</td>
              <td>{record.sessionId?.title || record.sessionId?.className || "-"}</td>
              <td><AttendanceStatus status={record.status} /></td>
              <td>{record.location?.isInCampus ? "In campus" : "Not recorded"}{record.location?.distanceMeters != null && ` (${Math.round(record.location.distanceMeters)} m)`}</td>
              <td>{record.capturedImageUrl ? <a href={API_URL + record.capturedImageUrl} target="_blank" rel="noreferrer"><img className="thumb" src={API_URL + record.capturedImageUrl} alt="Attendance snapshot" /></a> : "-"}</td>
            </tr>
          ))}{!loading && !records.length && !error && <tr><td colSpan="6" className="table-message">Abhi koi record nahi hai.</td></tr>}</tbody>
        </table>
      </div>
    </section>
  );
}

function AttendanceStatus({ status }) {
  return <span className={`status ${status.toLowerCase()}`}>{status}</span>;
}

function QRCheckin({ user }) {
  const [search] = useSearchParams();
  const token = search.get("token");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!user) {
      const redirect = `/qr-checkin?token=${encodeURIComponent(token || "")}`;
      localStorage.setItem("redirect", redirect);
    }
  }, [user, token]);

  if (!user) return <Navigate to={`/login?redirect=${encodeURIComponent(`/qr-checkin?token=${token || ""}`)}`} replace />;

  function verify() {
    setLoading(true); setError(""); setMessage("");
    if (!navigator.geolocation) {
      setError("Geolocation is unavailable in this browser.");
      setLoading(false);
      return;
    }
    navigator.geolocation.getCurrentPosition(async (position) => {
      try {
        const { data } = await api.post("/api/qr/verify-location", {
          qrToken: token, lat: position.coords.latitude, lng: position.coords.longitude
        });
        setMessage(`${data.message} (${Math.round(data.distanceMeters)} m from campus center)`);
      } catch (err) {
        setError(err.response?.data?.message || "Location verification failed");
      } finally {
        setLoading(false);
      }
    }, (geoError) => {
      setLoading(false);
      setError(geoError.code === 1 ? "Location permission denied." : geoError.code === 2 ? "Location unavailable." : "Location request timed out.");
    }, { enableHighAccuracy: true, timeout: 10000 });
  }

  return (
    <section className="card narrow">
      <h1>Class Check-in</h1>
      {!token && <p className="error">Missing QR token.</p>}
      {error && <p className="error">{error}</p>}
      {message && <p className="notice">{message}</p>}
      <button disabled={!token || loading} onClick={verify}>{loading ? "Verifying..." : "Verify My Campus Location"}</button>
    </section>
  );
}

function AdminPortal() {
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
            <div className="qr-code-card"><QRCodeSVG value={qr.qrUrl} size={180} /></div>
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
  const navigate = useNavigate();
  function logout() { auth.logout(); navigate("/login"); }
  return (
    <Layout user={auth.user} logout={logout}>
      <Routes>
        <Route path="/" element={<Navigate to={auth.user ? (auth.user.role === "admin" ? "/admin" : "/student") : "/login"} replace />} />
        <Route path="/login" element={<Login auth={auth} />} />
        <Route path="/register" element={<Register />} />
        <Route path="/student" element={<Protected user={auth.user} role="student"><StudentAttendance user={auth.user} /></Protected>} />
        <Route path="/admin" element={<Protected user={auth.user} role="admin"><AdminPortal /></Protected>} />
        <Route path="/qr-checkin" element={<QRCheckin user={auth.user} />} />
      </Routes>
    </Layout>
  );
}

export default function AppRoot() {
  return <BrowserRouter><App /></BrowserRouter>;
}
