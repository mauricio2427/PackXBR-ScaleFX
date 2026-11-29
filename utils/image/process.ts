import { createOffscreenContext } from './canvas'
import { containsTranslucent, crop, cullTranslucent, relayer } from './miscProcess'
import { tile } from './tile'
import { xbrz } from './xbrz'
import { scalefx } from './scalefx'
import { type GlyphGrid, type PackContext, assetKey, glyphTooBig, restoreMarkers } from '~/utils/pack/coreShaders'

/** per-image data from the core shader analysis (see utils/pack/coreShaders.ts) */
export interface ImagePackRules {
  markerAlphas: number[]
  glyph?: GlyphGrid
}

export function packRulesFor(name: string, pack?: PackContext | null): ImagePackRules | undefined {
  if (!pack)
    return undefined
  const key = assetKey(name)
  return { markerAlphas: pack.markerAlphas, glyph: key ? pack.glyphs[key] : undefined }
}

function getSettings(fileName: string): ProcessSettings {
  const settings: ProcessSettings = {
    tile: { n: 'void', s: 'void', e: 'void', w: 'void' },
    cullTranslucent: true,
    relayer: false,
    skip: false,
  }

  const path = fileName.toLowerCase()
  if (/\/(?:block|optifine)\//.exec(path))
    settings.tile = { n: 'wrap', s: 'wrap', e: 'wrap', w: 'wrap' }
  else if (path.includes('/painting/'))
    settings.tile = { n: 'extend', s: 'extend', e: 'extend', w: 'extend' }
  else if (/\/(?:model|entity)\//.exec(path))
    settings.relayer = true
  else if (/\/(?:font|colormap)\/|pack\.png$|title\/minecraft.png$/.exec(path))
    settings.skip = true

  return settings
}

export function processAuto(image: Image, scaleFactor: number, algorithm: ScaleAlgorithm = 'xbrz', downscale: DownscaleMode = 'smooth', pack?: PackContext | null, settings?: ProcessSettings) {
  if (/(?:^|\/)pack\.png$/i.test(image.name))
    return packPng(image.data, scaleFactor, algorithm, downscale)

  if (settings === undefined)
    settings = getSettings(image.name)

  return process(image.data, scaleFactor, settings, algorithm, downscale, packRulesFor(image.name, pack))
}

// how many source pixels around a pixel each algorithm looks at
// (ScaleFX: 1 + 1 + 1 + 3 for passes 0-3, then up to 2 more in pass 4)
const PADDING: Record<ScaleAlgorithm, (scaleFactor: number) => number> = {
  xbrz: scaleFactor => scaleFactor,
  scalefx: () => 8,
}

export async function process(imageData: ImageData, scaleFactor: number, settings: ProcessSettings, algorithm: ScaleAlgorithm = 'xbrz', downscale: DownscaleMode = 'smooth', rules?: ImagePackRules) {
  scaleFactor = Number(scaleFactor)
  if (settings.skip)
    return imageData

  // bitmap font glyphs can't exceed 256x256: keep them at their original size
  if (glyphTooBig(rules?.glyph, imageData.width, imageData.height, scaleFactor))
    return imageData

  if (imageData.width > 2048 || imageData.height > 2048)
    throw new Error('image too big')

  const shouldCull: boolean = settings.cullTranslucent ? !containsTranslucent(imageData) : false
  const tileDistance: number = Math.min(PADDING[algorithm](scaleFactor), imageData.width, imageData.height)

  let processImageData: ImageData = tile(imageData, settings.tile, tileDistance)

  processImageData = algorithm === 'scalefx'
    ? scalefx(processImageData, scaleFactor, { downscale })
    : await xbrz(processImageData, scaleFactor)

  processImageData = crop(processImageData, tileDistance * scaleFactor)

  if (shouldCull)
    cullTranslucent(processImageData)

  if (settings.relayer)
    relayer(processImageData, imageData, scaleFactor)

  // keep core shader data pixels intact
  if (rules?.markerAlphas.length)
    restoreMarkers(processImageData, imageData, scaleFactor, rules.markerAlphas)

  return processImageData
}

const PACK_PNG_SETTINGS: ProcessSettings = {
  tile: { n: 'void', s: 'void', e: 'void', w: 'void' },
  cullTranslucent: true,
  relayer: false,
  skip: false,
}

/**
 * pack.png: upscale with the same algorithm and factor as the rest of the pack,
 * then add the PackXBR badge (bottom right, same proportions as on a 128x128 icon).
 * Icons are often pixel art already enlarged with nearest neighbour (e.g. 128px art
 * saved at 512px); that enlargement is undone first so the algorithm sees real pixels.
 */
async function packPng(imageData: ImageData, scaleFactor: number, algorithm: ScaleAlgorithm, downscale: DownscaleMode): Promise<ImageData> {
  const native = undoNearestUpscale(imageData)
  const scaled = await process(native, scaleFactor, structuredClone(PACK_PNG_SETTINGS), algorithm, downscale)
  try {
    await addBadge(scaled)
  }
  catch {} // no network: keep the icon without the badge
  return scaled
}

function gcd(a: number, b: number): number {
  return b ? gcd(b, a % b) : a
}

/** largest k such that the image is made of uniform k x k blocks */
export function nearestUpscaleFactor(imageData: ImageData): number {
  const { width, height } = imageData
  const px = new Uint32Array(imageData.data.buffer, imageData.data.byteOffset, width * height)
  const g = gcd(width, height)
  for (let k = g; k > 1; k--) {
    if (g % k)
      continue
    let uniform = true
    for (let y = 0; y < height && uniform; y++) {
      const row = y * width
      const blockRow = (y - (y % k)) * width
      for (let x = 0; x < width; x++) {
        if (px[row + x] !== px[blockRow + x - (x % k)]) {
          uniform = false
          break
        }
      }
    }
    if (uniform)
      return k
  }
  return 1
}

export function undoNearestUpscale(imageData: ImageData): ImageData {
  const k = nearestUpscaleFactor(imageData)
  if (k === 1)
    return imageData
  const { width, height, data } = imageData
  const w = width / k
  const h = height / k
  const out = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = ((y * k) * width + x * k) * 4
      out.set(data.subarray(s, s + 4), (y * w + x) * 4)
    }
  }
  return new ImageData(out, w, h)
}

