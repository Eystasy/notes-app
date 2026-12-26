// 轻量语法高亮：纯函数，无依赖。不用正则后行断言（iOS 15.5 会白屏）。
export interface Token { from: number; to: number; type: string }
type Rule = [string, RegExp]

const words = (s: string) => new Set(s.split(' '))
const C_LIKE = 'if else for while do switch case default break continue return new class struct enum interface extends implements public private protected static final const void int long short char float double boolean bool byte unsigned signed this super try catch finally throw throws import package using namespace null true false typedef sizeof virtual override abstract'
const JS = 'async await break case catch class const continue debugger default delete do else export extends false finally for from function if import in instanceof let new null of return static super switch this throw true try typeof undefined var void while with yield'
const SQL = 'select from where insert into values update set delete create table index view drop alter add column primary key foreign references join left right inner outer full on as and or not null is in like between exists group by order having limit offset union all distinct case when then else end asc desc count sum avg min max begin commit rollback default unique true false integer text real blob varchar int'
const SH = 'if then else elif fi for while until do done case esac in function return local export readonly set unset shift exit source echo printf cd read test trap'

const KEYWORDS: Record<string, Set<string>> = {
  javascript: words(JS),
  typescript: words(JS + ' interface type enum implements public private protected readonly abstract declare namespace keyof infer as is string number boolean any unknown never'),
  python: words('and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield match case self'),
  java: words(C_LIKE + ' instanceof synchronized var record'),
  c: words(C_LIKE + ' auto extern register union volatile goto inline'),
  cpp: words(C_LIKE + ' auto template typename nullptr constexpr delete friend operator inline union volatile goto'),
  csharp: words(C_LIKE + ' var string object async await get set readonly sealed partial foreach in is as ref out'),
  go: words('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var nil true false string int int64 byte bool error'),
  rust: words('as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while'),
  swift: words('as break case catch class continue default defer do else enum extension false for func guard if import in init let nil protocol return self static struct super switch throw throws true try var where while async await'),
  kotlin: words('as break class continue do else false for fun if in interface is null object package return super this throw true try typealias val var when while data override private suspend import'),
  dart: words(C_LIKE + ' var async await late required with mixin dynamic'),
  scala: words('abstract case catch class def do else extends false final for if implicit import lazy match new null object override package private return sealed super this throw trait try true type val var while with yield'),
  php: words(C_LIKE + ' function echo foreach as elseif global require include use fn array'),
  ruby: words('alias and begin break case class def defined do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield require puts attr_accessor'),
  bash: words(SH),
  powershell: words('if else elseif foreach for while do until switch function param return break continue try catch finally throw in begin process end'),
  sql: words(SQL),
  lua: words('and break do else elseif end false for function goto if in local nil not or repeat return then true until while'),
  r: words('if else for while repeat function return next break TRUE FALSE NULL NA in library'),
  graphql: words('query mutation subscription fragment on type input enum interface union scalar schema extend implements true false null'),
  dockerfile: words('FROM RUN CMD LABEL EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG ONBUILD STOPSIGNAL HEALTHCHECK SHELL AS'),
  makefile: words('ifeq ifneq ifdef ifndef else endif include define endef export'),
  nginx: words('server location listen server_name root index proxy_pass proxy_set_header return rewrite include upstream http events try_files gzip ssl_certificate ssl_certificate_key add_header client_max_body_size'),
  yaml: words('true false null yes no on off'),
  toml: words('true false'),
  ini: words('true false'),
  json: words('true false null'),
}

