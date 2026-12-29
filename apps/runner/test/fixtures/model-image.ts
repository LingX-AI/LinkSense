import { createHash } from "node:crypto";
import sharp from "sharp";

/** Deterministic, incompressible RGB pixels, including with normal PNG compression. */
export async function noisePng(width: number, height: number): Promise<string> {
  const pixels = createHash("shake256", { outputLength: width * height * 3 })
    .update(`model-image-${width}-${height}`).digest();
  const png = await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer();
  return `data:image/png;base64,${png.toString("base64")}`;
}
