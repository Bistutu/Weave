<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, useId, watch } from 'vue'
import Icon from './Icon.vue'
import { formatAgentConfig, formatAgentPrompt } from './agentConnection'
import type { AgentAccess, AgentConfigFormat, AgentSetup } from './agentConnection'
import { message, send } from './api'
import { shortcutLabel } from './shortcuts'

const props = defineProps<{ t: (text: string, vars?: Record<string, string | number>) => string }>()
type CopyKind = 'prompt' | 'config'

const connection = shallowRef<AgentSetup>()
const format = ref<AgentConfigFormat>('codex')
const projectId = ref<number | ''>('')
const allowWrite = ref(false)
const retry = ref(0)
const failure = ref('')
const saving = ref(false)
const accessError = ref('')
const notice = ref('')
const copying = ref(false)
const detail = ref<CopyKind>()
const detailId = useId()
const detailToggle = ref<HTMLButtonElement>()
const detailField = ref<HTMLTextAreaElement>()
const config = computed(() => connection.value ? formatAgentConfig(connection.value, format.value) : '')
const prompt = computed(() => connection.value ? formatAgentPrompt(connection.value, props.t) : '')

function selectProject(event: Event) {
  const id = Number((event.target as HTMLSelectElement).value)
  projectId.value = connection.value?.projects.find(project => project.id === id)?.id ?? ''
}

watch(retry, async (_, __, onCleanup) => {
  let active = true
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), 12_000)
  onCleanup(() => {
    active = false
    controller.abort()
  })
  failure.value = ''
  try {
    const data = await send<AgentSetup>('agent/v1/connection', 'GET', undefined, controller.signal)
    if (!active) return
    connection.value = data
    if (data.enabled) {
      projectId.value = data.projectId ?? ''
      allowWrite.value = Boolean(data.allowWrite)
    } else if (!data.projects.some(project => project.id === projectId.value)) {
      projectId.value = ''
    }
  } catch (error) {
    if (active) failure.value = message(error)
  } finally {
    window.clearTimeout(timeout)
  }
}, { immediate: true })

watch([config, () => connection.value?.enabled], ([, enabled]) => {
  notice.value = ''
  if (!enabled || detail.value === 'prompt') detail.value = undefined
})

async function setAccess(event: Event) {
  const toggle = event.target as HTMLInputElement
  const enabled = toggle.checked
  const previous = connection.value
  if (!previous || saving.value || previous.enabled === enabled) return
  toggle.checked = previous.enabled
  saving.value = true
  accessError.value = ''
  try {
    const input = enabled ? { enabled, projectId: projectId.value, allowWrite: allowWrite.value } : { enabled }
    const access = await send<AgentAccess>('agent/v1/access', 'PUT', input)
    connection.value = {
      ...previous, enabled: access.enabled, projectId: access.projectId, allowWrite: access.allowWrite, token: access.token,
    }
    if (!access.enabled) allowWrite.value = false
  } catch (error) {
    accessError.value = message(error)
    retry.value++
  } finally {
    saving.value = false
  }
}

function closeDetails() {
  if (copying.value) return
  detail.value = undefined
  notice.value = ''
  detailToggle.value?.focus({ preventScroll: true })
}

function toggleDetails() {
  if (copying.value) return
  if (detail.value) closeDetails()
  else detail.value = 'config'
}

async function copy(kind: CopyKind) {
  const source = connection.value
  if (!source?.enabled || saving.value || copying.value) return
  copying.value = true
  notice.value = ''
  const label = props.t(kind === 'prompt' ? '接入提示词' : '配置')
  const text = kind === 'prompt' ? prompt.value : config.value
  try {
    await navigator.clipboard.writeText(text)
    if (connection.value !== source) return
    if (detail.value === 'prompt') detail.value = undefined
    notice.value = props.t('已复制{label}', { label })
  } catch {
    if (connection.value !== source) return
    detail.value = kind
    await nextTick()
    const field = detailField.value
    if (connection.value !== source || !field) return
    field.focus()
    field.select()
    notice.value = props.t('已选中{label}，按 {shortcut} 复制', { label, shortcut: shortcutLabel('CmdOrCtrl', 'C') })
  } finally {
    copying.value = false
  }
}
</script>

