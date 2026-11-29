// Support for resource packs whose core shaders read data hidden in GUI textures
// (e.g. Shrimp's Immersive Interfaces). Upscaling breaks them in three ways:
//
// 1. Marker pixels: the shader samples the corner texel of a quad and checks for
//    special alpha values (1, 2, 3, 254...). Upscalers blend those pixels with
//    their neighbours, so the corner texel no longer matches.
//    -> after scaling, every marker pixel is copied unchanged over its whole NxN block.
// 2. `X / textureSize(Sampler0, 0)`: X is a distance in texels of the ORIGINAL
//    texture. With an N times larger texture it must be N times larger too.
//    -> those divisions are rewritten to divide by (textureSize / scale).
// 3. Bitmap font glyphs can't be bigger than 256x256 (vanilla limit), so GUI
//    backgrounds drawn as font characters disappear when upscaled.
//    -> glyph textures that would exceed the limit are left at their original size,
//       and text shaders use a scale of 1.

export interface GlyphGrid { rows: number; cols: number }

export interface PackContext {
  /** alpha values (0-255) the core shaders treat as data markers */
  markerAlphas: number[]
  /** asset key (e.g. "minecraft/textures/gui/x.png") -> glyph grid of bitmap font providers */
  glyphs: Record<string, GlyphGrid>
}

export interface PackAnalysis extends PackContext {
  shaderFiles: string[]
  textureSizeUses: number
}

export const MAX_GLYPH_SIZE = 256

const SHADER_RE = /(?:^|\/)assets\/[^/]+\/shaders\/.+\.(?:vsh|fsh|glsl)$/i
const CORE_RE = /(?:^|\/)assets\/[^/]+\/shaders\/core\/.+\.(?:vsh|fsh|glsl)$/i
const FONT_RE = /(?:^|\/)assets\/([^/]+)\/font\/.+\.json$/i

const decoder = new TextDecoder()
const encoder = new TextEncoder()

/** "pack/_overlay/assets/minecraft/textures/a.png" -> "minecraft/textures/a.png" */
export function assetKey(path: string): string | undefined {
  const m = /(?:^|\/)assets\/(.+)$/.exec(path)
  return m?.[1].toLowerCase()
}

function lenientJSON(text: string): any {
  try {
    return JSON.parse(text)
  }
  catch {
    // strip comments and trailing commas, which Minecraft tolerates
    const cleaned = text
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:"])\/\/.*$/gm, '$1')
      .replace(/,(\s*[}\]])/g, '$1')
    try {
      return JSON.parse(cleaned)
    }
    catch {
      return undefined
    }
  }
}

// alpha values compared in shader code, e.g. `color.a == 254`, `c.a==1`, `.a == 2.0/255.0`
function findMarkerAlphas(code: string): Set<number> {
  const found = new Set<number>()
  const scaledTo255 = /\*\s*255/.test(code)
  const num = String.raw`(\d+(?:\.\d*)?|\.\d+)(?:\s*\/\s*255(?:\.0*)?)?`
  const patterns = [
    new RegExp(String.raw`\.(?:a|w)\s*(?:==|!=)\s*${num}`, 'g'),
    new RegExp(String.raw`${num}\s*(?:==|!=)\s*[A-Za-z_]\w*(?:\[[^\]]*\])?\.(?:a|w)\b`, 'g'),
  ]
  for (const re of patterns) {
    for (const m of code.matchAll(re)) {
      const text = m[0]
      const value = Number.parseFloat(m[1])
      let alpha: number
      if (/\/\s*255/.test(text))
        alpha = Math.round(value)
      else if (scaledTo255 && Number.isInteger(value))
        alpha = value
      else if (value <= 1)
        alpha = Math.round(value * 255)
      else
        alpha = Math.round(value)
      if (alpha > 0 && alpha < 255)
        found.add(alpha)
    }
  }
  return found
}

