// 类 Notion 备忘录应用浏览器 E2E 实测（Playwright + Chromium）。
// 自起服务端（临时 SQLite）与网页静态服务（含 /api、/collab 反代），
// 在 http://localhost 安全上下文下跑真实浏览器断言，跑完清理进程与临时文件。
// 用法：npm test（见 README.md）。E2E_SKIP_BUILD=1 可跳过网页构建（需已有 web/dist）。
import { spawn, spawnSync } from 'node:child_process'
import { createServer, request as httpRequest } from 'node:http'
import { connect as netConnect } from 'node:net'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'
import { chromium } from 'playwright'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const startedAt = Date.now()

const ADMIN = 'e2eadmin'
const ADMIN_PASSWORD = 'e2e-admin-password-1'
const NORMAL_USER = 'e2euser1'
const NORMAL_PASSWORD = 'e2e-user-password-1'
const MAIN_TITLE = 'E2E主页面'
const CHILD_TITLE = 'E2E子页面'
const TRASH_TITLE = 'E2E待删除页'
const BODY_WORD = '正文独特词甲'
const TABLE_WORD = '表格独特词'
const REALTIME_WORD = '实时同步词乙'

// ---------- 小工具 ----------
function assert(cond, message) {
  if (!cond) throw new Error(message)
}
async function waitFor(fn, message, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs
  let lastError
  for (;;) {
    try {
      const value = await fn()
      if (value) return value
    } catch (e) { lastError = e }
    if (Date.now() > deadline) {
      throw new Error(`等待超时：${message}${lastError ? `（${lastError.message}）` : ''}`)
    }
    await new Promise((r) => setTimeout(r, 200))
  }
}
async function expectVisible(locator, message, timeoutMs = 20_000) {
  await waitFor(async () => locator.isVisible(), message, timeoutMs)
}
async function expectText(locator, text, message, timeoutMs = 20_000) {
  await waitFor(async () => (await locator.innerText()).includes(text),
    message ?? `文本包含「${text}」`, timeoutMs)
}
function freePort() {
  return new Promise((res, rej) => {
    const srv = createServer()
    srv.once('error', rej)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => res(port))
    })
  })
}

// ---------- 生成一张小 PNG（16×16 红色 RGBA） ----------
function crc32(buf) {
  let table = crc32.table
  if (!table) {
    table = crc32.table = []
    for (let n = 0; n < 256; n++) {
      let c = n
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      table[n] = c >>> 0
    }
  }
  let crc = 0xffffffff
  for (const byte of buf) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}
function makePng(size = 16) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8; ihdr[9] = 6 // 8 位 RGBA
  const raw = Buffer.alloc(size * (1 + size * 4))
  for (let y = 0; y < size; y++) {
    const row = y * (1 + size * 4)
    for (let x = 0; x < size; x++) {
      const p = row + 1 + x * 4
      raw[p] = 220; raw[p + 1] = 60; raw[p + 2] = 60; raw[p + 3] = 255
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

// ---------- 网页静态服务 + /api、/collab 反代（等价 vite preview 代理） ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.map': 'application/json',
}
function startWebServer(webPort, apiPort) {
  const dist = join(root, 'web', 'dist')
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost')
    if (url.pathname.startsWith('/api/') || url.pathname === '/collab') {
      const proxy = httpRequest({
        host: '127.0.0.1', port: apiPort, path: req.url, method: req.method, headers: req.headers,
      }, (upstream) => { res.writeHead(upstream.statusCode, upstream.headers); upstream.pipe(res) })
      proxy.on('error', () => { res.writeHead(502); res.end('bad gateway') })
      req.pipe(proxy)
      return
    }
    let file = resolve(dist, '.' + decodeURIComponent(url.pathname))
    if (!file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory()) {
      file = join(dist, 'index.html') // SPA 回退
    }
    const body = readFileSync(file)
    res.writeHead(200, {
      'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache',
    })
    res.end(body)
  })
  server.on('upgrade', (req, socket, head) => {
    if (!req.url.startsWith('/collab')) return socket.destroy()
    const upstream = netConnect(apiPort, '127.0.0.1', () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`]
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`)
      }
      upstream.write(lines.join('\r\n') + '\r\n\r\n')
      if (head?.length) upstream.write(head)
      upstream.pipe(socket); socket.pipe(upstream)
    })
    upstream.on('error', () => socket.destroy())
    socket.on('error', () => upstream.destroy())
  })
  return new Promise((res) => server.listen(webPort, '127.0.0.1', () => res(server)))
}

