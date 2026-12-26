import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import wasm from "../node_modules/zxing-wasm/dist/reader/zxing_reader.wasm";

let ready = false;

/** Reads the codes in a picture. With `onlyBarcodes`, QR codes are not even looked for. */
export async function decode(image: ImageData, onlyBarcodes: boolean): Promise<string[]> {
  if (!ready) {
    // The reader normally downloads its engine; giving it the bytes keeps it offline.
    prepareZXingModule({ overrides: { wasmBinary: wasm.slice().buffer as ArrayBuffer } });
    ready = true;
  }
  const found = await readBarcodes(image, {
    formats: onlyBarcodes ? ["EAN13"] : ["EAN13", "QRCode"],
    tryHarder: true,
    maxNumberOfSymbols: 4,
  });
  return found.filter((r) => r.isValid).map((r) => r.text);
}

export function grab(ctx: CanvasRenderingContext2D, source: CanvasImageSource, w: number, h: number, max: number): ImageData {
  const scale = Math.min(1, max / Math.max(w, h));
  const { canvas } = ctx;
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

/** Photos are tried at several sizes: blur and screen patterns disappear at some of them. */
export async function decodePhoto(file: Blob, onlyBarcodes: boolean): Promise<string[]> {
  return withImage(file, async (img, ctx) => {
    for (const max of [1600, 1000, 2600, 640]) {
      const codes = await decode(grab(ctx, img, img.naturalWidth, img.naturalHeight, max), onlyBarcodes);
      if (codes.length) return codes;
    }
    return [];
  });
}

/** Makes a picture small enough to sync, with neither side longer than `max`. */
export const shrink = (file: Blob, max: number): Promise<Blob> =>
  withImage(file, async (img, ctx) => {
    grab(ctx, img, img.naturalWidth, img.naturalHeight, max);
    return new Promise<Blob>((done, fail) => ctx.canvas.toBlob((b) => (b ? done(b) : fail(new Error("No picture"))), "image/jpeg", 0.88));
  });

async function withImage<T>(file: Blob, work: (img: HTMLImageElement, ctx: CanvasRenderingContext2D) => Promise<T>): Promise<T> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const ctx = createEl("canvas").getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("No canvas");
    return await work(img, ctx);
  } finally {
    URL.revokeObjectURL(url);
  }
}
