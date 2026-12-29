/** 只有 iOS 客户端走专用界面；网页和 Windows 端不受影响 */
export const isIOS = typeof location !== 'undefined' && location.protocol === 'capacitor:'
