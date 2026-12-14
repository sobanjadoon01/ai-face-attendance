import { useCallback, useEffect, useRef, useState } from "react";
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import axios from "axios";
import { QRCodeSVG } from "qrcode.react";
import BrandLogo from "./components/BrandLogo.jsx";

const configuredApiUrl = import.meta.env.VITE_API_URL;
const isLocalApiUrl = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/i.test(configuredApiUrl || "");
const API_URL = import.meta.env.PROD && (!configuredApiUrl || isLocalApiUrl)
  ? "https://face-attendence-system-m51y.onrender.com"
  : configuredApiUrl || "http://localhost:5000";
const AUTH_INVALID_EVENT = "faceattend:auth-invalid";
const PORTAL_NAV_OPEN_EVENT = "faceattend:open-portal-navigation";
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
  if (error.response) {
    const message = error.response.data?.message;
    if (
      error.response.status === 403
      && typeof message === "string"
      && /outside the campus|join this professor/i.test(message)
    ) {
      return message;
    }
    return getFriendlyErrorMessage(error, "Location verification failed. Please try again.");
  }
  if (error.code === 1 || error.name === "NotAllowedError") {
    return "Location permission is blocked. Allow location for this site in your browser or device settings, then retry. If you cannot enable it, contact your instructor for attendance assistance.";
  }
  if (error.code === 2 || error.code === "LOCATION_UNAVAILABLE") {
    return "Your device could not determine your location. Turn on Location Services, move somewhere with a clearer signal, and retry. If it remains unavailable, contact your instructor for attendance assistance.";
  }
  if (error.code === 3 || error.name === "TimeoutError") {
    return "The location request timed out. Keep Location Services on, move somewhere with a clearer signal, and retry.";
  }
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
      <span className="error-toast-icon" aria-hidden="true">!</span>
      <div className="error-toast-content">
        <strong className="error-toast-title">Unable to complete this action</strong>
        <span className="error-toast-message">{message}</span>
      </div>
      <button type="button" onClick={onClose} aria-label="Dismiss error">×</button>
    </div>
  );
}

function LoadingOverlay({ active, message = "Loading..." }) {
  if (!active) return null;
  return (
    <div className="loading-overlay" role="status" aria-live="polite" aria-busy="true">
      <div className="loading-card">
        <span className="loading-spinner" aria-hidden="true" />
        <span>{message}</span>
      </div>
    </div>
  );
}

