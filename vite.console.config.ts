import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import checker from 'vite-plugin-checker'

const here = fileURLToPath(new URL('.', import.meta.url))

// signalk.appIcon names ./icon.svg: the App Store reads it at the package root, the admin UI's Webapps list under public/.
const appIcon: Plugin = {
  name: 'app-icon',
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: 'icon.svg',
      source: readFileSync(new URL('icon.svg', import.meta.url))
    })
  }
}

// The console web app, served by Signal K from `public/` at /signalk-multihelm/.
// It runs on its own page, so it bundles its own React, unlike the panel.
export default defineConfig({
  root: 'src/console',
  base: './',
  plugins: [
    react(),
    appIcon,
    checker({ typescript: { root: here, tsconfigPath: 'src/console/tsconfig.json' } })
  ],
  publicDir: false,
  build: {
    outDir: fileURLToPath(new URL('public', import.meta.url)),
    // The panel's build has just written its files there.
    emptyOutDir: false,
    target: 'es2022',
    assetsDir: 'console'
  }
})
