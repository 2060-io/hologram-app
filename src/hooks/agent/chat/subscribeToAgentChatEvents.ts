import { RecordUpdatedEvent, RepositoryEventTypes, tryParseDid } from '@credo-ts/core'
import {
  DidCommBasicMessage,
  DidCommBasicMessageV2,
  DidCommConnectionRecord,
  DidCommConnectionType,
  DidCommCredentialEventTypes,
  DidCommCredentialState,
  DidCommCredentialStateChangedEvent,
  DidCommEventTypes,
  DidCommMessage,
  DidCommMessageProcessedEvent,
  DidCommMessageSentEvent,
  DidCommOutOfBandInvitation,
  DidCommOutOfBandInvitationV2,
  DidCommOutOfBandState,
  DidCommProofEventTypes,
  DidCommProofState,
  DidCommProofStateChangedEvent,
  DidCommProposeCredentialV2Message,
  DidCommProposePresentationV2Message,
  OutboundMessageSendStatus,
  parseMessageType,
} from '@credo-ts/didcomm'
import { CallOfferMessage } from '@credo-ts/didcomm-calls'
import {
  DidCommMediaSharingEventTypes,
  DidCommMediaSharingRecord,
  DidCommMediaSharingState,
  DidCommMediaSharingStateChangedEvent,
  DidCommShareMediaMessage,
} from '@credo-ts/didcomm-media-sharing'
import { MrzDataRequestMessage } from '@credo-ts/didcomm-mrtd'
import { DidCommAnswerMessage, DidCommQuestionMessage } from '@credo-ts/didcomm-question-answer'
import { DidCommMessageReactionsReceivedEvent, DidCommReactionsEventTypes } from '@credo-ts/didcomm-reactions'
import {
  DidCommMessageReceipt,
  DidCommMessageReceiptOptions,
  MessageReceiptsReceivedEvent,
  MessageState,
  ReceiptsEventTypes,
} from '@credo-ts/didcomm-receipts'
import { DidCommConnectionProfileUpdatedEvent, DidCommProfileEventTypes } from '@credo-ts/didcomm-user-profile'
import { ChatEntryRole, ChatEntryState, ChatEntryType, InvitationMetadata } from '@src/model'
import { InvitationState } from '@src/model/InvitationState'
import { AgentActionQueueSingleton } from '@src/services/AgentActionQueueSingleton'
import AgentSingleton from '@src/services/AgentSingleton'
import { MobileAgent } from '@src/services/agent'
import { OutOfBandInvitationEvent, OutOfBandInvitationEventTypes } from '@src/services/agent/oob/OutOfBandEvents'
import { log } from '@src/utils'
import {
  getConnectionDisplayName,
  getConnectionDisplayPicture,
  setLastTimeProfileReceived,
  supportsMessageReceipts,
} from '@src/utils/connectionUtils'
import Realm from 'realm'
import { AgentActionType } from '../actions/AgentAction'
import { SendReceiptsParameters } from '../actions/types'
import { DidCommMessageDirection } from './DidCommMessageDirection'
import { handleCallMessages, handleMrtdMessages } from './messageHandlers'
import {
  handleBasicMessageRecordChanges,
  handleCredentialExchangeRecordChanges,
  handleProofExchangeRecordChanges,
  handleQuestionAnswerRecordChanges,
} from './recordChangeHandlers'
import { handleMediaSharingRecordChanges } from './recordChangeHandlers/handleMediaSharingRecordChanges'
import {
  addReceiptToRelatedEntries,
  createChatEntry,
  findAllByAssociatedMessageId,
  findAllByAssociatedRecordId,
  updateChatEntry,
} from './services/ChatEntryService'
import { addUnread, findChatThread, findOrCreateChatThread, updateThread } from './services/ChatThreadService'

let getActiveChatThreadId: () => string | undefined

/**
 * Subscribes to agent chat-related events and sets up corresponding event listeners
 * to handle chat entries and thread updates, message processing, media sharing, receipts,
 * reactions, and invitations.
 * This function ensures that only one subscription is active at a time and provides a cleanup function
 * to remove all event listeners when no longer needed.
 * @param agent - The mobile agent instance used for event subscriptions and data fetching.
 * @param realm - The Realm database instance for chat data persistence and updates.
 * @param forceRefreshFunctionReference - If true, sets the active chat thread ID getter to the provided
 *  function
 * @param receivedGetActiveChatThreadId - A function that returns the currently active chat thread ID,
 * or undefined if none is active.
 * @returns A cleanup function that, when called, unsubscribes all event
 * listeners registered by this function.
 */
