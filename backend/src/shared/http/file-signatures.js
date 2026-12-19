// Magic-byte checks: a client-supplied Content-Type is only ever a claim.
// Shared by employee documents and leave request attachments.
export const EXTENSION_BY_MIME = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PDF_SIGNATURE = Buffer.from("%PDF-", "ascii");

export const SIGNATURE_CHECKS = {
  "application/pdf": (buffer) => buffer.length > 5 && buffer.subarray(0, 5).equals(PDF_SIGNATURE),
  "image/jpeg": (buffer) =>
    buffer.length > 4 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[buffer.length - 2] === 0xff && buffer[buffer.length - 1] === 0xd9,
  "image/png": (buffer) => buffer.length > 16 && buffer.subarray(0, 8).equals(PNG_SIGNATURE) && buffer.toString("ascii", 12, 16) === "IHDR",
  "image/webp": (buffer) =>
    buffer.length > 16 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP" &&
    ["VP8 ", "VP8L", "VP8X"].includes(buffer.toString("ascii", 12, 16)),
};