const STRING: Rule = ['string', /"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?/y]
const NUMBER: Rule = ['number', /0[xX][\da-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?[a-zA-Z%]*/y]
const PUNCT: Rule = ['punct', /[{}()[\];,.:=+\-*/<>!&|^~?%@]/y]
const SLASH: Rule = ['comment', /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/y]
const HASH: Rule = ['comment', /#[^\n]*/y]
const DASH: Rule = ['comment', /--\[\[[\s\S]*?(?:\]\]|$)|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/y]
const HASH_LANGS = words('python ruby bash powershell yaml toml dockerfile makefile nginx r ini graphql')

const COMMANDS = words('pnpm npm npx yarn node electron electron-builder vite tsc git python pip uv')

function rulesFor(lang: string): Rule[] {
  const rules: Rule[] = []
  if (HASH_LANGS.has(lang)) rules.push(HASH)
  else if (lang === 'sql' || lang === 'lua') rules.push(DASH)
  else if (lang !== 'json') rules.push(SLASH)
  if (lang === 'php') rules.push(HASH)
  if (lang === 'ini') rules.push(['comment', /;[^\n]*/y])
  if (lang === 'powershell') rules.unshift(['comment', /<#[\s\S]*?(?:#>|$)/y])
  if (lang === 'python') rules.push(['string', /[rRbBfFuU]{0,2}(?:"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$))/y])
  if (lang === 'javascript' || lang === 'typescript' || lang === 'go') rules.push(['string', /`(?:\\[\s\S]|[^`\\])*`?/y])
  // 带 line 前缀的类型只在行首生效
  if (lang === 'c' || lang === 'cpp') rules.push(['line-keyword', /#[ \t]*[a-z]+/y], ['string', /<[\w./+-]+>(?=[ \t]*(?:\n|$))/y])
  if (lang === 'python') rules.push(['line-function', /@[A-Za-z_][\w.]*/y])
  if (lang === 'makefile') rules.push(['variable', /\$(?:\([^)\n]*\)|\{[^}\n]*\}|[@<^?*%$])/y], ['line-function', /[^\s:=#$][^\s:=#]*(?=[ \t]*:(?!=))/y])
  if (lang === 'bash' || lang === 'powershell') rules.push(['flag', /--?[A-Za-z][\w-]*/y])
  if (lang === 'bash' || lang === 'powershell' || lang === 'php') rules.push(['variable', /\$(?:\{[^}\n]*\}|[A-Za-z_]\w*|[#@?*$!\d])/y])
  // Rust 的生命周期 'a 不是字符串
  rules.push(lang === 'rust' ? ['string', /"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\\n])'/y] : STRING, NUMBER)
  return rules
}

function scan(code: string, rules: Rule[], keywords: Set<string>, lang: string): Token[] {
  const tokens: Token[] = []
  const word = ['css', 'nginx', 'yaml', 'toml', 'ini', 'bash', 'powershell'].includes(lang)
    ? /[\p{L}_$@-][\p{L}\p{N}_$-]*/uy : /[\p{L}_$][\p{L}\p{N}_$]*/uy
  let at = 0
  const match = (re: RegExp) => { re.lastIndex = at; return re.exec(code)?.[0] }
  const push = (type: string, length: number) => {
    tokens.push({ from: at, to: at + length, type })
    at += length
  }
  const lineStart = () => /^[ \t]*$/.test(code.slice(code.lastIndexOf('\n', at - 1) + 1, at))
  outer: while (at < code.length) {
    for (const [type, re] of rules) {
      // shell 里 a#b、URL 中的 # 不是注释
      if (type === 'comment' && code[at] === '#' && at > 0 && !/\s/.test(code[at - 1])) continue
      if (type.startsWith('line-') && !lineStart()) continue
      if (type === 'flag' && !/\s/.test(code[at - 1] ?? '')) continue
      const found = match(re)
      if (found) {
        const key = type === 'string' && (lang === 'json') && /^\s*:/.test(code.slice(at + found.length))
        push(key || type === 'flag' ? 'property' : type.replace('line-', ''), found.length)
        continue outer
      }
    }
    const name = match(word)
    if (name) {
      const rest = code.slice(at + name.length, at + name.length + 40)
      const isKeyword = lang === 'sql' || lang === 'powershell' ? keywords.has(name.toLowerCase())
        : lang === 'dockerfile' ? keywords.has(name.toUpperCase()) && (lineStart() || name.toUpperCase() === 'AS')
        : keywords.has(name)
      if (isKeyword) push('keyword', name.length)
      else if ((lang === 'bash' || lang === 'powershell') && COMMANDS.has(name)) push('function', name.length)
      else if (lang === 'yaml' && /^[ \t]*:(\s|$)/.test(rest)) push('property', name.length)
      else if (/^\(/.test(rest)) push('function', name.length)
      else if (lang === 'css' && /^\s*:/.test(rest)) push('property', name.length)
      else if ((lang === 'toml' || lang === 'ini') && /^\s*=/.test(rest)) push('property', name.length)
      else at += name.length
      continue
    }
    const punct = match(PUNCT[1])
    if (punct) push('punct', punct.length)
    else at += 1
  }
  return tokens
}

function markup(code: string): Token[] {
  const tokens: Token[] = []
  const part = /<!--[\s\S]*?(?:-->|$)|<\/?[A-Za-z!?][^\s/>]*(?:"[^"]*"|'[^']*'|[^'">])*>?/g
  for (let tag = part.exec(code); tag; tag = part.exec(code)) {
    const start = tag.index
    // <script> 和 <style> 的内容按对应语言着色
    const raw = /^<(script|style)\b/i.exec(tag[0])
    let body: Token[] = []
    if (raw && tag[0].endsWith('>') && !tag[0].endsWith('/>')) {
      const from = start + tag[0].length
      const close = new RegExp(`</${raw[1]}`, 'ig')
      close.lastIndex = from
      const end = close.exec(code)?.index ?? code.length
      const inner = raw[1].toLowerCase() === 'style' ? 'css'
        : /json/i.test(tag[0]) ? 'json' : /lang=["']?ts/i.test(tag[0]) ? 'typescript' : 'javascript'
      body = highlight(code.slice(from, end), inner).map((t) => ({ ...t, from: t.from + from, to: t.to + from }))
      part.lastIndex = end
    }
    if (tag[0].startsWith('<!--')) {
      tokens.push({ from: start, to: start + tag[0].length, type: 'comment' })
      continue
    }
    const inner = /(^<\/?[^\s/>]+)|("[^"]*"?|'[^']*'?)|([^\s=/<>"']+)|([=/<>])/g
    for (let m = inner.exec(tag[0]); m; m = inner.exec(tag[0])) {
      const type = m[1] ? 'keyword' : m[2] ? 'string' : m[3] ? 'property' : 'punct'
      tokens.push({ from: start + m.index, to: start + m.index + m[0].length, type })
    }
    for (const t of body) tokens.push(t)
  }
  return tokens
}

function lines(code: string, pick: (line: string) => string): Token[] {
  const tokens: Token[] = []
  let from = 0
  for (const line of code.split('\n')) {
    const type = pick(line)
    if (type) tokens.push({ from, to: from + line.length, type })
    from += line.length + 1
  }
  return tokens
}

function markdown(code: string): Token[] {
  const tokens: Token[] = []
  const add = (from: number, to: number, type: string) => { if (to > from) tokens.push({ from, to, type }) }
  const part = /^(```|~~~)[ \t]*([\w+#-]*)[^\n]*(?:\n|$)|^#{1,6}[ \t][^\n]*|^>[^\n]*|^[ \t]*(?:[-*+]|\d+\.)(?=[ \t])|`[^`\n]+`|\*\*[^*\n]+\*\*|!?\[[^\]\n]*\]\([^)\n]*\)/gm
  for (let m = part.exec(code); m; m = part.exec(code)) {
    const at = m.index
    const text = m[0]
    if (m[1]) {
      const from = at + text.length
      const close = new RegExp(`^${m[1]}[^\\n]*`, 'gm')
      close.lastIndex = from
      const end = close.exec(code)
      add(at, at + text.trimEnd().length, 'punct')
      for (const t of highlight(code.slice(from, end?.index ?? code.length), m[2].toLowerCase())) add(t.from + from, t.to + from, t.type)
      if (end) add(end.index, close.lastIndex, 'punct')
      part.lastIndex = end ? close.lastIndex : code.length
    } else {
      const type = text[0] === '#' ? 'keyword' : text[0] === '>' ? 'comment' : text[0] === '`' ? 'string'
        : text.startsWith('**') ? 'property' : text.endsWith(')') ? 'function' : 'number'
      add(at, at + text.length, type)
    }
  }
  return tokens
}

export const ALIASES: Record<string, string> = {
  js: 'javascript', ts: 'typescript', py: 'python', sh: 'bash', shell: 'bash', yml: 'yaml', md: 'markdown',
}

export function highlight(code: string, language: string): Token[] {
  const lang = ALIASES[language] ?? language
  // 超大代码块不着色，避免输入卡顿
  if (!lang || code.length > 50_000) return []
  if (lang === 'html' || lang === 'xml') return markup(code)
  if (lang === 'diff') return lines(code, (l) => l.startsWith('+') ? 'string' : l.startsWith('-') ? 'number' : l.startsWith('@@') ? 'keyword' : '')
  if (lang === 'markdown') return markdown(code)
  if (lang === 'css') return scan(code, [['comment', /\/\*[\s\S]*?(?:\*\/|$)/y], STRING, ['number', /#[\da-fA-F]{3,8}\b/y], NUMBER], new Set(), lang)
  if (!KEYWORDS[lang]) return []
  return scan(code, rulesFor(lang), KEYWORDS[lang], lang)
}
