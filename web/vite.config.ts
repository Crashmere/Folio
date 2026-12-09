import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pdfjsPkgPath = path.resolve(__dirname, 'node_modules/pdfjs-dist/package.json');
const pdfjsVersion: string = JSON.parse(fs.readFileSync(pdfjsPkgPath, 'utf8')).version;
const pdfjsRoot = path.resolve(__dirname, 'node_modules/pdfjs-dist');
const pdfjsUrlPrefix = `/folio/pdfjs/${pdfjsVersion}/`;

const PDFJS_SUBDIRS = ['cmaps', 'standard_fonts', 'wasm', 'iccs'] as const;

const MIME_BY_EXT: Record<string, string> = {
  '.mjs': 'application/javascript; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.icc': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.css': 'text/css; charset=utf-8',
};

function copyDirFiltered(srcDir: string, dstDir: string) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name.endsWith('.map') || entry.name.startsWith('LICENSE')) continue;
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirFiltered(src, dst);
    } else if (entry.isFile()) {
      fs.copyFileSync(src, dst);
    }
  }
}

function pdfjsAssetsPlugin(): Plugin {
  let outDir = path.resolve(__dirname, 'dist');
  return {
    name: 'folio-pdfjs-assets',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const reqUrl = (req.url ?? '').split('?')[0];
        if (!reqUrl.startsWith(pdfjsUrlPrefix)) {
          next();
          return;
        }
        const rel = reqUrl.slice(pdfjsUrlPrefix.length);
        let filePath: string | null = null;
        if (rel === 'pdf.worker.min.mjs' || rel === 'pdf.worker.mjs') {
          filePath = path.join(pdfjsRoot, 'build', rel);
        } else {
          const topDir = rel.split('/')[0];
          if ((PDFJS_SUBDIRS as readonly string[]).includes(topDir)) {
            const candidate = path.resolve(pdfjsRoot, rel);
            if (candidate.startsWith(pdfjsRoot + path.sep)) {
              filePath = candidate;
            }
          }
        }
        if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
          res.statusCode = 404;
          res.end('Not Found');
          return;
        }
        const ext = path.extname(filePath).toLowerCase();
        res.setHeader('Content-Type', MIME_BY_EXT[ext] ?? 'application/octet-stream');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        fs.createReadStream(filePath).pipe(res);
      });
    },
    closeBundle() {
      const targetRoot = path.join(outDir, 'pdfjs', pdfjsVersion);
      fs.mkdirSync(targetRoot, { recursive: true });
      fs.copyFileSync(
        path.join(pdfjsRoot, 'build', 'pdf.worker.min.mjs'),
        path.join(targetRoot, 'pdf.worker.min.mjs')
      );
      for (const dir of PDFJS_SUBDIRS) {
        copyDirFiltered(path.join(pdfjsRoot, dir), path.join(targetRoot, dir));
      }
    },
  };
}

export default defineConfig({
  base: '/folio/',
  define: {
    __PDFJS_VERSION__: JSON.stringify(pdfjsVersion),
  },
  plugins: [react(), pdfjsAssetsPlugin()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/folio/api': {
        target: 'http://127.0.0.1:18090',
        changeOrigin: false,
      },
      '/folio/healthz': {
        target: 'http://127.0.0.1:18090',
        changeOrigin: false,
      },
    },
  },
});
