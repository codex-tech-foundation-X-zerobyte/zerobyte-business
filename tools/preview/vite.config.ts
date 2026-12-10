import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'
import { readFileSync } from 'node:fs'
const root = path.resolve(__dirname, '../..')
const pkg = JSON.parse(readFileSync(path.resolve(root, 'package.json'), 'utf8'))
export default defineConfig({
  root: __dirname,
  publicDir: path.resolve(root, 'public'),
  plugins: [react()],
  // Mirror the main vite.config.ts: admin code reads __APP_VERSION__ at module scope.
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  resolve: { alias: [{ find: /^(\.\.?\/)+lib\/supabase$/, replacement: path.resolve(__dirname, 'supabase-mock.ts') }] },
  server: { port: 5199, fs: { allow: [root] } },
})
