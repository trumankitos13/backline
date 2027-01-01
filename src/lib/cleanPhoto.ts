// Redraws a photo as a new JPEG in the browser. The new file is made from the
// picture alone, so the location, camera and date in the original never leave
// the device. If any part of this fails it throws; never send the original
// instead.

const MAX_SIDE = 1024;

export async function cleanPhoto(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();

    const scale = Math.min(1, MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));

    const context = canvas.getContext("2d")!;
    // JPEG has no clear areas; without this they would turn black.
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    // The browser has already turned a sideways photo upright.
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    const photo = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, "image/jpeg", 0.9);
    });
    // A browser that can't write JPEG hands back a PNG instead of failing.
    if (!photo?.size || photo.type !== "image/jpeg") throw new Error("no JPEG");
    return photo;
  } catch {
    throw new Error(
      "We couldn't prepare that photo, so it wasn't uploaded. Try a different JPG, PNG, or WebP.",
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}
