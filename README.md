# Live Face Detection Attendance System

Full-stack role-based attendance system with QR check-ins, campus geofence validation, live snapshot upload and face recognition.

## Requirements

- Node.js 18+
- MongoDB running locally or a MongoDB Atlas connection
- Python 3.10-3.12 for `face-recognition` (recommended on Windows; avoid Python 3.13+ for this stack)
- Modern browser with GPS access

## Setup

```powershell
cd backend
npm install
Copy-Item .env.example .env
```

Edit `backend/.env`. Set a strong `JWT_SECRET`, `ADMIN_SECRET_CODE`, `SERVICE_API_KEY`, and your real university coordinates/radius.
Replace `MONGO_URL` with your MongoDB Atlas or local MongoDB connection URL. The default database name is `face_attendance_db`; it can optionally be overridden with `DB_NAME`.

Test the database connection before starting the application:

```powershell
cd backend
npm run test:db
```

Start MongoDB, then:

```powershell
cd backend
npm start
```

Start the frontend:

```powershell
cd frontend
npm install
Copy-Item .env.example .env
npm run dev
```

Open `http://localhost:5173`.

## Face Service

```powershell
cd face-service
py -3.12 -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -r requirements.txt
python attendance_camera.py
```

On Linux/macOS:

```bash
cd face-service
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python attendance_camera.py
```

Before running the camera, create a class session in the Admin portal and ensure at least one student has checked in and is within the campus geofence.

## Render uploaded-image persistence

Render's default service filesystem is temporary. To keep uploaded face photos and attendance snapshots across restarts and deploys:

1. Attach a persistent disk to the backend web service with mount path `/var/data`.
2. Set the service environment variable `UPLOADS_DIR=/var/data/uploads`.
3. Redeploy the backend. The existing `/uploads/faces/...` and `/uploads/attendance/...` URLs remain unchanged.

Persistent disks are available to one service instance and prevent scaling that service to multiple instances. If existing image files have already disappeared, students need to upload those photos again; MongoDB stores their paths, not the image contents.

## Testing

1. Register the first Admin account using the secret code from `backend/.env`.
2. In the Admin portal, generate an Enrollment QR and open it on a student device.
3. Register a student with a clear front-facing photo.
4. Generate a class Attendance QR with a validity duration. The QR identifies the professor and course session.
5. In the Student Dashboard, use **Scan Course QR** to connect to that professor/course; it appears in the connected-courses sidebar.
6. To verify campus location, open the same QR link while logged in as the student and allow browser GPS. Use HTTPS or `localhost`; remote/mobile GPS testing usually requires HTTPS.
7. Start `attendance_camera.py`. A matched student with a valid check-in will be marked Present.
8. Review course-specific sessions and attendance from the Student Dashboard; the student's uploaded face photo appears under Personal Details.

Uploaded images are available under `http://localhost:5000/uploads/faces/...` and `http://localhost:5000/uploads/attendance/...`.
