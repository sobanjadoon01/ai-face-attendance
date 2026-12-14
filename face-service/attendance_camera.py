import base64
import logging
import math
import os
import queue
import re
import threading
import time
import unicodedata
from io import BytesIO
from pathlib import Path
from urllib.parse import urljoin, urlsplit

import cv2
import face_recognition
import numpy as np
import requests
import tkinter as tk
from dotenv import load_dotenv

try:
    import serial
    from serial.tools import list_ports
except ImportError:
    serial = None
    list_ports = None


ROOT_DIR = Path(__file__).resolve().parent.parent
load_dotenv(ROOT_DIR / "backend" / ".env", override=True)
load_dotenv(Path(__file__).resolve().parent / ".env", override=True)


def _env_int(name, default):
    try:
        return int(os.getenv(name, str(default)))
    except ValueError:
        return default


def _env_float(name, default):
    try:
        value = float(os.getenv(name, str(default)))
        return value if math.isfinite(value) else default
    except ValueError:
        return default


BACKEND_URL = os.getenv(
    "BACKEND_URL",
    "https://face-attendence-system-m51y.onrender.com",
).rstrip("/")
SERVICE_API_KEY = os.getenv("SERVICE_API_KEY", "")
DRY_RUN_SERIAL_ONLY = os.getenv(
    "DRY_RUN_SERIAL_ONLY", "false"
).strip().lower() in {"1", "true", "yes", "on"}
CAMERA_INDEX = _env_int("CAMERA_INDEX", 0)
FACE_MATCH_TOLERANCE = _env_float("FACE_MATCH_TOLERANCE", 0.6)
ARDUINO_PORT = os.getenv("ARDUINO_PORT", "").strip() or None
ARDUINO_BAUD = max(300, _env_int("ARDUINO_BAUD", 115200))

LCD_LINE_WIDTH = 16
SERIAL_COOLDOWN_SECONDS = 3.0
LIVENESS_TIMEOUT_SECONDS = 10.0
STATIC_FRAME_LIMIT = 150
STATIC_FRAME_DIFF_THRESHOLD = 0.25
CAMERA_SCALE = 0.25
ALERT_HOLD_SECONDS = 4.5
SCAN_ORANGE_BGR = (0, 165, 255)
SUCCESS_GREEN_BGR = (0, 200, 0)
ERROR_RED_BGR = (0, 0, 255)

API_HEADERS = {"x-service-key": SERVICE_API_KEY}

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)


def _safe_text(value, max_length):
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = text.encode("ascii", "ignore").decode("ascii")
    text = "".join(char for char in text if char.isprintable() and char != "|")
    return " ".join(text.split())[:max_length]


def _success_command(student_name):
    name = _safe_text(student_name, LCD_LINE_WIDTH - len("OK|")) or "Unknown"
    return f"OK|{name}"


def _error_command(reason):
    if reason == "Spoof Detected":
        return "ERR|Spoof Detected"
    message = _safe_text(reason, LCD_LINE_WIDTH - len("ERR|")) or "Error"
    return f"ERR|{message}"


def service_get(path):
    response = requests.get(
        f"{BACKEND_URL}{path}",
        headers=API_HEADERS,
        timeout=10,
    )
    response.raise_for_status()
    return response.json()


def get_active_session():
    data = service_get("/api/sessions/active")
    if isinstance(data, list):
        return data[0] if data else None
    return data


def get_active_checkins(session_id):
    data = service_get(
        f"/api/qr/checkins/active?sessionId={session_id}"
    )
    if not isinstance(data, list):
        raise ValueError("The active check-in response was not a list.")
    return data


def load_faces():
    students = service_get("/api/students/faces")
    if not isinstance(students, list):
        raise ValueError("The face-list response was not a list.")

    known_encodings = []
    known_names = []
    known_ids = []

    for student in students:
        if not isinstance(student, dict):
            continue
        student_id = student.get("studentId")
        face_url = student.get("faceImageUrl")
        if not student_id or not isinstance(face_url, str) or not face_url.strip():
            continue

        try:
            image_url = urljoin(f"{BACKEND_URL}/", face_url.strip())
            parsed_url = urlsplit(image_url)
        except ValueError:
            continue
        if parsed_url.scheme not in ("http", "https"):
            continue
        if (
            parsed_url.path.startswith("/uploads/")
            and parsed_url.netloc
            and parsed_url.netloc != urlsplit(BACKEND_URL).netloc
        ):
            image_url = urljoin(f"{BACKEND_URL}/", parsed_url.path)

        try:
            image_response = requests.get(image_url, timeout=15)
            image_response.raise_for_status()
            image_data = face_recognition.load_image_file(
                BytesIO(image_response.content)
            )
            locations = face_recognition.face_locations(image_data, model="hog")
            encodings = face_recognition.face_encodings(
                image_data,
                known_face_locations=locations,
            )
        except (requests.RequestException, OSError, RuntimeError, ValueError):
            continue

        if len(encodings) != 1:
            continue

        name = student.get("fullName") or student.get("name") or str(student_id)
        known_encodings.append(encodings[0])
        known_names.append(str(name))
        known_ids.append(str(student_id))

    return known_encodings, known_names, known_ids