function PopupModal({ title, onClose, children, className = "" }) {
  useEffect(() => {
    function handleKeyDown(event) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section className={`popup-modal card ${className}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="popup-modal-heading">
          <h2>{title}</h2>
          <button className="modal-close" type="button" onClick={onClose} aria-label={`Close ${title}`}>×</button>
        </div>
        {children}
      </section>
    </div>
  );
}

function PortalSidebar({
  user,
  contextLabel,
  footerIcon,
  footerTitle,
  footerDetail,
  expanded,
  onToggleExpanded,
  mobileOpen,
  setMobileOpen,
  children
}) {
  useEffect(() => {
    function handleOpenMobile() {
      setMobileOpen(true);
    }
    window.addEventListener(PORTAL_NAV_OPEN_EVENT, handleOpenMobile);
    return () => window.removeEventListener(PORTAL_NAV_OPEN_EVENT, handleOpenMobile);
  }, [setMobileOpen]);

  useEffect(() => {
    if (!mobileOpen) return undefined;
    function handleKeyDown(event) {
      if (event.key === "Escape") setMobileOpen(false);
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [mobileOpen, setMobileOpen]);

  const initials = user?.fullName?.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "?";
  return (
    <>
      {mobileOpen && <button className="sidebar-scrim" type="button" onClick={() => setMobileOpen(false)} aria-label="Close navigation menu" />}
      <aside className={`card portal-sidebar ${expanded ? "" : "collapsed"} ${mobileOpen ? "mobile-open" : ""}`}>
        <button
          className="sidebar-collapse-toggle"
          type="button"
          onClick={onToggleExpanded}
          aria-label={expanded ? "Collapse sidebar" : "Expand sidebar"}
          title={expanded ? "Collapse sidebar" : "Expand sidebar"}
        >
          <span aria-hidden="true">{expanded ? "‹" : "›"}</span>
        </button>
        <div className="sidebar-profile">
          <span className="sidebar-avatar" aria-hidden="true">{initials}</span>
          <span className="sidebar-profile-copy">
            <strong className="sidebar-label">{user?.fullName || "Portal"}</strong>
            <small className="sidebar-label">{contextLabel}</small>
          </span>
        </div>
        <div className="sidebar-content">{children}</div>
        <div className="sidebar-footer">
          <span className="sidebar-icon" aria-hidden="true">{footerIcon}</span>
          <span className="sidebar-footer-copy sidebar-label">
            <strong>{footerTitle}</strong>
            <small>{footerDetail}</small>
          </span>
        </div>
      </aside>
    </>
  );
}

async function verifySessionLocation(qrToken) {
  const isLocalhost = /^(localhost|127(?:\.\d{1,3}){3}|::1)$/i.test(window.location.hostname);
  if (window.isSecureContext === false || (window.location.protocol !== "https:" && !isLocalhost)) {
    throw new Error("Location check-in requires a secure HTTPS connection. Open the HTTPS site and retry. If HTTPS is unavailable, contact your instructor for attendance assistance.");
  }
  if (!navigator.geolocation) {
    const error = new Error("This browser does not support location check-in. Try an up-to-date browser on a device with Location Services, or contact your instructor for attendance assistance.");
    error.code = "LOCATION_UNAVAILABLE";
    throw error;
  }
  let position;
  try {
    if (navigator.permissions?.query) {
      try {
        const permission = await navigator.permissions.query({ name: "geolocation" });
        if (permission.state === "denied") {
          const error = new Error("Location permission is blocked.");
          error.code = 1;
          throw error;
        }
      } catch (error) {
        if (error.code === 1) throw error;
        // Some mobile browsers do not implement the permissions query for location.
      }
    }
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

function portalForRole(role) {
  if (role === "admin") return "/admin";
  if (role === "professor") return "/professor";
  return "/student";
}

function Layout({ user, logout, children, loadingMessage }) {
  const location = useLocation();
  const showUserNav = !["/login", "/register"].includes(location.pathname);
  return (
    <div className="app">
      <header>
        <Link className="brand" to="/"><BrandLogo /><span>FaceAttend</span></Link>
        {user && showUserNav && (
          <nav>
            <button
              className="portal-menu-trigger secondary"
              type="button"
              aria-label="Open portal navigation"
              onClick={() => window.dispatchEvent(new Event(PORTAL_NAV_OPEN_EVENT))}
            >☰</button>
            {user.role === "admin"
              ? <Link to="/admin">Portal</Link>
              : user.role === "professor"
                ? <Link to="/professor">Portal</Link>
                : <Link to="/student">My Attendance</Link>}
            <span className="user-name">{user.fullName}</span>
            <button className="logout-button" onClick={() => logout()}>Logout</button>
          </nav>
        )}
      </header>
      <main aria-busy={Boolean(loadingMessage)}>{children}</main>
      <LoadingOverlay active={Boolean(loadingMessage)} message={loadingMessage} />
    </div>
  );
}

function Login({ auth }) {
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const [form, setForm] = useState({ email: "", password: "" });
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function submit(event) {
    event.preventEvent?.();
    event.preventDefault();
    if (submitting) return;
    setError("");
    setSubmitting(true);
    try {
      const { data } = await api.post("/api/auth/login", form);
      auth.saveAuth(data);
      const redirect = localStorage.getItem("redirect") || portalForRole(data.user.role);
      localStorage.removeItem("redirect");
      navigate(search.get("redirect") || redirect, { replace: true });
    } catch (err) {
      setError(getFriendlyErrorMessage(err, "Login failed. Please try again."));
    } finally {
      setSubmitting(false);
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
          <button type="submit" disabled={submitting}>{submitting ? "Signing in..." : "Login"}</button>
        </form>
        <p className="auth-switch">Student access is provided through a professor's enrollment QR.</p>
      </section>
      <LoadingOverlay active={submitting} message="Signing in..." />
    </div>
  );
}

function Register() {
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const [form, setForm] = useState({ fullName: "", studentId: "", department: "", field: "", semester: "", email: "", phone: "", password: "" });
  const [face, setFace] = useState(null);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function submit(event) {
    event.preventDefault();
    if (submitting) return;
    setError("");
    setSubmitting(true);
    try {
      const data = new FormData();
      Object.entries(form).forEach(([key, value]) => data.append(key, value));
      data.append("role", "student");
      data.append("invite", search.get("invite") || "");
      if (face) data.append("faceImage", face);
      await api.post("/api/auth/register", data, { headers: { "Content-Type": "multipart/form-data" } });
      navigate("/login");
    } catch (err) {
      setError(getFriendlyErrorMessage(err, "Registration failed. Please try again."));
    } finally {
      setSubmitting(false);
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
          <button type="submit" disabled={submitting}>{submitting ? "Creating account..." : "Sign Up"}</button>
        </form>
        <p className="auth-switch">Already registered? <Link to="/login">Log in</Link></p>
      </section>
      <LoadingOverlay active={submitting} message="Creating your account..." />
    </div>
  );
}

function Protected({ user, loading, role, children }) {
  if (loading) return null;
  if (!user) return <Navigate to="/login" replace />;
  if (role && user.role !== role) return <Navigate to={portalForRole(user.role)} replace />;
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
  const [cameraStarting, setCameraStarting] = useState(false);
  const [activeModal, setActiveModal] = useState("");
  const [sidebarExpanded, setSidebarExpanded] = useState(true);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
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
    if (joining) return;
    setMobileSidebarOpen(false);
    if (connectionId === selectedCourseId) return;
    setError("");
    setLoading(true);
    setSelectedCourseId(connectionId);
  }

  function openScanner() {
    setScanError("");
    setScanMessage("");
    setActiveModal("scanner");
    setScanning(true);
  }

  function closeScanner() {
    setScanning(false);
    setCameraStarting(false);
    setActiveModal((current) => current === "scanner" ? "" : current);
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
    if (!scanning || activeModal !== "scanner" || !videoRef.current) return undefined;
    let active = true;
    let controls;
    const videoElement = videoRef.current;
    function stopCamera() {
      controls?.stop();
      videoElement.srcObject?.getTracks?.().forEach((track) => track.stop());
      videoElement.srcObject = null;
    }
    async function startScanner() {
      setCameraStarting(true);
      try {
        const { BrowserMultiFormatReader } = await import("@zxing/browser");
        if (!active) return;
        const reader = new BrowserMultiFormatReader();
        controls = await reader.decodeFromVideoDevice(undefined, videoElement, (result, _error, scannerControls) => {
          controls = scannerControls || controls;
          if (!active || !result) return;
          active = false;
          stopCamera();
          setScanning(false);
          setCameraStarting(false);
          setActiveModal("");
          joinQrRef.current?.(result.getText());
        });
        if (!active) stopCamera();
        else setCameraStarting(false);
      } catch {
        if (!active) return;
        setCameraStarting(false);
        setScanning(false);
        setActiveModal("");
        setScanError("Unable to start the camera. Check camera permissions and try again.");
      }
    }
    startScanner();
    return () => {
      active = false;
      stopCamera();
    };
  }, [scanning, activeModal]);

  const selectedCourse = connections.find((connection) => connection._id === selectedCourseId);
  const visibleRecords = records;
  const profileImage = assetUrl(user.faceImageUrl);
  const initials = user.fullName.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase();

  return (
    <section>
      <div className="page-heading">
        <div><p className="eyebrow">STUDENT DASHBOARD</p><h1>My Attendance</h1><p>Review your courses, attendance and class check-ins.</p></div>
      </div>
      <ErrorPopup
        message={[error, scanError].filter(Boolean).join(" ")}
        onClose={() => { setError(""); setScanError(""); }}
      />
      <div className={`student-dashboard ${sidebarExpanded ? "" : "sidebar-collapsed"}`}>
        <PortalSidebar
          user={user}
          contextLabel="Student workspace"
          footerIcon={String(connections.length)}
          footerTitle="Joined courses"
          footerDetail={`${connections.length} professor${connections.length === 1 ? "" : "s"} connected`}
          expanded={sidebarExpanded}
          onToggleExpanded={() => setSidebarExpanded((value) => !value)}
          mobileOpen={mobileSidebarOpen}
          setMobileOpen={setMobileSidebarOpen}
        >
          <div className="sidebar-group">
            <p className="sidebar-section-label">QUICK ACCESS</p>
            <button className="sidebar-action" type="button" onClick={() => { setActiveModal("profile"); setMobileSidebarOpen(false); }}>
              <span className="sidebar-icon">◎</span><span className="sidebar-label">Personal Details</span>
            </button>
            <button className="sidebar-action" type="button" disabled={!selectedCourse} onClick={() => { setActiveModal("course-sessions"); setMobileSidebarOpen(false); }}>
              <span className="sidebar-icon">▤</span><span className="sidebar-label">Course Sessions</span>
            </button>
            <button disabled={loading || joining} className={`portal-nav-item ${!selectedCourseId ? "selected" : ""}`} onClick={() => selectCourse("")} title="All attendance">
              <span className="sidebar-icon">A</span><span className="sidebar-label">All attendance</span>
            </button>
          </div>
          <div className="sidebar-group">
            <p className="sidebar-section-label">JOINED PROFESSORS / COURSES</p>
            {connections.map((connection) => (
              <button disabled={loading || joining} className={`portal-nav-item ${selectedCourseId === connection._id ? "selected" : ""}`} key={connection._id} onClick={() => selectCourse(connection._id)} title={`${connection.professorId?.fullName || "Professor"} — ${connection.courseName}`}>
                <span className="sidebar-icon">{connection.professorId?.fullName?.charAt(0)?.toUpperCase() || "P"}</span>
                <span className="sidebar-label"><strong>{connection.professorId?.fullName || "Professor"}</strong><small>{connection.courseName}</small></span>
              </button>
            ))}
            {!loading && !connections.length && <p className="muted">Scan a professor's active course QR to join.</p>}
          </div>
        </PortalSidebar>
        <div className="student-content">
          {scanMessage && <p className="notice">{scanMessage}</p>}

          {selectedCourse && <p className="selected-course-caption">Showing attendance for <strong>{selectedCourse.professorId?.fullName}</strong> · {selectedCourse.courseName}</p>}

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
      <button className="student-scanner-trigger" type="button" disabled={joining} onClick={openScanner}>
        <span aria-hidden="true">⌕</span> Scan to Join Course
      </button>
      {activeModal === "profile" && <PopupModal title="Personal Details" onClose={() => setActiveModal("")}>
        <div className="personal-details modal-personal-details">
          <div className="profile-image">
            {profileImage && !profileImageError
              ? <img src={profileImage} alt={`${user.fullName}'s profile`} onError={() => setProfileImageError(true)} />
              : <span aria-label="Profile image unavailable">{initials || "S"}</span>}
          </div>
          <div className="profile-information">
            <h3>{user.fullName}</h3>
            <div className="profile-fields">
              <p><strong>Student ID</strong>{user.studentId || "—"}</p>
              <p><strong>Email</strong>{user.email || "—"}</p>
              <p><strong>Department / Field</strong>{user.department || user.field || "—"}</p>
              <p><strong>Semester</strong>{user.semester || "—"}</p>
            </div>
          </div>
        </div>
      </PopupModal>}
      {activeModal === "course-sessions" && selectedCourse && <PopupModal title={selectedCourse.courseName} onClose={() => setActiveModal("")}>
        <p>Professor: <strong>{selectedCourse.professorId?.fullName || "Professor"}</strong></p>
        <h3 className="subheading">Course Sessions</h3>
        {selectedCourse.sessions?.length
          ? <ul className="course-sessions">{selectedCourse.sessions.map((courseSession) => (
            <li key={courseSession._id}>
              <span>{courseSession.title || courseSession.className}</span>
              <small>{new Date(courseSession.createdAt).toLocaleString()} · {courseSession.isActive && new Date(courseSession.expiresAt) > new Date() ? "Live" : "Ended"}</small>
            </li>
          ))}</ul>
          : <p className="muted">No sessions are listed for this course yet.</p>}
      </PopupModal>}
      {activeModal === "scanner" && <PopupModal title="Scan a Course QR" onClose={closeScanner} className="scanner-modal">
        <p>Point your camera at a professor's active session QR code.</p>
        <video ref={videoRef} className="qr-scanner-video" autoPlay muted playsInline />
        {cameraStarting && <p className="camera-loading">Starting camera...</p>}
        <button className="secondary" disabled={joining} onClick={closeScanner}>Close Scanner</button>
      </PopupModal>}
      <LoadingOverlay
        active={loading || joining}
        message={joining ? "Joining course and checking campus location..." : "Loading attendance and courses..."}
      />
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
      <LoadingOverlay active={loading} message="Verifying campus location..." />
    </section>
  );
}