<template>
  <p class="agent-intro">{{ t('只向 Agent 开放你选中的项目。默认只读。') }}</p>
  <template v-if="connection">
    <label class="settings-field">
      <span>{{ t('授权项目') }}</span>
      <select :value="projectId" :disabled="connection.enabled || saving" @change="selectProject">
        <option value="" disabled>{{ t('选择项目') }}</option>
        <option v-for="project in connection.projects" :key="project.id" :value="project.id">{{ project.name }}</option>
      </select>
    </label>
    <label class="settings-field">
      <span>{{ t('允许创建和修改') }}</span>
      <input :checked="allowWrite" type="checkbox" role="switch"
        :disabled="connection.enabled || saving || projectId === ''" @change="allowWrite = ($event.target as HTMLInputElement).checked">
    </label>
    <label class="settings-field">
      <span>{{ t('启用 MCP') }}</span>
      <input type="checkbox" role="switch" :checked="connection.enabled"
        :disabled="saving || (!connection.enabled && projectId === '')" @change="setAccess">
    </label>
    <p v-if="!connection.projects.length" class="settings-note">{{ t('先在工作区创建一个项目。') }}</p>
    <p v-if="accessError" class="settings-data-error" role="alert">{{ accessError }}</p>
  </template>
  <template v-if="connection?.enabled && !saving">
    <label class="settings-field">
      <span>{{ t('配置格式') }}</span>
      <select :value="format" :disabled="copying" @change="format = ($event.target as HTMLSelectElement).value as AgentConfigFormat">
        <option value="codex">Codex · TOML</option>
        <option value="json">MCP · JSON</option>
      </select>
    </label>
    <p class="settings-note">{{ t('关闭 MCP 或退出 Weave 后，连接凭证会失效。') }}</p>
    <div class="agent-config-actions">
      <button type="button" class="button primary" :aria-disabled="copying || undefined"
        @click="copy('prompt')">{{ t('复制接入提示词') }}</button>
      <button ref="detailToggle" type="button" class="button ghost" :aria-controls="detailId"
        :aria-expanded="Boolean(detail)" :aria-disabled="copying || undefined" @click="toggleDetails">
        {{ t(detail === 'prompt' ? '收起提示词' : detail ? '收起配置' : '查看配置') }}
        <Icon name="down" :size="13" class="agent-chevron" />
      </button>
      <span class="agent-config-status" role="status">{{ notice }}</span>
    </div>
    <Transition name="agent-details" @before-leave="el => el.setAttribute('inert', '')">
      <div v-if="detail" :id="detailId" class="agent-details" @keydown.esc.prevent.stop="closeDetails">
        <div v-if="detail === 'config'" class="agent-config-toolbar">
          <p class="settings-note agent-config-help">
            {{ t(format === 'codex' ? '仅添加到本机 Codex 的 config.toml。' : '仅添加到本机客户端的 MCP 配置。') }}
          </p>
          <button type="button" class="settings-data-button" :aria-disabled="copying || undefined"
            @click="copy('config')">{{ t('复制配置') }}</button>
        </div>
        <textarea ref="detailField" class="agent-config" :aria-label="t(detail === 'prompt' ? '接入提示词' : 'MCP 配置')"
          :rows="detail === 'config' && format === 'codex' ? 7 : 9"
          :value="detail === 'prompt' ? prompt : config" readonly spellcheck="false"></textarea>
      </div>
    </Transition>
  </template>
  <div v-else-if="failure" class="settings-note">
    <p class="settings-data-error" role="alert">{{ failure }}</p>
    <button type="button" class="settings-data-button agent-retry" @click="retry++">{{ t('重试') }}</button>
  </div>
  <p v-else-if="!connection" class="settings-note" role="status">{{ t('正在读取连接信息…') }}</p>
</template>

<style scoped>
.agent-intro { margin: 0 0 12px; font-size: 13px; line-height: 1.6; color: var(--ui-muted); }
.agent-config-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 5px 10px; margin-block-end: 8px; }
.agent-config-help { margin: 0; }
.agent-config {
  display: block;
  inline-size: 100%;
  padding: 9px 10px;
  border: 0;
  border-radius: var(--ui-radius-control);
  background: var(--ui-control);
  color: var(--ui-ink);
  font: 11px/1.5 ui-monospace, monospace;
  overflow-wrap: anywhere;
  resize: none;
}
.agent-config-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 8px;
  margin-block-start: 12px;
}
.agent-chevron { transition: transform var(--status-time) var(--motion-ease); }
[aria-expanded="true"] > .agent-chevron { transform: rotate(180deg); }
.agent-config-status { color: var(--ui-muted); font-size: 12px; }
.agent-config-status:empty { position: absolute; }
.agent-details { margin-block-start: 10px; }
.agent-details-enter-active { transition: opacity var(--panel-enter-time) ease, transform var(--panel-enter-time) var(--motion-ease); }
.agent-details-leave-active { transition: opacity var(--panel-exit-time) ease, transform var(--panel-exit-time) ease; }
.agent-details-enter-from, .agent-details-leave-to { opacity: 0; transform: translateY(5px); }
.agent-config-actions button[aria-disabled="true"], .agent-details button[aria-disabled="true"] { opacity: .55; cursor: default; }
.agent-retry { margin-block-start: 10px; }
</style>
