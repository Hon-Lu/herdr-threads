// Local SDK pictures travel separately from the command. Only an explicit
// composer token may create these files. A pasted path remains ordinary text.
import { imageSize } from "../pics.js";

export const maxPictures = 4;
export const maxPictureBytes = 4 * 1024 * 1024;

export function pictureType(bytes, total) {
  if (total > maxPictureBytes) throw Error("Pictures exceed 4 MiB");
  const size = imageSize(bytes);
  if (!size || size.w > 8000 || size.h > 8000 || size.w * size.h > 16000000) throw Error("Unsupported dimensions");
  if ([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82].every((v, i) => bytes[i] === v)) return "png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "jpeg";
  throw Error("Unsupported picture");
}

export function picturePaths(dir, req) {
  const { session, id, formats } = req;
  if (typeof session !== "string" || !/^[a-f0-9-]{36}$/i.test(session) ||
      typeof id !== "string" || !/^[a-z0-9-]{12,100}$/.test(id) ||
      !Array.isArray(formats) || !formats.length || formats.length > maxPictures ||
      !formats.every(ext => ext === "png" || ext === "jpeg")) throw Error("Invalid picture manifest");
  return formats.map((ext, i) => dir + "/sdk/" + session + "-" + id + "-" + i + "." + ext);
}

// Enforce one unambiguous position for every attachment before writing anything.
export function positioned(text, count) {
  const marks = [...text.matchAll(/\[Image (\d+)\]/g)];
  return count <= maxPictures && marks.length === count && marks.every((m, i) => m[1] === String(i + 1));
}

export async function stagePictures(io, dir, req, originals, current) {
  const created = [];
  async function discard() {
    for (const file of created) await io.unlink(file).catch(() => null);
  }
  try {
    if (!positioned(req.text, originals.length)) throw Error("Invalid picture positions");
    let total = 0;
    req.formats = [];
    for (const original of originals) {
      if (!current()) throw Error("Cancelled");
      const bytes = await io.readFile(original);
      total += bytes.length;
      req.formats.push(pictureType(bytes, total));
      if (!current()) throw Error("Cancelled");
      const file = picturePaths(dir, req).at(-1);
      created.push(file);
      await io.writeFile(file, bytes);
    }
    return discard;
  } catch (error) {
    await discard();
    throw error;
  }
}
