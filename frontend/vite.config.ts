import { cpSync, createReadStream, existsSync, mkdirSync, statSync } from "node:fs"
import { extname, resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, type Plugin } from "vite"

const PDFJS_ASSETS_PREFIX = "/assets/pdfjs/"

/**
 * 为 pdfjs-dist 本地提供 CJK cmaps 与 standard_fonts 静态资源：
 * - 开发环境通过 dev server 中间件直接代理 node_modules/pdfjs-dist 下的资源目录
 * - 生产构建时自动复制到 dist/assets/pdfjs/，完美兼容后端 FastAPI 的 /assets 静态挂载
 */
function pdfjsStaticAssetsPlugin(): Plugin {
  const rootDir = import.meta.dirname
  const pdfjsDir = resolve(rootDir, "node_modules/pdfjs-dist")
  const assetFolders = ["cmaps", "standard_fonts", "wasm"] as const

  return {
    name: "pdfjs-static-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const reqPath = (req.url ?? "").split("?")[0]
        if (!reqPath.startsWith(PDFJS_ASSETS_PREFIX)) {
          return next()
        }

        const relPath = decodeURIComponent(reqPath.slice(PDFJS_ASSETS_PREFIX.length))
        const folder = assetFolders.find(
          (name) => relPath === name || relPath.startsWith(`${name}/`)
        )
        if (!folder) {
          return next()
        }

        const baseDir = resolve(pdfjsDir, folder)
        const targetFile = resolve(pdfjsDir, relPath)
        // 防止路径穿越
        if (!targetFile.startsWith(baseDir) || !existsSync(targetFile)) {
          return next()
        }

        const stat = statSync(targetFile)
        if (!stat.isFile()) {
          return next()
        }

        const ext = extname(targetFile).toLowerCase()
        const contentType =
          ext === ".wasm"
            ? "application/wasm"
            : ext === ".js"
              ? "application/javascript"
              : ext === ".bcmap" || ext === ".pfb"
                ? "application/octet-stream"
                : ext === ".ttf"
                  ? "font/ttf"
                  : "application/octet-stream"

        res.setHeader("Content-Type", contentType)
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable")
        createReadStream(targetFile).pipe(res)
      })
    },
    closeBundle() {
      const distAssetsBase = resolve(rootDir, "dist/assets/pdfjs")
      for (const folder of assetFolders) {
        const src = resolve(pdfjsDir, folder)
        const dest = resolve(distAssetsBase, folder)
        if (existsSync(src)) {
          mkdirSync(dest, { recursive: true })
          cpSync(src, dest, { recursive: true })
        }
      }
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), pdfjsStaticAssetsPlugin()],
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "./src"),
    },
  },
  server: {
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8009",
        changeOrigin: true,
      },
      "/static/uploads": {
        target: "http://127.0.0.1:8009",
        changeOrigin: true,
      },
    },
  },
})
