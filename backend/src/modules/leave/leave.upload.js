import multer from "multer";
import { ValidationError } from "../../shared/errors/app-error.js";
import { EXTENSION_BY_MIME, SIGNATURE_CHECKS } from "../../shared/http/file-signatures.js";
import { flatMultipartLimits } from "../../shared/http/multipart-limits.js";
import { guardParsedBody } from "../../shared/http/text-safety.js";

// Supporting documents for leave and rotation requests: PDF, JPEG or PNG,
// 5 MB, real type checked by signature. Up to 3 files on submission.
const ALLOWED = ["application/pdf", "image/jpeg", "image/png"];
const MAX_BYTES = 5 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: flatMultipartLimits({ fileSize: MAX_BYTES, files: 3, fields: 2, fieldSize: 8192, fieldNameSize: 9 }),
  fileFilter(_req, file, callback) {
    if (!ALLOWED.includes(file.mimetype)) return callback(new ValidationError("Only PDF, JPEG or PNG files are accepted."));
    return callback(null, true);
  },
});

export const leaveFiles = guardParsedBody(upload.array("file", 3));

export function extractFiles(req) {
  return (req.files ?? []).map((f) => {
    if (!SIGNATURE_CHECKS[f.mimetype]?.(f.buffer)) throw new ValidationError("A file's content doesn't match its type.");
    return { buffer: f.buffer, mimeType: f.mimetype, extension: EXTENSION_BY_MIME[f.mimetype],
      originalFilename: f.originalname.replace(/[\x00-\x1f\x7f]/g, "").slice(0, 255) || null };
  });
}

// Multipart submissions carry the JSON request in a "data" field.
export function bodyOf(req) {
  if (!req.is("multipart/form-data")) return req.body;
  try {
    return JSON.parse(req.body?.data ?? "{}");
  } catch {
    throw new ValidationError("Invalid request data.");
  }
}
