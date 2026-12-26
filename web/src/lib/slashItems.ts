// 斜杠命令菜单的纯逻辑：条目定义、触发文本匹配、过滤（可单测，无 tiptap 依赖）。

export type SlashAction =
  | 'text' | 'heading1' | 'heading' | 'heading3' | 'task' | 'bullet' | 'ordered'
  | 'quote' | 'divider' | 'code' | 'table' | 'image' | 'page'

export interface SlashItem {
  action: SlashAction
  group: '基本区块' | '插入'
  icon: string
  label: string
  hint: string
  keywords: string[]
}

export const SLASH_ITEMS: SlashItem[] = [
  { action: 'text', group: '基本区块', icon: 'T', label: '文本', hint: '', keywords: ['正文', 'text', 'wenben'] },
  { action: 'heading1', group: '基本区块', icon: 'H1', label: '标题 1', hint: '#', keywords: ['标题', 'heading', 'h1', 'biaoti'] },
  { action: 'heading', group: '基本区块', icon: 'H2', label: '标题 2', hint: '##', keywords: ['标题', 'heading', 'h2', 'biaoti'] },
  { action: 'heading3', group: '基本区块', icon: 'H3', label: '标题 3', hint: '###', keywords: ['标题', 'heading', 'h3', 'biaoti'] },
  { action: 'task', group: '基本区块', icon: 'svg:task', label: '待办清单', hint: '[]', keywords: ['待办', '任务', 'task', 'todo', 'daiban'] },
  { action: 'bullet', group: '基本区块', icon: '•≡', label: '项目符号列表', hint: '-', keywords: ['列表', 'bullet', 'list', 'liebiao'] },
  { action: 'ordered', group: '基本区块', icon: '1.', label: '有序列表', hint: '1.', keywords: ['编号', 'number', 'ordered', 'bianhao'] },
  { action: 'quote', group: '基本区块', icon: '❝', label: '引用', hint: '>', keywords: ['引用', 'quote', 'blockquote', 'yinyong'] },
  { action: 'divider', group: '基本区块', icon: '—', label: '分割线', hint: '---', keywords: ['分割线', '分隔线', 'divider', 'hr', 'fengexian'] },
  { action: 'code', group: '插入', icon: '</>', label: '代码', hint: '```', keywords: ['代码', 'code', 'daima'] },
  { action: 'table', group: '插入', icon: '⊞', label: '表格', hint: '3×3', keywords: ['表格', 'table', 'biaoge'] },
  { action: 'image', group: '插入', icon: 'svg:image', label: '图片', hint: '', keywords: ['图片', 'image', 'img', 'tupian'] },
  { action: 'page', group: '插入', icon: 'svg:page', label: '子页面', hint: '', keywords: ['页面', 'page', 'yemian'] },
]

export function filterSlashItems(query: string): SlashItem[] {
  const q = query.trim().toLowerCase()
  if (!q) return SLASH_ITEMS
  return SLASH_ITEMS.filter((item) =>
    item.label.includes(q) || item.keywords.some((k) => k.toLowerCase().includes(q)))
}

/**
 * 匹配光标前的斜杠触发文本（中文输入法下 / 键打出的是“、”，一并识别）：斜杠须在段首或空白之后（"a/b" 不触发），
 * 斜杠后是过滤词（不含空白与斜杠，可为中文）。返回过滤词与斜杠在文本中的下标。
 */
export function matchSlashTrigger(textBeforeCursor: string): { query: string; slashIndex: number } | null {
  const match = textBeforeCursor.match(/(^|\s)[\/、／]([^\s\/、／]*)$/)
  if (!match) return null
  const query = match[2]
  return { query, slashIndex: textBeforeCursor.length - query.length - 1 }
}
