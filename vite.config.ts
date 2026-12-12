import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  root: 'web',
  // Every workspace component uses Vue's Composition API.
  plugins: [vue({ features: { optionsAPI: false } })],
  // The desktop engines support ES2023+ and modulepreload. Keep Vite's hints without the startup shim.
  build: { target: 'esnext', modulePreload: { polyfill: false } },
  server: {
    strictPort: true,
    proxy: { '/api': { target: 'http://127.0.0.1:47631', changeOrigin: true, rewriteWsOrigin: false,
      configure(proxy) {
        proxy.on('proxyReq', (request, incoming) => {
          if (incoming.headers.origin === 'http://localhost:5173' || incoming.headers.origin === 'http://127.0.0.1:5173') {
            request.setHeader('Origin', 'http://127.0.0.1:47631')
          }
        })
      },
    } },
  },
})
