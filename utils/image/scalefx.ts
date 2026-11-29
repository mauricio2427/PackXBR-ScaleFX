/* eslint-disable no-mixed-operators, max-statements-per-line -- kept close to the original shader layout */
/*
  ScaleFX — CPU port for PackXBR.

  Port of the 5-pass ScaleFX shader by Sp00kyFox (libretro/glsl-shaders, 2017-03-01).
  Original license:

  Copyright (c) 2016 Sp00kyFox - ScaleFX@web.de

  Permission is hereby granted, free of charge, to any person obtaining a copy
  of this software and associated documentation files (the "Software"), to deal
  in the Software without restriction, including without limitation the rights
  to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
  copies of the Software, and to permit persons to whom the Software is
  furnished to do so, subject to the following conditions:

  The above copyright notice and this permission notice shall be included in
  all copies or substantial portions of the Software.

  THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
  IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
  FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
  AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
  LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
  OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
  THE SOFTWARE.

  Differences from the shader:
  - Sampling outside the image clamps to the nearest edge pixel (callers pad
    the image first, see process.ts).
  - Optional alpha-aware colour metric (on by default). The shader only
    compares RGB, so a transparent pixel and an opaque pixel of the same
    hidden colour count as "equal". With `alphaAware`, colours are compared
    premultiplied and the alpha difference is part of the distance.
  - ScaleFX only scales by 3. A scale of 9 runs it twice (like ScaleFX-9).
    4x, 6x and 8x are made by reducing the 9x result (see resample.ts):
    'sharp' keeps the original palette, 'smooth' anti-aliases the edges.
*/

import { type DownscaleMode, downscale } from './resample'

export interface ScaleFXOptions {
  /** SFX_CLR — colour threshold, 0.01..1 (shader default 0.5) */
  threshold?: number
  /** SFX_SAA — filter anti-aliasing junctions (shader default true) */
  filterAA?: boolean
  /** SFX_SCN — filter single-pixel corners (shader default true) */
  filterCorners?: boolean
  /** take alpha into account in the colour metric (not in the shader) */
  alphaAware?: boolean
  /** for 4x / 6x: how the 9x result is reduced (not in the shader) */
  downscale?: DownscaleMode
}

export const SCALEFX_FACTORS = [3, 4, 6, 8, 9] as const

// --- pass 0: colour metric -------------------------------------------------

function makeMetric(alphaAware: boolean) {
  // Reference: http://www.compuphase.com/cmetric.htm
  return (src: Uint8ClampedArray | Uint8Array, i: number, j: number): number => {
    let r1 = src[i] / 255
    let g1 = src[i + 1] / 255
    let b1 = src[i + 2] / 255
    let r2 = src[j] / 255
    let g2 = src[j + 1] / 255
    let b2 = src[j + 2] / 255
    let da = 0
    if (alphaAware) {
      const a1 = src[i + 3] / 255
      const a2 = src[j + 3] / 255
      r1 *= a1; g1 *= a1; b1 *= a1
      r2 *= a2; g2 *= a2; b2 *= a2
      da = Math.abs(a1 - a2)
    }
    const r = 0.5 * (r1 + r2)
    const dr = r1 - r2
    const dg = g1 - g2
    const db = b1 - b2
    const d = Math.sqrt((2 + r) * dr * dr + 4 * dg * dg + (3 - r) * db * db) / 3
    return alphaAware ? Math.max(d, da) : d
  }
}

function pass0(src: Uint8ClampedArray | Uint8Array, w: number, h: number, alphaAware: boolean): Float32Array {
  const dist = makeMetric(alphaAware)
  const out = new Float32Array(w * h * 4)
  const px = (x: number, y: number) => (clamp(y, h) * w + clamp(x, w)) * 4
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const E = px(x, y)
      const o = (y * w + x) * 4
      out[o] = dist(src, E, px(x - 1, y - 1)) // A
      out[o + 1] = dist(src, E, px(x, y - 1)) // B
      out[o + 2] = dist(src, E, px(x + 1, y - 1)) // C
      out[o + 3] = dist(src, E, px(x + 1, y)) // F
    }
  }
  return out
}

// --- pass 1: corner strength -----------------------------------------------

