import { Node } from '@tiptap/core'
import { imageObjectUrl } from './images'

// 1x1 透明图占位，避免空 src 让浏览器去请求当前页面
const PLACEHOLDER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

/**
 * 正文图片节点：只存 imageId/alt，图片字节在服务端，渲染时带鉴权取 blob 显示。
 */
export const ImageNode = Node.create({
  name: 'image',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      imageId: {
        default: null,
        parseHTML: (element) => element.getAttribute('data-image-id'),
        renderHTML: (attributes) =>
          attributes.imageId ? { 'data-image-id': attributes.imageId } : {},
      },
      alt: {
        default: '',
        parseHTML: (element) => element.getAttribute('alt') ?? '',
        renderHTML: (attributes) => (attributes.alt ? { alt: attributes.alt } : {}),
      },
    }
  },

  parseHTML() {
    return [{ tag: 'img[data-image-id]' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['img', { ...HTMLAttributes, src: PLACEHOLDER }]
  },

  addNodeView() {
    return ({ node }) => {
      const figure = document.createElement('figure')
      figure.className = 'notes-image'
      figure.style.margin = '8px 0'
      const img = document.createElement('img')
      img.loading = 'lazy'
      img.decoding = 'async'
      img.style.maxWidth = '100%'
      img.style.height = 'auto'
      img.style.display = 'none'
      const status = document.createElement('button')
      status.type = 'button'
      status.className = 'image-status'
      status.textContent = '图片加载中…'
      figure.appendChild(img)
      figure.appendChild(status)

      let destroyed = false
      let currentId: string | null = null

      const load = (imageId: unknown, alt: unknown) => {
        currentId = typeof imageId === 'string' && imageId ? imageId : null
        img.alt = typeof alt === 'string' ? alt : ''
        img.removeAttribute('src')
        img.style.display = 'none'
        status.style.display = ''
        if (!currentId) {
          status.textContent = '图片加载失败'
          status.disabled = true
          return
        }
        status.disabled = true
        status.textContent = '图片加载中…'
        const requested = currentId
        imageObjectUrl(requested)
          .then((url) => {
            if (destroyed || currentId !== requested) return
            img.src = url
            img.style.display = 'block'
            status.style.display = 'none'
          })
          .catch(() => {
            if (destroyed || currentId !== requested) return
            // 离线/清理竞态等失败后可点击重试，不必刷新整页
            status.textContent = '图片加载失败，点击重试'
            status.disabled = false
          })
      }
      status.addEventListener('mousedown', (event) => event.preventDefault())
      status.addEventListener('click', () => {
        if (currentId) load(currentId, img.alt)
      })
      load(node.attrs.imageId, node.attrs.alt)

      return {
        dom: figure,
        update: (updated) => {
          if (updated.type.name !== 'image') return false
          if (updated.attrs.imageId !== currentId) {
            load(updated.attrs.imageId, updated.attrs.alt)
          } else if (updated.attrs.alt !== img.alt) {
            img.alt = typeof updated.attrs.alt === 'string' ? updated.attrs.alt : ''
          }
          return true
        },
        destroy: () => {
          destroyed = true
        },
      }
    }
  },
})
