import { fileURLToPath } from 'node:url'

import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// 파이프라인 산출물(output/web: GLB·라이트맵·manifest·collision·viewer_config)을 그대로 정적 파일로 서빙합니다.
// output/은 gitignore 대상이라 뷰어 저장소에는 데이터가 들어가지 않습니다(빌드 결과 dist/도 무시).
const dataDir = fileURLToPath(new URL('../output/web', import.meta.url))

export default defineConfig({
  plugins: [react()],
  publicDir: dataDir,
  server: { host: '127.0.0.1', port: 4330, strictPort: true },
  preview: { host: '127.0.0.1', port: 4331, strictPort: true },
  build: { chunkSizeWarningLimit: 1600 },
})