function pass1(m: Float32Array, w: number, h: number, CLR: number, SAA: boolean): Float32Array {
  const out = new Float32Array(w * h * 4)
  const at = (x: number, y: number) => (clamp(y, h) * w + clamp(x, w)) * 4

  // corner strength
  const str = (d: number, ax: number, ay: number, bx: number, by: number) => {
    const diff = ax - ay
    const wght1 = Math.max(CLR - d, 0) / CLR
    const wght2 = clamp01((1 - d) + (Math.min(ax, bx) + ax > Math.min(ay, by) + ay ? diff : -diff))
    return (SAA || 2 * d < ax + ay) ? (wght1 * wght2) * (ax * ay) : 0
  }

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const A = at(x - 1, y - 1); const B = at(x, y - 1)
      const D = at(x - 1, y); const E = at(x, y); const F = at(x + 1, y)
      const G = at(x - 1, y + 1); const H = at(x, y + 1); const I = at(x + 1, y + 1)
      const o = (y * w + x) * 4
      out[o] = str(m[D + 2], m[D + 3], m[E + 1], m[A + 3], m[D + 1])
      out[o + 1] = str(m[F], m[E + 3], m[E + 1], m[B + 3], m[F + 1])
      out[o + 2] = str(m[H + 2], m[E + 3], m[H + 1], m[H + 3], m[I + 1])
      out[o + 3] = str(m[H], m[D + 3], m[H + 1], m[G + 3], m[G + 1])
    }
  }
  return out
}

// --- pass 2: resolve ambiguous junctions -----------------------------------
// output per pixel & corner k: bit0 = corner, bit1 = horizontal edge,
// bit2 = vertical edge, bit3 = orientation

// a junction is the meeting point of 4 pixels; for pixel p (0..3, clockwise
// from top-left) the relevant strength component is c = (p + 2) % 4
const JS = new Float32Array(4)
const JD = new Float32Array(4)
const JB = new Uint8Array(4)

function junction(s: Float32Array, p0: number, p1: number, p2: number, p3: number) {
  const ps = [p0, p1, p2, p3]
  for (let k = 0; k < 4; k++) {
    const c = (k + 2) % 4
    const base = ps[k]
    JS[k] = s[base + c]
    // corner dominance at junctions
    JD[k] = 2 * s[base + c] - (s[base + ((c + 3) % 4)] + s[base + ((c + 1) % 4)])
  }
  // majority vote for ambiguous dominance junctions
  for (let k = 0; k < 4; k++) {
    const n1 = JD[(k + 1) % 4]
    const n3 = JD[(k + 3) % 4]
    JB[k] = (JD[k] > 0 && ((n1 <= 0 && n3 <= 0) || (JD[k] + JD[(k + 2) % 4] > n1 + n3))) ? 1 : 0
  }
}

// necessary but not sufficient junction condition for orthogonal edges
function clear(cx: number, cy: number, ax: number, ay: number, bx: number, by: number): boolean {
  return cx >= Math.max(Math.min(ax, ay), Math.min(bx, by)) && cy >= Math.max(Math.min(ax, by), Math.min(bx, ay))
}

