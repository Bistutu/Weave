<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { agentClientTabs, formatAgentConfig, formatAgentPrompt, formatMcpInstallCommand } from './agentConnection'
import type { AgentAccess, AgentClientConfigResponse, AgentClientName, AgentSetup } from './agentConnection'
import { message, send } from './api'
import { handleTablistKeydown } from './focusTrap'

const props = defineProps<{ t: (text: string, vars?: Record<string, string | number>) => string }>()
type CopyKind = 'prompt' | 'client' | 'cli'
type ActiveTab = AgentClientName | 'json'

const clientTabIds: readonly ActiveTab[] = [...agentClientTabs.map(tab => tab.id), 'json']
const clientTablist = ref<HTMLElement>()
const connection = shallowRef<AgentSetup>()
const selectedProjectIds = ref<number[]>([])
const allowWrite = ref(false)
const allowImages = ref(false)
const remember = ref(false)
const retry = ref(0)
const failure = ref('')
const saving = ref(false)
const accessError = ref('')
const notice = ref('')
const copying = ref(false)
const activeTab = ref<ActiveTab>('claude')
const clientConfig = shallowRef<AgentClientConfigResponse>()
const clientLoading = ref(false)
const clientError = ref('')
const clientNotice = ref('')

function onClientTabsKeydown(event: KeyboardEvent) {
  handleTablistKeydown(event, clientTabIds, activeTab.value, next => { activeTab.value = next }, clientTablist.value)
}

const validProjectIds = computed(() => new Set((connection.value?.projects ?? []).map(p => p.id)))
const authorizedProjectIds = computed(() => selectedProjectIds.value.filter(id => validProjectIds.value.has(id)))
const jsonSnippet = computed(() => connection.value ? formatAgentConfig(connection.value, 'json') : '')
const prompt = computed(() => connection.value ? formatAgentPrompt(connection.value, props.t) : '')
const cliCommand = computed(() => activeTab.value === 'json'
  ? ''
  : formatMcpInstallCommand(activeTab.value, {
      projectId: authorizedProjectIds.value[0],
      allowWrite: allowWrite.value,
      allowImages: allowImages.value,
    }))
const activeSnippet = computed(() => activeTab.value === 'json' ? jsonSnippet.value : (clientConfig.value?.snippet ?? ''))
const activeFilename = computed(() => activeTab.value === 'json' ? 'mcp.json' : (clientConfig.value?.filename ?? ''))

function toggleProject(id: number, checked: boolean) {
  if (checked) {
    if (!selectedProjectIds.value.includes(id)) selectedProjectIds.value = [...selectedProjectIds.value, id]
  } else {
    selectedProjectIds.value = selectedProjectIds.value.filter(pid => pid !== id)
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
    selectedProjectIds.value = ids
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
      selectedProjectIds.value = ids
      allowWrite.value = Boolean(data.allowWrite)
      allowImages.value = Boolean(data.allowImages)
      remember.value = Boolean(data.remember)
    } else {
      selectedProjectIds.value = selectedProjectIds.value.filter(id => data.projects.some(p => p.id === id))
    }
  } catch (error) {
    if (active) failure.value = message(error)
  } finally {
    window.clearTimeout(timeout)
  }
}, { immediate: true })

