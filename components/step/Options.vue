<script setup>
const props = defineProps(['options'])
const emit = defineEmits(['update:options', 'next'])

function updateValue(key, value) {
  emit('update:options', { ...props.options, [key]: value })
}

const SCALES = {
  xbrz: [2, 3, 4, 5, 6],
  scalefx: [3, 4, 6, 8, 9], // ScaleFX is a 3x filter; 9x = applied twice, 4x/6x/8x = 9x reduced
}
const scales = computed(() => SCALES[props.options.algorithm] ?? SCALES.xbrz)

function updateAlgorithm(algorithm) {
  const allowed = SCALES[algorithm]
  const scale = allowed.includes(Number(props.options.scale)) ? Number(props.options.scale) : (algorithm === 'scalefx' ? 3 : 4)
  emit('update:options', { ...props.options, algorithm, scale })
}

const maxThreads = ref(navigator.hardwareConcurrency)
onMounted(() => updateValue('threads', Math.max(navigator.hardwareConcurrency - 2, 1)))
</script>

<template>
  <StaticLogo class="showBox" />
  <div class="col gap2">
    <div class="row gap2">
      <div class="col spaceEvenly">
        <label for="algorithm">Algorithm</label>
        <select id="algorithm" :value="$props.options.algorithm" @change="(e) => updateAlgorithm(e.target.value)">
          <option value="xbrz">
            xBRZ
          </option>
          <option value="scalefx">
            ScaleFX
          </option>
        </select>
      </div>
      <div class="col spaceEvenly">
        <label for="scaleFactor">Scale Factor</label>
        <select id="scaleFactor" :value="$props.options.scale" @change="(e) => updateValue('scale', Number(e.target.value))">
          <option v-for="value in scales" :key="value" :value="value">
            {{ value }}x
          </option>
        </select>
      </div>
      <div class="col spaceEvenly">
        <div v-for="(mode, i) in [true, false]" :key="i">
          <input
            :id="`auto${mode}`" type="radio" name="scaleFactor"
            :value="mode" :checked="mode === $props.options.auto"
            @change="(e) => updateValue('auto', mode)"
          >
          <label :for="`auto${mode}`">{{ mode ? 'auto' : 'manual' }}</label>
        </div>
      </div>
    </div>
    <div v-if="$props.options.algorithm === 'scalefx' && [4, 6, 8].includes(Number($props.options.scale))" class="col gap1">
      <label for="downscale">4x / 6x / 8x edges</label>
      <select id="downscale" :value="$props.options.downscale" @change="(e) => updateValue('downscale', e.target.value)">
        <option value="smooth">
          Smooth (anti-aliased)
        </option>
        <option value="sharp">
          Sharp (original colours only)
        </option>
      </select>
    </div>
    <div v-if="$props.options.auto" class="col">
      <label>Threads {{ $props.options.threads }} / {{ maxThreads }}</label>
      <UtilRange
        :min="1" :max="maxThreads" :model-value="$props.options.threads"
        @change="(e) => updateValue('threads', Number(e.target.value))"
      />
    </div>
    <div class="row gap1" title="For packs like Immersive Interfaces: keeps the data pixels their core shaders read, adjusts the shaders and keeps font glyphs within 256x256">
      <label for="coreShaderFix">Core shader fix</label>
      <input
        id="coreShaderFix"
        type="checkbox" :checked="$props.options.coreShaderFix"
        @change="(e) => updateValue('coreShaderFix', e.target.checked)"
      >
    </div>
    <div class="row gap1">
      <label for="optimize">Optimize</label>
      <input
        id="optimize"
        type="checkbox" :checked="$props.options.optimize"
        @change="(e) => updateValue('optimize', e.target.checked)"
      >
    </div>
    <button @click="$emit('next')">
      Go
    </button>
  </div>
</template>
