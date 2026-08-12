/**
 * Converts a local file selected from a file input into an optimized, compressed data URL.
 * Resizes large photos to a maximum dimension (default 600px) so they load instantly and
 * stay lightweight in IndexedDB and PostgreSQL payloads.
 */
export async function readAndCompressImage(file: File, maxDimension = 600): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('Veuillez sélectionner un fichier image valide (PNG, JPG, WEBP).'));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Impossible de lire le fichier image.'));
    reader.onload = (event) => {
      const img = new Image();
      img.onerror = () => reject(new Error('Impossible de charger l\'image.'));
      img.onload = () => {
        let width = img.width;
        let height = img.height;

        if (width > maxDimension || height > maxDimension) {
          if (width > height) {
            height = Math.round((height * maxDimension) / width);
            width = maxDimension;
          } else {
            width = Math.round((width * maxDimension) / height);
            height = maxDimension;
          }
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;

        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(event.target?.result as string);
          return;
        }

        ctx.drawImage(img, 0, 0, width, height);

        // Always compress to JPEG or WebP so PNGs are also compressed into small payloads (~25-45KB)
        try {
          const webpData = canvas.toDataURL('image/webp', 0.75);
          if (webpData.startsWith('data:image/webp')) {
            resolve(webpData);
            return;
          }
        } catch (_) {}

        const jpegData = canvas.toDataURL('image/jpeg', 0.75);
        resolve(jpegData);
      };
      img.src = event.target?.result as string;
    };
    reader.readAsDataURL(file);
  });
}
