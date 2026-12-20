<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, useId, watch } from 'vue'
import Icon from './Icon.vue'
import { agentClientTabs, formatAgentConfig, formatAgentPrompt, formatMcpInstallCommand, selectedAgentProjects } from './agentConnection'
import type { AgentAccess, AgentClientConfigResponse, AgentClientName, AgentConfigFormat, AgentSetup } from './agentConnection'
import { message, send } from './api'
import { shortcutLabel } from './shortcuts'

const props = defineProps<{ t: (text: string, vars?: Record<string, string | number>) => string }>()
type CopyKind = 'prompt' | 'config' | 'client' | 'cli'

const connection = shallowRef<AgentSetup>()
const format = ref<AgentConfigFormat>('codex')
const projectId = ref<number | ''>('')
const extraProjectIds = ref<number[]>([])
const allowWrite = ref(false)
const allowImages = ref(false)
const remember = ref(false)
const retry = ref(0)
const failure = ref('')
const saving = ref(false)
const accessError = ref('')
const notice = ref('')
const copying = ref(false)
const detail = ref<'prompt' | 'config'>()
const detailId = useId()
const detailToggle = ref<HTMLButtonElement>()
const detailField = ref<HTMLTextAreaElement>()
const activeClient = ref<AgentClientName>('claude')
const clientConfig = shallowRef<AgentClientConfigResponse>()
const clientLoading = ref(false)
const clientError = ref('')
const clientNotice = ref('')
const config = computed(() => connection.value ? formatAgentConfig(connection.value, format.value) : '')
const prompt = computed(() => connection.value ? formatAgentPrompt(connection.value, props.t) : '')
const cliCommand = computed(() => formatMcpInstallCommand(activeClient.value, {
  projectId: authorizedProjectIds.value[0],
  allowWrite: allowWrite.value,
  allowImages: allowImages.value,
}))

const validProjectIds = computed(() => new Set((connection.value?.projects ?? []).map(p => p.id)))
const authorizedProjectIds = computed(() => selectedAgentProjects(projectId.value, extraProjectIds.value, validProjectIds.value))
const authorizedProjectNames = computed(() => {
  const byId = new Map((connection.value?.projects ?? []).map(p => [p.id, p.name]))
  return authorizedProjectIds.value.map(id => byId.get(id)).filter((name): name is string => Boolean(name))
})

function selectProject(event: Event) {
  const id = Number((event.target as HTMLSelectElement).value)
  projectId.value = connection.value?.projects.find(project => project.id === id)?.id ?? ''
  if (typeof projectId.value === 'number') {
    extraProjectIds.value = extraProjectIds.value.filter(pid => pid !== projectId.value)
  }
}

function toggleExtraProject(id: number, checked: boolean) {
  if (checked) {
    if (projectId.value === '') {
      projectId.value = id
      return
    }
    if (!extraProjectIds.value.includes(id)) extraProjectIds.value = [...extraProjectIds.value, id]
  } else {
    extraProjectIds.value = extraProjectIds.value.filter(pid => pid !== id)
  }
}

