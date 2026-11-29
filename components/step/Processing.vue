<script setup lang="ts">
import JSZip from 'jszip'
import pLimit from 'p-limit'
import { init as initDecoder } from '@jsquash/png/decode'

import bulkOperation from '~/utils/bulk/bulkOperation'
import OptimizeWorker from '~/utils/bulk/optimize.worker?worker'
import EncodeWorker from '~/utils/bulk/encode.worker?worker'
import ProcessWorker from '~/utils/bulk/process.worker?worker'
import { MAX_GLYPH_SIZE, type PackAnalysis, analyzePack, assetKey, needsFix, patchShaders } from '~/utils/pack/coreShaders'

const props = defineProps(['files', 'options'])
const emit = defineEmits(['next'])

const stage = ref('')

const indeterminateProgress: Ref<boolean> = ref(false)
const progress: Ref<number> = ref(0)
const progressMax: Ref<number> = ref(0)
const iterProgress = () => progress.value++

const nonImages: Ref<Array<DumbFile>> = ref([])
const images: Ref<Array<Image>> = ref([])
const processedImages: Ref<Array<Image>> = ref([])
const optimizedImages: Ref<Array<DumbFile>> = ref([])

// core shader support (packs that hide data in GUI textures)
const packAnalysis = shallowRef<PackAnalysis | null>(null) // shallow: must stay cloneable for workers
const packContext = computed(() => packAnalysis.value ? { markerAlphas: packAnalysis.value.markerAlphas, glyphs: packAnalysis.value.glyphs } : null)
const originalSizes = new Map<string, [number, number]>()
const processedSizes = new Map<string, [number, number]>() // bulkOperation empties processedImages

async function loadFiles() {
  // update display
  stage.value = 'Loading Files'
  progress.value = 0
  progressMax.value = props.files.length

  await initDecoder()
    .catch(() => console.error('failed to init fast PNG decoder, may take awhile to load files'))

  // load every file's arrayBuffer asynchronously
  console.time('loadFiles')
  const limit = pLimit(8)
  await Promise.all(props.files.map(async (file: File) => await limit(async () => {
    if (file.name.startsWith('__MACOSX'))
      return iterProgress() // remove macosx meta files

    const data = await file.arrayBuffer()
    if (isPNG(file))
      images.value.push({ name: file.name, data: await safeDecodePNG(data) })
    else
      nonImages.value.push({ name: file.name, data })
    iterProgress()
  })))
  console.timeEnd('loadFiles')

  if (props.options.coreShaderFix !== false) {
    const analysis = analyzePack(toRaw(nonImages.value))
    if (needsFix(analysis))
      packAnalysis.value = analysis
  }
  for (const image of images.value)
    originalSizes.set(image.name, [image.data.width, image.data.height])

  // move to next step
  processImages()
}

async function processImages() {
  // update display
  stage.value = 'Processing Images'
  progress.value = 0
  progressMax.value = images.value.length

  // (if auto) process all images
  if (props.options.auto) {
    console.time('Process')
    processedImages.value = (await bulkOperation(toRaw(images.value), ProcessWorker, props.options.threads, iterProgress, props.options.scale, props.options.algorithm, props.options.downscale, toRaw(packContext.value))) as Image[]
    console.timeEnd('Process')

    // move to next step
    optimizeImages()
  }
  // otherwise, Manual component will start rendering, which will add to processedImages and call saveResult when done
}
function manualPrev() {
  if (progress.value < 1)
    return
  processedImages.value.pop()
  progress.value--
}
function manualNext(image: Image) {
  if (image === undefined)
    return

  processedImages.value.push(image)
  progress.value++

  if (progress.value === progressMax.value)
    optimizeImages()
}

async function optimizeImages() {
  for (const image of processedImages.value)
    processedSizes.set(image.name, [image.data.width, image.data.height])

  // update display
  progress.value = 0
  progressMax.value = processedImages.value.length

  let results
  if (props.options.optimize) {
    // optimize images
    stage.value = 'Optimizing'
    console.time('Optimize')
    results = await bulkOperation(toRaw(processedImages.value), OptimizeWorker, props.options.threads, iterProgress, packAnalysis.value !== null)
    console.timeEnd('Optimize')
  }
  else {
    // encode images as png
    stage.value = 'Encoding'
    console.time('Encode')
    results = await bulkOperation(toRaw(processedImages.value), EncodeWorker, props.options.threads, iterProgress)
    console.timeEnd('Encode')
  }
  optimizedImages.value = results as DumbFile[]

  // move to next step
  saveResult()
}

