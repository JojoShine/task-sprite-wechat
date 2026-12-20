import { PNG } from 'pngjs'

export function compactPetImage(bytes: Buffer): Buffer {
  if (bytes.length < 33 || bytes.length > 16_000_000 ||
      !bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ||
      bytes.readUInt32BE(16) > 2048 || bytes.readUInt32BE(20) > 2048) {
    throw new Error('Invalid generated PNG')
  }
  const source = PNG.sync.read(bytes)
  let left = source.width, top = source.height, right = -1, bottom = -1
  for (let y = 0; y < source.height; y++) {
    for (let x = 0; x < source.width; x++) {
      if (source.data[(y * source.width + x) * 4 + 3] < 128) continue
      left = Math.min(left, x); right = Math.max(right, x)
      top = Math.min(top, y); bottom = Math.max(bottom, y)
    }
  }
  if (right < left || right - left < 8 || bottom - top < 8) throw new Error('Missing pet silhouette')
  const width = right - left + 1, height = bottom - top + 1
  const scale = 84 / Math.max(width, height)
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale))
  const image = new PNG({ width: 96, height: 96 })
  image.data.fill(0)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sx = left + Math.floor((x + 0.5) * width / w)
      const sy = top + Math.floor((y + 0.5) * height / h)
      const src = (sy * source.width + sx) * 4
      if (source.data[src + 3] < 128) continue
      const dst = ((y + 90 - h) * 96 + x + Math.floor((96 - w) / 2)) * 4
      source.data.copy(image.data, dst, src, src + 3)
      image.data[dst + 3] = 255
    }
  }
  return PNG.sync.write(image)
}