def _point_distance(first, second):
    return math.hypot(first[0] - second[0], first[1] - second[1])


def _eye_aspect_ratio(eye):
    if len(eye) < 6:
        return None
    horizontal = _point_distance(eye[0], eye[3])
    if horizontal <= 0:
        return None
    vertical = _point_distance(eye[1], eye[5]) + _point_distance(
        eye[2], eye[4]
    )
    return vertical / (2.0 * horizontal)


class BlinkLiveness:
    def __init__(self):
        self.student_id = None
        self.started_at = 0.0
        self.closed_frames = 0
        self.blink_count = 0
        self.blink_seen = False
        self.previous_crop = None
        self.static_frames = 0
        self.frame_diff_score = None
        self.last_ear = None
        self.spoof_reason = None

    def reset(self):
        self.student_id = None
        self.started_at = 0.0
        self.closed_frames = 0
        self.blink_count = 0
        self.blink_seen = False
        self.previous_crop = None
        self.static_frames = 0
        self.frame_diff_score = None
        self.last_ear = None
        self.spoof_reason = None

    def diagnostics(self):
        ear = "n/a" if self.last_ear is None else f"{self.last_ear:.3f}"
        frame_diff = (
            "n/a"
            if self.frame_diff_score is None
            else f"{self.frame_diff_score:.3f}/255"
        )
        return (
            f"blinks={self.blink_count}, EAR={ear}, "
            f"frame_diff={frame_diff}, "
            f"static_frames={self.static_frames}/{STATIC_FRAME_LIMIT}"
        )

    def update(self, student_id, rgb_frame, location, landmarks, now=None):
        now = time.monotonic() if now is None else now
        if self.student_id != student_id:
            self.reset()
            self.student_id = student_id
            self.started_at = now

        top, right, bottom, left = location
        gray = cv2.cvtColor(rgb_frame, cv2.COLOR_RGB2GRAY)
        face_crop = gray[top:bottom, left:right]
        self.frame_diff_score = None
        if face_crop.size:
            sample = cv2.resize(
                face_crop,
                (48, 48),
                interpolation=cv2.INTER_AREA,
            )
            if self.previous_crop is not None:
                self.frame_diff_score = float(
                    np.mean(cv2.absdiff(sample, self.previous_crop))
                )
            if (
                self.frame_diff_score is not None
                and self.frame_diff_score <= STATIC_FRAME_DIFF_THRESHOLD
            ):
                self.static_frames += 1
            else:
                self.static_frames = 0
            self.previous_crop = sample.copy()

        if self.static_frames >= STATIC_FRAME_LIMIT:
            self.spoof_reason = (
                f"Face frames remained near-identical for "
                f"{STATIC_FRAME_LIMIT} consecutive frames "
                f"(mean difference <= {STATIC_FRAME_DIFF_THRESHOLD:.2f}/255)."
            )
            return "spoof"

        eye_ratios = []
        if landmarks:
            for eye_name in ("left_eye", "right_eye"):
                points = landmarks.get(eye_name)
                if points:
                    ratio = _eye_aspect_ratio(points)
                    if ratio is not None:
                        eye_ratios.append(ratio)

        if eye_ratios:
            average_ratio = sum(eye_ratios) / len(eye_ratios)
            self.last_ear = average_ratio
            if average_ratio < 0.19:
                self.closed_frames += 1
            elif average_ratio > 0.23:
                if self.closed_frames >= 2:
                    self.blink_count += 1
                    self.blink_seen = True
                self.closed_frames = 0
        else:
            self.last_ear = None
            self.closed_frames = 0

        if self.blink_seen:
            return "live"
        if now - self.started_at >= LIVENESS_TIMEOUT_SECONDS:
            self.spoof_reason = (
                f"No blink detected within {LIVENESS_TIMEOUT_SECONDS:.0f} seconds."
            )
            return "spoof"
        return "pending"