function coreShaderReport(): DumbFile | undefined {
  const analysis = packAnalysis.value
  if (!analysis)
    return undefined
  const scale = Number(props.options.scale)
  const lines = [
    'PackXBR - core shader compatibility report',
    '==========================================',
    '',
    `Scale: ${scale}x (${props.options.algorithm})`,
    `Core shader files found: ${analysis.shaderFiles.length}`,
    `Marker alpha values read by the shaders: ${analysis.markerAlphas.join(', ') || 'none'}`,
    '  -> every pixel with one of these alphas was copied unchanged over its whole',
    `     ${scale}x${scale} block, so the shaders still find their data.`,
    '',
    'Shader changes:',
    ...(patchShaders(toRaw(nonImages.value), scale).map(l => `  ${l}`)),
    '',
  ]
  const kept: string[] = []
  const big: string[] = []
  for (const [name, [width, height]] of processedSizes) {
    const size = originalSizes.get(name)
    if (!size)
      continue
    if (scale > 1 && width === size[0] && height === size[1] && analysis.glyphs[assetKey(name) ?? ''])
      kept.push(`  ${name} (${size[0]}x${size[1]})`)
    if (width > 16384 || height > 16384)
      big.push(`  ${name} (${width}x${height})`)
  }
  kept.sort()
  if (kept.length)
    lines.push(`Font glyph textures kept at original size (glyphs can't exceed ${MAX_GLYPH_SIZE}x${MAX_GLYPH_SIZE}):`, ...kept, '')

  if (big.length)
    lines.push('WARNING: textures larger than 16384 px, many GPUs can\'t load them:', ...big, '')
  const data = new TextEncoder().encode(lines.join('\n')).buffer as ArrayBuffer
  return { name: 'PackXBR-report.txt', data }
}

async function saveResult() {
  const report = coreShaderReport()
  const files = [...nonImages.value, ...optimizedImages.value]
  if (report) {
    // put the report next to pack.mcmeta
    const mcmeta = files.find(f => /(?:^|\/)pack\.mcmeta$/.test(f.name))
    if (mcmeta)
      report.name = mcmeta.name.replace(/pack\.mcmeta$/, report.name)
    files.push(report)
  }
  const outputName = `${props.options.outputName}-${props.options.scale}x${props.options.algorithm === 'scalefx' ? 'SFX' : 'BR'}${props.options.algorithm === 'scalefx' && [4, 6, 8].includes(Number(props.options.scale)) ? `-${props.options.downscale}` : ''}`

  if (files.length > 1) {
    // update display
    stage.value = 'Compressing'
    progress.value = 0
    progressMax.value = props.files.length

    // add files to zip
    console.time('Compress')
    const zip = new JSZip()
    await Promise.all(files.map(async (file) => {
      await zip.file(file.name, file.data, {
        compression: 'DEFLATE',
        compressionOptions: { level: 9 },
      })
      iterProgress()
    }))
    console.timeEnd('Compress')

    // save zip
    stage.value = 'Saving'
    indeterminateProgress.value = true // switch progressbar to one that implies movement but doesn't show progress
    saveBlob(await zip.generateAsync({ type: 'blob' }), `${outputName}.zip`)
  }
  else {
    // save image
    stage.value = 'Saving'
    indeterminateProgress.value = true // switch progressbar to one that implies movement but doesn't show progress
    saveBlob(new Blob([files[0].data]), `${outputName}.png`)
  }
  // move to Complete page
  emit('next')
}

onMounted(loadFiles)
</script>

<template>
  <UtilManual
    v-if="!props.options.auto && stage === 'Processing Images'"
    :image="images[progress]"
    :scale-factor="options.scale"
    :algorithm="options.algorithm"
    :downscale="options.downscale"
    :pack="packContext"
    :prev="manualPrev"
    :next="manualNext"
    :progress="progress"
    :progress-max="progressMax"
  />
  <template v-else>
    <StaticLogo class="showBox" />

    <div class="col gap1 centerChildren">
      <h2>{{ stage }}</h2>
      <progress v-if="indeterminateProgress" />
      <template v-else>
        <progress :value="progress" :max="progressMax" />
        <span>{{ progress }} / {{ progressMax }}</span>
      </template>
    </div>
  </template>
</template>
