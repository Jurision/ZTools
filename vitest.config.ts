import { defineConfig } from 'vitest/config'
import { readFileSync } from 'fs'
import { resolve } from 'path'

const packageJson = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8'))

export default defineConfig({
  define: {
    __ZTOOLS_TARGET_ELECTRON_VERSION__: JSON.stringify(packageJson.devDependencies.electron)
  },
  test: {
    ...(process.env.ZTOOLS_LOW_IMPACT === '1' ? { maxWorkers: 2, testTimeout: 20000 } : {}),
    globals: true,
    environment: 'node',
    setupFiles: ['./tests/setup-isolated-profile.ts'],
    include: ['tests/**/*.test.ts']
  },
  resolve: {
    alias: {
      '@renderer': resolve('src/renderer/src'),
      '@shared': resolve('src/shared')
    }
  }
})
