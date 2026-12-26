import { apiBlob, uploadImage } from './api'

const MAX_EDGE = 2048
const QUALITY = 0.85
/** 尺寸不大但体积很大的图（截图 PNG 等）也要重编码，否则容易超服务端上限 */
const MAX_BYTES_WITHOUT_REENCODE = 1_500_000

function loadImage(file: File): Promise<{ source: CanvasImageSource; width: number; height: number; release: () => void }> {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(file).then((bitmap) => ({
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      release: () => bitmap.close(),
    }))
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => resolve({
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      release: () => URL.revokeObjectURL(url),
    })
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('image_decode_failed'))
    }
    img.src = url
  })
}

/**
 * 大图先用 canvas 压缩（最长边 2048；jpeg/webp 质量 0.85；png 保持 png；gif 原样），
 * 再上传。返回图片 id 和去掉扩展名的文件名（作 alt）。
 */
export async function prepareAndUpload(file: File): Promise<{ id: string; alt: string }> {
  const alt = file.name.replace(/\.[^.]+$/, '').trim() || '图片'
  let blob: Blob = file
  if (file.type !== 'image/gif') {
    try {
      const image = await loadImage(file)
      try {
        const longest = Math.max(image.width, image.height)
        if (longest > MAX_EDGE || file.size > MAX_BYTES_WITHOUT_REENCODE) {
          const scale = Math.min(1, MAX_EDGE / longest)
          const canvas = document.createElement('canvas')
          canvas.width = Math.max(1, Math.round(image.width * scale))
          canvas.height = Math.max(1, Math.round(image.height * scale))
          const context = canvas.getContext('2d')
          if (context) {
            context.drawImage(image.source, 0, 0, canvas.width, canvas.height)
            const type = file.type === 'image/png'
              ? 'image/png'
              : file.type === 'image/webp'
                ? 'image/webp'
                : 'image/jpeg'
            const compressed = await new Promise<Blob | null>((resolve) =>
              canvas.toBlob(resolve, type, QUALITY))
            // 重编码反而更大时用原图（但原图超尺寸时仍用压缩版）
            if (compressed && (compressed.size < file.size || longest > MAX_EDGE)) blob = compressed
          }
        }
      } finally {
        image.release()
      }
    } catch {
      // 解码失败就原样上传，交给服务端校验报错
      blob = file
    }
  }
  const uploaded = await uploadImage(blob)
  return { id: uploaded.id, alt }
}

const objectUrls = new Map<string, Promise<string>>()

/** 带鉴权取图片并缓存 object URL，失败抛错（且不缓存失败结果） */
export function imageObjectUrl(id: string): Promise<string> {
  let cached = objectUrls.get(id)
  if (!cached) {
    cached = apiBlob(`/api/images/${encodeURIComponent(id)}`)
      .then((blob) => URL.createObjectURL(blob))
      .catch((error) => {
        objectUrls.delete(id)
        throw error
      })
    objectUrls.set(id, cached)
  }
  return cached
}

/** 清空图片 object URL 缓存（退出登录、清理未引用图片后调用，避免显示已删图片/串账号） */
export function clearImageCache() {
  for (const pending of objectUrls.values()) {
    pending.then((url) => URL.revokeObjectURL(url)).catch(() => {})
  }
  objectUrls.clear()
}
