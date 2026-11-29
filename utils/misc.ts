import { decode as decodePNG, encode as encodePNG } from '@jsquash/png'
import { convertIndexedToRgb, decode as decodeFastPNG, encode as encodeFastPNG } from 'fast-png'

export const isPNG = (file: File) => file.name.toLowerCase().endsWith('.png')
export const isZIP = (file: File) => file.name.toLowerCase().endsWith('.zip')

// processes error into a human readable string, then sends it to the main thread
export function workerError(error: unknown, comment?: string, postComment?: string) {
  let prefix = ''
  if (comment)
    prefix = `${comment}: `

  let errorText = 'Unknown Error'
  if (error && typeof error === 'object' && error.name)
    errorText = `${error.name} - ${error.message}`

  globalThis.postMessage({ error: `${prefix}${errorText}${postComment || ''}` })
}

// Fallbacks use fast-png (pure JS) instead of <canvas>: canvas stores colours
// premultiplied by alpha, which erases the colour of nearly transparent pixels.
// Packs with core shaders (e.g. Immersive Interfaces) hide data in exactly those
// pixels, e.g. (8, 4, 1) at alpha 1 would come back as (0, 0, 0).

export async function safeEncodePNG(imageData: ImageData): Promise<ArrayBuffer> {
  try { // try using @jsquash/png encode
    return await encodePNG(imageData)
  }
  catch { // lossless pure-JS fallback
    const png = encodeFastPNG({ width: imageData.width, height: imageData.height, data: imageData.data, channels: 4, depth: 8 })
    return png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer
  }
}

export async function safeDecodePNG(buffer: ArrayBuffer): Promise<ImageData> {
  try { // try using @jsquash/png decode
    return await decodePNG(buffer)
  }
  catch { // lossless pure-JS fallback
    return decodeWithFastPNG(buffer)
  }
}

/** any PNG (grey, rgb, palette, 16 bit, tRNS) -> RGBA8 ImageData, without premultiplying */
export function decodeWithFastPNG(buffer: ArrayBuffer): ImageData {
  const png = decodeFastPNG(buffer)
  const { width, height } = png
  const count = width * height
  let src: ArrayLike<number> = png.data
  let channels = png.channels
  let shift = png.depth === 16 ? 8 : 0
  if (png.palette) {
    src = convertIndexedToRgb(png)
    channels = src.length / count
    shift = 0
  }
  const trns = !png.palette && png.transparency ? png.transparency : undefined
  const out = new Uint8ClampedArray(count * 4)
  for (let i = 0; i < count; i++) {
    const s = i * channels
    const o = i * 4
    if (channels <= 2) {
      const g = src[s] >> shift
      out[o] = g
      out[o + 1] = g
      out[o + 2] = g
      out[o + 3] = channels === 2 ? src[s + 1] >> shift : 255
      if (trns && channels === 1 && src[s] === trns[0])
        out[o + 3] = 0
    }
    else {
      out[o] = src[s] >> shift
      out[o + 1] = src[s + 1] >> shift
      out[o + 2] = src[s + 2] >> shift
      out[o + 3] = channels === 4 ? src[s + 3] >> shift : 255
      if (trns && channels === 3 && src[s] === trns[0] && src[s + 1] === trns[1] && src[s + 2] === trns[2])
        out[o + 3] = 0
    }
  }
  return new ImageData(out, width, height)
}

export function saveBlob(blob: Blob, fileName: string) {
  // create a URL for the blob
  const url = URL.createObjectURL(blob)
  // create a link to download the blob, and click it
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  link.click()
  // Clean up by revoking the URL object
  URL.revokeObjectURL(url)
}