function pass2(m: Float32Array, s: Float32Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h * 4)
  const at = (x: number, y: number) => (clamp(y, h) * w + clamp(x, w)) * 4
  const res = new Uint8Array(4)
  const jE = new Uint8Array(4)

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const A = at(x - 1, y - 1); const B = at(x, y - 1); const C = at(x + 1, y - 1)
      const D = at(x - 1, y); const E = at(x, y); const F = at(x + 1, y)
      const G = at(x - 1, y + 1); const H = at(x, y + 1); const I = at(x + 1, y + 1)

      // the 4 junctions around E: top-left, top-right, bottom-right, bottom-left
      const junctions: [number, number, number, number][] = [
        [A, B, E, D],
        [B, C, F, E],
        [E, F, I, H],
        [D, E, H, G],
      ]
      for (let k = 0; k < 4; k++) {
        junction(s, ...junctions[k])
        // E's position inside junction k
        const e = (k + 2) % 4
        jE[k] = JB[e]
        // inject strength without creating new contradictions
        res[k] = (JB[e] || (!JB[(e + 3) % 4] && !JB[(e + 1) % 4] && JS[e] > 0
          && (JB[(e + 2) % 4] || JS[e] + JS[(e + 2) % 4] > JS[(e + 1) % 4] + JS[(e + 3) % 4])))
          ? 1
          : 0
      }
      // single pixel & end of line detection
      const r0 = res[0]; const r1 = res[1]; const r2 = res[2]; const r3 = res[3]
      const rr = [r0, r1, r2, r3]
      for (let k = 0; k < 4; k++)
        res[k] = (rr[k] && (jE[k] || !(rr[(k + 3) % 4] && rr[(k + 1) % 4]))) ? 1 : 0

      const clr = [
        clear(m[D + 2], m[E], m[D + 3], m[E + 1], m[A + 3], m[D + 1]),
        clear(m[F], m[E + 2], m[E + 3], m[E + 1], m[B + 3], m[F + 1]),
        clear(m[H + 2], m[I], m[E + 3], m[H + 1], m[H + 3], m[I + 1]),
        clear(m[H], m[G + 2], m[D + 3], m[H + 1], m[G + 3], m[G + 1]),
      ]
      const hv = [Math.min(m[D + 3], m[A + 3]), Math.min(m[E + 3], m[B + 3]), Math.min(m[E + 3], m[H + 3]), Math.min(m[D + 3], m[G + 3])]
      const vv = [Math.min(m[E + 1], m[D + 1]), Math.min(m[E + 1], m[F + 1]), Math.min(m[H + 1], m[I + 1]), Math.min(m[H + 1], m[G + 1])]
      const hAdd = [m[D + 3], m[E + 3], m[E + 3], m[D + 3]]
      const vAdd = [m[E + 1], m[E + 1], m[H + 1], m[H + 1]]

      const o = (y * w + x) * 4
      for (let k = 0; k < 4; k++) {
        const or = hv[k] + hAdd[k] > vv[k] + vAdd[k]
        const hori = hv[k] < vv[k] && clr[k]
        const vert = hv[k] > vv[k] && clr[k]
        out[o + k] = res[k] | (hori ? 2 : 0) | (vert ? 4 : 0) | (or ? 8 : 0)
      }
    }
  }
  return out
}

// --- pass 3: edge levels → subpixel tags ------------------------------------
// output per pixel: crn[4], mid[4] with values 0..8
// 0 = E, 1 = D, 2 = D0, 3 = F, 4 = F0, 5 = B, 6 = B0, 7 = H, 8 = H0

