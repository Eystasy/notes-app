// 单色线条图标，跟随文字颜色。
const PATHS = {
  more: '<path stroke-width="2.4" d="M3.5 8h.01 M8 8h.01 M12.5 8h.01"/>',
  star: '<path d="M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6z"/>',
  move: '<path d="M2.5 13V9.5a3 3 0 0 1 3-3h8 M10.5 3.5l3 3-3 3"/>',
  up: '<path d="M8 13V3 M4 7l4-4 4 4"/>',
  down: '<path d="M8 3v10 M4 9l4 4 4-4"/>',
  grip: '<path stroke-width="2.2" d="M6 3.5h.01 M10 3.5h.01 M6 8h.01 M10 8h.01 M6 12.5h.01 M10 12.5h.01"/>',
  page: '<path d="M4 1.5h5.5L13 5v9.5H4z M9.5 1.5V5H13 M6 8h5 M6 11h5"/>',
  compose: '<path d="M8 2.5H2.5v11h11V8 M12.5 1.5l2 2L8 10l-2.5.5L6 8z"/>',
  search: '<circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/>',
  trash: '<path d="M2.5 4h11 M6 4V2.5h4V4 M4 4l.7 10h6.6L12 4"/>',
  settings: '<path d="M2 5h7 M12 5h2 M2 11h2 M7 11h7"/><circle cx="10.5" cy="5" r="1.5"/><circle cx="5.5" cy="11" r="1.5"/>',
  users: '<circle cx="8" cy="5" r="2.8"/><path d="M2.5 14c.5-3 2.7-4.5 5.500-4.500s5 1.500 5.500 4.500"/>',
  sidebar: '<rect x="1.500" y="2.500" width="13" height="11" rx="2"/><path d="M6 2.500v11"/>',
  chevron: '<path d="M6 3.500L10.500 8 6 12.500"/>',
  plus: '<path d="M8 3v10 M3 8h10"/>',
  image: '<rect x="2" y="2.500" width="12" height="11" rx="1.500"/><path d="M2.500 11.500l3.500-3.500 3 3 2-2 3 3"/><circle cx="10.500" cy="6" r="1"/>',
  task: '<rect x="2.500" y="2.500" width="11" height="11" rx="2"/><path d="M5 8l2 2 4-4"/>',
  keyboard: '<path d="M2 3h12v7H2z M5 8h6 M6 12.500l2 2 2-2"/>',
  copy: '<rect x="5.500" y="5.500" width="8.500" height="8.500" rx="1.500"/><path d="M10.500 3V2.500a1 1 0 0 0-1-1h-7a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1H3"/>',
  wrap: '<path d="M2 3.500h12 M2 8h10a2.500 2.500 0 0 1 0 5H8 M10 11l-2 2 2 2 M2 13h3"/>',
  check: '<path d="M3 8.500l3.500 3.500L13 4.500"/>',
  table: '<rect x="2" y="3" width="12" height="10" rx="1"/><path d="M2 6.500h12 M2 9.800h12 M8 3v10"/>',
  checklist: '<circle cx="3.500" cy="4.500" r="2"/><circle cx="3.500" cy="11.500" r="2"/><path d="M8 4.500h6.500 M8 11.500h6.500"/>',
  camera: '<path d="M2 5h2.800l1.200-2h4l1.200 2H14v8H2z"/><circle cx="8" cy="8.700" r="2.500"/>',
  spark: '<path d="M8 1.800l1.600 4.600 4.600 1.600-4.600 1.600L8 14.200 6.400 9.600 1.800 8l4.600-1.600z"/>',
  close: '<path d="M3.500 3.500l9 9 M12.500 3.500l-9 9"/>',
  menu: '<path d="M2 5h12 M2 11h8"/>',
} as const

export type IconName = keyof typeof PATHS

export const iconSvg = (name: IconName) =>
  `<svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name]}</svg>`