function AdminPortal({ user }) {
  const [professors, setProfessors] = useState(null);
  const [selectedId, setSelectedId] = useState("");
  const [form, setForm] = useState({ fullName: "", phone: "", email: "", courses: "", password: "" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [createdCredentials, setCreatedCredentials] = useState(null);
  const [sidebarExpanded, setSidebarExpanded] = useState(true);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [activeModal, setActiveModal] = useState("");
  const selected = (professors || []).find((professor) => professor._id === selectedId);

  const loadProfessors = useCallback(async () => {
    const { data } = await api.get("/api/admin/professors");
    setProfessors(data);
    setSelectedId((current) => data.some((professor) => professor._id === current)
      ? current
      : data[0]?._id || "");
  }, []);

  useEffect(() => {
    let active = true;
    api.get("/api/admin/professors")
      .then(({ data }) => {
        if (!active) return;
        setProfessors(data);
        setSelectedId(data[0]?._id || "");
      })
      .catch((err) => {
        if (active) {
          setProfessors([]);
          setError(getFriendlyErrorMessage(err, "Unable to load professor accounts."));
        }
      });
    return () => { active = false; };
  }, []);

  function generatePassword() {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
    const randomValues = crypto.getRandomValues(new Uint32Array(10));
    const password = Array.from(randomValues, (value) => alphabet[value % alphabet.length]).join("");
    setForm((current) => ({ ...current, password }));
    setNotice("");
  }

  async function copyPassword() {
    if (!form.password) return;
    try {
      await navigator.clipboard.writeText(form.password);
      setNotice("Generated password copied. Share it securely with the professor.");
    } catch {
      setError("Clipboard access is unavailable. Select and copy the password manually.");
    }
  }

  async function createProfessor(event) {
    event.preventDefault();
    setError("");
    setNotice("");
    setCreatedCredentials(null);
    setSaving(true);
    try {
      const courses = form.courses.split(/[,\n]/).map((course) => course.trim()).filter(Boolean);
      const generatedPassword = form.password;
      const { data } = await api.post("/api/admin/professors", { ...form, courses });
      setProfessors((current) => [data, ...(current || []).filter((professor) => professor._id !== data._id)]);
      setSelectedId(data._id);
      setForm({ fullName: "", phone: "", email: "", courses: "", password: "" });
      setCreatedCredentials({ email: data.email, password: generatedPassword });
      setActiveModal("");
      setNotice("Professor account created. Share this generated password securely.");
      try {
        await loadProfessors();
      } catch (err) {
        setError(getFriendlyErrorMessage(err, "Account created, but professor details could not be refreshed."));
      }
    } catch (err) {
      setError(getFriendlyErrorMessage(err, "Unable to create the professor account."));
    } finally {
      setSaving(false);
    }
  }

  async function copyCreatedPassword() {
    try {
      await navigator.clipboard.writeText(createdCredentials.password);
      setNotice("Generated password copied. Share it securely with the professor.");
    } catch {
      setError("Clipboard access is unavailable. Select and copy the password manually.");
    }
  }

  return (
    <section>
      <div className="page-heading">
        <div><p className="eyebrow">CAMPUS MANAGEMENT</p><h1>Welcome, {user.fullName}</h1><p>Manage professor accounts and their assigned courses.</p></div>
      </div>
      <ErrorPopup message={error} onClose={() => setError("")} />
      {notice && <p className="notice" role="status">{notice}</p>}
      <div className={`portal-layout ${sidebarExpanded ? "" : "sidebar-collapsed"}`}>
        <PortalSidebar
          user={user}
          contextLabel="Campus administration"
          footerIcon={String(professors?.length || 0)}
          footerTitle="Professor accounts"
          footerDetail="Managed in this workspace"
          expanded={sidebarExpanded}
          onToggleExpanded={() => setSidebarExpanded((value) => !value)}
          mobileOpen={mobileSidebarOpen}
          setMobileOpen={setMobileSidebarOpen}
        >
          <div className="sidebar-group">
            <p className="sidebar-section-label">ACCOUNT TOOLS</p>
            <button className="sidebar-action" type="button" title="Create Professor" onClick={() => { setActiveModal("create-professor"); setMobileSidebarOpen(false); }}>
              <span className="sidebar-icon">+</span><span className="sidebar-label">Create Professor</span>
            </button>
          </div>
          <div className="sidebar-group">
            <div className="sidebar-heading"><h2><span className="sidebar-label">Professors</span></h2><span className="course-count">{professors?.length || 0}</span></div>
            {professors === null && <p className="muted">Loading accounts...</p>}
            {(professors || []).map((professor) => (
              <button
                type="button"
                className={`portal-nav-item ${selectedId === professor._id ? "selected" : ""}`}
                key={professor._id}
                title={professor.fullName}
                onClick={() => { setSelectedId(professor._id); setMobileSidebarOpen(false); }}
              >
                <span className="sidebar-icon">{professor.fullName?.charAt(0)?.toUpperCase() || "P"}</span>
                <span className="sidebar-label">{professor.fullName}<small>{professor.courses?.length || 0} courses</small></span>
              </button>
            ))}
            {professors?.length === 0 && <p className="muted">No professor accounts yet.</p>}
          </div>
        </PortalSidebar>
        <div className="portal-main">
          {selected ? (
            <div className="card">
              <p className="eyebrow">PROFESSOR DETAILS</p>
              <h2>{selected.fullName}</h2>
              <div className="profile-fields">
                <p><strong>Email</strong>{selected.email}</p>
                <p><strong>Phone</strong>{selected.phone || "Not provided"}</p>
              </div>
              <h3 className="subheading">Assigned courses</h3>
              <div className="course-chip-list">
                {(selected.courses || []).map((course) => <span className="course-chip" key={course}>{course}</span>)}
              </div>
              <h3 className="subheading">Overview</h3>
              <div className="stats-grid">
                <div><strong>{selected.stats?.courseCount || 0}</strong><span>Courses</span></div>
                <div><strong>{selected.stats?.studentCount || 0}</strong><span>Students</span></div>
                <div><strong>{selected.stats?.sessionCount || 0}</strong><span>Sessions</span></div>
                <div><strong>{selected.stats?.attendanceCount || 0}</strong><span>Records</span></div>
              </div>
            </div>
          ) : (
            <div className="card empty-state"><h2>Professor accounts</h2><p>Select an account to see its courses and activity.</p></div>
          )}
        </div>
      </div>
      {activeModal === "create-professor" && <PopupModal title="Create Professor" onClose={() => setActiveModal("")}>
        <form onSubmit={createProfessor}>
          <label>Name<input value={form.fullName} onChange={(event) => setForm({ ...form, fullName: event.target.value })} required /></label>
          <label>Phone number<input type="tel" value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} required /></label>
          <label>Email<input type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} required /></label>
          <label>Course name(s)<textarea rows="3" value={form.courses} onChange={(event) => setForm({ ...form, courses: event.target.value })} placeholder="Separate course names with commas or new lines" required /></label>
          <label>Generated password<input value={form.password} readOnly autoComplete="new-password" placeholder="Generate a password before creating the account" required /></label>
          <div className="actions">
            <button type="button" className="secondary" onClick={generatePassword} disabled={saving}>Auto-Generate Password</button>
            <button type="button" className="secondary" onClick={copyPassword} disabled={!form.password || saving}>Copy Password</button>
          </div>
          <button type="submit" disabled={saving || !form.password}>{saving ? "Creating..." : "Create Professor"}</button>
        </form>
      </PopupModal>}
      {createdCredentials && <PopupModal title="Professor account created" onClose={() => setCreatedCredentials(null)} className="credentials-modal">
        <p>Share this generated password securely with {createdCredentials.email}.</p>
        <code>{createdCredentials.password}</code>
        <div className="actions">
          <button type="button" onClick={copyCreatedPassword}>Copy Password</button>
          <button type="button" className="secondary" onClick={() => setCreatedCredentials(null)}>Done</button>
        </div>
      </PopupModal>}
      <LoadingOverlay
        active={professors === null || saving}
        message={saving ? "Creating Professor account..." : "Loading professor accounts..."}
      />
    </section>
  );
}

