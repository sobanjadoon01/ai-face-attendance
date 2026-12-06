import sys
import cv2

def main():
    if len(sys.argv) != 2:
        print("Image path is required", file=sys.stderr)
        return 1
    image = cv2.imread(sys.argv[1])
    if image is None:
        print("Unable to read the uploaded image", file=sys.stderr)
        return 1
    cascade_path = cv2.data.haarcascades + "haarcascade_frontalface_default.xml"
    faces = cv2.CascadeClassifier(cascade_path).detectMultiScale(
        cv2.cvtColor(image, cv2.COLOR_BGR2GRAY),
        scaleFactor=1.1,
        minNeighbors=5,
        minSize=(60, 60),
    )
    if len(faces) == 0:
        print("No clear front-facing face detected. Please upload a better photo.", file=sys.stderr)
        return 1
    print("Face detected")
    return 0
ddddddddddddddddddddddddddddddddddd

if __name__ == "__main__":
    raise SystemExit(main())