export function subscribeToAgentChatEvents(
  agent: MobileAgent,
  realm: Realm,
  forceRefreshFunctionReference: boolean,
  receivedGetActiveChatThreadId: () => string | undefined
) {
  getActiveChatThreadId = forceRefreshFunctionReference ? receivedGetActiveChatThreadId : () => undefined
  const mobileAgentInstance = AgentSingleton.instance
  if (mobileAgentInstance.getIsAppSubscribedToChatEvents()) {
    log('From main flow App is already subscribed to agent chat events')
    return
  }
  mobileAgentInstance.setAppIsSubscribedChatToEvents(true)

  const connectionProfileListener = async (event: DidCommConnectionProfileUpdatedEvent) => {
    const { connection } = event.payload
    setLastTimeProfileReceived(connection, agent.context)
    const thread = findChatThread(realm, connection)
    if (thread) {
      updateThread(realm, thread.id, {
        topic: getConnectionDisplayName(connection),
        picture: getConnectionDisplayPicture(connection),
      })
    }
  }

  const messageEventsListener = async (options: {
    message: DidCommMessage
    direction: DidCommMessageDirection
    connection?: DidCommConnectionRecord
    receivedAt?: Date
  }) => {
    const { message, direction, connection, receivedAt } = options
    const messageType = parseMessageType(message.type)
    if (messageType.protocolName === DidCommBasicMessage.type.protocolName) {
      const record = await agent.didcomm.basicMessages.getByThreadId(message.threadId)
      await handleBasicMessageRecordChanges({
        agent,
        realm,
        record,
        activeChatThreadId: getActiveChatThreadId(),
        receivedAt,
      })
    }

    if (messageType.protocolName === DidCommShareMediaMessage.type.protocolName) {
      const record = await agent.modules.media.findByThreadId(message.threadId)
      if (!record) return
      await handleMediaSharingRecordChanges({
        agent,
        realm,
        record,
        activeChatThreadId: getActiveChatThreadId(),
        receivedAt,
      })
    }

    if (messageType.protocolName === DidCommQuestionMessage.type.protocolName) {
      const [record] = await agent.modules.questionAnswer.findAllByQuery({ threadId: message.threadId })
      if (!record) return
      await handleQuestionAnswerRecordChanges({
        agent,
        realm,
        record,
        activeChatThreadId: getActiveChatThreadId(),
        receivedAt,
      })
    }

    if (messageType.protocolName === DidCommProposeCredentialV2Message.type.protocolName) {
      // The same offer can come again on a new connection: more than one record then has this thread id
      const [record] = await agent.didcomm.credentials.findAllByQuery({
        threadId: message.threadId,
        ...(connection && { connectionId: connection.id }),
      })
      if (!record) return
      await handleCredentialExchangeRecordChanges({
        agent,
        realm,
        record,
        activeChatThreadId: getActiveChatThreadId(),
        receivedAt,
        message,
      })
    }

    if (messageType.protocolName === DidCommProposePresentationV2Message.type.protocolName) {
      const [record] = await agent.didcomm.proofs.findAllByQuery({
        threadId: message.threadId,
        ...(connection && { connectionId: connection.id }),
      })
      if (!record) return
      await handleProofExchangeRecordChanges({
        agent,
        realm,
        record,
        activeChatThreadId: getActiveChatThreadId(),
        receivedAt,
      })
    }

    if (messageType.protocolName === CallOfferMessage.type.protocolName) {
      handleCallMessages({
        realm,
        connection,
        activeChatThreadId: getActiveChatThreadId(),
        receivedAt,
        message,
        direction,
      })
    }
    if (messageType.protocolName === MrzDataRequestMessage.type.protocolName && connection) {
      handleMrtdMessages({
        realm,
        connection,
        activeChatThreadId: getActiveChatThreadId(),
        receivedAt,
        message,
        direction,
      })
    }
  }

  const agentMessageSentEventListener = async (data: DidCommMessageSentEvent) => {
    const outboundMessage = data.payload.message
    const status = data.payload.status
    const associatedRecord = outboundMessage.associatedRecord

    if ([OutboundMessageSendStatus.SentToSession, OutboundMessageSendStatus.SentToTransport].includes(status)) {
      await messageEventsListener({
        message: outboundMessage.message,
        direction: 'outbound',
        connection: data.payload.message.connection,
      })

      if (associatedRecord) {
        const entries = findAllByAssociatedRecordId(realm, associatedRecord.id)
        for (const entry of entries) {
          if (entry && entry.state === ChatEntryState.Created) {
            // Associate chat entry with the outbound message
            updateChatEntry(realm, {
              recordId: entry.id,
              state: ChatEntryState.Created,
              associatedMessageId: outboundMessage.message.id,
            })
          }
        }
      }
    }
  }

  // TODO: Use a dedicated method in chatEntryService for this, in order to set multiple entries
  // in a single write operation
  const messageReceiptsReceivedListener = async (data: MessageReceiptsReceivedEvent) => {
    const receipts = data.payload.receipts
    for (const receipt of receipts) {
      addReceiptToRelatedEntries(realm, receipt)
    }
  }

  const messageReactionsReceivedListener = async (data: DidCommMessageReactionsReceivedEvent) => {
    const reactions = data.payload.reactions

    realm.write(() => {
      for (const reaction of reactions) {
        const relatedEntries = findAllByAssociatedMessageId(realm, reaction.messageId)
        for (const entry of relatedEntries) {
          const entryReactions = entry.reactions ? entry.reactions : []

          const reactionIndex = entryReactions.findIndex(
            (item) => item.role === ChatEntryRole.Receiver && item.emoji === reaction.emoji
          )

          if (reaction.action === 'react' && reactionIndex === -1) {
            entryReactions.push({ emoji: reaction.emoji, role: ChatEntryRole.Receiver })
          }
          if (reaction.action === 'unreact' && reactionIndex !== -1) {
            entryReactions.splice(reactionIndex, 1)
          }
          entry.reactions = entryReactions
          entry.updatedAt = new Date().getTime()
        }
      }
    })
  }

  const agentMessageProcessedListener = async (data: DidCommMessageProcessedEvent) => {
    if (!data.payload.handled) return
    const connection = data.payload.connection
    const receivedAt = data.payload.receivedAt

    // Ignore any message coming directly from mediator
    if (connection?.connectionTypes.includes(DidCommConnectionType.Mediator)) return

    await messageEventsListener({
      message: data.payload.message,
      direction: 'inbound',
      connection,
      receivedAt,
    })

    if (connection && supportsMessageReceipts(connection)) {
      const validMessagesTypesForReceipts = [
        DidCommQuestionMessage.type.messageTypeUri,
        DidCommAnswerMessage.type.messageTypeUri,
        DidCommBasicMessage.type.messageTypeUri,
        DidCommBasicMessageV2.type.messageTypeUri,
        DidCommShareMediaMessage.type.messageTypeUri,
        DidCommOutOfBandInvitation.type.messageTypeUri,
        DidCommOutOfBandInvitationV2.type.messageTypeUri,
        DidCommProposePresentationV2Message.type.messageTypeUri,
      ]
      if (validMessagesTypesForReceipts.includes(data.payload.message.type)) {
        // Find associated thread and see if it's the active one
        const thread = findChatThread(realm, connection)

        // If message is part of current active chat thread, send it as viewed directly
        const state = thread.id === getActiveChatThreadId() ? MessageState.Viewed : MessageState.Received

        // TODO: Add to a queue and send receipts in a batch
        const receipt: DidCommMessageReceiptOptions = {
          messageId: data.payload.message.id,
          state,
          timestamp: new Date(),
        }
        addReceiptToRelatedEntries(realm, receipt as DidCommMessageReceipt)
        const parameters: SendReceiptsParameters = {
          connectionId: connection.id,
          receipts: [receipt],
        }
        AgentActionQueueSingleton.instance.addJob({ type: AgentActionType.SendReceipts, parameters })
      }
    }
  }

  const oobListener = async (event: OutOfBandInvitationEvent) => {
    if (event.payload.action === 'Unsupported') {
      const { connection, invitation, did, didcommVersions, messageId } = event.payload
      if (!connection) return
      const thread = findOrCreateChatThread(realm, connection)
      createChatEntry(realm, {
        associatedRecordId: '',
        chatThreadId: thread.id,
        type: ChatEntryType.Invitation,
        role: ChatEntryRole.Receiver,
        state: ChatEntryState.Received,
        metadata: {
          state: InvitationState.Unsupported,
          label: invitation.label ?? 'Unlabeled',
          did,
          didcommVersions: didcommVersions.join(','),
        },
        createdAt: new Date().getTime(),
        associatedMessageId: messageId,
      })
      if (thread.id !== getActiveChatThreadId()) {
        addUnread(realm, thread.id, 1)
      }
      return
    }

    const outOfBandRecord = event.payload.outOfBandRecord
    const action = event.payload.action

    // When an invitation is accepted, we need to update any associated chat entry, regardless
    // of the chat thread it belongs to
    if (action === 'Accepted' || action === 'Refused') {
      // Find Invitation entry associated to this record and mark it as replied
      const invitationEntries = findAllByAssociatedRecordId(realm, outOfBandRecord.id, ChatEntryType.Invitation)

      for (const invitationEntry of invitationEntries) {
        // only update those entries that are not already marked as "replied"
        if (invitationEntry.metadata?.state === InvitationState.Received) {
          updateChatEntry(realm, {
            recordId: invitationEntry.id,
            state: ChatEntryState.Viewed,
            metadata: {
              ...invitationEntry.metadata,
              state: action === 'Accepted' ? InvitationState.Accepted : InvitationState.Refused,
            },
          })
        }
      }

      // We can safely do an early return now, as threads will not be affected by this action
      return
    }

    // Find associated thread according to the connection id. If not found, create it
    const connection = event.payload.connection
    if (!connection) return

    const thread = findOrCreateChatThread(realm, connection)
    if (action === 'Received') {
      const { label, imageUrl, invitationDids, id } = outOfBandRecord.outOfBandInvitation
      const did = tryParseDid(id) ? id : invitationDids[0]
      const [existingConnection] = await agent.didcomm.connections.findByInvitationDid(did)
      const metadata: InvitationMetadata =
        outOfBandRecord.state === DidCommOutOfBandState.Done
          ? {
              state: InvitationState.AlreadyConnected,
              label: existingConnection ? getConnectionDisplayName(existingConnection) : (label ?? 'Unlabeled'),
              imageUrl: existingConnection ? getConnectionDisplayPicture(existingConnection) : imageUrl,
              did,
            }
          : {
              state: InvitationState.Received,
              label: label ?? 'Unlabeled', // TODO: Handle properly when label is not set
              imageUrl,
              did,
            }

      // No await between this check and createChatEntry, or a concurrent Received event for the same message passes it too
      if (event.payload.messageId && findAllByAssociatedMessageId(realm, event.payload.messageId).length) return

      // New Invitation Received ChatEntry
      createChatEntry(realm, {
        associatedRecordId: outOfBandRecord.id,
        chatThreadId: thread.id,
        type: ChatEntryType.Invitation,
        role: ChatEntryRole.Receiver,
        state: ChatEntryState.Received,
        metadata,
        createdAt: new Date().getTime(),
        associatedMessageId: event.payload.messageId,
      })
      if (thread.id !== getActiveChatThreadId()) {
        addUnread(realm, thread.id, 1)
      }
    }
  }

  // We'll handle the particular case of Media created to react immediately to it (TODO: remove as soon as
  //  we implement AgentActions)
  const mediaSharingCreationEventListener = async (data: DidCommMediaSharingStateChangedEvent) => {
    const record = data.payload.mediaSharingRecord
    if (record.state === DidCommMediaSharingState.Init) {
      await handleMediaSharingRecordChanges({
        agent,
        realm,
        record,
        activeChatThreadId: getActiveChatThreadId(),
      })
    }
  }
  // A thread keeps the name its connection had when it was created, which is the DID until a label arrives
  const connectionUpdatedListener = (data: RecordUpdatedEvent<DidCommConnectionRecord>) => {
    const connection = data.payload.record
    if (connection?.type !== DidCommConnectionRecord.type) return
    const thread = findChatThread(realm, connection)
    if (!thread?.topic || !tryParseDid(thread.topic)) return
    const topic = getConnectionDisplayName(connection)
    if (topic === thread.topic) return
    updateThread(realm, thread.id, { topic, picture: getConnectionDisplayPicture(connection) })
  }

  const mediaSharingMetadataUpdateListener = async (data: RecordUpdatedEvent<DidCommMediaSharingRecord>) => {
    const record = data.payload.record
    if (record?.type !== DidCommMediaSharingRecord.type) return
    await handleMediaSharingRecordChanges({
      agent,
      realm,
      record,
      activeChatThreadId: getActiveChatThreadId(),
    })
  }

  const proofStateChangedListener = async (event: DidCommProofStateChangedEvent) => {
    const record = event.payload.proofRecord
    if (record.state !== DidCommProofState.Declined && record.state !== DidCommProofState.Abandoned) return
    await handleProofExchangeRecordChanges({
      agent,
      realm,
      record,
      activeChatThreadId: getActiveChatThreadId(),
    })
  }

  // DidCommMessageProcessed for the issued credential only fires once the ack is sent, so a failed ack would skip it
  const credentialStateChangedListener = async (event: DidCommCredentialStateChangedEvent) => {
    const record = event.payload.credentialExchangeRecord
    if (record.state !== DidCommCredentialState.Done) return
    const message = await agent.didcomm.credentials.findCredentialMessage(record.id)
    if (!message) return
    await handleCredentialExchangeRecordChanges({
      agent,
      realm,
      record,
      activeChatThreadId: getActiveChatThreadId(),
      message,
    })
  }

  agent.events.on(RepositoryEventTypes.RecordUpdated, mediaSharingMetadataUpdateListener)
  agent.events.on(RepositoryEventTypes.RecordUpdated, connectionUpdatedListener)
  agent.events.on(DidCommMediaSharingEventTypes.StateChanged, mediaSharingCreationEventListener)
  agent.events.on(DidCommEventTypes.DidCommMessageSent, agentMessageSentEventListener)
  agent.events.on(ReceiptsEventTypes.MessageReceiptsReceived, messageReceiptsReceivedListener)
  agent.events.on(DidCommReactionsEventTypes.DidCommMessageReactionsReceived, messageReactionsReceivedListener)
  agent.events.on(DidCommEventTypes.DidCommMessageProcessed, agentMessageProcessedListener)
  agent.events.on(OutOfBandInvitationEventTypes.OutOfBandInvitationEvent, oobListener)
  agent.events.on(DidCommProfileEventTypes.ConnectionProfileUpdated, connectionProfileListener)
  agent.events.on(DidCommProofEventTypes.ProofStateChanged, proofStateChangedListener)
  agent.events.on(DidCommCredentialEventTypes.DidCommCredentialStateChanged, credentialStateChangedListener)

  return () => {
    agent.events.off(RepositoryEventTypes.RecordUpdated, mediaSharingMetadataUpdateListener)
    agent.events.off(RepositoryEventTypes.RecordUpdated, connectionUpdatedListener)
    agent.events.off(DidCommMediaSharingEventTypes.StateChanged, mediaSharingCreationEventListener)
    agent.events.off(DidCommEventTypes.DidCommMessageSent, agentMessageSentEventListener)
    agent.events.off(ReceiptsEventTypes.MessageReceiptsReceived, messageReceiptsReceivedListener)
    agent.events.off(DidCommReactionsEventTypes.DidCommMessageReactionsReceived, messageReactionsReceivedListener)
    agent.events.off(DidCommEventTypes.DidCommMessageProcessed, agentMessageProcessedListener)
    agent.events.off(OutOfBandInvitationEventTypes.OutOfBandInvitationEvent, oobListener)
    agent.events.off(DidCommProfileEventTypes.ConnectionProfileUpdated, connectionProfileListener)
    agent.events.off(DidCommProofEventTypes.ProofStateChanged, proofStateChangedListener)
    agent.events.off(DidCommCredentialEventTypes.DidCommCredentialStateChanged, credentialStateChangedListener)
  }
}