class ArduinoSerialBridge:
    def __init__(self, status_callback, port=None, baud=115200):
        self.status_callback = status_callback
        self.configured_port = port
        self.baud = baud
        self.commands = queue.Queue(maxsize=12)
        self.stop_event = threading.Event()
        self.connected = threading.Event()
        self.cooldown_lock = threading.Lock()
        self.last_sent = {}
        self.last_status = None
        self.thread = None

    def start(self):
        if self.thread is None or not self.thread.is_alive():
            self.thread = threading.Thread(
                target=self._run,
                name="arduino-serial",
                daemon=True,
            )
            self.thread.start()

    def stop(self):
        self.stop_event.set()
        if self.thread and self.thread.is_alive():
            self.thread.join(timeout=1.0)

    def send_command(self, command, debounce_key=None):
        if not self.connected.is_set():
            return False

        try:
            prefix, payload = str(command).split("|", 1)
        except ValueError:
            return False
        if prefix not in ("OK", "ERR", "SCAN"):
            return False
        payload = _safe_text(payload, 36)
        if not payload:
            return False
        if prefix == "SCAN" and payload != "READY":
            return False
        command = f"{prefix}|{payload}"

        key = debounce_key or command
        now = time.monotonic()
        with self.cooldown_lock:
            if now - self.last_sent.get(key, 0.0) < SERIAL_COOLDOWN_SECONDS:
                return False
            try:
                self.commands.put_nowait(command)
            except queue.Full:
                self._report("Arduino command queue is full.")
                return False
            self.last_sent[key] = now
        return True

    def _report(self, status):
        if status != self.last_status:
            self.last_status = status
            self.status_callback(status)

    def _find_port(self):
        if self.configured_port:
            return self.configured_port
        if list_ports is None:
            return None
        try:
            ports = list(list_ports.comports())
        except OSError:
            return None

        candidates = []
        for port in ports:
            description = " ".join(
                str(value or "")
                for value in (
                    getattr(port, "description", ""),
                    getattr(port, "manufacturer", ""),
                    getattr(port, "product", ""),
                    getattr(port, "hwid", ""),
                )
            )
            if re.search(
                r"arduino|usb.?serial|ch34|cp210|ftdi|usbser",
                description,
                re.IGNORECASE,
            ):
                candidates.append(port.device)
        return candidates[0] if candidates else None

    def _clear_commands(self):
        while True:
            try:
                self.commands.get_nowait()
            except queue.Empty:
                return

    def _run(self):
        connection = None
        if serial is None:
            self._report("Serial unavailable: install pyserial.")
            return

        try:
            while not self.stop_event.is_set():
                if connection is None:
                    port = self._find_port()
                    if not port:
                        self._report(
                            "Arduino disconnected. Set ARDUINO_PORT or connect it."
                        )
                        self.stop_event.wait(3.0)
                        continue

                    self._report(f"Connecting to Arduino on {port}...")
                    try:
                        connection = serial.Serial(
                            port,
                            self.baud,
                            timeout=0.2,
                            write_timeout=1.0,
                        )
                        self.stop_event.wait(2.0)
                        if self.stop_event.is_set():
                            break
                        connection.reset_input_buffer()
                        self.connected.set()
                        self._report(f"Connected: {port} at {self.baud} baud.")
                    except (serial.SerialException, OSError, ValueError):
                        if connection is not None:
                            try:
                                connection.close()
                            except (serial.SerialException, OSError):
                                pass
                        connection = None
                        self.connected.clear()
                        self._report("Arduino connection failed; retrying.")
                        self.stop_event.wait(3.0)
                        continue

                try:
                    command = self.commands.get(timeout=0.25)
                except queue.Empty:
                    continue
                if command is None:
                    break

                try:
                    connection.write((command + "\n").encode("ascii"))
                    connection.flush()
                except (serial.SerialException, OSError, ValueError):
                    self.connected.clear()
                    self._report("Arduino disconnected; reconnecting.")
                    try:
                        connection.close()
                    except (serial.SerialException, OSError):
                        pass
                    connection = None
                    self._clear_commands()
        finally:
            self.connected.clear()
            if connection is not None:
                try:
                    connection.close()
                except (serial.SerialException, OSError):
                    pass
            self._report("Serial bridge stopped.")


