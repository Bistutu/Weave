let activeMessages: Record<string, string> | undefined

export function setActiveMessages(next?: Record<string, string>) {
  activeMessages = next
}

export function translate(text: string, dictionary?: Record<string, string>, vars?: Record<string, string | number>) {
  const raw = dictionary?.[text] ?? text
  return vars ? raw.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? '')) : raw
}

export function tText(text: string, vars?: Record<string, string | number>) {
  return translate(text, activeMessages, vars)
}
