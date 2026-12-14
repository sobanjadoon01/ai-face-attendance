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

Edit `backend/.env`. Set a strong `JWT_SECRET` and `SERVICE_API_KEY`, your real university coordinates/radius, and the `ADMIN_NAME`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` values used to provision the single system administrator. Use a unique admin password of at least 12 characters; keep it in your deployment secret store and never commit it.
Replace `MONGO_URL` with your MongoDB Atlas or local MongoDB connection URL. The default database name is `face_attendance_db`; it can optionally be overridden with `DB_NAME`.

Test the database connection before starting the application:

```powershell
cd backend
npm run test:db
npm run seed:admin
```

The seed command creates the one system Admin. It is safe to rerun for the matching Admin email, and refuses to proceed if multiple Admin accounts need manual resolution. No public Admin or Professor signup is available.

Start the backend, then:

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

Before running the camera, create a class session in the Professor portal and ensure at least one student has checked in and is within the campus geofence.

## Free face-photo persistence on Render

The backend stores uploaded face-photo bytes in MongoDB GridFS, using the existing MongoDB connection. It keeps the existing `faceImageUrl` field and `/uploads/faces/...` URL shape, so no Render disk, new environment variable, schema change, or frontend change is needed. The files count toward the storage quota of your MongoDB plan.

Existing face photos that already return 404 were lost from Render's temporary filesystem and cannot be recovered from their database paths. To restore one without deleting the student or changing attendance history, open `/register` directly, complete the form using the same student ID, email, and account password, and upload a replacement face photo. The endpoint replaces the photo only when the student ID and password match; it does not create an account without a valid professor enrollment QR.

Attendance snapshots under `/uploads/attendance/...` still use the existing local upload storage and may be lost when Render restarts. This change only makes face photos persistent.

## Testing

1. Sign in with the seeded system Admin credentials. Create Professor accounts from the Admin Portal, assigning one or more courses and generating a password to share securely.
2. Sign in as a Professor. Create a class session, then generate a student enrollment QR from that session.
3. Open the enrollment QR on a student device and register with a clear front-facing photo. The student is automatically joined to that professor/course.
4. Professors can add courses from their sidebar, create course sessions, and view enrolled students. Selecting a student opens their attendance details in a modal.
5. In the Student Dashboard, use **Scan to Join Course** to add another professor/course; it appears in the joined-professors sidebar. Attendance and sessions remain scoped to the selected membership.
6. To verify campus location, scan the active course QR while logged in as the student and allow browser GPS. Use HTTPS or `localhost`; remote/mobile GPS testing usually requires HTTPS.
7. Start `attendance_camera.py`. A matched student must be enrolled in the session's course and have a valid campus check-in to be marked Present.
8. Review course-specific sessions and attendance from the Student Dashboard; the student's uploaded face photo appears under Personal Details.

Uploaded images are available under `http://localhost:5000/uploads/faces/...` and `http://localhost:5000/uploads/attendance/...`.
