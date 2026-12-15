import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

// Security headers for `serve -s dist` (npm start). The API origin is only known at build time.
function serveHeaders(apiUrl: string): Plugin {
  const api = new URL(/^https?:\/\//.test(apiUrl) ? apiUrl : `https://${apiUrl}`)
  const apiOrigins = [api.origin]
  // api-config upgrades a non-local http API to https when the page itself is https.
  if (api.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(api.hostname)) {
    apiOrigins.push(`https://${api.host}`)
  }
  const apiSrc = apiOrigins.join(' ')
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    `img-src 'self' data: blob: ${apiSrc}`,
    `media-src 'self' blob: ${apiSrc}`,
    `connect-src 'self' data: blob: ${apiSrc}`,
    `frame-src 'self' blob: ${apiSrc}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ')
  const config = {
    headers: [{
      source: '**/*',
      headers: [
        { key: 'Content-Security-Policy', value: csp },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
      ],
    }],
  }
  return {
    name: 'serve-headers',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'serve.json', source: JSON.stringify(config, null, 2) })
    },
  }
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  return {
    plugins: [react(), serveHeaders(env.VITE_API_URL || 'http://localhost:8000')],
  }
})
