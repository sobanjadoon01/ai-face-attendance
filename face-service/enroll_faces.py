import os
import sys
import cv2
import requests
from dotenv import load_dotenv

load_dotenv("../backend/.env")
BACKEND_URL = os.getenv("BACKEND_URL", "http://localhost:5000")
SERVICE_API_KEY = os.getenv("SERVICE_API_KEY", "")

def download_faces(output_dir="enrolled_faces"):
    os.makedirs(output_dir, exist_ok=True)
    response = requests.get(
        f"{BACKEND_URL}/api/students/faces",
        headers={"x-service-key": SERVICE_API_KEY},
        timeout=15,
    )
    response.raise_for_status()
    count = 0
    for student in response.json():
        face_url = student.get("faceImageUrl")
        if not face_url:
            continue
        image_response = requests.get(BACKEND_URL + face_url, timeout=15)
        image_response.raise_for_status()
        filename = os.path.join(output_dir, f"{student['studentId']}.jpg")
        with open(filename, "wb") as output:
            output.write(image_response.content)
        count += 1
    print(f"Downloaded {count} enrolled face image(s) to {output_dir}")

if __name__ == "__main__":
    download_faces(sys.argv[1] if len(sys.argv) > 1 else "enrolled_faces")