function pass3(f: Uint8Array, w: number, h: number, SCN: boolean): Uint8Array {
  const out = new Uint8Array(w * h * 8)
  const at = (x: number, y: number) => (clamp(y, h) * w + clamp(x, w)) * 4

  type B4 = [boolean, boolean, boolean, boolean]
  const bits = (p: number, bit: number): B4 =>
    [(f[p] & bit) !== 0, (f[p + 1] & bit) !== 0, (f[p + 2] & bit) !== 0, (f[p + 3] & bit) !== 0]
  const X = 0; const Y = 1; const Z = 2; const W = 3

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const pE = at(x, y)
      const pD = at(x - 1, y); const pD0 = at(x - 2, y); const pD1 = at(x - 3, y)
      const pF = at(x + 1, y); const pF0 = at(x + 2, y); const pF1 = at(x + 3, y)
      const pB = at(x, y - 1); const pB0 = at(x, y - 2); const pB1 = at(x, y - 3)
      const pH = at(x, y + 1); const pH0 = at(x, y + 2); const pH1 = at(x, y + 3)

      const Ec = bits(pE, 1); const Eh = bits(pE, 2); const Ev = bits(pE, 4); const Eo = bits(pE, 8)
      const Dc = bits(pD, 1); const Dh = bits(pD, 2); const Do = bits(pD, 8); const D0c = bits(pD0, 1); const D0h = bits(pD0, 2); const D1h = bits(pD1, 2)
      const Fc = bits(pF, 1); const Fh = bits(pF, 2); const Fo = bits(pF, 8); const F0c = bits(pF0, 1); const F0h = bits(pF0, 2); const F1h = bits(pF1, 2)
      const Bc = bits(pB, 1); const Bv = bits(pB, 4); const Bo = bits(pB, 8); const B0c = bits(pB0, 1); const B0v = bits(pB0, 4); const B1v = bits(pB1, 4)
      const Hc = bits(pH, 1); const Hv = bits(pH, 4); const Ho = bits(pH, 8); const H0c = bits(pH0, 1); const H0v = bits(pH0, 4); const H1v = bits(pH1, 4)

      // lvl1 corners (hori, vert)
      const lvl1x = Ec[X] && (Dc[Z] || Bc[Z] || SCN)
      const lvl1y = Ec[Y] && (Fc[W] || Bc[W] || SCN)
      const lvl1z = Ec[Z] && (Fc[X] || Hc[X] || SCN)
      const lvl1w = Ec[W] && (Dc[Y] || Hc[Y] || SCN)

      // lvl2 mid (left, right / up, down)
      const lvl2x = [(Ec[X] && Eh[Y]) && Dc[Z], (Ec[Y] && Eh[X]) && Fc[W]]
      const lvl2y = [(Ec[Y] && Ev[Z]) && Bc[W], (Ec[Z] && Ev[Y]) && Hc[X]]
      const lvl2z = [(Ec[W] && Eh[Z]) && Dc[Y], (Ec[Z] && Eh[W]) && Fc[X]]
      const lvl2w = [(Ec[X] && Ev[W]) && Bc[Z], (Ec[W] && Ev[X]) && Hc[Y]]

      // lvl3 corners (hori, vert)
      const lvl3x = [lvl2x[1] && (Dh[Y] && Dh[X]) && Fh[Z], lvl2w[1] && (Bv[W] && Bv[X]) && Hv[Z]]
      const lvl3y = [lvl2x[0] && (Fh[X] && Fh[Y]) && Dh[W], lvl2y[1] && (Bv[Z] && Bv[Y]) && Hv[W]]
      const lvl3z = [lvl2z[0] && (Fh[W] && Fh[Z]) && Dh[X], lvl2y[0] && (Hv[Y] && Hv[Z]) && Bv[X]]
      const lvl3w = [lvl2z[1] && (Dh[Z] && Dh[W]) && Fh[Y], lvl2w[0] && (Hv[X] && Hv[W]) && Bv[Y]]

      // lvl4 corners (hori, vert)
      const lvl4x = [(Dc[X] && Dh[Y] && Eh[X] && Eh[Y] && Fh[X] && Fh[Y]) && (D0c[Z] && D0h[W]), (Bc[X] && Bv[W] && Ev[X] && Ev[W] && Hv[X] && Hv[W]) && (B0c[Z] && B0v[Y])]
      const lvl4y = [(Fc[Y] && Fh[X] && Eh[Y] && Eh[X] && Dh[Y] && Dh[X]) && (F0c[W] && F0h[Z]), (Bc[Y] && Bv[Z] && Ev[Y] && Ev[Z] && Hv[Y] && Hv[Z]) && (B0c[W] && B0v[X])]
      const lvl4z = [(Fc[Z] && Fh[W] && Eh[Z] && Eh[W] && Dh[Z] && Dh[W]) && (F0c[X] && F0h[Y]), (Hc[Z] && Hv[Y] && Ev[Z] && Ev[Y] && Bv[Z] && Bv[Y]) && (H0c[X] && H0v[W])]
      const lvl4w = [(Dc[W] && Dh[Z] && Eh[W] && Eh[Z] && Fh[W] && Fh[Z]) && (D0c[Y] && D0h[X]), (Hc[W] && Hv[X] && Ev[W] && Ev[X] && Bv[W] && Bv[X]) && (H0c[Y] && H0v[Z])]

      // lvl5 mid (left, right / up, down)
      const lvl5x = [lvl4x[0] && (F0h[X] && F0h[Y]) && (D1h[Z] && D1h[W]), lvl4y[0] && (D0h[Y] && D0h[X]) && (F1h[W] && F1h[Z])]
      const lvl5y = [lvl4y[1] && (H0v[Y] && H0v[Z]) && (B1v[W] && B1v[X]), lvl4z[1] && (B0v[Z] && B0v[Y]) && (H1v[X] && H1v[W])]
      const lvl5z = [lvl4w[0] && (F0h[W] && F0h[Z]) && (D1h[Y] && D1h[X]), lvl4z[0] && (D0h[Z] && D0h[W]) && (F1h[X] && F1h[Y])]
      const lvl5w = [lvl4x[1] && (H0v[X] && H0v[W]) && (B1v[Z] && B1v[Y]), lvl4w[1] && (B0v[W] && B0v[X]) && (H1v[Y] && H1v[Z])]

      // lvl6 corners (hori, vert)
      const lvl6x = [lvl5x[1] && (D1h[Y] && D1h[X]), lvl5w[1] && (B1v[W] && B1v[X])]
      const lvl6y = [lvl5x[0] && (F1h[X] && F1h[Y]), lvl5y[1] && (B1v[Z] && B1v[Y])]
      const lvl6z = [lvl5z[0] && (F1h[W] && F1h[Z]), lvl5y[0] && (H1v[Y] && H1v[Z])]
      const lvl6w = [lvl5z[1] && (D1h[Z] && D1h[W]), lvl5w[0] && (H1v[X] && H1v[W])]

      const o = (y * w + x) * 8
      // corners
      out[o] = (lvl1x && Eo[X] || lvl3x[0] && Eo[Y] || lvl4x[0] && Do[X] || lvl6x[0] && Fo[Y]) ? 5 : (lvl1x || lvl3x[1] && !Eo[W] || lvl4x[1] && !Bo[X] || lvl6x[1] && !Ho[W]) ? 1 : lvl3x[0] ? 3 : lvl3x[1] ? 7 : lvl4x[0] ? 2 : lvl4x[1] ? 6 : lvl6x[0] ? 4 : lvl6x[1] ? 8 : 0
      out[o + 1] = (lvl1y && Eo[Y] || lvl3y[0] && Eo[X] || lvl4y[0] && Fo[Y] || lvl6y[0] && Do[X]) ? 5 : (lvl1y || lvl3y[1] && !Eo[Z] || lvl4y[1] && !Bo[Y] || lvl6y[1] && !Ho[Z]) ? 3 : lvl3y[0] ? 1 : lvl3y[1] ? 7 : lvl4y[0] ? 4 : lvl4y[1] ? 6 : lvl6y[0] ? 2 : lvl6y[1] ? 8 : 0
      out[o + 2] = (lvl1z && Eo[Z] || lvl3z[0] && Eo[W] || lvl4z[0] && Fo[Z] || lvl6z[0] && Do[W]) ? 7 : (lvl1z || lvl3z[1] && !Eo[Y] || lvl4z[1] && !Ho[Z] || lvl6z[1] && !Bo[Y]) ? 3 : lvl3z[0] ? 1 : lvl3z[1] ? 5 : lvl4z[0] ? 4 : lvl4z[1] ? 8 : lvl6z[0] ? 2 : lvl6z[1] ? 6 : 0
      out[o + 3] = (lvl1w && Eo[W] || lvl3w[0] && Eo[Z] || lvl4w[0] && Do[W] || lvl6w[0] && Fo[Z]) ? 7 : (lvl1w || lvl3w[1] && !Eo[X] || lvl4w[1] && !Ho[W] || lvl6w[1] && !Bo[X]) ? 1 : lvl3w[0] ? 3 : lvl3w[1] ? 5 : lvl4w[0] ? 2 : lvl4w[1] ? 8 : lvl6w[0] ? 4 : lvl6w[1] ? 6 : 0
      // mids
      out[o + 4] = (lvl2x[0] && Eo[X] || lvl2x[1] && Eo[Y] || lvl5x[0] && Do[X] || lvl5x[1] && Fo[Y]) ? 5 : lvl2x[0] ? 1 : lvl2x[1] ? 3 : lvl5x[0] ? 2 : lvl5x[1] ? 4 : (Ec[X] && Dc[Z] && Ec[Y] && Fc[W]) ? (Eo[X] ? (Eo[Y] ? 5 : 3) : 1) : 0
      out[o + 5] = (lvl2y[0] && !Eo[Y] || lvl2y[1] && !Eo[Z] || lvl5y[0] && !Bo[Y] || lvl5y[1] && !Ho[Z]) ? 3 : lvl2y[0] ? 5 : lvl2y[1] ? 7 : lvl5y[0] ? 6 : lvl5y[1] ? 8 : (Ec[Y] && Bc[W] && Ec[Z] && Hc[X]) ? (!Eo[Y] ? (!Eo[Z] ? 3 : 7) : 5) : 0
      out[o + 6] = (lvl2z[0] && Eo[W] || lvl2z[1] && Eo[Z] || lvl5z[0] && Do[W] || lvl5z[1] && Fo[Z]) ? 7 : lvl2z[0] ? 1 : lvl2z[1] ? 3 : lvl5z[0] ? 2 : lvl5z[1] ? 4 : (Ec[Z] && Fc[X] && Ec[W] && Dc[Y]) ? (Eo[Z] ? (Eo[W] ? 7 : 1) : 3) : 0
      out[o + 7] = (lvl2w[0] && !Eo[X] || lvl2w[1] && !Eo[W] || lvl5w[0] && !Bo[X] || lvl5w[1] && !Ho[W]) ? 1 : lvl2w[0] ? 5 : lvl2w[1] ? 7 : lvl5w[0] ? 6 : lvl5w[1] ? 8 : (Ec[W] && Hc[Y] && Ec[X] && Bc[Z]) ? (!Eo[W] ? (!Eo[X] ? 1 : 5) : 7) : 0
    }
  }
  return out
}

