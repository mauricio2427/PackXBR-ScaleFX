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
  if (image.name === 'pack.png')
    return packPng(image.data)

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

async function packPng(imageData: ImageData): Promise<ImageData> {
  const ctx = createOffscreenContext()
  const { canvas } = ctx
  canvas.width = 128
  canvas.height = 128
  ctx.putImageData(imageData, 0, 0, 0, 0, 128, 128)

  const packXBRImg = await fetch('https://cdn.discordapp.com/emojis/1267226522633109504.png?size=56')
    .then(r => r.blob()).then(createImageBitmap)
  ctx.drawImage(packXBRImg, 72, 68)

  return ctx.getImageData(0, 0, 128, 128)
}
