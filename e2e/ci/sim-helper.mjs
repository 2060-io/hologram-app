import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'

const PORT = 7777
const UDID = process.env.UDID
const APP_IDS = new Set(['io.2060.mobileagent.dev', 'io.2060.mobileagent.st'])

if (!UDID) throw new Error('UDID is required')

const simctl = (args) => execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8', timeout: 30000 })

const view = ({ appId, link }) => {
  if (!APP_IDS.has(appId)) throw new Error(`unknown app ${appId}`)
  if (!/^[\w:/?=.&%-]+$/.test(link)) throw new Error('link has unsafe characters')
  return simctl(['openurl', UDID, link])
}

const faceId = () => simctl(['spawn', UDID, 'notifyutil', '-p', 'com.apple.BiometricKit_Sim.pearl.match'])

const READ_HOST_URL = `ObjC.import('AppKit'); const pb = $.NSPasteboard.generalPasteboard;
const value = pb.stringForType('public.url').js || pb.stringForType('public.utf8-plain-text').js; value || ''`

// The share sheet copies a URL item, and an iOS text field only offers Paste for plain text
const pasteboardAsText = () => {
  try {
    console.log(simctl(['pbinfo', UDID]))
  } catch (error) {
    console.error(`pbinfo: ${error}`)
  }
  simctl(['pbsync', UDID, 'host'])
  const link = execFileSync('osascript', ['-l', 'JavaScript', '-e', READ_HOST_URL], { encoding: 'utf8', timeout: 30000 }).trim()
  if (!link) throw new Error('the simulator pasteboard has no URL or text')
  execFileSync('xcrun', ['simctl', 'pbcopy', UDID], { input: link, timeout: 30000 })
  return link
}

const readBody = async (req) => {
  let body = ''
  for await (const chunk of req) body += chunk
  return JSON.parse(body || '{}')
}

createServer(async (req, res) => {
  try {
    const route = { '/view': view, '/face-id': faceId, '/pasteboard-as-text': pasteboardAsText }[req.url]
    if (req.method !== 'POST' || !route) throw new Error(`no route ${req.method} ${req.url}`)
    const output = route(await readBody(req))
    res.writeHead(200).end(output)
  } catch (error) {
    console.error(error)
    res.writeHead(400).end(String(error))
  }
}).listen(PORT, '127.0.0.1', () => console.log(`simulator helper on ${PORT}`))
