type SettingsBridge = {
  webkit?: { messageHandlers?: { parallelSettings?: { postMessage: (action: string) => void } } }
  _wails?: { invoke?: (message: string) => void }
}

export function openNativeSettings(host: SettingsBridge = window as Window & SettingsBridge): boolean {
  const mac = host.webkit?.messageHandlers?.parallelSettings
  if (mac) {
    mac.postMessage('show')
    return true
  }
  if (host._wails?.invoke) {
    host._wails.invoke('wails:event:emit:parallel-settings')
    return true
  }
  return false
}