function StudentDetailModal({ student, history, loading, courseName, session, actionDisabled, onClose, onMark }) {
  if (!student) return null;
  return (
    <PopupModal title={`${student.fullName} details`} onClose={onClose} className="student-modal">
        <div className="student-modal-heading">
          <div className="profile-image">
            {student.faceImageUrl ? <img src={assetUrl(student.faceImageUrl)} alt={`${student.fullName} profile`} /> : student.fullName?.charAt(0)}
          </div>
          <div>
            <p className="eyebrow">{courseName}</p>
            <h3>{student.fullName}</h3>
            <p>{student.studentId} · {student.email}</p>
            <p>{student.field || student.department || "Student"}</p>
          </div>
        </div>
        {session && <div className="actions"><button disabled={actionDisabled} onClick={() => onMark("Present")}>Mark Present</button><button className="secondary" disabled={actionDisabled} onClick={() => onMark("Leave")}>Mark Leave</button></div>}
        <h3 className="subheading">Attendance history</h3>
        <div className="table-wrap">
          <table><thead><tr><th>Date</th><th>Time</th><th>Status</th><th>Snapshot</th></tr></thead>
            <tbody>{loading
              ? <tr><td colSpan="4" className="table-message">Loading attendance...</td></tr>
              : history.map((record) => (
                <tr key={record._id}>
                  <td>{record.date}</td><td>{record.time}</td><td><AttendanceStatus status={record.status} /></td>
                  <td>{record.capturedImageUrl
                    ? <a href={assetUrl(record.capturedImageUrl)} target="_blank" rel="noreferrer"><img className="thumb" src={assetUrl(record.capturedImageUrl)} alt="Attendance snapshot" /></a>
                    : "-"}</td>
                </tr>
              ))}
              {!loading && history.length === 0 && <tr><td colSpan="4" className="table-message">No attendance records for this course.</td></tr>}
            </tbody>
          </table>
        </div>
    </PopupModal>
  );
}

