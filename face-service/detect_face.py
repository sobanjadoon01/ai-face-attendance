
import sys
import cv2


def main():
    # Check image path
    if len(sys.argv) != 2:
        print("Image path is required", file=sys.stderr)
        return 1

    image_path = sys.argv[1]

    # Read uploaded image
    image = cv2.imread(image_path)

    if image is None:
        print("Unable to read the uploaded image", file=sys.stderr)
        return 1

    # Load Haar Cascade face detection model
    cascade_path = (
        cv2.data.haarcascades
        + "haarcascade_frontalface_default.xml"
    )

    face_detector = cv2.CascadeClassifier(cascade_path)

    if face_detector.empty():
        print("Unable to load face detection model", file=sys.stderr)
        return 1

    # Convert image into grayscale
    gray_image = cv2.cvtColor(
        image,
        cv2.COLOR_BGR2GRAY
    )

    # Detect faces
    faces = face_detector.detectMultiScale(
        gray_image,
        scaleFactor=1.1,
        minNeighbors=5,
        minSize=(60, 60)
    )

    # Check whether a face was detected
    if len(faces) == 0:
        print(
            "No clear front-facing face detected. "
            "Please upload a better photo.",
            file=sys.stderr
        )
        return 1

    print("Face detected")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
