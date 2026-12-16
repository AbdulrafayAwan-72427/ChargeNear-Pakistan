import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import fs from 'node:fs'
import path from 'node:path'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const envOverrides: Record<string, string> = {}

  if (mode === 'testbackend') {
    // Read ONLY non-sensitive client variables from .env.test.local
    // NEVER load TEST_SUPABASE_SERVICE_ROLE_KEY into the client!
    const testEnvPath = path.resolve(process.cwd(), '.env.test.local')
    if (fs.existsSync(testEnvPath)) {
      const content = fs.readFileSync(testEnvPath, 'utf8')
      for (const line of content.split('\n')) {
        const trimmed = line.trim()
        if (trimmed.startsWith('TEST_SUPABASE_URL=')) {
          envOverrides['VITE_SUPABASE_URL'] = trimmed.slice('TEST_SUPABASE_URL='.length).trim()
        }
        if (trimmed.startsWith('TEST_SUPABASE_ANON_KEY=')) {
          envOverrides['VITE_SUPABASE_ANON_KEY'] = trimmed.slice('TEST_SUPABASE_ANON_KEY='.length).trim()
        }
      }
      envOverrides['VITE_IS_TEST_BACKEND'] = 'true'
      envOverrides['VITE_BACKEND_NAME'] = 'chargenear-security-test'
    }
  }

  return {
    plugins: [
      react(),
      tailwindcss(), // Tailwind v4: Vite plugin replaces the postcss approach
    ],
    build: {
      rolldownOptions: {
        output: {
          // Stable vendor chunks: browsers cache these across deploys,
          // so app-code updates only re-download the small app chunk.
          codeSplitting: {
            groups: [
              { name: 'vendor-react', test: /node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/ },
              { name: 'vendor-supabase', test: /node_modules[\\/]@supabase[\\/]/ },
              { name: 'vendor-leaflet', test: /node_modules[\\/](leaflet|react-leaflet|@react-leaflet)[\\/]/ },
            ],
          },
        },
      },
    },
    define: Object.keys(envOverrides).length > 0 ? {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(envOverrides['VITE_SUPABASE_URL']),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify(envOverrides['VITE_SUPABASE_ANON_KEY']),
      'import.meta.env.VITE_IS_TEST_BACKEND': JSON.stringify(envOverrides['VITE_IS_TEST_BACKEND']),
      'import.meta.env.VITE_BACKEND_NAME': JSON.stringify(envOverrides['VITE_BACKEND_NAME']),
    } : undefined
  }
})
