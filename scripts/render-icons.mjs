import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from '@playwright/test'

const OUTPUT = new URL('../public/', import.meta.url)
const COLOR = '#2563eb'
const BUBBLE = 'M168 120h176a56 56 0 0 1 56 56v104a56 56 0 0 1-56 56h-72l-76 62a10 10 0 0 1-16-8v-54h-12a56 56 0 0 1-56-56V176a56 56 0 0 1 56-56z'
const KEYHOLE = 'M256 168a34 34 0 0 0-18 62.800l-11 47.200a8 8 0 0 0 7.800 9.800h42.400a8 8 0 0 0 7.800-9.800l-11-47.200A34 34 0 0 0 256 168z'

function svg(background, bubble) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${background}<path fill="${bubble}" fill-rule="evenodd" d="${BUBBLE}${KEYHOLE}"/></svg>\n`
}

const rounded = svg(`<rect width="512" height="512" rx="112" fill="${COLOR}"/>`, '#ffffff')
const square = svg(`<rect width="512" height="512" fill="${COLOR}"/>`, '#ffffff')
const silhouette = svg('', '#ffffff').replace('0 0 512 512', '96 96 320 320')

const images = [
  ['icon-192.png', rounded, 192],
  ['icon-512.png', rounded, 512],
  ['icon-maskable-512.png', square, 512],
  ['apple-touch-icon.png', square, 180],
  ['badge-96.png', silhouette, 96],
]

await mkdir(OUTPUT, { recursive: true })
await writeFile(new URL('icon.svg', OUTPUT), rounded)
const browser = await chromium.launch()
const page = await browser.newPage()
for (const [name, source, size] of images) {
  await page.setViewportSize({ width: size, height: size })
  await page.setContent(`<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${source}`)
  await writeFile(new URL(name, OUTPUT), await page.screenshot({ omitBackground: true }))
}
await browser.close()
