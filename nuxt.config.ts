import { fileURLToPath } from 'node:url'

// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  devtools: { enabled: true },
  css: ['~/assets/styles/layout.scss', '~/assets/styles/misc.scss', '~/assets/styles/components.scss'],

  vite: {
    css: { preprocessorOptions: { scss: { silenceDeprecations: ['mixed-decls'] } } },
    worker: { format: 'es' },
    // fast-png -> fflate: worker builds pick fflate's Node build otherwise
    resolve: { alias: [{ find: /^fflate$/, replacement: fileURLToPath(new URL('./node_modules/fflate/esm/browser.js', import.meta.url)) }] },
    // pre-bundling @jsquash breaks the paths to its .wasm files in `nuxt dev`
    // (the PNG codecs then fail to load) and makes Vite reload mid-run
    optimizeDeps: {
      exclude: ['@jsquash/png', '@jsquash/oxipng'],
      include: ['fast-png', 'jszip', 'p-limit', 'viewerjs'],
    },
  },

  app: {
    head: {
      title: 'PackXBR',
      link: [
        { rel: 'apple-touch-icon', sizes: '180x180', href: '/apple-touch-icon.png' },
        { rel: 'icon', type: 'image/png', sizes: '32x32', href: '/favicon-32x32.png' },
        { rel: 'icon', type: 'image/png', sizes: '16x16', href: '/favicon-16x16.png' },
        { rel: 'manifest', href: '/site.webmanifest' },
      ],
      meta: [
        { name: 'darkreader-lock' },
        { name: 'description', content: 'Bulk Pixel Art Upscaler' },
        { name: 'keywords', content: 'xBR, xBRZ, pixel art, upscaler, bulk' },
        { name: 'author', content: 'Cassie' },
        { name: 'theme-color', content: '#4b0000' },
        // twitter stuff
        { property: 'og:title', content: 'PackXBR' },
        { property: 'og:description', content: 'Bulk Pixel Art Upscaler' },
        { property: 'og:image', content: '/android-chrome-512x512.png' },
        { name: 'twitter:card', content: 'summary' },
        { name: 'twitter:site', content: '@CodeF53' },
        { name: 'twitter:creator', content: '@CodeF53' },
      ],
    },
  },
})
