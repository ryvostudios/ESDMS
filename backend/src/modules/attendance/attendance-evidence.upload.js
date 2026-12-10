import multer from "multer";
import sharp from "sharp";
import { ValidationError } from "../../shared/errors/app-error.js";
import { EXTENSION_BY_MIME, SIGNATURE_CHECKS } from "../../shared/http/file-signatures.js";
import { flatMultipartLimits } from "../../shared/http/multipart-limits.js";

const MAX_BYTES = 5 * 1024 * 1024;
const ALLOWED = new Set(["image/jpeg", "image/png"]);

export const evidenceUpload = multer({
  storage: multer.memoryStorage(),
  limits: flatMultipartLimits({ fileSize: MAX_BYTES, fields: 0, fieldSize: 1, fieldNameSize: 8 }),
  fileFilter(_req, file, callback) {
    if (!ALLOWED.has(file.mimetype)) return callback(new ValidationError("Choose a JPEG or PNG image."));
    return callback(null, true);
  },
}).single("file");

export async function decodeEvidence(file) {
  if (!file || !ALLOWED.has(file.mimetype) || !SIGNATURE_CHECKS[file.mimetype](file.buffer)) {
    throw new ValidationError("Choose a valid JPEG or PNG image.");
  }
  const extension = EXTENSION_BY_MIME[file.mimetype];
  let buffer;
  try {
    buffer = await sharp(file.buffer, { limitInputPixels: 16_000_000, failOn: "warning" })
      .rotate().toFormat(file.mimetype === "image/png" ? "png" : "jpeg").toBuffer();
  } catch {
    throw new ValidationError("The image could not be read. Choose a valid JPEG or PNG image.");
  }
  if (buffer.length > MAX_BYTES) throw new ValidationError("The processed image exceeds 5 MB.");
  const originalFilename = file.originalname.replace(/[^\p{L}\p{N} ._()-]/gu, "_").trim().slice(0, 115);
  return { buffer, extension, mimeType: file.mimetype, filename: originalFilename || `evidence.${extension}` };
}
