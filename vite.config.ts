import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import babel from '@rolldown/plugin-babel'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    babel({ presets: [reactCompilerPreset()] })
  ],
  server: {
    proxy: {
      "/catalog": {
        target: "https://hunter-undergraduate.catalog.cuny.edu",
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/catalog/, ""),
      },
      "/coursedog": {
        target: "https://app.coursedog.com",
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/coursedog/, ""),
        headers: {
          Origin: "https://hunter-undergraduate.catalog.cuny.edu",
          Referer: "https://hunter-undergraduate.catalog.cuny.edu/",
        },
      },
    },
  },
})
