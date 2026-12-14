import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'

const PORT = 7777
const APP_IDS = new Set(['io.twentysixty.mobileagent.dev', 'io.twentysixty.mobileagent.st'])
const SAFE_TEXT = /^[\w .,!?-]{1,200}$/
const MEDIA = {
  jpg: { mime: 'image/jpeg', table: 'images' },
  png: { mime: 'image/png', table: 'images' },
  mp4: { mime: 'video/mp4', table: 'video' },
}
const APKS = ['dev.apk', 'staging.apk']
const AUDIO_START = /^.* player piid:(\d+) event:started/gm
const AUDIO_START_TIMEOUT_MS = 15000
const AUDIO_POLL_MS = 500
const NOTIFICATION_TIMEOUT_MS = 90000
const NOTIFICATION_POLL_MS = 2000
// Maestro closes a request after 5 minutes
const TAKE_TIMEOUT_MS = 240000
const TAKE_POLL_MS = 500

const adbShell = (args) => execFileSync('adb', ['shell', ...args], { encoding: 'utf8', timeout: 30000 })

const amStart = (args) => {
  const output = adbShell(['am', 'start', '-W', ...args])
  if (/^Error|Exception/m.test(output) || !/Status: ok/.test(output)) throw new Error(`am start failed: ${output}`)
  return output
}

const findMediaUri = (name) => {
  const media = MEDIA[name.split('.').pop()]
  if (!media) throw new Error(`unsupported media ${name}`)
  const uri = `content://media/external/${media.table}/media`
  const rows = adbShell(['content', 'query', '--uri', uri, '--projection', '_id:_display_name'])
  const id = rows
    .split('\n')
    .filter((row) => row.includes(`_display_name=${name}`))
    .map((row) => row.match(/_id=(\d+)/)?.[1])
    .filter(Boolean)
    .pop()
  if (!id) throw new Error(`no media named ${name} in ${uri}`)
  return { uri: `${uri}/${id}`, mime: media.mime }
}

const share = ({ appId, text, media }) => {
  if (!APP_IDS.has(appId)) throw new Error(`unknown app ${appId}`)
  let extras
  if (text !== undefined) {
    if (!SAFE_TEXT.test(text)) throw new Error(`text must match ${SAFE_TEXT}`)
    extras = ['-t', 'text/plain', '--es', 'android.intent.extra.TEXT', `'${text}'`]
  } else if (media !== undefined) {
    const { uri, mime } = findMediaUri(media)
    extras = ['-t', mime, '--eu', 'android.intent.extra.STREAM', uri]
  } else {
    throw new Error('text or media is required')
  }
  return amStart([
    '-a',
    'android.intent.action.SEND',
    ...extras,
    '-n',
    `${appId}/io.twentysixty.mobileagent.MainActivity`,
  ])
}

const view = ({ appId, link }) => {
  if (!APP_IDS.has(appId)) throw new Error(`unknown app ${appId}`)
  if (!/^[\w:/?=.&%-]+$/.test(link)) throw new Error('link has unsafe characters')
  return amStart(['-a', 'android.intent.action.VIEW', '-d', `'${link}'`, '-p', appId])
}

const install = ({ build }) => {
  const dir = { previous: 'e2e-apks-previous', current: 'e2e-apks' }[build]
  if (!dir) throw new Error(`unknown build ${build}`)
  if (build === 'previous') {
    for (const appId of APP_IDS) execFileSync('adb', ['uninstall', appId], { timeout: 60000 })
  }
  return APKS.map((apk) =>
    execFileSync('adb', ['install', '-r', `${dir}/${apk}`], { encoding: 'utf8', timeout: 120000 })
  ).join('')
}

const uidOf = (appId) => {
  if (!APP_IDS.has(appId)) throw new Error(`unknown app ${appId}`)
  const uid = adbShell(['cmd', 'package', 'list', 'packages', '-U', appId])
    .split('\n')
    .find((row) => row.startsWith(`package:${appId} uid:`))
    ?.match(/uid:(\d+)/)?.[1]
  if (!uid) throw new Error(`no uid for ${appId}`)
  return uid
}

// AudioService keeps only its last 100 player events
const audioStarts = (uid) => {
  const dump = adbShell(['dumpsys', 'audio'])
  return [...dump.matchAll(AUDIO_START)]
    .filter(([, piid]) => dump.includes(`new player piid:${piid} uid/pid:${uid}/`))
    .map(([event]) => event)
}

const audioStartsWhenArmed = new Map()

const audioArm = ({ appId }) => {
  audioStartsWhenArmed.set(appId, audioStarts(uidOf(appId)))
  return `armed for ${appId}`
}

const audioPlayed = async ({ appId }) => {
  const uid = uidOf(appId)
  const before = audioStartsWhenArmed.get(appId)
  if (!before) throw new Error(`audio-arm was not called for ${appId}`)
  const deadline = Date.now() + AUDIO_START_TIMEOUT_MS
  while (Date.now() < deadline) {
    const start = audioStarts(uid).find((event) => !before.includes(event))
    if (start) return start
    await sleep(AUDIO_POLL_MS)
  }
  throw new Error(`${appId} started no audio player in ${AUDIO_START_TIMEOUT_MS / 1000} s`)
}

const notification = async ({ appId, text }) => {
  if (!APP_IDS.has(appId)) throw new Error(`unknown app ${appId}`)
  const deadline = Date.now() + NOTIFICATION_TIMEOUT_MS
  while (Date.now() < deadline) {
    const records = adbShell(['dumpsys', 'notification', '--noredact']).split('NotificationRecord(')
    if (records.some((record) => record.includes(`pkg=${appId} `) && record.includes(text))) {
      adbShell(['cmd', 'statusbar', 'expand-notifications'])
      return `${appId} shows ${text}`
    }
    await sleep(NOTIFICATION_POLL_MS)
  }
  throw new Error(`${appId} shows no notification with "${text}" after ${NOTIFICATION_TIMEOUT_MS / 1000} s`)
}

const shared = new Map()

const put = ({ key, value }) => {
  shared.set(key, value)
  return `put ${key}`
}

const take = async ({ key }) => {
  const deadline = Date.now() + TAKE_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (shared.has(key)) return shared.get(key)
    await sleep(TAKE_POLL_MS)
  }
  throw new Error(`the other device did not put ${key} in ${TAKE_TIMEOUT_MS / 1000} s`)
}

const readBody = async (req) => {
  let body = ''
  for await (const chunk of req) body += chunk
  return JSON.parse(body || '{}')
}

createServer(async (req, res) => {
  try {
    const route = {
      '/share': share,
      '/view': view,
      '/install': install,
      '/audio-arm': audioArm,
      '/audio-played': audioPlayed,
      '/notification': notification,
      '/put': put,
      '/take': take,
    }[req.url]
    if (req.method !== 'POST' || !route) throw new Error(`no route ${req.method} ${req.url}`)
    const output = await route(await readBody(req))
    res.writeHead(200).end(output)
  } catch (error) {
    console.error(error)
    res.writeHead(400).end(String(error))
  }
}).listen(PORT, '127.0.0.1', () => console.log(`adb helper on ${PORT}`))
