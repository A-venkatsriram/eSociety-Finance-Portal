// Generates the PWA / browser icons from a single vector source.
// Run with: npm run icons
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const publicDir = path.resolve(process.cwd(), 'public');
await mkdir(publicDir, { recursive: true });

const emblem = (maskable) => `
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
    <rect width="512" height="512" fill="#0d2f2b"/>
    <circle cx="256" cy="256" r="${maskable ? 238 : 222}" fill="#123c36"/>
    <circle cx="256" cy="256" r="${maskable ? 238 : 222}" fill="none" stroke="#1d5047" stroke-width="3"/>
    <g transform="translate(256 256) scale(${maskable ? 0.82 : 1}) translate(-256 -256)">
      <path d="M112 252 L256 130 L400 252" fill="none" stroke="#f4f1ea" stroke-width="28" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M158 238 V372 H354 V238" fill="none" stroke="#f4f1ea" stroke-width="28" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="256" cy="304" r="58" fill="#e2a33b"/>
      <circle cx="256" cy="304" r="58" fill="none" stroke="#c98924" stroke-width="4"/>
      <text x="256" y="327" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="80" font-weight="700" fill="#0d2f2b">₹</text>
    </g>
  </svg>`;

const favicon = `
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <rect width="64" height="64" rx="14" fill="#0d2f2b"/>
    <path d="M13 32 L32 16 L51 32" fill="none" stroke="#f4f1ea" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M19 30 V48 H45 V30" fill="none" stroke="#f4f1ea" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="32" cy="39" r="8" fill="#e2a33b"/>
    <text x="32" y="42.4" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="11" font-weight="700" fill="#0d2f2b">₹</text>
  </svg>`;

await writeFile(path.join(publicDir, 'favicon.svg'), favicon.trimStart());

const previewSvg = (maskable) => Buffer.from(emblem(maskable));

await sharp(previewSvg(false)).resize(192, 192).png({ compressionLevel: 9 }).toFile(path.join(publicDir, 'pwa-192x192.png'));
await sharp(previewSvg(false)).resize(512, 512).png({ compressionLevel: 9 }).toFile(path.join(publicDir, 'pwa-512x512.png'));
await sharp(previewSvg(true)).resize(512, 512).png({ compressionLevel: 9 }).toFile(path.join(publicDir, 'pwa-maskable-512x512.png'));
// Apple touch icon is rendered opaque (iOS applies its own rounded mask).
await sharp(previewSvg(false)).flatten({ background: '#0d2f2b' }).resize(180, 180).png({ compressionLevel: 9 }).toFile(path.join(publicDir, 'apple-touch-icon.png'));

console.log('Generated public/favicon.svg, pwa-192x192.png, pwa-512x512.png, pwa-maskable-512x512.png, apple-touch-icon.png');
