import { BaseRecord, JsonTransformer } from '@credo-ts/core'
import {
  DidCommBasicMessageRecord,
  DidCommMessage,
  DidCommMessageSender,
  getOutboundDidCommMessageContext,
} from '@credo-ts/didcomm'
import { DidCommActionMenuRecord, DidCommActionMenuRepository } from '@credo-ts/didcomm-action-menu'
import { DidCommMediaSharingRecord } from '@credo-ts/didcomm-media-sharing'
import {
  ActionExecutionStatus,
  AgentAction,
  AgentActionOptions,
  AgentActionType,
  OutboundMessageContextData,
  RetryAgentAction,
} from '@src/hooks/agent/actions/AgentAction'
import { AgentActionExecuter } from '@src/hooks/agent/actions/AgentActionExecuter'
import { updateChatEntry } from '@src/hooks/agent/chat/services'
import { ChatEntry, ChatEntryState } from '@src/model'
import { log, logError } from '@src/utils'
import queue, { Worker } from 'react-native-job-queue'
import AgentSingleton from './AgentSingleton'
import { MobileAgent } from './agent'
import { isMediatorDown } from './agent/reconnectMediator'
import RealmSingleton from './RealmSingleton'
import { MediatorEventTypes } from './transport/MediatorEventTypes'

// Hard ceilings enforced by `react-native-job-queue`. If the executer promise
// doesn't settle within these, the library rejects the job via Promise.race,
// preventing a stuck job from halting the (concurrency=1) queue indefinitely.
// The values are larger than the internal timeouts in `AgentActionExecuter` so
// those can fire first and produce cleaner errors.
const AGENT_ACTION_JOB_TIMEOUT_MS = 90_000
const RETRY_ACTION_JOB_TIMEOUT_MS = 60_000

// Per-retry hard ceiling around `DidCommMessageSender.sendMessage`. Without
// this, a hung outbound transport would block the queue until the process is
// killed (the library timeout above is the last-resort safety net).
const RETRY_SEND_MESSAGE_TIMEOUT_MS = 45_000

const withTimeout = <T>(promise: Promise<T>, ms: number, label: string): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      }
    )
  })

class ActionExecutionError extends Error {
  constructor(
    message: string,
    public readonly mediatorDown: boolean,
    public readonly outboundMessageContextData?: OutboundMessageContextData
  ) {
    super(message)
  }
}

export class AgentActionQueueSingleton {
  private static agentActionQueueInstance: AgentActionQueueSingleton
  private isConfigured = false
  private removeMediatorListener?: () => void

  static get instance() {
    if (!AgentActionQueueSingleton.agentActionQueueInstance) {
      AgentActionQueueSingleton.agentActionQueueInstance = new AgentActionQueueSingleton()
    }
    return AgentActionQueueSingleton.agentActionQueueInstance
  }

