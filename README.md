# PackXBR
A utility for automatic application of the XBR scaling algorithm to a collection of game textures, specifically designed for Minecraft resource packs.

## Usage
1. Go to [packxbr.f53.dev](https://packxbr.f53.dev/)
2. Choose a `.zip` file containing `.png` images you want to scale.
3. Select Scale Factor and Auto/Manual
4. (Manual Only), choose options to scale each image.
5. The scaled `.zip` will be saved once all images have been processed.

## Terminology
### Edge Handling
Depending on what what a texture looks like, you will want the edges of it to be handled differently. Here are a couple of examples covering all the wrap modes, and where they would be used:

![Example of edge options you may choose for a ladder](https://cdn.discordapp.com/attachments/821452669771972608/977375979297181696/Ladder.png)

![Example of edge options you may choose for foliage](https://cdn.discordapp.com/attachments/821452669771972608/977375979934728192/Acacia_Sapling.png)

![Example of edge options you may choose for grass-like blocks](https://cdn.discordapp.com/attachments/821452669771972608/977375980928765973/Warped_Nylium_Side.png)

### Relayer
Normally, xBRZ rounds off the edges of textures, which can lead to holes in the corners of models! Relayer is an option designed to correct this flaw. It basically un-rounds corners by underlaying a Nearest Neighbor upscale of the original texture beneath the result from xBRZ.

!["demo" of relayer](https://cdn.discordapp.com/attachments/1082142594567516160/1115407857114951700/image.png)

## Auto vs Manual

Now, you may be thinking:
> If there is a mode to automatically scale everything, why would I ever use manual mode?

Because the tool has no idea what each image given to it is, the best it can do for how to handle scaling it is guess based on the directory it's inside of.

Heres the logic Auto mode uses:
1. By default, all images have relayer off and use void for all their edges.
2. Inside `block/` and `optifine/`, all edges are treated with wrap
3. Inside `model/` and `entity/`, relayer is used
4. Inside `painting/`, all edges are treated with extend
5. Inside `font/` and `colormap/`, images aren't scaled at all

While this logic leads to a half-decent result, it's not perfect. So if you have the time, I highly recommend using manual.

## Misc
If you have any questions or suggestions, please contact me via [the VanillaXBR Discord server](https://discord.com/invite/8N4xzej)!

## ScaleFX fork

This fork adds [ScaleFX](https://github.com/libretro/glsl-shaders/tree/master/scalefx) (by Sp00kyFox, MIT) as an alternative to xBRZ.
Pick it in the **Algorithm** dropdown on the options step.

- ScaleFX is a 3x filter. **3x** and **9x** (applied twice, like ScaleFX-9) are pure ScaleFX. **4x**, **6x** and **8x** are the 9x result reduced: *Smooth* averages the edges (anti-aliasing), *Sharp* keeps only the original colours.
- At 3x, 9x and 4x/6x *Sharp*, it never invents colours: every output pixel is a pixel from the source texture, so no blurry or semi-transparent edges.
- `utils/image/scalefx.ts` is a CPU port of the 5 shader passes. Unlike the shader, the colour metric also considers alpha by default (`alphaAware`), so transparent areas are treated as their own "colour".
- The port was checked against the original GLSL running in WebGL2: the logic matches exactly, and the only differences (<0.02% of pixels) come from float rounding in near-tie cases, the same kind of difference you get between two GPUs.

## Core shader fix

Some resource packs (e.g. [Shrimp's Immersive Interfaces](https://modrinth.com/resourcepack/shrimps-immersive-interfaces)) use core shaders that read data hidden in GUI texture pixels. Plain upscaling breaks them (interfaces show up at the wrong size). With **Core shader fix** on (default), PackXBR detects shaders under `assets/*/shaders/` and:

1. **Marker pixels**: finds the alpha values the shaders compare against (`color.a == 254`, ...) and copies every pixel with one of those alphas unchanged over its whole NxN block, so the corner texel the shader samples still holds the original data. Blended pixels that would accidentally look like a marker are pushed away from those values.
2. **`x / textureSize(...)`**: these measure in texels of the original texture, so they are rewritten to divide by `textureSize / scale` (`PACKXBR_TEXSIZE`, `PACKXBR_SCALE`).
3. **Font glyphs**: bitmap font characters can't be larger than 256x256, so glyph textures that would exceed it keep their original size, and text shaders use a scale of 1.

A `PackXBR-report.txt` next to `pack.mcmeta` lists what was changed. Code: `utils/pack/coreShaders.ts`.
