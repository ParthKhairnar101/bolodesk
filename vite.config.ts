import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies @ricky0123/vad-web and onnxruntime-web runtime assets into /vad/
      // for both local dev middleware and production dist/ builds.
      {
        name: 'vad-runtime-assets',
        configureServer(server) {
          const vadDist = path.resolve(__dirname, 'node_modules/@ricky0123/vad-web/dist');
          const ortDist = path.resolve(__dirname, 'node_modules/onnxruntime-web/dist');
          server.middlewares.use('/vad', (req, res, next) => {
            const reqPath = (req.url || '/').split('?')[0].replace(/^\/+/, '');
            if (!reqPath || reqPath.includes('..') || reqPath.includes('/')) {
              next();
              return;
            }
            const candidates = [path.join(vadDist, reqPath), path.join(ortDist, reqPath)];
            const filePath = candidates.find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
            if (!filePath) {
              next();
              return;
            }
            if (reqPath.endsWith('.wasm')) {
              res.setHeader('Content-Type', 'application/wasm');
            } else if (reqPath.endsWith('.js') || reqPath.endsWith('.mjs')) {
              res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
            } else {
              res.setHeader('Content-Type', 'application/octet-stream');
            }
            fs.createReadStream(filePath).pipe(res);
          });
        },
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          if (!fs.existsSync(distDir)) {
            return;
          }
          const targetVadDir = path.resolve(distDir, 'vad');
          fs.mkdirSync(targetVadDir, {recursive: true});

          const vadDist = path.resolve(__dirname, 'node_modules/@ricky0123/vad-web/dist');
          for (const fileName of [
            'vad.worklet.bundle.min.js',
            'silero_vad_legacy.onnx',
            'silero_vad_v5.onnx',
          ]) {
            const srcFile = path.join(vadDist, fileName);
            if (fs.existsSync(srcFile)) {
              fs.copyFileSync(srcFile, path.join(targetVadDir, fileName));
            }
          }

          const ortDist = path.resolve(__dirname, 'node_modules/onnxruntime-web/dist');
          if (fs.existsSync(ortDist)) {
            for (const entry of fs.readdirSync(ortDist)) {
              if (
                entry.startsWith('ort-wasm') &&
                (entry.endsWith('.wasm') || entry.endsWith('.mjs'))
              ) {
                fs.copyFileSync(path.join(ortDist, entry), path.join(targetVadDir, entry));
              }
            }
          }
        },
      },
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
