import * as assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import * as path from 'node:path'
import { after, describe, it } from 'node:test'
import type {
  InitializeResult,
  Range,
  WorkspaceEdit,
} from 'vscode-languageserver/node'

interface JsonRpcResponse {
  jsonrpc: '2.0'
  id: number
  result?: unknown
  error?: {
    code: number
    message: string
  }
}

interface PrepareRenameResult {
  range: Range
  placeholder: string
}

class LspTestClient {
  private readonly proc
  private buffer = Buffer.alloc(0)
  private nextId = 1
  private readonly pending = new Map<number, {
    resolve: (value: JsonRpcResponse) => void
    reject: (reason: Error) => void
  }>()

  constructor(serverPath: string) {
    this.proc = spawn(process.execPath, [serverPath, '--stdio'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    this.proc.stdout.on('data', (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk])
      this.drainMessages()
    })

    this.proc.on('exit', (code) => {
      for (const [, waiter] of this.pending) {
        waiter.reject(new Error(`LSP server exited prematurely with code ${String(code)}`))
      }
      this.pending.clear()
    })
  }

  private drainMessages(): void {
    while (true) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n')
      if (headerEnd === -1) {
        return
      }

      const header = this.buffer.subarray(0, headerEnd).toString('ascii')
      const match = /Content-Length:\s*(\d+)/i.exec(header)
      if (!match) {
        throw new Error(`Missing Content-Length header: ${header}`)
      }

      const contentLength = Number(match[1])
      const messageStart = headerEnd + 4
      const messageEnd = messageStart + contentLength
      if (this.buffer.length < messageEnd) {
        return
      }

      const body = this.buffer.subarray(messageStart, messageEnd).toString('utf8')
      this.buffer = this.buffer.subarray(messageEnd)

      const parsed = JSON.parse(body) as Partial<JsonRpcResponse>
      if (typeof parsed.id === 'number') {
        const waiter = this.pending.get(parsed.id)
        if (waiter) {
          this.pending.delete(parsed.id)
          waiter.resolve(parsed as JsonRpcResponse)
        }
      }
    }
  }

  private sendRaw(payload: Record<string, unknown>): void {
    const json = JSON.stringify(payload)
    const byteLength = Buffer.byteLength(json, 'utf8')
    const frame = `Content-Length: ${String(byteLength)}\r\n\r\n${json}`
    this.proc.stdin.write(frame, 'utf8')
  }

  request(method: string, params: unknown): Promise<JsonRpcResponse> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.sendRaw({
        jsonrpc: '2.0',
        id,
        method,
        params,
      })
    })
  }

  notify(method: string, params: unknown): void {
    this.sendRaw({
      jsonrpc: '2.0',
      method,
      params,
    })
  }

  async close(): Promise<void> {
    await this.request('shutdown', null)
    this.notify('exit', null)
    this.proc.kill()
  }
}

void describe('LSP tag rename', async () => {
  const serverPath = path.resolve(__dirname, 'server.js')
  const client = new LspTestClient(serverPath)

  after(async () => {
    await client.close()
  })

  await it('advertises renameProvider with prepareProvider', async () => {
    const initResponse = await client.request('initialize', {
      processId: process.pid,
      rootUri: null,
      capabilities: {
        textDocument: {
          rename: {
            prepareSupport: true,
          },
        },
      },
    })
    assert.equal(initResponse.error, undefined)
    const result = initResponse.result as InitializeResult
    assert.deepEqual(result.capabilities.renameProvider, {
      prepareProvider: true,
    })

    client.notify('initialized', {})
  })

  await it('prepares and renames tags across open documents while preserving values', async () => {
    const uri1 = 'file:///workspace/2026.klg'
    const uri2 = 'file:///workspace/archive.klg'

    client.notify('textDocument/didOpen', {
      textDocument: {
        uri: uri1,
        languageId: 'klog',
        version: 1,
        text: [
          '2026-01-01',
          'Summary #work and #Work=alpha',
          '    9:00 - 11:00 Task #work-2 #WORK https://example.com/#work',
        ].join('\n'),
      },
    })

    client.notify('textDocument/didOpen', {
      textDocument: {
        uri: uri2,
        languageId: 'klog',
        version: 1,
        text: [
          '2025-12-31',
          '    1h #work=beta',
        ].join('\n'),
      },
    })

    const prepareNonTag = await client.request('textDocument/prepareRename', {
      textDocument: { uri: uri1 },
      position: { line: 0, character: 2 },
    })
    assert.equal(prepareNonTag.error, undefined)
    assert.equal(prepareNonTag.result, null)

    const prepareTag = await client.request('textDocument/prepareRename', {
      textDocument: { uri: uri1 },
      position: { line: 1, character: 9 },
    })
    assert.equal(prepareTag.error, undefined)
    assert.deepEqual(prepareTag.result as PrepareRenameResult, {
      range: {
        start: { line: 1, character: 8 },
        end: { line: 1, character: 13 },
      },
      placeholder: '#work',
    })

    const renameResponse = await client.request('textDocument/rename', {
      textDocument: { uri: uri1 },
      position: { line: 1, character: 9 },
      newName: '#office',
    })
    assert.equal(renameResponse.error, undefined)
    const edit = renameResponse.result as WorkspaceEdit
    assert.deepEqual(edit.changes, {
      [uri1]: [
        {
          range: {
            start: { line: 1, character: 9 },
            end: { line: 1, character: 13 },
          },
          newText: 'office',
        },
        {
          range: {
            start: { line: 1, character: 19 },
            end: { line: 1, character: 23 },
          },
          newText: 'office',
        },
        {
          range: {
            start: { line: 2, character: 31 },
            end: { line: 2, character: 35 },
          },
          newText: 'office',
        },
      ],
      [uri2]: [
        {
          range: {
            start: { line: 1, character: 8 },
            end: { line: 1, character: 12 },
          },
          newText: 'office',
        },
      ],
    })
  })

  await it('rejects invalid tag names on rename', async () => {
    const uri = 'file:///workspace/2026.klg'
    const invalidResponse = await client.request('textDocument/rename', {
      textDocument: { uri },
      position: { line: 1, character: 9 },
      newName: 'bad tag',
    })
    assert.equal(invalidResponse.error?.code, -32602)
  })
})
