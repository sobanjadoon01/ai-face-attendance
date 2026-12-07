const fs = require("fs");

function getFaceImageBucket(mongoose) {
  if (!mongoose.connection.db) {
    throw new Error("MongoDB is not connected");
  }
  return new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: "faceImages" });
}

function storeFaceImage(mongoose, file) {
  const bucket = getFaceImageBucket(mongoose);
  return new Promise((resolve, reject) => {
    const upload = bucket.openUploadStream(file.filename, { contentType: file.mimetype });
    const source = fs.createReadStream(file.path);
    upload.once("error", reject);
    upload.once("finish", () => resolve(`/uploads/faces/${file.filename}`));
    source.once("error", (error) => upload.destroy(error));
    source.pipe(upload);
  });
}

function serveFaceImage(mongoose, filename, res, next) {
  let bucket;
  try {
    bucket = getFaceImageBucket(mongoose);
  } catch (error) {
    next(error);
    return;
  }

  bucket.find({ filename }).limit(1).toArray()
    .then((files) => {
      if (!files.length) {
        next();
        return;
      }
      const file = files[0];
      res.set("Content-Type", file.contentType || "application/octet-stream");
      bucket.openDownloadStream(file._id).on("error", next).pipe(res);
    })
    .catch(next);
}

module.exports = { serveFaceImage, storeFaceImage };