  configureQueue() {
    if (this.isConfigured) return
    const realm = RealmSingleton.instance.getRealm()
    if (!realm) throw new Error('Realm is not open yet. You must openRealmIfIsClosed first')
    const agent = AgentSingleton.instance.getMobileAgent()
    if (!agent?.isInitialized) {
      throw new Error('Agent is not initialized yet. You must setupMobileAgent and openAndInitMobileAgent first')
    }

    for (const worker in queue.registeredWorkers) {
      queue.removeWorker(worker)
    }

    queue.configure({
      concurrency: 1,
      // The queue does not poll on a timer. It waits this time one time before each job, and it stops
      // when no job is left. So a larger value does not save CPU, it only delays each message.
      updateInterval: 10,
    })
    const runner = new AgentActionExecuter()

    queue.addWorker(
      new Worker<AgentAction>(
        'AgentAction',
        async (payload: AgentAction) => {
          const result = await runner.execute({ agent, realm, action: payload })
          if (result.status === ActionExecutionStatus.Failed) {
            throw new ActionExecutionError(
              'Execution error',
              await isMediatorDown(agent),
              result.outboundMessageContextData
            )
          }
        },
        {
          onFailure: (job, error) => {
            if (error instanceof ActionExecutionError) {
              this.retry(agent, error, job.payload.attempts, job.payload)
            } else {
              logError(`AgentAction ${job.payload.type} failed unrecoverably: ${error}`)
            }
          },
        }
      )
    )

    const getAssociatedRecord = async (options: { recordType: string; recordId: string }) => {
      const { recordType, recordId } = options
      if (recordType === DidCommBasicMessageRecord.type) return agent.didcomm.basicMessages.getById(recordId)
      if (recordType === DidCommMediaSharingRecord.type) return agent.modules.media.findById(recordId)
      if (recordType === DidCommActionMenuRecord.type) {
        return agent.dependencyManager.resolve(DidCommActionMenuRepository).findById(agent.context, recordId)
      }
      return undefined
    }

    queue.addWorker(
      new Worker<RetryAgentAction>(
        'RetryAgentAction',
        async (payload: RetryAgentAction) => {
          if (!payload.outboundMessageContextData) {
            throw Error('No outbound message context data for this action')
          }

          const messageSender = agent.dependencyManager.resolve(DidCommMessageSender)

          const connectionRecord = payload.outboundMessageContextData.didcommConnectionId
            ? await agent.didcomm.connections.getById(payload.outboundMessageContextData.didcommConnectionId)
            : undefined

          try {
            log('sending retry message')

            let associatedRecord: BaseRecord | null | undefined
            if (payload.outboundMessageContextData.associatedRecord) {
              const { id: recordId, type: recordType } = payload.outboundMessageContextData.associatedRecord
              associatedRecord = await getAssociatedRecord({ recordId, recordType })
            }

            await withTimeout(
              messageSender.sendMessage(
                await getOutboundDidCommMessageContext(agent.context, {
                  message: JsonTransformer.fromJSON(payload.outboundMessageContextData.message, DidCommMessage),
                  associatedRecord: associatedRecord ?? undefined,
                  connectionRecord,
                })
              ),
              RETRY_SEND_MESSAGE_TIMEOUT_MS,
              'RetryAgentAction sendMessage'
            )
            const associatedChatEntryId = payload.outboundMessageContextData.associatedChatEntryId
            const chatEntry = associatedChatEntryId
              ? realm.objectForPrimaryKey(ChatEntry, associatedChatEntryId)
              : undefined
            // Message is submitted: update the associated chat entry to the corresponding state
            if (chatEntry && chatEntry.state === ChatEntryState.Created) {
              updateChatEntry(realm, { recordId: chatEntry.id, state: ChatEntryState.Submitted })
            }
          } catch (error) {
            logError(`error trying resending message: ${error}`)
            throw new ActionExecutionError(
              'Execution error',
              await isMediatorDown(agent),
              payload.outboundMessageContextData
            )
          }
        },
        {
          onFailure: (job, error) => {
            if (error instanceof ActionExecutionError) {
              this.retry(agent, error, job.payload.remainingAttempts)
            } else {
              logError(`RetryAgentAction failed unrecoverably: ${error}`)
            }
          },
        }
      )
    )
    const startQueue = () => {
      queue.start()
    }
    this.removeMediatorListener?.()
    agent.events.on(MediatorEventTypes.MediatorConnected, startQueue)
    this.removeMediatorListener = () => agent.events.off(MediatorEventTypes.MediatorConnected, startQueue)
    this.isConfigured = true
    // Kick the queue as soon as it is configured. `start()` is idempotent (it
    // no-ops if already active), so this protects against the provider's
    // network-gated effect racing with `setIsReady(true)` and never issuing a
    // `start()`.
    queue.start()
  }

  private retry(agent: MobileAgent, error: ActionExecutionError, attempts: number, action?: AgentAction) {
    const remainingAttempts = error.mediatorDown ? attempts : attempts - 1
    if (remainingAttempts < 1) {
      logError('retry message error. No more attempts left')
      return
    }

    logError(`message not sent, ${remainingAttempts} attempts left${error.mediatorDown ? ', mediator is down' : ''}`)
    // Synchronous enqueue: if we delay via setTimeout, the retry is
    // lost when the OS suspends/kills the process before it fires.
    if (action?.type === AgentActionType.SendUserProfile) {
      // A retry runs after the jobs queued meanwhile, so an old profile would replace a newer one
      queue.addJob<AgentAction>(
        'AgentAction',
        { ...action, attempts: remainingAttempts },
        { attempts: 0, timeout: AGENT_ACTION_JOB_TIMEOUT_MS, priority: 0 },
        false
      )
    } else {
      queue.addJob<RetryAgentAction>(
        'RetryAgentAction',
        { outboundMessageContextData: error.outboundMessageContextData, remainingAttempts } as RetryAgentAction,
        { attempts: 0, timeout: RETRY_ACTION_JOB_TIMEOUT_MS, priority: 0 },
        false
      )
    }
    if (error.mediatorDown) this.pauseUntilMediatorConnects(agent)
  }

  private async pauseUntilMediatorConnects(agent: MobileAgent) {
    queue.stop()
    // The mediator can connect between the failure and the stop, and its event is then already gone
    if (!(await isMediatorDown(agent))) queue.start()
  }

  getQueue() {
    return queue
  }

  /**
   * Drop the current configuration after agent/realm teardown (e.g. wallet
   * deletion). Stops the queue and removes workers so no stale closure keeps
   * references to the old agent/realm. Pending jobs are kept in the persistent
   * store: a subsequent `configureQueue()` will resume them against the new
   * agent instance.
   */
  reset() {
    this.removeMediatorListener?.()
    queue.stop()
    for (const worker of Object.keys(queue.registeredWorkers)) {
      queue.removeWorker(worker)
    }
    this.isConfigured = false
  }

  setIsConfigured(isConfigured: boolean) {
    this.isConfigured = isConfigured
  }

  /**
   * Diagnostic helper: returns the persisted job list. Useful from the
   * Developer panel to inspect stuck queues in production builds.
   */
  async getPendingJobs() {
    return queue.getJobs()
  }

  addJob(payload: AgentActionOptions, startQueue: boolean = true) {
    queue.addJob(
      'AgentAction',
      { ...payload, attempts: 4 },
      { attempts: 0, timeout: AGENT_ACTION_JOB_TIMEOUT_MS, priority: 0 },
      startQueue
    )
  }
}
