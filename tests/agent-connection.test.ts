import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatAgentConfig, formatAgentPrompt } from '../web/src/agentConnection.ts'
import type { AgentSetup } from '../web/src/agentConnection.ts'

const token = '1'.repeat(64)
const connection: AgentSetup = {
  name: 'parallel-demo',
  command: '/Applications/Weave "Demo".app/Contents/MacOS/parallel',
  args: ['agent', '-port', '47634'],
  enabled: true, projectId: 14, projects: [{ id: 14, name: '私人计划' }], token,
}

test('exports a read-only connection by default and keeps its key out of the arguments', () => {
  assert.deepEqual(JSON.parse(formatAgentConfig(connection, 'json')), {
    mcpServers: {
      'parallel-demo-read-only': {
        command: connection.command,
        args: ['agent', '-port', '47634', '-read-only'],
        env: { WEAVE_AGENT_TOKEN: token },
      },
    },
  })
  assert.equal(formatAgentConfig({ ...connection, enabled: false }, 'json'), '')
})

test('quotes local configuration for explicitly writable connections', () => {
  assert.equal(formatAgentConfig({ ...connection, allowWrite: true }, 'codex'), [
    '[mcp_servers.parallel-demo]',
    String.raw`command = "/Applications/Weave \"Demo\".app/Contents/MacOS/parallel"`,
    'args = ["agent", "-port", "47634"]',
    '',
    '[mcp_servers.parallel-demo.env]',
    'WEAVE_AGENT_TOKEN = "' + token + '"',
    '',
  ].join('\n'))
})

test('guides the Agent without copying the credential, executable path or project name', () => {
  for (const allowWrite of [false, true]) {
    const prompt = formatAgentPrompt({ ...connection, name: 'weave-preview', allowWrite })
    assert.ok(prompt.includes(allowWrite ? 'weave-preview MCP' : 'weave-preview-read-only MCP'))
    assert.ok(prompt.includes('parallel_list_tasks'))
    assert.equal(prompt.includes('parallel_update_task'), allowWrite)
    for (const privateText of [token, connection.command, 'WEAVE_AGENT_TOKEN', '私人计划']) {
      assert.ok(!prompt.includes(privateText))
    }
  }
})
