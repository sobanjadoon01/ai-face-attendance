import os
import sys
import time
from io import BytesIO
from datetime import datetime
from urllib.parse import urljoin, urlsplit

import cv2
import face_recognition
import requests
from dotenv import load_dotenv
from pathlib import Path

FACE_SERVICE_DIR = Path(__file__).resolve().parent
load_dotenv(FACE_SERVICE_DIR.parent / "backend" / ".env", override=True)
load_dotenv(FACE_SERVICE_DIR / ".env", override=True)
BACKEND_URL = os.getenv("BACKEND_URL", "https://face-attendence-system-m51y.onrender.com").rstrip("/")
SERVICE_API_KEY = os.getenv("SERVICE_API_KEY", "")
CAMERA_INDEX = int(os.getenv("CAMERA_INDEX", "0"))
FACE_MATCH_TOLERANCE = float(os.getenv("FACE_MATCH_TOLERANCE", "0.6"))




def service_get(path):
    response = requests.get(BACKEND_URL + path, headers={"x-service-key": SERVICE_API_KEY}, timeout=10)
    response.raise_for_status()
    return response.json()

def load_faces():
    known_encodings = []
    known_ids = []
    known_names = []
    students = service_get("/api/students/faces")
    for student in students:
        face_url = student.get("faceImageUrl")
        if not isinstance(face_url, str) or not face_url.strip():
            print(f"Skipping {student.get('fullName', student.get('studentId'))}: faceImageUrl is missing.")
            continue

        image_url = urljoin(f"{BACKEND_URL}/", face_url.strip())
        parsed_url = urlsplit(image_url)
        if parsed_url.scheme not in ("http", "https"):
            print(f"Skipping {student.get('fullName', student.get('studentId'))}: invalid face image URL.")
            continue

        if parsed_url.path.startswith("/uploads/") and parsed_url.netloc and parsed_url.netloc != urlsplit(BACKEND_URL).netloc:
            image_url = urljoin(f"{BACKEND_URL}/", parsed_url.path)

        name = student.get("fullName", student.get("studentId"))
        try:
            image_response = requests.get(image_url, timeout=15)
            image_response.raise_for_status()
            image = face_recognition.load_image_file(BytesIO(image_response.content))
        except requests.RequestException as error:
            print(f"Skipping {name}: unable to download face image ({error}).")
            continue
        except (OSError, ValueError) as error:
            print(f"Skipping {name}: face image is not a readable image ({error}).")
            continue

        try:
            locations = face_recognition.face_locations(image, model="hog")
            encodings = face_recognition.face_encodings(image, known_face_locations=locations)
        except (RuntimeError, ValueError) as error:
            print(f"Skipping {name}: face encoding failed ({error}).")
            continue

        if len(encodings) == 1:
            known_encodings.append(encodings[0])
            known_ids.append(student["studentId"])
            known_names.append(name)
        elif not encodings:
            print(f"Skipping {name}: no detectable face in the uploaded image.")
        else:
            print(f"Skipping {name}: uploaded image contains multiple faces.")
    print(f"Loaded face encodings for {len(known_encodings)} of {len(students)} student record(s).")
    return known_encodings, known_ids, known_names

def get_active_session():
    sessions = service_get("/api/sessions/active")
    if not sessions:
        return None
    return sessions[0]

def main():
    print(f"Using backend: {BACKEND_URL}")
    session = get_active_session()
    if not session:
        print("No active class session. Start a session from the Admin portal.")
        return
    session_id = session["_id"]
    checkins = service_get(f"/api/qr/checkins/active?sessionId={session_id}")
    allowed_ids = {checkin["studentId"] for checkin in checkins}
    if not allowed_ids:
        print("No students have completed an active campus QR check-in.")
        return

    known_encodings, known_ids, known_names = load_faces()
    if not known_encodings:
        print("No recognizable enrolled faces found.")
        return

    camera = cv2.VideoCapture(CAMERA_INDEX)
    if not camera.isOpened():
        print("No webcam detected. Check camera permissions and camera index.")
        return

    print(f"Monitoring active session: {session.get('title', session.get('className'))}")
    marked = set()
    try:
        while True:
            success, frame = camera.read()
            if not success:
                print("Unable to read from webcam.")
                break

            small = cv2.resize(frame, (0, 0), fx=0.25, fy=0.25)
            rgb = cv2.cvtColor(small, cv2.COLOR_BGR2RGB)
            locations = face_recognition.face_locations(rgb)
            encodings = face_recognition.face_encodings(rgb, locations)
            for encoding, location in zip(encodings, locations):
                distances = face_recognition.face_distance(known_encodings, encoding)
                if not len(distances):
                    continue
                index = int(distances.argmin())
                if distances[index] > FACE_MATCH_TOLERANCE:
                    continue
                student_id = known_ids[index]
                if student_id not in allowed_ids or student_id in marked:
                    continue
                snapshot_path = f"snapshot_{student_id}_{int(time.time())}.jpg"
                cv2.imwrite(snapshot_path, frame)
                checkin = next((item for item in checkins if item["studentId"] == student_id), None)
                if not checkin:
                    continue
                with open(snapshot_path, "rb") as snapshot:
                    response = requests.post(
                        BACKEND_URL + "/api/attendance/ai-mark",
                        headers={"x-service-key": SERVICE_API_KEY},
                        data={
                            "studentId": student_id,
                            "sessionId": session_id,
                            "lat": checkin["lat"],
                            "lng": checkin["lng"],
                            "isInCampus": "true",
                            "distanceMeters": "0",
                        },
                        files={"snapshot": ("attendance.jpg", snapshot, "image/jpeg")},
                        timeout=20,
                    )
                os.remove(snapshot_path)
                if response.ok:
                    marked.add(student_id)
                    print(f"Marked Present: {known_names[index]}")
                else:
                    print(f"Upload skipped: {response.text}")

            cv2.imshow("Attendance Camera (press q to quit)", frame)
            if cv2.waitKey(1) & 0xFF == ord("q"):
                break
    finally:
        camera.release()
        cv2.destroyAllWindows()

if __name__ == "__main__":
    main()