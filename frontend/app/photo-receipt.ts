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
  const base = photo.name.replace(/\.[^.]+$/, "") || "ricevuta";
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
