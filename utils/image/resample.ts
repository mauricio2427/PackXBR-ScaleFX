// Downscaling helpers used to get "in-between" ScaleFX sizes (4x, 6x) from a 9x result.
// Each output pixel covers a (possibly fractional) rectangle of the source; the
// overlap of every source pixel with that rectangle is its weight.

export type DownscaleMode = 'sharp' | 'smooth'

type Data = Uint8ClampedArray | Uint8Array

// for every output index along one axis: list of [sourceIndex, weight]
function axisWeights(srcSize: number, dstSize: number): [number, number][][] {
  const ratio = srcSize / dstSize
  const out: [number, number][][] = []
  for (let o = 0; o < dstSize; o++) {
    const start = o * ratio
    const end = start + ratio
    const list: [number, number][] = []
    for (let s = Math.floor(start); s < Math.min(Math.ceil(end), srcSize); s++) {
      const w = Math.min(end, s + 1) - Math.max(start, s)
      if (w > 1e-9)
        list.push([s, w])
    }
    out.push(list)
  }
  return out
}

/**
 * sharp: each output pixel takes the colour that covers most of its area
 * (keeps the original palette, like ScaleFX itself).
 * smooth: area average with premultiplied alpha (adds in-between colours = anti-aliasing).
 */
export function downscale(src: Data, w: number, h: number, outW: number, outH: number, mode: DownscaleMode) {
  const wx = axisWeights(w, outW)
  const wy = axisWeights(h, outH)
  const out = new Uint8ClampedArray(outW * outH * 4)
  const votes = new Map<number, number>()

  for (let oy = 0; oy < outH; oy++) {
    for (let ox = 0; ox < outW; ox++) {
      const o = (oy * outW + ox) * 4
      if (mode === 'sharp') {
        votes.clear()
        let best = -1
        let bestW = -1
        for (const [sy, wyv] of wy[oy]) {
          for (const [sx, wxv] of wx[ox]) {
            const i = (sy * w + sx) * 4
            // all fully transparent pixels count as the same "colour"
            const key = src[i + 3] === 0 ? -1 : ((src[i] << 24) | (src[i + 1] << 16) | (src[i + 2] << 8) | src[i + 3]) >>> 0
            const v = (votes.get(key) ?? 0) + wyv * wxv
            votes.set(key, v)
            if (v > bestW) {
              bestW = v
              best = i
            }
          }
        }
        out[o] = src[best]
        out[o + 1] = src[best + 1]
        out[o + 2] = src[best + 2]
        out[o + 3] = src[best + 3]
      }
      else {
        let r = 0
        let g = 0
        let b = 0
        let a = 0
        let total = 0
        for (const [sy, wyv] of wy[oy]) {
          for (const [sx, wxv] of wx[ox]) {
            const i = (sy * w + sx) * 4
            const wt = wyv * wxv
            const al = src[i + 3] * wt
            r += src[i] * al
            g += src[i + 1] * al
            b += src[i + 2] * al
            a += al
            total += wt
          }
        }
        if (a > 0) {
          out[o] = Math.round(r / a)
          out[o + 1] = Math.round(g / a)
          out[o + 2] = Math.round(b / a)
        }
        out[o + 3] = Math.round(a / total)
      }
    }
  }
  return out
}