function applyAccessState(prev: AgentSetup, access: AgentAccess) {
  connection.value = {
    ...prev,
    enabled: access.enabled,
    projectId: access.projectId,
    projectIds: access.projectIds,
    allowWrite: access.allowWrite,
    allowImages: access.allowImages,
    remember: access.remember,
    token: access.token,
  }
  if (access.enabled) {
    const ids = access.projectIds?.length ? access.projectIds : (access.projectId ? [access.projectId] : [])
    projectId.value = ids[0] ?? ''
    extraProjectIds.value = ids.slice(1)
    allowWrite.value = Boolean(access.allowWrite)
    allowImages.value = Boolean(access.allowImages)
    remember.value = Boolean(access.remember)
  } else {
    allowWrite.value = false
    allowImages.value = false
    remember.value = false
    clientConfig.value = undefined
  }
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
      const ids = data.projectIds?.length ? data.projectIds : (data.projectId ? [data.projectId] : [])
      projectId.value = ids[0] ?? ''
      extraProjectIds.value = ids.slice(1)
      allowWrite.value = Boolean(data.allowWrite)
      allowImages.value = Boolean(data.allowImages)
      remember.value = Boolean(data.remember)
    } else if (!data.projects.some(project => project.id === projectId.value)) {
      projectId.value = ''
      extraProjectIds.value = []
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

watch([() => connection.value?.enabled, () => connection.value?.token, activeClient], async ([enabled, , client], _, onCleanup) => {
  clientNotice.value = ''
  clientError.value = ''
  if (!enabled) {
    clientConfig.value = undefined
    return
  }
  let active = true
  const controller = new AbortController()
  onCleanup(() => { active = false; controller.abort() })
  clientLoading.value = true
  try {
    const data = await send<AgentClientConfigResponse>(`agent/v1/client-config?client=${client}`, 'GET', undefined, controller.signal)
    if (active) clientConfig.value = data
  } catch (error) {
    if (active) clientError.value = message(error)
  } finally {
    if (active) clientLoading.value = false
  }
}, { immediate: true })

async function setAccess(event: Event) {
  const toggle = event.target as HTMLInputElement
  const enabled = toggle.checked
  const previous = connection.value
  if (!previous || saving.value || previous.enabled === enabled) return
  toggle.checked = previous.enabled
  saving.value = true
  accessError.value = ''
  try {
    const ids = authorizedProjectIds.value
    const input = enabled
      ? {
          enabled,
          projectId: ids[0],
          projectIds: ids,
          allowWrite: allowWrite.value,
          allowImages: allowImages.value,
          remember: remember.value,
        }
      : { enabled }
    const access = await send<AgentAccess>('agent/v1/access', 'PUT', input)
    applyAccessState(previous, access)
  } catch (error) {
    accessError.value = message(error)
    retry.value++
  } finally {
    saving.value = false
  }
}

async function rotateToken() {
  const previous = connection.value
  if (!previous?.enabled || saving.value) return
  saving.value = true
  accessError.value = ''
  notice.value = ''
  try {
    const access = await send<AgentAccess>('agent/v1/access/rotate', 'POST')
    applyAccessState(previous, access)
    await nextTick()
    notice.value = props.t('已轮换访问令牌')
  } catch (error) {
    accessError.value = message(error)
  } finally {
    saving.value = false
  }
}

async function revokeAccess() {
  const previous = connection.value
  if (!previous?.enabled || saving.value) return
  saving.value = true
  accessError.value = ''
  notice.value = ''
  try {
    const access = await send<AgentAccess>('agent/v1/access/revoke', 'POST')
    applyAccessState(previous, access)
  } catch (error) {
    accessError.value = message(error)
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
  if ((!source?.enabled && kind !== 'cli') || saving.value || copying.value) return
  copying.value = true
  if (kind === 'client' || kind === 'cli') clientNotice.value = ''
  else notice.value = ''
  const label = props.t(kind === 'prompt' ? '接入提示词' : kind === 'client' ? '客户端配置' : kind === 'cli' ? 'CLI 命令' : '配置')
  const text = kind === 'prompt' ? prompt.value : kind === 'client' ? (clientConfig.value?.snippet ?? '') : kind === 'cli' ? cliCommand.value : config.value
  try {
    await navigator.clipboard.writeText(text)
    if (connection.value !== source) return
    if (kind === 'client' || kind === 'cli') {
      clientNotice.value = props.t('已复制{label}', { label })
    } else {
      if (detail.value === 'prompt') detail.value = undefined
      notice.value = props.t('已复制{label}', { label })
    }
  } catch {
    if (connection.value !== source) return
    if (kind === 'client' || kind === 'cli') {
      clientNotice.value = props.t('请手动选中下方配置并复制')
    } else {
      detail.value = kind
      await nextTick()
      const field = detailField.value
      if (connection.value !== source || !field) return
      field.focus()
      field.select()
      notice.value = props.t('已选中{label}，按 {shortcut} 复制', { label, shortcut: shortcutLabel('CmdOrCtrl', 'C') })
    }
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
    <div v-if="connection.projects.length > 1 && !connection.enabled" class="agent-allowlist" role="group" :aria-label="t('多项目白名单')">
      <span class="agent-allowlist-label">{{ t('附加授权项目') }}</span>
      <div class="agent-allowlist-chips">
        <label v-for="project in connection.projects" :key="project.id" class="agent-project-check"
          :class="{ checked: authorizedProjectIds.includes(project.id), disabled: connection.enabled || saving || project.id === projectId }">
          <input type="checkbox" :checked="authorizedProjectIds.includes(project.id)"
            :disabled="connection.enabled || saving || project.id === projectId"
            @change="toggleExtraProject(project.id, ($event.target as HTMLInputElement).checked)">
          <span>{{ project.name }}</span>
        </label>
      </div>
    </div>
    <label class="settings-field">
      <span>{{ t('允许创建和修改') }}</span>
      <input :checked="allowWrite" type="checkbox" role="switch"
        :disabled="connection.enabled || saving || authorizedProjectIds.length === 0"
        @change="allowWrite = ($event.target as HTMLInputElement).checked">
    </label>
    <template v-if="!connection.enabled">
      <label class="settings-field">
        <span>{{ t('允许读取与附加图片') }}</span>
        <input :checked="allowImages" type="checkbox" role="switch"
          :disabled="saving || authorizedProjectIds.length === 0"
          @change="allowImages = ($event.target as HTMLInputElement).checked">
      </label>
      <label class="settings-field">
        <span>{{ t('记住本机 MCP 授权') }}</span>
        <input :checked="remember" type="checkbox" role="switch"
          :disabled="saving || authorizedProjectIds.length === 0"
          @change="remember = ($event.target as HTMLInputElement).checked">
      </label>
    </template>
    <label class="settings-field">
      <span>{{ t('启用 MCP') }}</span>
      <input type="checkbox" role="switch" :checked="connection.enabled"
        :disabled="saving || (!connection.enabled && authorizedProjectIds.length === 0)" @change="setAccess">
    </label>
    <p v-if="!connection.enabled" class="settings-note agent-security-note">{{ t('令牌仅保存在本机 0600 独立凭证文件中，绝不写入 workspace.db 或备份文件。') }}</p>
    <p v-if="!connection.projects.length" class="settings-note">{{ t('先在工作区创建一个项目。') }}</p>
    <p v-if="accessError" class="settings-data-error" role="alert">{{ accessError }}</p>
  </template>
  <template v-if="connection?.enabled && !saving">
    <label class="settings-field">
      <span>{{ t('配置格式') }}</span>
      <select :value="format" :disabled="copying" @change="format = ($event.target as HTMLSelectElement).value as AgentConfigFormat">
        <option value="codex">Codex · TOML</option>
        <option value="json">MCP · JSON</option>
        <option value="vscode">VS Code · JSON</option>
      </select>
    </label>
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
    <div v-if="authorizedProjectNames.length > 1" class="agent-active-scope">
      <span>{{ t('当前已授权 {count} 个项目：', { count: authorizedProjectNames.length }) }}{{ authorizedProjectNames.join(' · ') }}</span>
    </div>
    <p class="settings-note agent-security-note">
      {{ t(connection.remember ? '关闭 MCP 或点击撤销后将立即删除本机持久化凭证。' : '关闭 MCP 后可修改项目与权限，退出后凭证将失效。') }}
      {{ t('令牌仅保存在本机 0600 独立凭证文件中，绝不写入 workspace.db 或备份文件。') }}
    </p>
    <div class="agent-token-controls">
      <button type="button" class="settings-data-button" :disabled="saving" @click="rotateToken">{{ t('轮换令牌') }}</button>
      <button type="button" class="settings-data-button agent-revoke-btn" :disabled="saving" @click="revokeAccess">{{ t('撤销授权') }}</button>
    </div>
    <div class="agent-client-box" data-testid="agent-client-configs">
      <div class="agent-client-header">
        <div class="agent-client-tabs" role="tablist" :aria-label="t('客户端配置')">
          <button v-for="tab in agentClientTabs" :key="tab.id" type="button" role="tab"
            :aria-selected="activeClient === tab.id" @click="activeClient = tab.id">{{ tab.label }}</button>
        </div>
        <button type="button" class="settings-data-button" :disabled="clientLoading || !clientConfig?.snippet || copying"
          @click="copy('client')">{{ t('复制客户端配置') }}</button>
      </div>
      <div class="agent-cli-box" data-testid="agent-cli-install">
        <div class="agent-client-meta">
          <span>{{ t('一行命令自动安装 MCP') }}</span>
          <button type="button" class="settings-data-button" :disabled="copying" @click="copy('cli')">{{ t('复制命令') }}</button>
        </div>
        <pre class="agent-client-snippet"><code>{{ cliCommand }}</code></pre>
      </div>
      <div v-if="clientConfig" class="agent-client-meta">
        <code>{{ clientConfig.filename }}</code>
        <span v-if="clientNotice" class="agent-config-status" role="status">{{ clientNotice }}</span>
      </div>
      <pre v-if="clientConfig?.snippet" class="agent-client-snippet" data-testid="agent-client-snippet"><code>{{ clientConfig.snippet }}</code></pre>
      <p v-else-if="clientLoading" class="settings-note">{{ t('正在生成客户端配置…') }}</p>
      <p v-else-if="clientError" class="settings-data-error" role="alert">{{ clientError }}</p>
    </div>
  </template>
  <div v-else-if="failure" class="settings-note">
    <p class="settings-data-error" role="alert">{{ failure }}</p>
    <button type="button" class="settings-data-button agent-retry" @click="retry++">{{ t('重试') }}</button>
  </div>
  <p v-else-if="!connection" class="settings-note" role="status">{{ t('正在读取连接信息…') }}</p>
</template>

<style scoped>
.agent-intro { margin: 0 0 12px; font-size: 13px; line-height: 1.6; color: var(--ui-muted); }
.agent-allowlist { display: flex; flex-direction: column; gap: 6px; margin: 4px 0 8px; }
.agent-allowlist-label { font-size: 12px; color: var(--ui-muted); }
.agent-allowlist-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.agent-project-check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 9px;
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-sm);
  background: var(--ui-surface-subtle);
  color: var(--ui-ink-secondary);
  font-size: 12px;
  cursor: pointer;
}
.agent-project-check.checked { border-color: var(--ui-brand); background: var(--ui-brand-wash); color: var(--ui-brand); }
.agent-project-check.disabled { opacity: .65; cursor: default; }
.agent-project-check input { margin: 0; accent-color: var(--ui-brand); }
.agent-security-note { margin: 2px 0 8px; font-size: 11.5px; }
.agent-active-scope { margin: 8px 0 6px; font-size: 12px; color: var(--ui-muted); }
.agent-token-controls { display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0 10px; }
.agent-revoke-btn { color: var(--ui-danger); }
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
.agent-client-box {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--ui-line-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.agent-client-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.agent-client-tabs {
  display: inline-flex;
  padding: 2px;
  border-radius: var(--ui-radius-control);
  background: var(--ui-control);
  gap: 2px;
}
.agent-client-tabs button {
  padding: 4px 10px;
  border: 0;
  border-radius: var(--ui-radius-sm);
  background: transparent;
  color: var(--ui-muted);
  font-size: 12px;
  cursor: pointer;
}
.agent-client-tabs button[aria-selected="true"] {
  background: var(--ui-paper);
  color: var(--ui-ink);
  font-weight: 600;
}
.agent-cli-box {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.agent-client-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  color: var(--ui-muted);
}
.agent-client-snippet {
  margin: 0;
  padding: 9px 10px;
  border-radius: var(--ui-radius-control);
  background: var(--ui-control);
  color: var(--ui-ink);
  font: 11px/1.5 ui-monospace, monospace;
  overflow-x: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
