export function readTextPaste(event: Event) {
  // WebKit asks whether Paste is available before supplying the clipboard data.
  if (event.type === 'beforepaste') {
    event.preventDefault()
    return
  }
  const data = (event as ClipboardEvent).clipboardData
  const text = data?.getData('text/plain')
  if (!text?.trim() || data?.files.length) return
  event.preventDefault()
  return text
}