class AttendanceApp:
    def __init__(self):
        self.root = tk.Tk()
        self.root.title("Face Attendance Scanner")
        self.root.geometry("1100x680")
        self.root.minsize(780, 500)
        self.root.configure(bg="#f4f1ec")

        self.messages = queue.Queue()
        self.frames = queue.Queue(maxsize=1)
        self.message_lock = threading.Lock()
        self.last_messages = {}
        self.camera_lock = threading.Lock()
        self.camera = None
        self.stop_event = threading.Event()
        self.worker = None
        self.photo = None
        self.closed = False

        self._build_ui()
        self.serial_bridge = ArduinoSerialBridge(
            lambda status: self._post("serial", status),
            port=ARDUINO_PORT,
            baud=ARDUINO_BAUD,
        )
        self.root.protocol("WM_DELETE_WINDOW", self._close)
        self.root.after(100, self.serial_bridge.start)
        self.root.after(40, self._poll)

    def _build_ui(self):
        header = tk.Frame(self.root, bg="#f4f1ec", padx=24, pady=18)
        header.pack(fill="x")
        tk.Label(
            header,
            text="Face Attendance Scanner",
            font=("Segoe UI", 22, "bold"),
            fg="#1c1917",
            bg="#f4f1ec",
        ).pack(anchor="w")
        tk.Label(
            header,
            text="Camera stays off until you start a scan.",
            font=("Segoe UI", 10),
            fg="#57534e",
            bg="#f4f1ec",
        ).pack(anchor="w", pady=(3, 0))

        body = tk.Frame(self.root, bg="#f4f1ec", padx=24, pady=8)
        body.pack(fill="both", expand=True)
        body.grid_columnconfigure(0, weight=1)
        body.grid_rowconfigure(0, weight=1)

        camera_panel = tk.Frame(
            body,
            bg="#e9e3da",
            highlightbackground="#d6cbbd",
            highlightthickness=1,
        )
        camera_panel.grid(row=0, column=0, sticky="nsew", padx=(0, 18))
        camera_panel.grid_rowconfigure(0, weight=1)
        camera_panel.grid_columnconfigure(0, weight=1)
        self.camera_view = tk.Label(
            camera_panel,
            text="Camera is off\n\nSelect “Open Camera / Scan Face” to begin.",
            font=("Segoe UI", 14),
            fg="#57534e",
            bg="#e9e3da",
            justify="center",
        )
        self.camera_view.grid(row=0, column=0, sticky="nsew", padx=12, pady=12)

        side_panel = tk.Frame(body, bg="#f4f1ec", width=300)
        side_panel.grid(row=0, column=1, sticky="nsew")
        side_panel.grid_propagate(False)
        tk.Label(
            side_panel,
            text="Scanner status",
            font=("Segoe UI", 15, "bold"),
            fg="#1c1917",
            bg="#f4f1ec",
        ).pack(anchor="w", pady=(2, 14))

        self.status_vars = {
            "status": tk.StringVar(value="Ready. Camera is not active."),
            "student": tk.StringVar(value="Not yet matched"),
            "liveness": tk.StringVar(value="Waiting for scan"),
            "serial": tk.StringVar(value="Checking for Arduino..."),
            "session": tk.StringVar(value="Not loaded"),
        }
        fields = (
            ("Status", "status"),
            ("Last matched student", "student"),
            ("Liveness", "liveness"),
            ("Serial connection", "serial"),
            ("Active session", "session"),
        )
        for title, key in fields:
            field = tk.Frame(
                side_panel,
                bg="#ffffff",
                highlightbackground="#e2d9ce",
                highlightthickness=1,
                padx=12,
                pady=10,
            )
            field.pack(fill="x", pady=(0, 9))
            tk.Label(
                field,
                text=title,
                font=("Segoe UI", 9, "bold"),
                fg="#8a6e52",
                bg="#ffffff",
            ).pack(anchor="w")
            tk.Label(
                field,
                textvariable=self.status_vars[key],
                font=("Segoe UI", 10),
                fg="#1c1917",
                bg="#ffffff",
                justify="left",
                wraplength=250,
            ).pack(anchor="w", pady=(4, 0))

        self.scan_button = tk.Button(
            side_panel,
            text="Open Camera / Scan Face",
            command=self._toggle_scan,
            font=("Segoe UI", 10, "bold"),
            fg="#14110d",
            bg="#d97706",
            activeforeground="#14110d",
            activebackground="#b45309",
            relief="flat",
            cursor="hand2",
            padx=14,
            pady=12,
        )
        self.scan_button.pack(fill="x", pady=(8, 6))
        tk.Label(
            side_panel,
            text="A live blink is required before attendance is sent.",
            font=("Segoe UI", 9),
            fg="#57534e",
            bg="#f4f1ec",
            wraplength=280,
            justify="left",
        ).pack(anchor="w", pady=(4, 0))

    def _post(self, kind, value):
        if not self.closed:
            if kind in ("status", "student", "liveness", "serial", "session"):
                with self.message_lock:
                    if self.last_messages.get(kind) == value:
                        return
                    self.last_messages[kind] = value
            self.messages.put((kind, value))

    def _post_frame(self, frame):
        if self.closed:
            return
        resized = cv2.resize(frame, (800, 450), interpolation=cv2.INTER_AREA)
        encoded, buffer = cv2.imencode(".png", resized)
        if not encoded:
            return
        image_data = base64.b64encode(buffer.tobytes()).decode("ascii")
        try:
            self.frames.put_nowait(image_data)
        except queue.Full:
            try:
                self.frames.get_nowait()
            except queue.Empty:
                pass
            try:
                self.frames.put_nowait(image_data)
            except queue.Full:
                pass

    def _poll(self):
        if self.closed:
            return
        while True:
            try:
                kind, value = self.messages.get_nowait()
            except queue.Empty:
                break
            if kind in self.status_vars:
                self.status_vars[kind].set(value)
            elif kind == "scan_done":
                self.root.after(50, self._finish_scan)

        latest_frame = None
        while True:
            try:
                latest_frame = self.frames.get_nowait()
            except queue.Empty:
                break
        if latest_frame:
            self.photo = tk.PhotoImage(data=latest_frame)
            self.camera_view.configure(image=self.photo, text="")
        self.root.after(40, self._poll)

    def _finish_scan(self):
        if self.closed:
            return
        if self.worker and self.worker.is_alive():
            self.root.after(50, self._finish_scan)
            return
        self.scan_button.configure(
            text="Open Camera / Scan Face",
            state="normal",
        )

    def _toggle_scan(self):
        if self.worker and self.worker.is_alive():
            if not self.stop_event.is_set():
                self.stop_event.set()
                self._release_camera()
                self._post("status", "Stopping camera...")
                self.scan_button.configure(text="Stopping...", state="disabled")
            return

        self.stop_event = threading.Event()
        self.scan_button.configure(text="Stop Camera", state="normal")
        self._post("status", "Loading session and verified check-ins...")
        self._post("student", "Not yet matched")
        self._post("liveness", "Waiting for a face")
        self.worker = threading.Thread(
            target=self._scan_worker,
            args=(self.stop_event,),
            name="attendance-scan",
            daemon=True,
        )
        self.worker.start()

    def _release_camera(self, expected=None):
        with self.camera_lock:
            if expected is not None and self.camera is not expected:
                expected.release()
                return
            camera, self.camera = self.camera, None
            if camera is not None:
                camera.release()

    def _report_failure(self, message, reason):
        self.serial_bridge.send_command(
            _error_command(reason),
            debounce_key=f"error:{reason}",
        )
        self._post("status", message)

    def _draw_face(self, frame, location, label, color):
        top, right, bottom, left = location
        scale_x = frame.shape[1] / max(1, round(frame.shape[1] * CAMERA_SCALE))
        scale_y = frame.shape[0] / max(1, round(frame.shape[0] * CAMERA_SCALE))
        x1, x2 = int(left * scale_x), int(right * scale_x)
        y1, y2 = int(top * scale_y), int(bottom * scale_y)
        cv2.rectangle(frame, (x1, y1), (x2, y2), color, 2)
        cv2.putText(
            frame,
            label,
            (x1, max(24, y1 - 8)),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.65,
            color,
            2,
            cv2.LINE_AA,
        )

    def _draw_alert_banner(self, frame, label, color):
        cv2.rectangle(frame, (0, 0), (frame.shape[1], 38), color, -1)
        cv2.putText(
            frame,
            label[:48],
            (12, 26),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.7,
            (255, 255, 255),
            2,
            cv2.LINE_AA,
        )

    def _scan_worker(self, stop_event):
        camera = None
        last_status = None
        last_student = None
        completed_student_ids = set()
        alert_until = None
        alert_label = None
        alert_color = None
        alert_face_label = None
        suppressed_condition = None

        def update_status(value):
            nonlocal last_status
            if value != last_status:
                last_status = value
                self._post("status", value)

        def start_alert(
            frame,
            locations,
            label,
            face_label,
            color,
            command,
            condition_key=None,
        ):
            nonlocal alert_until, alert_label, alert_color, alert_face_label
            nonlocal suppressed_condition
            alert_until = time.monotonic() + ALERT_HOLD_SECONDS
            alert_label = label
            alert_color = color
            alert_face_label = face_label
            suppressed_condition = condition_key
            update_status(label)
            self.serial_bridge.send_command(
                command,
                debounce_key=f"alert:{command}",
            )
            for location in locations:
                self._draw_face(frame, location, face_label, color)
            self._draw_alert_banner(frame, label, color)
            self._post_frame(frame)

        try:
            session = get_active_session()
            if not isinstance(session, dict) or not session.get("_id"):
                self._report_failure(
                    "No active attendance session was found.",
                    "No Session",
                )
                return

            session_id = str(session["_id"])
            session_name = session.get("title") or session.get("className")
            self._post(
                "session",
                str(session_name or session_id),
            )

            checkins = get_active_checkins(session_id)
            checkin_by_id = {
                str(checkin.get("studentId")): checkin
                for checkin in checkins
                if isinstance(checkin, dict) and checkin.get("studentId")
            }
            if not checkin_by_id:
                self._report_failure(
                    "No valid QR check-ins are active for this session.",
                    "No Check-in",
                )
                return

            update_status("Loading enrolled face photos...")
            known_encodings, known_names, known_ids = load_faces()
            if not known_encodings:
                self._report_failure(
                    "No usable enrolled face photos were found.",
                    "API Error",
                )
                return

            if stop_event.is_set():
                return

            update_status("Opening camera...")
            camera = cv2.VideoCapture(CAMERA_INDEX)
            if not camera.isOpened():
                camera.release()
                camera = None
                self._report_failure(
                    "Camera could not be opened. Check the camera connection.",
                    "Camera Error",
                )
                return

            with self.camera_lock:
                if stop_event.is_set():
                    camera.release()
                    camera = None
                    return
                self.camera = camera

            liveness = BlinkLiveness()
            update_status("Scanning. Keep one face in view and blink naturally.")
            self._post("liveness", "Waiting for a live blink")
            self.serial_bridge.send_command(
                "SCAN|READY",
                debounce_key="scan-ready",
            )
            frame_count = 0
            last_liveness_log = 0.0

            while not stop_event.is_set():
                with self.camera_lock:
                    if stop_event.is_set() or self.camera is not camera:
                        break
                    read_ok, frame = camera.read()
                if not read_ok:
                    self._report_failure(
                        "Camera stopped returning frames.",
                        "Camera Error",
                    )
                    return

                small_frame = cv2.resize(
                    frame,
                    (0, 0),
                    fx=CAMERA_SCALE,
                    fy=CAMERA_SCALE,
                )
                rgb_frame = cv2.cvtColor(small_frame, cv2.COLOR_BGR2RGB)
                locations = None

                if alert_until is not None:
                    locations = face_recognition.face_locations(
                        rgb_frame,
                        model="hog",
                    )
                    if time.monotonic() < alert_until:
                        for location in locations:
                            self._draw_face(
                                frame,
                                location,
                                alert_face_label,
                                alert_color,
                            )
                        self._draw_alert_banner(
                            frame,
                            alert_label,
                            alert_color,
                        )
                        frame_count += 1
                        if frame_count % 3 == 0:
                            self._post_frame(frame)
                        continue

                    alert_until = None
                    alert_label = None
                    alert_color = None
                    alert_face_label = None
                    liveness.reset()
                    last_student = None
                    last_liveness_log = 0.0
                    frame_count = 0
                    update_status("Scanning. Keep one face in view and blink naturally.")
                    self._post("student", "Not yet matched")
                    self._post("liveness", "Waiting for a live blink")
                    self.serial_bridge.send_command(
                        "SCAN|READY",
                        debounce_key="scan-ready",
                    )

                if locations is None:
                    locations = face_recognition.face_locations(
                        rgb_frame,
                        model="hog",
                    )

                if len(locations) != 1:
                    liveness.reset()
                    last_student = None
                    self._post("student", "Not yet matched")
                    self._post("liveness", "Waiting for one face")
                    if len(locations) > 1:
                        condition_key = "multiple-faces"
                        if suppressed_condition == condition_key:
                            for location in locations:
                                self._draw_face(
                                    frame,
                                    location,
                                    "One face only",
                                    SCAN_ORANGE_BGR,
                                )
                            self._draw_alert_banner(
                                frame,
                                "SCANNING",
                                SCAN_ORANGE_BGR,
                            )
                            frame_count += 1
                            if frame_count % 3 == 0:
                                self._post_frame(frame)
                            continue
                        start_alert(
                            frame,
                            locations,
                            "MULTIPLE FACES",
                            "One face only",
                            ERROR_RED_BGR,
                            "ERR|MULTI FACE",
                            condition_key,
                        )
                    else:
                        condition_key = "no-face"
                        if suppressed_condition == condition_key:
                            self._draw_alert_banner(
                                frame,
                                "SCANNING",
                                SCAN_ORANGE_BGR,
                            )
                            frame_count += 1
                            if frame_count % 3 == 0:
                                self._post_frame(frame)
                            continue
                        start_alert(
                            frame,
                            locations,
                            "NOT DETECTED",
                            "Not detected",
                            ERROR_RED_BGR,
                            "ERR|NOT DETECTED",
                            condition_key,
                        )
                    continue

                if suppressed_condition in ("no-face", "multiple-faces"):
                    suppressed_condition = None

                encodings = face_recognition.face_encodings(
                    rgb_frame,
                    locations,
                )
                if len(encodings) != 1:
                    liveness.reset()
                    if suppressed_condition == "face-not-read":
                        self._draw_face(
                            frame,
                            locations[0],
                            "Face not read",
                            SCAN_ORANGE_BGR,
                        )
                        self._draw_alert_banner(
                            frame,
                            "SCANNING",
                            SCAN_ORANGE_BGR,
                        )
                        frame_count += 1
                        if frame_count % 3 == 0:
                            self._post_frame(frame)
                        continue
                    start_alert(
                        frame,
                        locations,
                        "FACE NOT READ",
                        "Face not read",
                        ERROR_RED_BGR,
                        "ERR|NOT DETECTED",
                        "face-not-read",
                    )
                    self._post("liveness", "Face quality too low")
                    continue

                distances = face_recognition.face_distance(
                    known_encodings,
                    encodings[0],
                )
                if len(distances) == 0:
                    if suppressed_condition == "no-match":
                        self._draw_face(
                            frame,
                            locations[0],
                            "Not recognized",
                            SCAN_ORANGE_BGR,
                        )
                        self._draw_alert_banner(
                            frame,
                            "SCANNING",
                            SCAN_ORANGE_BGR,
                        )
                        frame_count += 1
                        if frame_count % 3 == 0:
                            self._post_frame(frame)
                        continue
                    start_alert(
                        frame,
                        locations,
                        "NO MATCH",
                        "Not recognized",
                        ERROR_RED_BGR,
                        "ERR|NOT FOUND",
                        "no-match",
                    )
                    continue

                best_index = int(np.argmin(distances))
                best_distance = float(distances[best_index])
                if (
                    not math.isfinite(best_distance)
                    or best_distance > FACE_MATCH_TOLERANCE
                ):
                    liveness.reset()
                    last_student = None
                    self._post("student", "Not yet matched")
                    self._post("liveness", "No live candidate")
                    if suppressed_condition == "no-match":
                        self._draw_face(
                            frame,
                            locations[0],
                            "Not recognized",
                            SCAN_ORANGE_BGR,
                        )
                        self._draw_alert_banner(
                            frame,
                            "SCANNING",
                            SCAN_ORANGE_BGR,
                        )
                        frame_count += 1
                        if frame_count % 3 == 0:
                            self._post_frame(frame)
                        continue
                    start_alert(
                        frame,
                        locations,
                        "NO MATCH",
                        "Not recognized",
                        ERROR_RED_BGR,
                        "ERR|NOT FOUND",
                        "no-match",
                    )
                    continue

                student_id = known_ids[best_index]
                student_name = known_names[best_index]
                if student_id != last_student:
                    last_student = student_id
                    self._post("student", student_name)

                if suppressed_condition in ("no-match", "face-not-read"):
                    suppressed_condition = None

                if (
                    suppressed_condition is not None
                    and suppressed_condition.startswith("no-checkin:")
                    and suppressed_condition != f"no-checkin:{student_id}"
                ):
                    suppressed_condition = None

                if student_id in completed_student_ids:
                    liveness.reset()
                    update_status(f"Attendance already handled for {student_name}.")
                    self._draw_face(
                        frame,
                        locations[0],
                        "Already marked",
                        SCAN_ORANGE_BGR,
                    )
                    frame_count += 1
                    if frame_count % 3 == 0:
                        self._post_frame(frame)
                    continue

                checkin = checkin_by_id.get(student_id)
                if checkin is None:
                    liveness.reset()
                    self._post(
                        "liveness",
                        "Face matched, but no valid QR check-in exists",
                    )
                    condition_key = f"no-checkin:{student_id}"
                    if suppressed_condition == condition_key:
                        self._draw_face(
                            frame,
                            locations[0],
                            "QR check-in needed",
                            SCAN_ORANGE_BGR,
                        )
                        self._draw_alert_banner(
                            frame,
                            "SCANNING",
                            SCAN_ORANGE_BGR,
                        )
                        frame_count += 1
                        if frame_count % 3 == 0:
                            self._post_frame(frame)
                        continue
                    start_alert(
                        frame,
                        locations,
                        "NO ACTIVE CHECK-IN",
                        "No valid check-in",
                        ERROR_RED_BGR,
                        "ERR|NO CHECK-IN",
                        condition_key,
                    )
                    continue

                landmarks = face_recognition.face_landmarks(
                    rgb_frame,
                    [locations[0]],
                )
                liveness_result = liveness.update(
                    student_id,
                    rgb_frame,
                    locations[0],
                    landmarks[0] if landmarks else None,
                )
                diagnostics = liveness.diagnostics()
                diagnostic_time = time.monotonic()
                if diagnostic_time - last_liveness_log >= 1.0:
                    logger.info("Liveness check: %s", diagnostics)
                    self._post("liveness", diagnostics)
                    last_liveness_log = diagnostic_time

                if liveness_result == "spoof":
                    reason = liveness.spoof_reason or "Unknown liveness failure."
                    logger.warning(
                        "Liveness rejected: %s (%s)",
                        reason,
                        diagnostics,
                    )
                    self._post(
                        "liveness",
                        f"Rejected: {reason} ({diagnostics})",
                    )
                    start_alert(
                        frame,
                        locations,
                        "LIVENESS REJECTED",
                        "Spoof",
                        ERROR_RED_BGR,
                        "ERR|SPOOF",
                    )
                    continue

                if liveness_result == "live":
                    logger.info("Liveness verified: %s", diagnostics)
                    self._post("liveness", f"Live blink verified ({diagnostics})")
                    update_status("Live face verified. Sending attendance...")
                    if stop_event.is_set():
                        return
                    lat = checkin.get("lat")
                    lng = checkin.get("lng")
                    if lat is None or lng is None:
                        start_alert(
                            frame,
                            locations,
                            "NO VERIFIED LOCATION",
                            "No location",
                            ERROR_RED_BGR,
                            "ERR|NO CHECK-IN",
                        )
                        continue

                    if DRY_RUN_SERIAL_ONLY:
                        completed_student_ids.add(student_id)
                        logger.info(
                            "DRY_RUN_SERIAL_ONLY enabled; attendance POST skipped."
                        )
                        start_alert(
                            frame,
                            locations,
                            f"DRY RUN: {student_name}",
                            "Dry run OK",
                            SUCCESS_GREEN_BGR,
                            _success_command(student_name),
                        )
                        continue

                    encoded_ok, snapshot = cv2.imencode(".jpg", frame)
                    if not encoded_ok:
                        start_alert(
                            frame,
                            locations,
                            "CAPTURE ERROR",
                            "Capture error",
                            ERROR_RED_BGR,
                            "ERR|API ERROR",
                        )
                        continue

                    try:
                        response = requests.post(
                            f"{BACKEND_URL}/api/attendance/ai-mark",
                            headers=API_HEADERS,
                            data={
                                "studentId": student_id,
                                "sessionId": session_id,
                                "lat": str(lat),
                                "lng": str(lng),
                                "isInCampus": "true",
                                "distanceMeters": "0",
                            },
                            files={
                                "snapshot": (
                                    "attendance.jpg",
                                    BytesIO(snapshot.tobytes()),
                                    "image/jpeg",
                                )
                            },
                            timeout=20,
                        )
                    except requests.RequestException:
                        start_alert(
                            frame,
                            locations,
                            "API ERROR",
                            "API error",
                            ERROR_RED_BGR,
                            "ERR|API ERROR",
                        )
                        continue

                    if response.ok:
                        completed_student_ids.add(student_id)
                        start_alert(
                            frame,
                            locations,
                            f"ATTENDANCE MARKED: {student_name}",
                            "Present",
                            SUCCESS_GREEN_BGR,
                            _success_command(student_name),
                        )
                        continue

                    if response.status_code == 409:
                        completed_student_ids.add(student_id)
                        label = "ALREADY MARKED"
                        face_label = "Already marked"
                        command = "ERR|ALREADY DONE"
                    elif response.status_code == 403:
                        label = "CHECK-IN REJECTED"
                        face_label = "No check-in"
                        command = "ERR|NO CHECK-IN"
                    else:
                        label = f"API ERROR (HTTP {response.status_code})"
                        face_label = "API error"
                        command = "ERR|API ERROR"
                    start_alert(
                        frame,
                        locations,
                        label,
                        face_label,
                        ERROR_RED_BGR,
                        command,
                    )
                    continue

                self._post(
                    "liveness",
                    f"Blink once to verify ({diagnostics})",
                )
                update_status(f"Face matched: {student_name}. Blink to continue.")
                self._draw_face(
                    frame,
                    locations[0],
                    "Blink to verify",
                    SCAN_ORANGE_BGR,
                )
                frame_count += 1
                if frame_count % 3 == 0:
                    self._post_frame(frame)

        except requests.RequestException:
            self._report_failure(
                "Could not communicate with the attendance backend.",
                "API Error",
            )
        except (cv2.error, OSError, RuntimeError, TypeError, ValueError, KeyError):
            self._report_failure(
                "The scan could not be completed. Check the camera and face data.",
                "API Error",
            )
        finally:
            if camera is not None:
                self._release_camera(camera)
            self._post("scan_done", None)

    def _close(self):
        self.closed = True
        self.stop_event.set()
        self._release_camera()
        self.serial_bridge.stop()
        self.root.destroy()

    def run(self):
        self.root.mainloop()


if __name__ == "__main__":
    AttendanceApp().run()
