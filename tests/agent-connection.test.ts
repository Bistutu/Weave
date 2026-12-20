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
      'parallel-demo': {
        command: connection.command,
        args: ['agent', '-demo', '-read-only'],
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
    'args = ["agent", "-demo"]',
    '',
    '[mcp_servers.parallel-demo.env]',
    'WEAVE_AGENT_TOKEN = "' + token + '"',
    '',
  ].join('\n'))
})

test('formats VS Code configuration with the servers root key and normalizes default name', () => {
  assert.deepEqual(JSON.parse(formatAgentConfig({ ...connection, name: 'parallel', allowImages: true }, 'vscode')), {
    servers: {
      weave: {
        command: connection.command,
        args: ['agent', '-read-only', '-allow-images'],
        env: { WEAVE_AGENT_TOKEN: token },
      },
    },
  })
  assert.deepEqual(JSON.parse(formatAgentConfig({ ...connection, allowWrite: true }, 'vscode', { port: 47634 })), {
    servers: {
      'parallel-demo': {
        command: connection.command,
        args: ['agent', '-demo', '-port', '47634'],
        env: { WEAVE_AGENT_TOKEN: token },
      },
    },
  })
})

test('guides the Agent without copying the credential, executable path or project name', () => {
  for (const allowWrite of [false, true]) {
    const prompt = formatAgentPrompt({ ...connection, name: 'weave-preview', allowWrite })
    assert.ok(prompt.includes('weave-preview MCP'))
    assert.ok(!prompt.includes('weave-preview-read-only'))
    assert.ok(prompt.includes('weave_get_capabilities'))
    assert.ok(prompt.includes('weave_ready_leaves'))
    assert.ok(prompt.includes('weave_list_runs'))
    assert.ok(prompt.includes('weave_get_backlinks'))
    assert.equal(prompt.includes('weave_claim_task'), allowWrite)
    assert.equal(prompt.includes('weave_update_task'), allowWrite)
    assert.equal(prompt.includes('weave_submit_for_review'), allowWrite)
    assert.equal(prompt.includes('weave_release_lease'), allowWrite)
    assert.ok(!prompt.includes('parallel_'))
    for (const privateText of [token, connection.command, 'WEAVE_AGENT_TOKEN', '私人计划']) {
      assert.ok(!prompt.includes(privateText))
    }
  }
})
