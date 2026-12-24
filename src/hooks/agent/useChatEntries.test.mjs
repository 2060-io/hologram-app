import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { after, afterEach, beforeEach, test } from 'node:test'
import Realm from 'realm'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const THREAD_ID = 'thread'

const chatEntrySchema = {
  name: 'ChatEntry',
  primaryKey: 'id',
  properties: { id: 'string', chatThreadId: 'string', state: 'string', createdAt: 'int' },
}

let realm

const mountChatEntries = () => {
  const slots = []
  const effects = []
  let cursor = 0
  let result

  const react = {
    useState: (initial) => {
      const slot = cursor++
      if (!(slot in slots)) slots[slot] = initial
      const setState = (value) => {
        slots[slot] = value
        render()
      }
      return [slots[slot], setState]
    },
    useRef: (initial) => {
      const slot = cursor++
      if (!(slot in slots)) slots[slot] = { current: initial }
      return slots[slot]
    },
    useEffect: (effect) => {
      const slot = cursor++
      if (!(slot in slots)) {
        slots[slot] = true
        effects.push(effect)
      }
    },
  }
  const modules = {
    react,
    '@src/model': {
      ChatEntry: 'ChatEntry',
      getChatEntryData: ({ id, state, createdAt }) => ({ id, state, createdAt }),
    },
    '../providers/RealmProvider': { useLocalRealm: () => ({ realm }) },
  }

  const source = readFileSync(new URL('./useChatEntries.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } })
  const hookModule = { exports: {} }
  new Function('require', 'exports', outputText)((name) => modules[name] ?? require(name), hookModule.exports)

  function render() {
    cursor = 0
    result = hookModule.exports.useChatEntries(THREAD_ID)
  }
  render()
  const unmounts = effects.map((effect) => effect())
  return { current: () => result, unmount: () => unmounts.forEach((unmount) => unmount?.()) }
}

const addEntry = (id, state, createdAt) =>
  realm.write(() => realm.create('ChatEntry', { id, chatThreadId: THREAD_ID, state, createdAt }))

const setState = (id, state) =>
  realm.write(() => {
    realm.objectForPrimaryKey('ChatEntry', id).state = state
  })

const deliverNotifications = () => new Promise((resolve) => setTimeout(resolve, 100))

const shownState = (hook, id) => hook.current().chatEntries.find((entry) => entry.id === id)?.state

beforeEach(() => {
  realm = new Realm({ inMemory: true, path: `chat-entries-${Date.now()}-${Math.random()}`, schema: [chatEntrySchema] })
})

afterEach(() => {
  realm.close()
})

after(() => Realm.shutdown())

test('a load requested by an earlier render keeps the submitted state', async () => {
  addEntry('received', 'received', 1)
  const hook = mountChatEntries()
  await deliverNotifications()
  addEntry('reply', 'created', 2)
  await deliverNotifications()
  assert.equal(shownState(hook, 'reply'), 'created')

  const { loadChatEntries } = hook.current()
  setState('reply', 'submitted')
  await deliverNotifications()
  assert.equal(shownState(hook, 'reply'), 'submitted')

  loadChatEntries()
  await deliverNotifications()
  assert.equal(shownState(hook, 'reply'), 'submitted')
  hook.unmount()
})

test('a load before the change notification keeps the submitted state', async () => {
  addEntry('received', 'received', 1)
  const hook = mountChatEntries()
  await deliverNotifications()
  addEntry('reply', 'created', 2)
  await deliverNotifications()

  setState('reply', 'submitted')
  hook.current().loadChatEntries()
  await deliverNotifications()
  assert.equal(shownState(hook, 'reply'), 'submitted')
  hook.unmount()
})

test('each load adds the next 50 messages, newest first', async () => {
  for (let i = 1; i <= 120; i++) addEntry(`message-${i}`, 'received', i)
  const hook = mountChatEntries()
  await deliverNotifications()

  for (const expected of [50, 100, 120]) {
    const ids = hook.current().chatEntries.map((entry) => entry.id)
    assert.deepEqual(
      ids,
      Array.from({ length: expected }, (_, i) => `message-${120 - i}`)
    )
    hook.current().loadChatEntries()
    await deliverNotifications()
  }
  hook.unmount()
})