// --- pass 4: write 3x3 subpixels --------------------------------------------

// offset for each tag: 0 = E, 1 = D, 2 = D0, 3 = F, 4 = F0, 5 = B, 6 = B0, 7 = H, 8 = H0
const TAG_DX = [0, -1, -2, 1, 2, 0, 0, 0, 0]
const TAG_DY = [0, 0, 0, 0, 0, -1, -2, 1, 2]

function pass4(src: Uint8ClampedArray | Uint8Array, tags: Uint8Array, w: number, h: number) {
  const ow = w * 3
  const out = new Uint8ClampedArray(ow * h * 3 * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const t = (y * w + x) * 8
      // 3x3 layout:  crn.x mid.x crn.y / mid.w E mid.y / crn.w mid.z crn.z
      const grid = [
        tags[t], tags[t + 4], tags[t + 1],
        tags[t + 7], 0, tags[t + 5],
        tags[t + 3], tags[t + 6], tags[t + 2],
      ]
      for (let sy = 0; sy < 3; sy++) {
        for (let sx = 0; sx < 3; sx++) {
          const tag = grid[sy * 3 + sx]
          const s = (clamp(y + TAG_DY[tag], h) * w + clamp(x + TAG_DX[tag], w)) * 4
          const o = ((y * 3 + sy) * ow + (x * 3 + sx)) * 4
          out[o] = src[s]
          out[o + 1] = src[s + 1]
          out[o + 2] = src[s + 2]
          out[o + 3] = src[s + 3]
        }
      }
    }
  }
  return out
}