watch([() => connection.value?.enabled, () => connection.value?.token, activeTab], async ([enabled, , tab], _, onCleanup) => {
  clientNotice.value = ''
  clientError.value = ''
  if (!enabled || tab === 'json') {
    if (!enabled) clientConfig.value = undefined
    return
  }
  let active = true
  const controller = new AbortController()
  onCleanup(() => { active = false; controller.abort() })
  clientLoading.value = true
  try {
    const data = await send<AgentClientConfigResponse>(`agent/v1/client-config?client=${tab}`, 'GET', undefined, controller.signal)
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
  notice.value = ''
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

async function copy(kind: CopyKind) {
  const source = connection.value
  if ((!source?.enabled && kind !== 'cli') || saving.value || copying.value) return
  copying.value = true
  if (kind === 'client' || kind === 'cli') clientNotice.value = ''
  else notice.value = ''
  const label = props.t(kind === 'prompt' ? '接入提示词' : kind === 'client' ? '客户端配置' : 'CLI 命令')
  const text = kind === 'prompt' ? prompt.value : kind === 'client' ? activeSnippet.value : cliCommand.value
  try {
    await navigator.clipboard.writeText(text)
    if (connection.value !== source) return
    if (kind === 'client' || kind === 'cli') clientNotice.value = props.t('已复制{label}', { label })
    else notice.value = props.t('已复制{label}', { label })
  } catch {
    if (connection.value !== source) return
    if (kind === 'client' || kind === 'cli') clientNotice.value = props.t('请手动选中下方配置并复制')
    else notice.value = props.t('请手动选中下方配置并复制')
  } finally {
    copying.value = false
  }
}
</script>

<template>
  <p class="settings-intro">{{ t('允许 Claude Code、Cursor 等本地 AI 助手读取或协作你授权的项目，默认只读。') }}</p>

  <template v-if="connection">
    <div class="settings-section-group">
      <div class="agent-group-head">
        <h3 class="settings-group-title">{{ t('本地 MCP 服务') }}</h3>
        <span class="settings-pill" :data-tone="connection.enabled ? 'active' : 'muted'">
          {{ t(connection.enabled ? '运行中' : '已停用') }}
        </span>
      </div>

      <div class="settings-card">
        <label class="settings-field settings-row">
          <span class="settings-row-copy">
            <span class="settings-row-title">{{ t('启用 MCP') }}</span>
            <span class="settings-row-desc">
              {{ t(connection.enabled ? '停用 MCP 后可修改授权项目与权限。' : '先选择至少一个授权项目，再开启本地接入。') }}
            </span>
          </span>
          <input type="checkbox" role="switch" :checked="connection.enabled"
            :disabled="saving || (!connection.enabled && authorizedProjectIds.length === 0)" @change="setAccess">
        </label>

        <div class="agent-projects-block" role="group" :aria-label="t('授权项目')">
          <div class="agent-projects-head">
            <span class="settings-row-title">{{ t('授权项目') }}</span>
            <span class="agent-projects-count">
              {{ authorizedProjectIds.length
                ? t('已选 {count} 个项目', { count: authorizedProjectIds.length })
                : t('请选择要开放的项目') }}
            </span>
          </div>
          <div v-if="connection.projects.length" class="agent-allowlist-chips">
            <label v-for="project in connection.projects" :key="project.id" class="agent-project-check"
              :class="{ checked: authorizedProjectIds.includes(project.id), disabled: connection.enabled || saving }">
              <input type="checkbox" :checked="authorizedProjectIds.includes(project.id)"
                :disabled="connection.enabled || saving"
                @change="toggleProject(project.id, ($event.target as HTMLInputElement).checked)">
              <span>{{ project.name }}</span>
            </label>
          </div>
          <p v-else class="agent-empty-projects">{{ t('先在工作区创建一个项目。') }}</p>
        </div>

        <label class="settings-field settings-row">
          <span class="settings-row-copy">
            <span class="settings-row-title">{{ t('允许创建和修改') }}</span>
            <span class="settings-row-desc">{{ t('关闭时 Agent 仅能查询任务，无法写入变更。') }}</span>
          </span>
          <input :checked="allowWrite" type="checkbox" role="switch"
            :disabled="connection.enabled || saving || authorizedProjectIds.length === 0"
            @change="allowWrite = ($event.target as HTMLInputElement).checked">
        </label>

        <label class="settings-field settings-row">
          <span class="settings-row-copy">
            <span class="settings-row-title">{{ t('允许读取与附加图片') }}</span>
            <span class="settings-row-desc">{{ t('允许 Agent 查看任务图片或上传结果截图。') }}</span>
          </span>
          <input :checked="allowImages" type="checkbox" role="switch"
            :disabled="connection.enabled || saving || authorizedProjectIds.length === 0"
            @change="allowImages = ($event.target as HTMLInputElement).checked">
        </label>

        <label class="settings-field settings-row">
          <span class="settings-row-copy">
            <span class="settings-row-title">{{ t('记住本机 MCP 授权') }}</span>
            <span class="settings-row-desc">{{ t('重启 Weave 后保留授权；停用或撤销时立即清除。') }}</span>
          </span>
          <input :checked="remember" type="checkbox" role="switch"
            :disabled="connection.enabled || saving || authorizedProjectIds.length === 0"
            @change="remember = ($event.target as HTMLInputElement).checked">
        </label>

        <div class="agent-security-footer">
          <p>{{ t('访问令牌仅保存在本机私密凭证中，绝不写入工作区数据或备份文件。') }}</p>
        </div>
      </div>

      <p v-if="accessError" class="settings-note settings-data-error" role="alert">{{ accessError }}</p>
    </div>

    <div v-if="connection.enabled && !saving" class="settings-section-group">
      <h3 class="settings-group-title">{{ t('客户端接入') }}</h3>
      <div class="settings-card agent-client-box" data-testid="agent-client-configs">
        <div class="agent-client-header">
          <div ref="clientTablist" class="agent-client-tabs" role="tablist" :aria-label="t('客户端配置')" @keydown="onClientTabsKeydown">
            <button v-for="tab in agentClientTabs" :id="'agent-client-tab-' + tab.id" :key="tab.id" type="button" role="tab"
              :aria-selected="activeTab === tab.id" :tabindex="activeTab === tab.id ? 0 : -1"
              aria-controls="agent-client-panel" @click="activeTab = tab.id">{{ tab.label }}</button>
            <button id="agent-client-tab-json" type="button" role="tab" :aria-selected="activeTab === 'json'"
              :tabindex="activeTab === 'json' ? 0 : -1" aria-controls="agent-client-panel" @click="activeTab = 'json'">
              {{ t('通用 JSON') }}
            </button>
          </div>
          <button type="button" class="button quiet settings-btn"
            :disabled="(activeTab !== 'json' && clientLoading) || !activeSnippet || copying"
            @click="copy('client')">{{ t('复制客户端配置') }}</button>
        </div>

        <div id="agent-client-panel" role="tabpanel" :aria-labelledby="'agent-client-tab-' + activeTab">
          <div v-if="activeTab !== 'json'" class="agent-cli-box" data-testid="agent-cli-install">
            <div class="agent-client-meta">
              <span>{{ t('一行命令自动安装 MCP') }}</span>
              <button type="button" class="button quiet settings-btn-xs" :disabled="copying" @click="copy('cli')">
                {{ t('复制命令') }}
              </button>
            </div>
            <pre class="agent-client-snippet"><code>{{ cliCommand }}</code></pre>
          </div>

          <div class="agent-snippet-block">
            <div v-if="activeFilename" class="agent-client-meta">
              <code>{{ activeFilename }}</code>
              <span v-if="clientNotice" class="agent-config-status" role="status">{{ clientNotice }}</span>
            </div>
            <pre v-if="activeSnippet" class="agent-client-snippet" data-testid="agent-client-snippet"><code>{{ activeSnippet }}</code></pre>
            <p v-else-if="clientLoading" class="settings-note">{{ t('正在生成客户端配置…') }}</p>
            <p v-else-if="clientError" class="settings-data-error" role="alert">{{ clientError }}</p>
          </div>
        </div>

        <div class="agent-card-actions">
          <button type="button" class="button primary settings-btn" :disabled="copying" @click="copy('prompt')">
            {{ t('复制接入提示词') }}
          </button>
          <button type="button" class="button quiet settings-btn" :disabled="saving" @click="rotateToken">
            {{ t('轮换令牌') }}
          </button>
          <button type="button" class="button ghost danger-text settings-btn agent-revoke-btn" :disabled="saving" @click="revokeAccess">
            {{ t('撤销授权') }}
          </button>
          <span v-if="notice" class="agent-config-status" role="status">{{ notice }}</span>
        </div>
      </div>
    </div>
  </template>

  <div v-else-if="failure" class="settings-note">
    <p class="settings-data-error" role="alert">{{ failure }}</p>
    <button type="button" class="button quiet settings-btn agent-retry" @click="retry++">{{ t('重试') }}</button>
  </div>
  <p v-else class="settings-note" role="status">{{ t('正在读取连接信息…') }}</p>
</template>

<style scoped>
.agent-group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.agent-group-head .settings-group-title { margin: 0; }
.agent-projects-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 11px 14px;
  border-top: 1px solid var(--ui-line-subtle);
}
.agent-projects-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.agent-projects-count { font-size: 11.5px; color: var(--ui-muted); font-variant-numeric: tabular-nums; }
.agent-allowlist-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.agent-project-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border: 1px solid var(--ui-border-default);
  border-radius: var(--ui-radius-sm);
  background: var(--ui-surface-raised);
  box-shadow: var(--ui-shadow-xs);
  color: var(--ui-ink-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: border-color var(--micro-time) var(--motion-ease), background-color var(--micro-time) var(--motion-ease), color var(--micro-time) var(--motion-ease), transform var(--micro-time) var(--motion-ease);
}
.agent-project-check:hover:not(.disabled) { border-color: var(--ui-focus); }
.agent-project-check:active:not(.disabled) { transform: scale(.97); }
.agent-project-check.checked {
  border-color: var(--ui-brand);
  background: var(--ui-brand-wash);
  box-shadow: none;
  color: var(--ui-brand);
  font-weight: 600;
}
.agent-project-check.disabled { opacity: .58; cursor: not-allowed; }
.agent-project-check input { margin: 0; accent-color: var(--ui-brand); }
.agent-empty-projects { margin: 0; font-size: 12px; color: var(--ui-muted); text-wrap: pretty; }
.agent-security-footer {
  padding: 9px 14px;
  border-top: 1px solid var(--ui-line-subtle);
  background: var(--ui-surface-inset);
  background: color-mix(in srgb, var(--ui-control) 42%, var(--ui-surface-subtle));
}
.agent-security-footer p { margin: 0; font-size: 11.5px; line-height: 1.5; color: var(--ui-muted); text-wrap: pretty; }
.agent-client-box {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px 14px;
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
  flex-wrap: nowrap;
  max-width: 100%;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  scrollbar-width: none;
  padding: 3px;
  border-radius: 9px;
  background: var(--ui-segment-track);
  box-shadow: inset 0 0 0 1px var(--ui-border-subtle);
  gap: 2px;
}
.agent-client-tabs::-webkit-scrollbar { display: none; }
.agent-client-tabs button {
  flex: none;
  white-space: nowrap;
  padding: 4px 9px;
  border: 0;
  border-radius: var(--ui-radius-sm);
  background: transparent;
  color: var(--ui-muted);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: color var(--micro-time) var(--motion-ease), transform var(--micro-time) var(--motion-ease);
}
.agent-client-tabs button:hover:not([aria-selected="true"]) { color: var(--ui-ink); }
.agent-client-tabs button:active:not(:disabled) { transform: scale(.97); }
.agent-client-tabs button[aria-selected="true"] {
  background: var(--ui-segment-active);
  box-shadow: var(--ui-shadow-xs);
  color: var(--ui-ink);
  font-weight: 600;
}
.agent-cli-box,
.agent-snippet-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.agent-client-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  color: var(--ui-muted);
}
.agent-client-meta code { font-family: var(--ui-font-mono); }
.agent-client-snippet {
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--ui-border-subtle);
  border-radius: var(--ui-radius-control);
  background: var(--ui-surface-inset);
  color: var(--ui-ink);
  font-family: var(--ui-font-mono);
  font-size: 11.5px;
  line-height: 1.55;
  overflow-x: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.agent-card-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--ui-line-subtle);
}
.agent-revoke-btn { margin-inline-start: auto; }
.agent-config-status { color: var(--ui-done); font-size: 12px; font-weight: 500; }
.agent-retry { margin-top: 10px; }
:global([data-motion="reduced"]) .agent-project-check:active:not(.disabled),
:global([data-motion="reduced"]) .agent-client-tabs button:active:not(:disabled) {
  transform: none;
}
@media (max-width: 540px) {
  .agent-revoke-btn { margin-inline-start: 0; }
}
</style>
