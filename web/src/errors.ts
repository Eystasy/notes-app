import { ApiError } from './lib/api'

const TEXT: Record<string, string> = {
  bad_credentials: '用户名或密码错误',
  too_many_attempts: '尝试次数过多，请 15 分钟后再试',
  wrong_password: '当前密码不对',
  weak_password: '新密码需要 10–128 位',
  same_password: '新密码不能和当前密码相同',
  username_taken: '这个用户名已经有了',
  bad_username: '用户名为 3–32 位字母、数字或 _ . -',
  bad_origin: '访问地址与服务器设置不一致',
  image_too_large: '图片太大了',
  quota_exceeded: '图片空间已满',
  unsupported_image: '只支持 PNG/JPEG/GIF/WebP 图片',
  not_found: '内容不存在',
  admin_only: '需要管理员权限',
  account_disabled: '账号已被停用',
  password_change_required: '请先修改密码',
  unauthorized: '登录已失效，请重新登录',
  forbidden: '没有权限做这个操作',
  cannot_modify_self: '不能对自己的账号做这个操作',
  bad_role: '角色不正确',
  bad_uuid: '内容不存在',
  bad_value: '填写的内容不正确',
  bad_json: '请求内容不正确，请刷新后重试',
  json_required: '请求内容不正确，请刷新后重试',
  too_large: '提交的内容太大了',
  rate_limited: '操作太频繁，请稍后再试',
  server_error: '服务器出错，请稍后再试',
}
export const errorText = (e: unknown) =>
  e instanceof ApiError ? TEXT[e.code] ?? `操作失败（${e.code}）` : '连不上服务器，请检查网络后重试'