// --- helpers ----------------------------------------------------------------

function clamp(v: number, size: number) {
  return v < 0 ? 0 : v >= size ? size - 1 : v
}

function clamp01(v: number) {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

// exposed for tests (compared against the original GLSL running in WebGL)
export const _passes = { pass0, pass1, pass2, pass3, pass4 }

/** One ScaleFX pass (3x) on raw RGBA data. Exposed for testing. */
export function scalefx3Raw(src: Uint8ClampedArray | Uint8Array, w: number, h: number, options: ScaleFXOptions = {}) {
  const threshold = options.threshold ?? 0.5
  const filterAA = options.filterAA ?? true
  const filterCorners = options.filterCorners ?? true
  const alphaAware = options.alphaAware ?? true

  const metric = pass0(src, w, h, alphaAware)
  const strength = pass1(metric, w, h, threshold, filterAA)
  const flags = pass2(metric, strength, w, h)
  const tags = pass3(flags, w, h, filterCorners)
  return pass4(src, tags, w, h)
}

/** Scale an image with ScaleFX. scaleFactor must be 3, 4, 6 or 9. */
export function scalefx(imageData: ImageData, scaleFactor: number, options: ScaleFXOptions = {}): ImageData {
  scaleFactor = Number(scaleFactor)
  if (!(SCALEFX_FACTORS as readonly number[]).includes(scaleFactor))
    throw new Error(`ScaleFX only supports ${SCALEFX_FACTORS.join('x, ')}x (got ${scaleFactor}x)`)

  const srcWidth = imageData.width
  const srcHeight = imageData.height
  let { width, height } = imageData
  let data = scalefx3Raw(imageData.data, width, height, options)
  width *= 3
  height *= 3
  if (scaleFactor !== 3) {
    data = scalefx3Raw(data, width, height, options)
    width *= 3
    height *= 3
  }
  if (scaleFactor === 4 || scaleFactor === 6 || scaleFactor === 8) {
    const outW = srcWidth * scaleFactor
    const outH = srcHeight * scaleFactor
    data = downscale(data, width, height, outW, outH, options.downscale ?? 'smooth')
    width = outW
    height = outH
  }
  return new ImageData(data, width, height)
}
