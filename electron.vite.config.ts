import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'path'
import { readFileSync, existsSync } from 'fs'

// 本地私有构建配置（rdm.config.json 已加入 .gitignore，不提交到仓库）
function loadLocalBuildConfig(): Record<string, unknown> {
  const file = resolve(__dirname, 'rdm.config.json')
  if (!existsSync(file)) return {}
  try {
    return JSON.parse(readFileSync(file, 'utf-8')) as Record<string, unknown>
  } catch (e) {
    console.warn('[electron-vite] rdm.config.json 解析失败，使用公开默认配置：', e)
    return {}
  }
}

const rdmBuildConfig = loadLocalBuildConfig()
const injectDefine = {
  __RDM_BUILD_CONFIG__: JSON.stringify(rdmBuildConfig)
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    define: injectDefine,
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts')
        }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts')
        }
      }
    }
  },
  renderer: {
    root: 'src/renderer',
    plugins: [react()],
    define: injectDefine,
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html')
        }
      }
    }
  }
})