export function analyzePack(files: DumbFile[]): PackAnalysis {
  const shaderFiles: string[] = []
  const markers = new Set<number>()
  let textureSizeUses = 0

  for (const file of files) {
    if (!SHADER_RE.test(file.name))
      continue
    shaderFiles.push(file.name)
    const code = decoder.decode(file.data)
    // only shaders that read texture colours can hide data in them
    if (/\btexture(?:Lod|Offset|Fetch)?\s*\(/.test(code) || /\btexelFetch\s*\(/.test(code))
      findMarkerAlphas(code).forEach(a => markers.add(a))
    textureSizeUses += [...code.matchAll(/\/\s*textureSize\s*\(/g)].length
  }

  const glyphs: Record<string, GlyphGrid> = {}
  if (shaderFiles.length) {
    for (const file of files) {
      const m = FONT_RE.exec(file.name)
      if (!m)
        continue
      const json = lenientJSON(decoder.decode(file.data))
      for (const provider of json?.providers ?? []) {
        if (provider?.type !== 'bitmap' || typeof provider.file !== 'string' || !Array.isArray(provider.chars))
          continue
        const [ns, path] = provider.file.includes(':') ? provider.file.split(':') : ['minecraft', provider.file]
        const rows = provider.chars.length
        const cols = Math.max(1, ...provider.chars.map((row: string) => [...row].length))
        glyphs[`${ns}/textures/${path}`.toLowerCase()] = { rows, cols }
      }
    }
  }

  return { shaderFiles, markerAlphas: [...markers].sort((a, b) => a - b), glyphs, textureSizeUses }
}

/** true if this pack needs the core shader fixes */
export function needsFix(analysis: PackAnalysis) {
  return analysis.shaderFiles.length > 0 && (analysis.markerAlphas.length > 0 || analysis.textureSizeUses > 0)
}

/** should this font texture stay at its original size? */
export function glyphTooBig(grid: GlyphGrid | undefined, width: number, height: number, scaleFactor: number) {
  if (!grid)
    return false
  return (width / grid.cols) * scaleFactor > MAX_GLYPH_SIZE || (height / grid.rows) * scaleFactor > MAX_GLYPH_SIZE
}

/**
 * Copy every marker pixel of `original` over its whole NxN block in `scaled`,
 * and make sure no other pixel accidentally ends up with a marker alpha.
 * ! in-place
 */
export function restoreMarkers(scaled: ImageData, original: ImageData, scaleFactor: number, markerAlphas: number[]) {
  if (!markerAlphas.length)
    return { restored: 0, cleaned: 0 }
  const isMarker = new Uint8Array(256)
  markerAlphas.forEach(a => isMarker[a] = 1)

  const { width: ow, height: oh, data: src } = original
  const { width: sw, data: dst } = scaled
  let restored = 0
  let cleaned = 0
  for (let y = 0; y < oh; y++) {
    for (let x = 0; x < ow; x++) {
      const s = (y * ow + x) * 4
      const marker = isMarker[src[s + 3]] === 1
      if (marker)
        restored++
      for (let by = 0; by < scaleFactor; by++) {
        for (let bx = 0; bx < scaleFactor; bx++) {
          const d = ((y * scaleFactor + by) * sw + x * scaleFactor + bx) * 4
          if (marker) {
            dst[d] = src[s]
            dst[d + 1] = src[s + 1]
            dst[d + 2] = src[s + 2]
            dst[d + 3] = src[s + 3]
          }
          else if (isMarker[dst[d + 3]]) {
            // blended edge pixel that looks like a marker: push it away from the marker value
            dst[d + 3] = dst[d + 3] < 128 ? 0 : 255
            cleaned++
          }
        }
      }
    }
  }
  return { restored, cleaned }
}

function preamble(scale: number) {
  return `
// --- added by PackXBR: textures were upscaled ${scale}x ---
#ifndef PACKXBR_SCALE
#define PACKXBR_SCALE ${scale.toFixed(1)}
#endif
#ifndef PACKXBR_TEXSIZE
#define PACKXBR_TEXSIZE(s, l) (vec2(textureSize(s, l)) / PACKXBR_SCALE)
#endif
// ---
`
}

// after `#version` and any `#extension` lines that follow it
function insertAfterVersion(code: string, text: string) {
  const m = /^[ \t]*#version[^\n]*\n(?:[ \t]*(?:#extension[^\n]*)?\n)*/m.exec(code)
  if (m)
    return code.slice(0, m.index + m[0].length) + text + code.slice(m.index + m[0].length)
  return text + code
}

/**
 * Rewrite `x / textureSize(...)` so it measures in original-size texels.
 * Text (font) shaders get scale 1, since font glyphs are kept at their size.
 * Returns a human-readable report.
 */
export function patchShaders(files: DumbFile[], scaleFactor: number): string[] {
  const report: string[] = []
  let anyPatched = false
  for (const file of files) {
    if (!SHADER_RE.test(file.name))
      continue
    const code = decoder.decode(file.data)
    let count = 0
    const patched = code.replace(/\/(\s*)textureSize\s*\(/g, (_m, ws) => {
      count++
      return `/${ws}PACKXBR_TEXSIZE(`
    })
    if (count) {
      anyPatched = true
      file.data = encoder.encode(insertAfterVersion(patched, preamble(scaleFactor))).buffer as ArrayBuffer
      report.push(`${file.name}: ${count} "/ textureSize(...)" adjusted for ${scaleFactor}x`)
    }
  }
  if (!anyPatched)
    return report

  // font glyphs stay at 1x (MAX_GLYPH_SIZE), so text shaders must not rescale
  for (const file of files) {
    const base = file.name.split('/').pop() ?? ''
    if (!CORE_RE.test(file.name) || !/text/i.test(base))
      continue
    const code = decoder.decode(file.data)
    if (code.includes('#define PACKXBR_SCALE 1.0 // text'))
      continue
    file.data = encoder.encode(insertAfterVersion(code, '#define PACKXBR_SCALE 1.0 // text shader: font glyphs keep their size\n')).buffer as ArrayBuffer
    report.push(`${file.name}: text shader, PACKXBR_SCALE = 1`)
  }
  return report
}