// ---------- 主流程 ----------
const results = []
let browser, backend, webServer, tmp
const state = { userTempPassword: '' }

async function main() {
  if (!process.env.E2E_SKIP_BUILD) {
    console.log('构建网页（web: npm run build）…')
    const build = spawnSync('npm', ['run', 'build'], { cwd: join(root, 'web'), stdio: 'inherit' })
    assert(build.status === 0, 'web build 失败')
  }
  assert(existsSync(join(root, 'web', 'dist', 'index.html')), 'web/dist 不存在，请先构建')

  tmp = await mkdtemp(join(tmpdir(), 'notes-e2e-'))
  const apiPort = await freePort()
  const webPort = await freePort()
  const origin = `http://localhost:${webPort}`
  const env = {
    ...process.env,
    DB_PATH: join(tmp, 'e2e.sqlite'),
    PORT: String(apiPort),
    PUBLIC_ORIGIN: origin,
  }
  const cli = spawnSync('node', [join(root, 'server', 'src', 'main.js'), 'create-admin', ADMIN],
    { env, encoding: 'utf8' })
  assert(cli.status === 0, `create-admin 失败：${cli.stderr}`)
  const adminTempPassword = cli.stdout.match(/临时密码：(\S+)/)?.[1]
  assert(adminTempPassword, `未解析到临时密码：${cli.stdout}`)

  backend = spawn('node', [join(root, 'server', 'src', 'main.js')], { env })
  let backendLog = ''
  backend.stdout.on('data', (d) => { backendLog += d })
  backend.stderr.on('data', (d) => { backendLog += d })
  webServer = await startWebServer(webPort, apiPort)
  await waitFor(async () => {
    try { return (await fetch(`http://127.0.0.1:${apiPort}/api/auth/me`)).status === 401 }
    catch { return false }
  }, `服务端启动（日志：${backendLog}）`, 15_000)
  console.log(`服务端 :${apiPort}，网页 ${origin}`)

  // 浏览器：E2E_CHROMIUM_PATH 指定优先，否则用 Playwright 自带 chromium
  // （首次需 npm run install-browser 下载）。
  const executablePath = process.env.E2E_CHROMIUM_PATH || undefined
  if (!executablePath && !existsSync(chromium.executablePath())) {
    throw new Error('未找到 Chromium：请先在 e2e/ 运行 npm run install-browser，'
      + '或用 E2E_CHROMIUM_PATH 指定已装的 Chromium 可执行文件')
  }
  browser = await chromium.launch({
    executablePath,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  console.log(`Chromium：${executablePath ?? chromium.executablePath()}（${browser.version()}）`)

  const ctx1 = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await ctx1.newPage()
  watch(page, '主页面')
  const sidebar = page.locator('.sidebar')
  const editor = page.locator('.tiptap')
  const treeTitle = (p, title) => p.locator('.sidebar .tree-title', { hasText: title })
    .filter({ hasText: new RegExp(`^${title}$`) })

  async function login(p, username, password) {
    await p.goto(origin, { waitUntil: 'domcontentloaded' })
    await p.getByLabel('用户名', { exact: true }).fill(username)
    await p.getByLabel('密码', { exact: true }).fill(password)
    await p.getByRole('button', { name: '登录', exact: true }).click()
  }
  async function changePassword(p, oldPassword, newPassword) {
    await expectVisible(p.getByRole('heading', { name: '设置新密码' }), '强制改密页出现')
    await p.getByLabel(/当前密码/).fill(oldPassword)
    await p.getByLabel(/新密码（至少/).fill(newPassword)
    await p.getByLabel(/再输一次/).fill(newPassword)
    await p.getByRole('button', { name: '修改密码', exact: true }).click()
    await expectVisible(p.getByRole('button', { name: '新建页面', exact: true }), '改密后进入工作区')
  }
  async function openMainPage(p) {
    await treeTitle(p, MAIN_TITLE).first().click()
    await waitFor(async () => (await p.getByLabel('页面标题').inputValue()) === MAIN_TITLE,
      '打开主页面（标题一致）')
    await expectVisible(p.locator('.tiptap'), '编辑器出现')
  }

  const tests = [
    ['1 管理员首次登录强制改密', async () => {
      await login(page, ADMIN, adminTempPassword)
      await changePassword(page, adminTempPassword, ADMIN_PASSWORD)
      await expectText(sidebar, '还没有页面', '新工作区应为空')
    }],

    ['2 新建页面/子页面与页面树层级', async () => {
      await page.getByRole('button', { name: '新建页面', exact: true }).click()
      await page.getByLabel('页面标题').fill(MAIN_TITLE)
      await editor.click()
      await page.keyboard.type(`这是${BODY_WORD}所在的段落。`)
      await expectText(editor, BODY_WORD)
      await page.getByRole('button', { name: `在 ${MAIN_TITLE} 下新建子页面` }).click()
      await page.getByLabel('页面标题').fill(CHILD_TITLE)
      await editor.click()
      await page.keyboard.type('子页面正文内容。')
      await expectText(page.locator('.breadcrumb'), MAIN_TITLE, '子页面包屑含父页面')
      const pads = await page.evaluate(([main, child]) => {
        const padOf = (title) => {
          const btn = [...document.querySelectorAll('.sidebar .tree-title')]
            .find((el) => el.textContent === title)
          return btn ? parseFloat(btn.closest('.tree-row').style.paddingLeft) : -1
        }
        return { main: padOf(main), child: padOf(child) }
      }, [MAIN_TITLE, CHILD_TITLE])
      assert(pads.main >= 0 && pads.child > pads.main,
        `页面树缩进应子>父（父 ${pads.main}px，子 ${pads.child}px）`)
      await openMainPage(page)
      await expectText(editor, BODY_WORD, '切回主页面正文仍在')
    }],

    ['3 斜杠命令菜单（键盘选择/Esc/表格）', async () => {
      await editor.click()
      await page.keyboard.press('Control+End')
      await page.keyboard.press('Enter')
      await page.keyboard.type('/')
      const menu = page.getByRole('listbox', { name: '插入块' })
      await expectVisible(menu, '输入 / 弹出斜杠菜单')
      for (const label of ['标题', '待办', '表格']) {
        assert(await menu.getByRole('option', { name: new RegExp(label) }).count() >= 1,
          `菜单含「${label}」`)
      }
      await page.keyboard.press('ArrowDown')
      await waitFor(async () => (await menu.locator('.slash-item.active .slash-label').innerText()) === '标题 1',
        'ArrowDown 选中标题 1')
      await page.keyboard.press('ArrowUp')
      await waitFor(async () => (await menu.locator('.slash-item.active .slash-label').innerText()) === '文本',
        'ArrowUp 回到文本')
      await page.keyboard.type('待办')
      await page.keyboard.press('Enter')
      await expectVisible(editor.locator('ul[data-type="taskList"] li input[type="checkbox"]'),
        '回车插入待办')
      await page.keyboard.type('待办事项一')
      await page.keyboard.press('Enter') // 新待办项
      await page.keyboard.press('Enter') // 空项回车退出列表
      await page.keyboard.type('/')
      await expectVisible(menu, '再次输入 / 弹出菜单')
      await page.keyboard.press('Escape')
      await waitFor(async () => !(await menu.isVisible()), 'Esc 关闭菜单')
      await page.keyboard.press('Backspace') // 删掉留下的 /
      await page.keyboard.type('/表格')
      await expectVisible(menu, '/表格 过滤菜单')
      await waitFor(async () => (await menu.locator('.slash-item.active .slash-label').innerText()) === '表格',
        '/表格 选中表格项')
      await page.keyboard.press('Enter')
      await expectVisible(editor.locator('table'), '斜杠命令插入表格')
    }],

    ['4 表格输入与增删行列', async () => {
      const rows = () => editor.locator('table tr').count()
      const cols = () => editor.locator('table tr').first().locator('th, td').count()
      assert(await rows() === 3 && await cols() === 3, '初始 3×3 表格')
      // 插入后光标在首单元格，Tab 逐格移动填写
      await page.keyboard.type('列甲'); await page.keyboard.press('Tab')
      await page.keyboard.type('列乙'); await page.keyboard.press('Tab')
      await page.keyboard.type('列丙'); await page.keyboard.press('Tab')
      await page.keyboard.type(TABLE_WORD); await page.keyboard.press('Tab')
      await page.keyboard.type('乙二'); await page.keyboard.press('Tab')
      await page.keyboard.type('丙二')
      await expectText(editor.locator('table'), TABLE_WORD, '表格内文本已输入')
      await editor.locator('td', { hasText: TABLE_WORD }).click()
      const tableTools = page.getByLabel('表格操作')
      await expectVisible(tableTools, '光标在表格内显示表格工具栏')
      await tableTools.getByRole('button', { name: '下方加行' }).click()
      await waitFor(async () => (await rows()) === 4, '加行后 4 行')
      // 光标移到刚加的空行再删，避免删掉含 TABLE_WORD 的行
      await editor.locator('table tr').last().locator('td').first().click()
      await tableTools.getByRole('button', { name: '删除行' }).click()
      await waitFor(async () => (await rows()) === 3, '删行后 3 行')
      await editor.locator('td', { hasText: TABLE_WORD }).click()
      await tableTools.getByRole('button', { name: '右侧加列' }).click()
      await waitFor(async () => (await cols()) === 4, '加列后 4 列')
      // 光标移到刚加的空列（表头第 4 格）再删列
      await editor.locator('table tr').first().locator('th, td').nth(3).click()
      await tableTools.getByRole('button', { name: '删除列' }).click()
      await waitFor(async () => (await cols()) === 3, '删列后 3 列')
      await expectText(editor.locator('table'), TABLE_WORD, '增删后表格文本仍在')
    }],

    ['5 图片上传并显示', async () => {
      const pngPath = join(tmp, 'e2e-image.png')
      await writeFile(pngPath, makePng())
      // 光标放到正文段落后新建段落，确保图片不插进表格单元格
      await editor.locator('p', { hasText: BODY_WORD }).first().click()
      await page.keyboard.press('End')
      await page.keyboard.press('Enter')
      await page.getByLabel('选择图片').setInputFiles(pngPath)
      await waitFor(async () => page.evaluate(() => {
        const img = document.querySelector('.tiptap img')
        return !!img && img.naturalWidth > 0 && !img.closest('table')
      }), '图片显示且 naturalWidth>0（不在表格内）', 30_000)
    }],

    ['6 全文搜索（正文/表格）并打开', async () => {
      await expectText(page.locator('main'), '正文已同步', '正文已同步到服务端', 30_000)
      const searchFor = async (keyword) => {
        const input = page.getByLabel('搜索页面')
        const deadline = Date.now() + 30_000
        for (;;) {
          await input.fill('')
          await input.fill(keyword)
          try {
            await waitFor(async () => {
              const rows = page.locator('.search-row')
              return (await rows.count()) >= 1
                && (await rows.first().innerText()).includes(MAIN_TITLE)
            }, `搜索「${keyword}」命中`, 4_000)
            return page.locator('.search-row').first()
          } catch {
            if (Date.now() > deadline) throw new Error(`搜索「${keyword}」30 秒内未命中主页面`)
          }
        }
      }
      const bodyHit = await searchFor(BODY_WORD)
      assert((await bodyHit.innerText()).includes(BODY_WORD), '正文搜索结果含摘要')
      const tableHit = await searchFor(TABLE_WORD)
      assert((await tableHit.innerText()).includes(TABLE_WORD), '表格文本搜索结果含摘要')
      await tableHit.click()
      await waitFor(async () => (await page.getByLabel('页面标题').inputValue()) === MAIN_TITLE,
        '点击搜索结果打开主页面')
      await expectText(editor, TABLE_WORD)
    }],

    ['7 删除进回收站并恢复', async () => {
      await page.getByRole('button', { name: '新建页面', exact: true }).click()
      await page.getByLabel('页面标题').fill(TRASH_TITLE)
      await editor.click()
      await page.keyboard.type('会被删除再恢复的页面。')
      await page.getByLabel('页面操作').selectOption('delete') // confirm 自动接受
      await waitFor(async () => (await treeTitle(page, TRASH_TITLE).count()) === 0,
        '删除后页面树不再显示')
      await page.getByRole('button', { name: /^回收站/ }).click()
      const item = page.locator('.trash-list li', { hasText: TRASH_TITLE })
      await expectVisible(item, '回收站里有被删页面')
      await item.getByRole('button', { name: '恢复', exact: true }).click()
      await expectVisible(treeTitle(page, TRASH_TITLE).first(), '恢复后页面回到页面树')
      await openMainPage(page)
    }],

    ['8 导出 Markdown', async () => {
      await expectText(page.locator('main'), '正文已同步', '导出前正文已同步', 30_000)
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 15_000 }),
        page.locator('.toolbar').first().getByRole('button', { name: '导出 MD' }).click(),
      ])
      assert(download.suggestedFilename() === `${MAIN_TITLE}.md`,
        `导出文件名应为 ${MAIN_TITLE}.md，实际 ${download.suggestedFilename()}`)
      const md = await readFile(await download.path(), 'utf8')
      assert(md.includes(`# ${MAIN_TITLE}`), '导出含标题')
      assert(md.includes(BODY_WORD), '导出含正文')
      assert(md.split('\n').some((line) => line.startsWith('|') && line.includes(TABLE_WORD)),
        `导出含表格行（实际：\n${md}\n）`)
    }],

    ['9 第二上下文同账号实时同步', async () => {
      const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 } })
      state.ctx2 = ctx2
      const page2 = await ctx2.newPage()
      watch(page2, '第二上下文')
      await login(page2, ADMIN, ADMIN_PASSWORD)
      await expectVisible(page2.getByRole('button', { name: '新建页面', exact: true }),
        '第二上下文进入工作区')
      await expectVisible(treeTitle(page2, MAIN_TITLE).first(), '第二上下文看到同一页面')
      await openMainPage(page2)
      await expectText(page2.locator('.tiptap'), BODY_WORD, '第二上下文看到正文')
      // 第一端编辑，第二端实时出现
      await editor.locator('p', { hasText: BODY_WORD }).first().click()
      await page.keyboard.press('End')
      await page.keyboard.type(` ${REALTIME_WORD}`)
      await expectText(page2.locator('.tiptap'), REALTIME_WORD, '另一端实时看到编辑', 30_000)
    }],

    ['10 离线预下载后断网刷新（PWA）', async () => {
      await page.reload({ waitUntil: 'domcontentloaded' }) // 让 SW 接管并缓存构建产物
      await expectVisible(treeTitle(page, MAIN_TITLE).first(), '在线刷新后页面树恢复', 30_000)
      await waitFor(async () => page.evaluate(async () => {
        if (!navigator.serviceWorker?.controller) return false
        const keys = await caches.keys()
        for (const key of keys) {
          const cache = await caches.open(key)
          const reqs = await cache.keys()
          if (reqs.some((r) => new URL(r.url).pathname.startsWith('/assets/'))) return true
        }
        return false
      }), 'Service Worker 已接管且缓存了构建产物', 30_000)
      await openMainPage(page)
      await expectText(sidebar, '已预下载，可离线查看', '预下载完成提示', 60_000)
      await expectText(page.locator('main'), '正文已同步', '断网前正文已同步', 30_000)
      await ctx1.setOffline(true)
      try {
        await page.reload({ waitUntil: 'domcontentloaded' })
        await expectVisible(page.getByRole('button', { name: '新建页面', exact: true }),
          '断网刷新后 PWA 仍能打开', 30_000)
        await expectVisible(treeTitle(page, MAIN_TITLE).first(), '离线看到页面树', 30_000)
        await openMainPage(page)
        await expectText(editor, BODY_WORD, '离线看到预下载页面正文全文', 30_000)
        await expectText(editor, TABLE_WORD, '离线看到表格文本', 30_000)
        await expectText(editor, REALTIME_WORD, '离线看到最新编辑', 30_000)
      } finally {
        await ctx1.setOffline(false)
      }
    }],

    ['11 手机视口底部工具栏与收起键盘', async () => {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
      })
      state.mobileCtx = ctx
      const mp = await ctx.newPage()
      watch(mp, '手机视口')
      await login(mp, ADMIN, ADMIN_PASSWORD)
      await expectVisible(treeTitle(mp, MAIN_TITLE).first(), '手机端看到页面列表', 30_000)
      await treeTitle(mp, MAIN_TITLE).first().tap()
      const mEditor = mp.locator('.tiptap')
      await expectVisible(mEditor, '手机端编辑器出现')
      await mp.evaluate(() => document.querySelector('main')?.scrollTo(0, 0))
      await mEditor.tap({ position: { x: 60, y: 24 } }) // 回到页首点正文首行；长页中段会被底部工具栏遮挡，用户会先滚动
      const toolbar = mp.locator('.toolbar').first()
      await expectVisible(toolbar, '手机端工具栏可见')
      const box = await toolbar.boundingBox()
      assert(box && Math.abs(box.y + box.height - 844) <= 2,
        `工具栏应贴底部（y=${box?.y} h=${box?.height}，视口高 844）`)
      const hideBtn = toolbar.getByRole('button', { name: '收起键盘', exact: true })
      assert(await hideBtn.count() === 1, '收起键盘按钮存在')
      await hideBtn.scrollIntoViewIfNeeded()
      const btnBox = await hideBtn.boundingBox()
      assert(btnBox && btnBox.x >= 0 && btnBox.x + btnBox.width <= 391
        && btnBox.y >= 0 && btnBox.y + btnBox.height <= 845,
        `收起键盘按钮可滚动到可见区（${JSON.stringify(btnBox)}）`)
    }],

    ['12 设备列表与管理员建用户/搜用户', async () => {
      await page.getByRole('button', { name: new RegExp(`账号设置（${ADMIN}）`) }).click()
      await expectText(page.locator('main'), '登录设备', '账号设置含设备列表')
      await expectText(page.locator('.session-list'), '（当前设备）', '设备列表显示当前设备', 30_000)
      await page.getByRole('button', { name: '用户管理', exact: true }).click()
      await page.getByLabel('新用户名').fill(NORMAL_USER)
      await page.getByRole('button', { name: '添加用户', exact: true }).click()
      const secret = page.locator('.secret code')
      await expectVisible(secret, '建用户后显示临时密码', 30_000)
      state.userTempPassword = (await secret.innerText()).trim()
      assert(state.userTempPassword.length >= 8, '临时密码已捕获')
      await page.getByLabel('搜索用户').fill('e2euser')
      await expectText(page.locator('main'), '找到 1 个用户', '搜索用户命中计数')
      await expectVisible(page.locator('.users li', { hasText: NORMAL_USER }),
        '搜索结果含新用户')
      await page.getByLabel('搜索用户').fill('不存在的用户xyz')
      await expectText(page.locator('main'), '没有用户名包含', '搜不到时有空结果提示')
      await page.getByLabel('搜索用户').fill('')
    }],

    ['13 普通用户隔离', async () => {
      assert(state.userTempPassword, '依赖第 12 项捕获的临时密码')
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
      state.userCtx = ctx
      const up = await ctx.newPage()
      watch(up, '普通用户')
      await login(up, NORMAL_USER, state.userTempPassword)
      await changePassword(up, state.userTempPassword, NORMAL_PASSWORD)
      await expectText(up.locator('main'), '目录已同步', '普通用户目录同步完成', 30_000)
      const sideText = await up.locator('.sidebar').innerText()
      assert(!sideText.includes(MAIN_TITLE), '普通用户看不到管理员页面标题')
      assert(sideText.includes('还没有页面'), '普通用户初始无页面')
      await up.getByRole('button', { name: '新建页面', exact: true }).click()
      await up.getByLabel('页面标题').fill('普通用户自己的页面')
      await expectVisible(treeTitle(up, '普通用户自己的页面').first(),
        '普通用户能建自己的页面')
      assert(!(await up.locator('.sidebar').innerText()).includes(MAIN_TITLE),
        '建页后仍看不到管理员页面')
    }],
  ]

  for (const [name, fn] of tests) {
    const t0 = Date.now()
    try {
      await fn()
      results.push({ name, ok: true, ms: Date.now() - t0 })
      console.log(`✓ ${name}（${((Date.now() - t0) / 1000).toFixed(1)}s）`)
    } catch (e) {
      results.push({ name, ok: false, ms: Date.now() - t0, error: e.message })
      console.log(`✗ ${name}：${e.message}`)
      await mkdir(join(here, 'artifacts'), { recursive: true }).catch(() => {})
      await page.screenshot({ path: join(here, 'artifacts', `fail-${name.slice(0, 2)}.png`) })
        .catch(() => {})
      if (process.env.E2E_DEBUG) {
        console.log('--- 主页面正文 HTML（截断）---')
        console.log(await page.evaluate(() => document.body.innerHTML.slice(0, 4000))
          .catch(() => '(取不到)'))
      }
    }
  }
}

const consoleErrors = []
function watch(p, label) {
  p.on('dialog', (d) => d.accept().catch(() => {}))
  p.on('pageerror', (e) => consoleErrors.push(`[${label}] pageerror: ${e.message}`))
  p.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(`[${label}] console: ${msg.text()}`)
  })
}

main()
  .catch((e) => { console.error(`E2E 基础设施失败：${e.stack}`); results.push({ name: '基础设施', ok: false, error: e.message }) })
  .finally(async () => {
    await browser?.close().catch(() => {})
    backend?.kill('SIGTERM')
    webServer?.close()
    if (tmp) await rm(tmp, { recursive: true, force: true }).catch(() => {})
    const passed = results.filter((r) => r.ok).length
    console.log(`\n结果：${passed}/${results.length} 通过，总耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`)
    for (const r of results.filter((r) => !r.ok)) console.log(`  失败：${r.name} — ${r.error}`)
    if (consoleErrors.length) {
      console.log(`浏览器控制台错误（${consoleErrors.length} 条，前 10）：`)
      for (const line of consoleErrors.slice(0, 10)) console.log(`  ${line}`)
    }
    process.exit(passed === results.length && results.length === 13 ? 0 : 1)
  })
