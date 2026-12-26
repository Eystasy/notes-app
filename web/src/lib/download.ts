import { Capacitor } from '@capacitor/core'
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'
import { downloadText } from './markdown'

export async function saveText(filename: string, text: string) {
  if (Capacitor.getPlatform() !== 'ios') return downloadText(filename, text)
  try {
    const { uri } = await Filesystem.writeFile({ path: filename, data: text, directory: Directory.Cache, encoding: Encoding.UTF8 })
    await Share.share({ files: [uri] })
  } catch (error) {
    if (!/cancel/i.test(String((error as Error).message))) alert('导出失败，请重试。')
  }
}
