import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = 7777
const UDID = process.env.UDID
const APP_IDS = new Set(['io.2060.mobileagent.dev', 'io.2060.mobileagent.st'])

if (!UDID) throw new Error('UDID is required')

const simctl = (args, timeout = 30000) => execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8', timeout })

const view = ({ appId, link }) => {
  if (!APP_IDS.has(appId)) throw new Error(`unknown app ${appId}`)
  if (!/^[\w:/?=.&%-]+$/.test(link)) throw new Error('link has unsafe characters')
  return simctl(['openurl', UDID, link])
}

const faceId = () => {
  for (let attempt = 1; ; attempt++) {
    try {
      return simctl(['spawn', UDID, 'notifyutil', '-p', 'com.apple.BiometricKit_Sim.pearl.match'], 15000)
    } catch (error) {
      if (attempt === 2) throw error
    }
  }
}

const qrToPasteboard = () => {
  const screenshot = join(tmpdir(), 'invitation-qr.png')
  simctl(['io', UDID, 'screenshot', screenshot])
  const link = execFileSync('zbarimg', ['--raw', '-q', screenshot], { encoding: 'utf8', timeout: 30000 }).trim()
  if (!/^[a-z]+:\/\/\S+$/.test(link)) throw new Error(`the screen has no invitation QR code: ${link}`)
  for (let attempt = 1; ; attempt++) {
    try {
      execFileSync('xcrun', ['simctl', 'pbcopy', UDID], { input: link, timeout: 30000 })
      break
    } catch (error) {
      if (attempt === 5) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, attempt * 3000)
    }
  }
  return link
}

const readBody = async (req) => {
  let body = ''
  for await (const chunk of req) body += chunk
  return JSON.parse(body || '{}')
}

createServer(async (req, res) => {
  try {
    const route = { '/view': view, '/face-id': faceId, '/qr-to-pasteboard': qrToPasteboard }[req.url]
    if (req.method !== 'POST' || !route) throw new Error(`no route ${req.method} ${req.url}`)
    const output = route(await readBody(req))
    res.writeHead(200).end(output)
  } catch (error) {
    console.error(error)
    res.writeHead(400).end(String(error))
  }
}).listen(PORT, '127.0.0.1', () => console.log(`simulator helper on ${PORT}`))
