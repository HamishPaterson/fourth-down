import { readFileSync } from 'node:fs'
import process from 'node:process'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// Local `npm run dev` only (never the production build, never tests):
// - Sign-in: reuse the public Supabase URL and anon key from .env.local, which
//   Vercel stores without the VITE_ prefix the browser needs.
// - Data: Vite has no /api routes, so read-only GET requests go to the live app
//   with the signed-in user's own session. Anything that writes is refused locally.
const LIVE_APP = 'https://fourth-down-coral.vercel.app'

// The browser only talks to the addresses listed in vercel.json. If the sign-in address isn't one of
// them, nobody could sign in, so the build stops instead of going live.
export function checkSignInAddress(url, config = readFileSync(new URL('./vercel.json', import.meta.url), 'utf8')) {
  if (!url) return
  const policy = JSON.parse(config).headers?.flatMap((rule) => rule.headers).find(({ key }) => key === 'Content-Security-Policy')?.value || ''
  const allowed = policy.split('; ').find((part) => part.startsWith('connect-src '))?.split(' ') || []
  if (!allowed.includes(new URL(url).origin)) throw new Error('The Supabase address is missing from connect-src in vercel.json; sign-in would be blocked')
}

export default defineConfig(({ command, mode }) => {
  if (command === 'build' && process.env.VERCEL) checkSignInAddress(process.env.VITE_SUPABASE_URL)
  const localDev = command === 'serve' && mode === 'development' && !process.env.NODE_TEST_CONTEXT
  if (localDev) {
    const env = loadEnv(mode, process.cwd(), '')
    process.env.VITE_SUPABASE_URL ||= env.VITE_SUPABASE_URL || env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || ''
    process.env.VITE_SUPABASE_ANON_KEY ||= env.VITE_SUPABASE_ANON_KEY || env.SUPABASE_ANON_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY || ''
  }
  return {
    plugins: [react()],
    server: localDev
      ? {
          proxy: {
            // Only /api/… routes; the app's own /api-lib/… modules must still load locally.
            '^/api/': {
              target: LIVE_APP,
              changeOrigin: true,
              // Read-only: returning false makes Vite answer 404 instead of forwarding.
              bypass: (req) => (req.method === 'GET' || req.method === 'HEAD' ? undefined : false),
            },
          },
        }
      : undefined,
  }
})
