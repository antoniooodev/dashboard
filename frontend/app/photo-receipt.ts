import { t } from "./text";
const limit = 2097152;

/**
 * Turns a camera photo (usually JPEG or HEIC as decoded by the browser) into
 * a PNG under the 2 MiB upload limit, scaling it down step by step. Runs in
 * the browser only; the file never leaves the device unconverted.
 */
export async function photoToPng(photo: File): Promise<File | null> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(photo);
  } catch {
    return null;
  }
  const base = photo.name.replace(/\.[^.]+$/, "") || t("receipt");
  for (const side of [1800, 1400, 1100, 850, 650]) {
    const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas
      .getContext("2d")
      ?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/png"),
    );
    if (blob && blob.size <= limit) {
      bitmap.close();
      return new File([blob], base + ".png", { type: "image/png" });
    }
  }
  bitmap.close();
  return null;
}

const photoLimit = 65536;

/**
 * Crops a photo to a centered square and returns it as Base64 PNG under the
 * 64 KiB limit. Drawing it again also drops metadata such as the location.
 */
export async function squarePhoto(photo: File): Promise<string | null> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(photo);
  } catch {
    return null;
  }
  const edge = Math.min(bitmap.width, bitmap.height);
  try {
    for (const side of [256, 224, 192, 160, 128, 96]) {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = side;
      canvas
        .getContext("2d")
        ?.drawImage(
          bitmap,
          (bitmap.width - edge) / 2,
          (bitmap.height - edge) / 2,
          edge,
          edge,
          0,
          0,
          side,
          side,
        );
      const data = canvas.toDataURL("image/png").split(",")[1] ?? "";
      if (data && (data.length * 3) / 4 <= photoLimit) return data;
    }
    return null;
  } finally {
    bitmap.close();
  }
}