/** draw the PackXBR badge on top, without a canvas round trip of the icon itself */
async function addBadge(target: ImageData) {
  // on a 128x128 icon the badge is 56px at (72, 68)
  const size = Math.max(1, Math.round(target.width * 56 / 128))
  const x0 = Math.round(target.width * 72 / 128)
  const y0 = Math.round(target.height * 68 / 128)
  let request = 16
  while (request < size && request < 4096)
    request *= 2
  const bitmap = await fetch(`https://cdn.discordapp.com/emojis/1267226522633109504.png?size=${request}`)
    .then(r => r.blob()).then(createImageBitmap)

  const ctx = createOffscreenContext(size, size)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bitmap, 0, 0, size, size)
  const badge = ctx.getImageData(0, 0, size, size).data

  const dst = target.data
  for (let y = 0; y < size; y++) {
    const ty = y0 + y
    if (ty < 0 || ty >= target.height)
      continue
    for (let x = 0; x < size; x++) {
      const tx = x0 + x
      if (tx < 0 || tx >= target.width)
        continue
      const s = (y * size + x) * 4
      const sa = badge[s + 3] / 255
      if (sa === 0)
        continue
      const d = (ty * target.width + tx) * 4
      const da = dst[d + 3] / 255
      const oa = sa + da * (1 - sa)
      for (let c = 0; c < 3; c++)
        dst[d + c] = (badge[s + c] * sa + dst[d + c] * da * (1 - sa)) / oa
      dst[d + 3] = oa * 255
    }
  }
}
