export const imageUploadDefaults = Object.freeze({ maxDimension: 1800, webpQuality: 0.85 });

const optimizableTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);

async function isAnimated(file, type) {
  if (type === 'image/gif') return true;
  if (type === 'image/webp') {
    const bytes = new DataView(await file.slice(0, 21).arrayBuffer());
    return bytes.byteLength === 21 && bytes.getUint32(12) === 0x56503858 && Boolean(bytes.getUint8(20) & 2);
  }
  if (type === 'image/png') {
    // APNG's acTL chunk must precede the first IDAT chunk.
    for (let offset = 8; offset + 8 <= file.size;) {
      const chunk = new DataView(await file.slice(offset, offset + 8).arrayBuffer());
      const name = chunk.getUint32(4);
      if (name === 0x6163544c) return true; // acTL
      if (name === 0x49444154 || name === 0x49454e44) break; // IDAT or IEND
      offset += chunk.getUint32(0) + 12;
    }
  }
  return false;
}

function dimensions(bitmap) {
  return { width: bitmap.width, height: bitmap.height };
}

function resizedCanvas(bitmap, maxDimension) {
  const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return { canvas, context };
}

function hasTransparency({ canvas, context }) {
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  for (let alpha = 3; alpha < pixels.length; alpha += 4) {
    if (pixels[alpha] < 255) return true;
  }
  return false;
}

async function encode(canvas, type, quality) {
  const blob = await new Promise(resolve => canvas.toBlob(resolve, type, quality));
  if (blob?.type !== type) throw new Error(`Image encoding failed for ${type}.`);
  return blob;
}

export async function prepareImageUpload(file, options) {
  const { maxDimension, webpQuality } = imageUploadSettings(options);
  const result = { original: file, file, originalDimensions: null, dimensions: null, note: '' };
  if (!optimizableTypes.has(file.type) && file.type !== 'image/gif') return result;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
    result.originalDimensions = result.dimensions = dimensions(bitmap);
    if (await isAnimated(file, file.type)) {
      result.note = 'Animation preserved.';
      return result;
    }
    const { canvas, context } = resizedCanvas(bitmap, maxDimension);
    const transparent = file.type !== 'image/jpeg' && hasTransparency({ canvas, context });
    const type = transparent && file.type === 'image/png' ? 'image/png' : 'image/webp';
    if ((transparent || file.type === 'image/webp') && Math.max(bitmap.width, bitmap.height) <= maxDimension) return result;
    const blob = await encode(canvas, type, webpQuality);
    if (blob.size >= file.size) return result;
    const extension = type === 'image/png' ? 'png' : 'webp';
    const name = type === file.type ? file.name : `${file.name.replace(/\.[^.]+$/, '') || file.name}.${extension}`;
    return { ...result, file: new File([blob], name, { type, lastModified: file.lastModified }), dimensions: dimensions(canvas) };
  } catch {
    result.note = 'This browser could not optimize the image. The original will upload.';
    return result;
  } finally {
    bitmap?.close();
  }
}

// The approval workflow already reserves a WebP path for JPEG, PNG and WebP assets.
export async function prepareApprovedArtwork(blob, mime, options) {
  if (!optimizableTypes.has(mime) || (mime === 'image/webp' && await isAnimated(blob, mime))) return blob;
  const { maxDimension, webpQuality } = imageUploadSettings(options);
  const bitmap = await createImageBitmap(blob);
  try {
    if (mime === 'image/webp' && Math.max(bitmap.width, bitmap.height) <= maxDimension) return blob;
    const { canvas } = resizedCanvas(bitmap, maxDimension);
    return await encode(canvas, 'image/webp', webpQuality);
  } finally {
    bitmap.close();
  }
}

function imageUploadSettings(options) {
  const { maxDimension, webpQuality } = options ?? {};
  return {
    maxDimension: Number.isInteger(maxDimension) && maxDimension > 0 ? maxDimension : imageUploadDefaults.maxDimension,
    webpQuality: Number.isFinite(webpQuality) && webpQuality > 0 && webpQuality <= 1 ? webpQuality : imageUploadDefaults.webpQuality,
  };
}

export function imageUploadDetails(result, preserveOriginal = false) {
  const size = file => file.size < 1024 ? `${file.size} B`
    : file.size < 1024 ** 2 ? `${(file.size / 1024).toFixed(1)} KB` : `${(file.size / 1024 ** 2).toFixed(2)} MB`;
  const original = preserveOriginal || result.original === result.file;
  const output = original ? result.originalDimensions : result.dimensions;
  const details = [`Original ${size(result.original)}`];
  if (result.original !== result.file) details.push(`Optimized ${size(result.file)}`);
  if (original) details.push('Original selected');
  if (output) details.push(`${output.width} × ${output.height} px`);
  if (result.note) details.push(result.note);
  return details.join(' · ');
}