function ProfessorPortal({ user }) {
  const [courses, setCourses] = useState(user.courses || []);
  const [courseName, setCourseName] = useState(user.courses?.[0] || "");
  const [newCourse, setNewCourse] = useState("");
  const [students, setStudents] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [stats, setStats] = useState(null);
  const [selected, setSelected] = useState(null);
  const [history, setHistory] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [session, setSession] = useState(null);
  const [sessionRemaining, setSessionRemaining] = useState(0);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [minutes, setMinutes] = useState(10);
  const [invite, setInvite] = useState(null);
  const [inviteSessionId, setInviteSessionId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(Boolean(courseName));
  const [busyAction, setBusyAction] = useState("");
  const [activeTool, setActiveTool] = useState("");
  const [sidebarExpanded, setSidebarExpanded] = useState(true);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  useEffect(() => {
    if (!courseName) return undefined;
    let active = true;
    Promise.all([
      api.get("/api/students", { params: { courseName } }),
      api.get("/api/sessions", { params: { courseName } }),
      api.get("/api/professor/stats", { params: { courseName } })
    ]).then(([studentResponse, sessionResponse, statsResponse]) => {
      if (!active) return;
      setStudents(studentResponse.data);
      const currentTime = Date.now();
      const courseSessions = sessionResponse.data.map((item) => {
        const expiresAt = new Date(item.expiresAt).getTime();
        return item.isActive && (!Number.isFinite(expiresAt) || expiresAt <= currentTime)
          ? { ...item, isActive: false }
          : item;
      });
      setSessions(courseSessions);
      setStats(statsResponse.data);
      setInviteSessionId(courseSessions[0]?._id || "");
    }).catch((err) => {
      if (active) setError(getFriendlyErrorMessage(err, "Unable to load course data."));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [courseName]);

  const activeSessionId = session?._id;
  const activeSessionExpiry = session?.expiresAt;
  useEffect(() => {
    if (!activeSessionId || !activeSessionExpiry) return undefined;
    const timer = window.setInterval(() => {
      const expiresAt = new Date(activeSessionExpiry).getTime();
      const seconds = Number.isFinite(expiresAt)
        ? Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000))
        : 0;
      setSessionRemaining(seconds);
      if (seconds === 0) {
        setSession((current) => current?._id === activeSessionId ? null : current);
        setSessions((current) => current.map((item) => item._id === activeSessionId ? { ...item, isActive: false } : item));
        setSessionExpired(true);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeSessionId, activeSessionExpiry]);

  function selectCourse(nextCourse) {
    if (busyAction) return;
    setMobileSidebarOpen(false);
    if (!nextCourse || nextCourse === courseName) return;
    setSelected(null);
    setSession(null);
    setSessionRemaining(0);
    setSessionExpired(false);
    setInvite(null);
    setSessions([]);
    setActiveTool("");
    setLoading(true);
    setCourseName(nextCourse);
  }

  async function addCourse(event) {
    event.preventDefault();
    if (busyAction) return;
    setError("");
    setBusyAction("Adding course...");
    try {
      const { data } = await api.post("/api/professor/courses", { courseName: newCourse });
      setCourses(data.courses);
      setLoading(true);
      setSelected(null);
      setSession(null);
      setSessionRemaining(0);
      setSessionExpired(false);
      setInvite(null);
      setActiveTool("");
      setCourseName(newCourse.trim());
      setNewCourse("");
      setNotice("Course added to your account.");
    } catch (err) {
      setError(getFriendlyErrorMessage(err, "Unable to add course."));
    } finally {
      setBusyAction("");
    }
  }

  async function createSession(event) {
    event.preventDefault();
    if (busyAction) return;
    setError("");
    setBusyAction("Creating attendance QR...");
    try {
      const { data } = await api.post("/api/sessions", { courseName, validityMinutes: minutes });
      setSessions((current) => [data, ...current]);
      setInviteSessionId(data._id);
      setNotice("");
      const expiresAt = new Date(data.expiresAt).getTime();
      if (data.isActive === false || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
        setSession(null);
        setSessionRemaining(0);
        setSessionExpired(true);
      } else {
        setSession(data);
        setSessionRemaining(Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)));
        setSessionExpired(false);
      }
    } catch (err) {
      setError(getFriendlyErrorMessage(err, "Unable to create class session."));
    } finally {
      setBusyAction("");
    }
  }

  async function createInvite() {
    if (busyAction) return;
    if (!inviteSessionId) {
      setError("Create a class session before generating a student enrollment QR.");
      return;
    }
    setBusyAction("Generating enrollment QR...");
    try {
      const { data } = await api.post("/api/invites", { validityMinutes: 60, sessionId: inviteSessionId });
      setInvite(data);
      setError("");
    } catch (err) {
      setError(getFriendlyErrorMessage(err, "Unable to create enrollment QR."));
    } finally {
      setBusyAction("");
    }
  }

  async function openRegistrationQr() {
    setActiveTool("registration");
    setMobileSidebarOpen(false);
    setInvite(null);
    await createInvite();
  }

  async function openStudent(student) {
    if (historyLoading || busyAction) return;
    setSelected(student);
    setHistory([]);
    setHistoryLoading(true);
    try {
      const { data } = await api.get(`/api/students/${student._id}/attendance`, { params: { courseName } });
      setHistory(data);
    } catch (err) {
      setError(getFriendlyErrorMessage(err, "Unable to load student attendance."));
    } finally {
      setHistoryLoading(false);
    }
  }

  async function markAttendance(status) {
    if (busyAction || !session?._id || !selected) return;
    setBusyAction("Updating attendance...");
    try {
      await api.put(`/api/attendance/${session._id}/${selected._id}`, { status });
      setHistoryLoading(true);
      const { data } = await api.get(`/api/students/${selected._id}/attendance`, { params: { courseName } });
      setHistory(data);
      setNotice("Attendance updated.");
    } catch (err) {
      setError(getFriendlyErrorMessage(err, "Unable to update attendance."));
    } finally {
      setHistoryLoading(false);
      setBusyAction("");
    }
  }

  async function endSession() {
    if (busyAction || !session?._id) return;
    const sessionId = session._id;
    setBusyAction("Ending session...");
    try {
      await api.post(`/api/sessions/${sessionId}/end`);
      setSession(null);
      setSessionRemaining(0);
      setSessionExpired(false);
      setSessions((current) => current.map((item) => item._id === sessionId ? { ...item, isActive: false } : item));
      setActiveTool("");
    } catch (err) {
      setError(getFriendlyErrorMessage(err, "Unable to end the session."));
      if (err.response?.status === 404 || /expired|inactive/i.test(err.response?.data?.message || "")) {
        setSession(null);
        setSessionRemaining(0);
        setSessionExpired(true);
      }
    } finally {
      setBusyAction("");
    }
  }

  return (
    <section>
      <div className="page-heading">
        <div><p className="eyebrow">COURSE MANAGEMENT</p><h1>Welcome, {user.fullName}</h1><p>Manage your courses, students and attendance.</p></div>
      </div>
      <ErrorPopup message={error} onClose={() => setError("")} />
      {notice && <p className="notice" role="status">{notice}</p>}
      <div className={`portal-layout ${sidebarExpanded ? "" : "sidebar-collapsed"}`}>
        <PortalSidebar
          user={user}
          contextLabel="Course management"
          footerIcon={courseName?.charAt(0)?.toUpperCase() || "C"}
          footerTitle={courseName || "No course selected"}
          footerDetail={`${students.length} students · ${sessions.length} sessions`}
          expanded={sidebarExpanded}
          onToggleExpanded={() => setSidebarExpanded((value) => !value)}
          mobileOpen={mobileSidebarOpen}
          setMobileOpen={setMobileSidebarOpen}
        >
          <div className="sidebar-group">
            <div className="sidebar-heading"><h2><span className="sidebar-label">Your courses</span></h2><span className="course-count">{courses.length}</span></div>
            {courses.map((course) => (
              <button type="button" key={course} title={course} className={`portal-nav-item ${course === courseName ? "selected" : ""}`} onClick={() => selectCourse(course)}>
                <span className="sidebar-icon">{course.charAt(0).toUpperCase()}</span><span className="sidebar-label">{course}</span>
              </button>
            ))}
            <button className="sidebar-action" type="button" title="Add a course" onClick={() => { setActiveTool("add-course"); setMobileSidebarOpen(false); }}>
              <span className="sidebar-icon">+</span><span className="sidebar-label">Add a course</span>
            </button>
          </div>
          <div className="sidebar-group">
            <p className="sidebar-section-label">COURSE TOOLS</p>
            <button className="sidebar-action" type="button" title="Attendance session QR" disabled={!courseName} onClick={() => { setActiveTool("session"); setMobileSidebarOpen(false); }}>
              <span className="sidebar-icon">▦</span><span className="sidebar-label">Attendance QR</span>
            </button>
            <button className="sidebar-action" type="button" title="Student Registration QR" disabled={!sessions.length} onClick={openRegistrationQr}>
              <span className="sidebar-icon">⌗</span><span className="sidebar-label">Student Registration QR</span>
            </button>
            <button className="sidebar-action" type="button" title="Recent sessions" disabled={!courseName} onClick={() => { setActiveTool("recent-sessions"); setMobileSidebarOpen(false); }}>
              <span className="sidebar-icon">◷</span><span className="sidebar-label">Recent sessions</span>
            </button>
          </div>
        </PortalSidebar>
        <div className="portal-main">
          <div className="stats-grid course-stats">
            <div><strong>{stats?.studentCount || 0}</strong><span>Students</span></div>
            <div><strong>{stats?.sessionCount || 0}</strong><span>Sessions</span></div>
            <div><strong>{stats?.attendanceCount || 0}</strong><span>Records</span></div>
            <div><strong>{stats?.presentCount || 0}</strong><span>Present</span></div>
          </div>
          <div className="card">
            <div className="section-heading"><h2>{courseName || "Select a course"} students</h2><p>Choose a student to view their details and course attendance.</p></div>
            <div className="table-wrap"><table>
              <thead><tr><th>Student ID</th><th>Name</th><th>Field</th><th>Email</th></tr></thead>
              <tbody>{loading
                ? <tr><td colSpan="4" className="table-message">Loading students...</td></tr>
                : students.map((student) => (
                  <tr className={`clickable ${historyLoading ? "selected" : ""}`} key={student._id} onClick={() => openStudent(student)}>
                    <td>{student.studentId}</td><td>{student.fullName}</td><td>{student.field || student.department || "-"}</td><td>{student.email}</td>
                  </tr>
                ))}
                {!loading && students.length === 0 && <tr><td colSpan="4" className="table-message">No students are enrolled in this course yet.</td></tr>}
              </tbody>
            </table></div>
          </div>
        </div>
      </div>
      {activeTool === "add-course" && <PopupModal title="Add a course" onClose={() => setActiveTool("")}>
        <form className="sidebar-add-form" onSubmit={addCourse}>
          <label htmlFor="new-course">Course name</label>
          <input id="new-course" value={newCourse} onChange={(event) => setNewCourse(event.target.value)} placeholder="Course name" required />
          <button type="submit" disabled={Boolean(busyAction)}>{busyAction === "Adding course..." ? "Adding..." : "Add Course"}</button>
        </form>
      </PopupModal>}
      {activeTool === "session" && <PopupModal title={`${courseName} attendance session`} onClose={() => setActiveTool("")}>
        {session && <div className="qr-box">
          <p className="qr-session-title">{courseName}</p>
          <div className="qr-code-card"><QRCodeSVG value={session.qrUrl} size={180} /></div>
          <p className="muted">Students scan this active QR to check in.</p>
          <p className="qr-countdown-label">Time remaining</p>
          <p className="qr-countdown">{Math.floor(sessionRemaining / 60)}:{String(sessionRemaining % 60).padStart(2, "0")}</p>
          <p className="muted">Expires: {new Date(session.expiresAt).toLocaleString()}</p>
          <button className="danger" type="button" disabled={Boolean(busyAction)} onClick={endSession}>{busyAction === "Ending session..." ? "Ending..." : "End Session"}</button>
        </div>}
        {sessionExpired && <p className="notice" role="status">This QR session has expired and is no longer active.</p>}
        <form onSubmit={createSession}>
          <label>Validity (minutes)<input type="number" min="1" max="180" value={minutes} onChange={(event) => setMinutes(event.target.value)} required /></label>
          <button type="submit" disabled={!courseName || Boolean(busyAction)}>{busyAction === "Creating attendance QR..." ? "Generating..." : "Generate Attendance QR"}</button>
        </form>
      </PopupModal>}
      {activeTool === "registration" && <PopupModal title="Student Registration QR" onClose={() => setActiveTool("")}>
        <p>Students scan this QR to register and join {courseName}.</p>
        <label>Course session
          <select value={inviteSessionId} onChange={(event) => setInviteSessionId(event.target.value)} disabled={!sessions.length || Boolean(busyAction)}>
            {sessions.map((item) => <option key={item._id} value={item._id}>{item.title}</option>)}
          </select>
        </label>
        {invite && <div className="qr-box"><div className="qr-code-card"><QRCodeSVG value={invite.url} size={180} /></div><p>{invite.courseName}</p><p className="muted">Expires: {new Date(invite.expiresAt).toLocaleString()}</p></div>}
        <button type="button" disabled={!sessions.length || Boolean(busyAction)} onClick={createInvite}>{busyAction === "Generating enrollment QR..." ? "Generating..." : invite ? "Generate New Registration QR" : "Generate Registration QR"}</button>
      </PopupModal>}
      {activeTool === "recent-sessions" && <PopupModal title={`${courseName} recent sessions`} onClose={() => setActiveTool("")}>
        <div className="table-wrap"><table><thead><tr><th>Course</th><th>Created</th><th>Expires</th><th>Status</th></tr></thead>
          <tbody>{sessions.map((item) => {
            const active = item.isActive;
            return <tr key={item._id}><td>{item.title}</td><td>{new Date(item.createdAt).toLocaleString()}</td><td>{new Date(item.expiresAt).toLocaleString()}</td><td><span className={`session-status ${active ? "active" : "ended"}`}>{active ? "Active" : "Ended"}</span></td></tr>;
          })}
            {!sessions.length && <tr><td colSpan="4" className="table-message">No sessions created for this course yet.</td></tr>}</tbody>
        </table></div>
      </PopupModal>}
      <StudentDetailModal student={selected} history={history} loading={historyLoading} courseName={courseName} session={session} actionDisabled={Boolean(busyAction) || historyLoading} onClose={() => setSelected(null)} onMark={markAttendance} />
      <LoadingOverlay
        active={loading || historyLoading || Boolean(busyAction)}
        message={busyAction || (historyLoading ? "Loading student attendance..." : "Loading course, students, and sessions...")}
      />
    </section>
  );
}

function App() {
  const auth = useAuth();
  return (
    <Layout
      user={auth.user}
      logout={auth.logout}
      loadingMessage={auth.loading ? "Checking your session..." : ""}
    >
      <ErrorPopup message={auth.error} onClose={auth.clearError} />
      <Routes>
        <Route path="/" element={auth.loading ? null : <Navigate to={auth.user ? portalForRole(auth.user.role) : "/login"} replace />} />
        <Route path="/login" element={<Login auth={auth} />} />
        <Route path="/register" element={<Register />} />
        <Route path="/student" element={<Protected user={auth.user} loading={auth.loading} role="student"><StudentAttendance user={auth.user} /></Protected>} />
        <Route path="/admin" element={<Protected user={auth.user} loading={auth.loading} role="admin"><AdminPortal user={auth.user} /></Protected>} />
        <Route path="/professor" element={<Protected user={auth.user} loading={auth.loading} role="professor"><ProfessorPortal user={auth.user} /></Protected>} />
        <Route path="/qr-checkin" element={<QRCheckin user={auth.user} authLoading={auth.loading} />} />
      </Routes>
    </Layout>
  );
}

export default function AppRoot() {
  return <BrowserRouter><App /></BrowserRouter>;
}
