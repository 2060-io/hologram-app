import { AgentContext, EventEmitter, isDid, tryParseDid, utils } from '@credo-ts/core'
import {
  CreateOutOfBandInvitationConfig,
  DidCommConnectionRecord,
  DidCommConnectionRepository,
  DidCommConnectionService,
  DidCommConnectionsApi,
  DidCommCredentialEventTypes,
  DidCommCredentialState,
  DidCommCredentialStateChangedEvent,
  DidCommDocumentService,
  DidCommHandshakeProtocol,
  DidCommMediationRecipientApi,
  DidCommModuleConfig,
  DidCommOfferCredentialV2Message,
  DidCommOutOfBandApi,
  DidCommOutOfBandInvitation,
  DidCommOutOfBandInvitationV2,
  DidCommOutOfBandRecord,
  DidCommOutOfBandRepository,
  DidCommOutOfBandState,
  DidCommProofEventTypes,
  DidCommProofState,
  DidCommProofStateChangedEvent,
  DidCommProposePresentationV2Message,
  DidCommRequestPresentationV2Message,
  DidCommRouting,
  DidCommRoutingService,
  DidCommTrustPingEventTypes,
  DidCommVersion,
  parseMessageType,
  supportsIncomingMessageType,
  TrustPingResponseReceivedEvent,
} from '@credo-ts/didcomm'
import { log, logError, logWarn } from '@src/utils'
import {
  deletePendingConnection,
  findExistingConnection,
  getConnectionDisplayName,
  isService,
} from '@src/utils/connectionUtils'
import { toast } from '@src/utils/toast'
import { t } from 'i18next'
import { filter, first, firstValueFrom, merge, timeout } from 'rxjs'
import { getInCacheServiceInfo } from '../cache'
import { MobileAgent } from '../MobileAgent'
import { OutOfBandInvitationEvent, OutOfBandInvitationEventTypes } from './OutOfBandEvents'

/**
 * The DID of an invitation advertises only DIDComm versions that this agent does not support.
 */
export class UnsupportedDidcommVersionError extends Error {
  public constructor(
    public readonly did: string,
    public readonly didcommVersions: DidCommVersion[]
  ) {
    super(t('invitation.errorUnsupportedDidcommVersion'))
  }
}

/**
 * Selects the DIDComm version for a connection to a public DID, as Credo does for an implicit invitation:
 * v2 when the DID document and this agent both support it, otherwise v1.
 */
const selectDidcommVersion = async (agentContext: AgentContext, did: string) => {
  const { versions } = await agentContext.dependencyManager
    .resolve(DidCommDocumentService)
    .getSupportedDidCommVersionsFromDidDoc(agentContext, did)
  const agentVersions = agentContext.dependencyManager.resolve(DidCommModuleConfig).didcommVersions
  const supported = versions.filter((version) => agentVersions.includes(version))
  if (!supported.length) throw new UnsupportedDidcommVersionError(did, versions)
  return supported.includes('v2') ? 'v2' : 'v1'
}

export enum DidcommInvitationType {
  ConnectionRequest = 'connection-request',
  PresentationRequest = 'presentation-request',
  CredentialOffer = 'credential-offer',
  CredentialPresentation = 'credential-presentation',
}

/**
 * Gets the out of band record and connection associated to a given invitation. In case no
 * existing connection or out of band record are found, it will create a new one, in order to
 * let the invitation be accepted through a call to acceptInvitation
 *
 * @param agentContext
 * @param options
 * @returns
 */
export const getOutOfBandRecord = async (
  agentContext: AgentContext,
  options: {
    invitation: DidCommOutOfBandInvitation
  }
): Promise<{ outOfBandRecord: DidCommOutOfBandRecord; existingConnection?: DidCommConnectionRecord }> => {
  const { invitation } = options

  const outOfBandApi = agentContext.dependencyManager.resolve(DidCommOutOfBandApi)

  // Check that this is not an invitation created by us
  const ownInvitationRecord = await outOfBandApi.findByCreatedInvitationId(invitation.id)
  if (ownInvitationRecord) {
    throw new Error(t('invitation.errorConnectToSelf'))
  }
  // Check if there is a connection whose did is associated to the same id from the invitation. The invitation
  // still gets its own out-of-band record: the service learns of the scan when the wallet accepts the
  // invitation on that connection ([VSA-DC-OOB-3]), so the record must exist for acceptInvitation.
  const existingConnection = await findExistingConnection(agentContext, invitation)

  // We check if OOB Record with the same invitation ID exists and return it if that's the case
  const existingOobRecord = await outOfBandApi.findByReceivedInvitationId(invitation.id)
  if (existingOobRecord) return { outOfBandRecord: existingOobRecord, existingConnection }

  // Special case: public DID invitation (e.g. forward connection): replace invitation id with
  // the did given on pthid
  const { outOfBandRecord } =
    invitation.thread?.parentThreadId && isDid(invitation.thread.parentThreadId)
      ? await outOfBandApi.receiveImplicitInvitation({
          did: invitation.thread.parentThreadId,
          didCommVersion: await selectDidcommVersion(agentContext, invitation.thread.parentThreadId),
          label: invitation.label ?? '',
          autoAcceptInvitation: false,
          autoAcceptConnection: false,
        })
      : await outOfBandApi.receiveInvitation(invitation, {
          label: '',
          autoAcceptInvitation: false,
          autoAcceptConnection: false,
          reuseConnection: true,
        })

  return { outOfBandRecord, existingConnection }
}

type ProcessInvitationResult =
  | {
      success: true
      recordId: string
      existingConnectionId?: string
      invitationType: DidcommInvitationType
    }
  | {
      success: false
      error: string
    }
/**
 * Process an implicit OOB invitation expressed as a public DID. Delegates to Credo's
 * receiveImplicitInvitation, which resolves the DID Doc and picks the highest mutually
 * supported DIDComm version (v2 if both sides support it, otherwise v1). Used when the
 * scanned input is a bare `did:` URI rather than a full OOB invitation, and for a forwarded invitation that
 * the agent could not accept before it supported the DIDComm version of the service.
 */
export const processImplicitInvitation = async (
  agent: MobileAgent,
  did: string,
  alias?: string
): Promise<ProcessInvitationResult> => {
  try {
    const existingConnections = await agent.didcomm.connections.findByInvitationDid(did)
    if (existingConnections.length > 1) {
      logWarn(`Multiple connections found related to invitation DID ${did}`)
    }
    const existingConnection = existingConnections[0]

    if (existingConnection?.outOfBandId) {
      const existingOobRecord = await agent.didcomm.oob.findById(existingConnection.outOfBandId)
      if (existingOobRecord) {
        return {
          success: true,
          invitationType: DidcommInvitationType.ConnectionRequest,
          existingConnectionId: existingConnection.id,
          recordId: existingOobRecord.id,
        }
      }
    }

    const { outOfBandRecord } = await agent.didcomm.oob.receiveImplicitInvitation({
      did,
      label: 'DID Invitation',
      // Credo takes the label of a v1 implicit invitation from the alias
      alias,
      autoAcceptInvitation: false,
      autoAcceptConnection: false,
    })

    return {
      success: true,
      invitationType: DidcommInvitationType.ConnectionRequest,
      existingConnectionId: existingConnection?.id,
      recordId: outOfBandRecord.id,
    }
  } catch (error) {
    return {
      success: false,
      error: (error as Error).message,
    }
  }
}

const ATTACHED_REQUEST_TIMEOUT_MS = 30 * 1000

export const acceptInvitationAndWaitForRequest = async (
  agent: MobileAgent,
  invitation: DidCommOutOfBandInvitation,
  outOfBandRecord: DidCommOutOfBandRecord,
  existingConnection?: DidCommConnectionRecord,
  label?: string
): Promise<ProcessInvitationResult> => {
  let connectionId: string | undefined

  const credentialOffer = agent.events
    .observable<DidCommCredentialStateChangedEvent>(DidCommCredentialEventTypes.DidCommCredentialStateChanged)
    .pipe(
      filter((event) => event.payload.credentialExchangeRecord.state === DidCommCredentialState.OfferReceived),
      filter((event) =>
        connectionId
          ? event.payload.credentialExchangeRecord.connectionId === connectionId
          : event.payload.credentialExchangeRecord.parentThreadId === invitation.id
      )
    )

  const proofRequest = agent.events
    .observable<DidCommProofStateChangedEvent>(DidCommProofEventTypes.ProofStateChanged)
    .pipe(
      filter((event) =>
        [DidCommProofState.RequestReceived, DidCommProofState.ProposalReceived].includes(
          event.payload.proofRecord.state
        )
      ),
      filter((event) =>
        connectionId
          ? event.payload.proofRecord.connectionId === connectionId
          : event.payload.proofRecord.parentThreadId === invitation.id
      )
    )

  const eventPromise = firstValueFrom(
    merge(credentialOffer, proofRequest).pipe(first(), timeout(ATTACHED_REQUEST_TIMEOUT_MS))
  )
  eventPromise.catch(() => undefined)
  const { connectionRecord } = await acceptInvitation(agent.context, {
    outOfBandId: outOfBandRecord.id,
    label,
    timeoutMs: ATTACHED_REQUEST_TIMEOUT_MS,
  })
  connectionId = connectionRecord?.id
  const isConnectionService = connectionRecord ? isService(connectionRecord) : false
  if (!isConnectionService && connectionRecord?.id) {
    agent.didcomm.connections.addConnectionType(connectionRecord.id, 'Ephemeral')
  }
  try {
    const event = await eventPromise
    if (event.type === DidCommCredentialEventTypes.DidCommCredentialStateChanged) {
      return {
        success: true,
        invitationType: DidcommInvitationType.CredentialOffer,
        existingConnectionId: existingConnection?.id,
        recordId: event.payload.credentialExchangeRecord.id,
      }
    } else if (event.type === DidCommProofEventTypes.ProofStateChanged) {
      if (event.payload.proofRecord.state === DidCommProofState.RequestReceived) {
        return {
          success: true,
          invitationType: DidcommInvitationType.PresentationRequest,
          existingConnectionId: existingConnection?.id,
          recordId: event.payload.proofRecord.id,
        }
      }
      return {
        success: true,
        invitationType: DidcommInvitationType.CredentialPresentation,
        existingConnectionId: existingConnection?.id,
        recordId: event.payload.proofRecord.id,
      }
    }
  } catch (error) {
    logError(`Error while waiting for credential offer or proof request. Deleting out of band record`)
    const outOfBandRepository = agent.dependencyManager.resolve(DidCommOutOfBandRepository)
    await outOfBandRepository.deleteById(agent.context, outOfBandRecord.id)

    if (!existingConnection && connectionRecord && connectionRecord.outOfBandId === outOfBandRecord.id) {
      log(`Deleting connection`)
      await deletePendingConnection(agent, connectionRecord)
    }
    return {
      success: false,
      error: (error as Error).message,
    }
  }
  return { success: false, error: 'No credential offer or proof request received' }
}

/**
 * Process a DIDComm invitation by assigning an out of band record to it. In case of regular connection
 * invitations, it will return specifying if there was already a connection associated to it.
 *
 * Presentation Requests and Credential Offers from a service we are not connected to yet come back as
 * connection requests, so nothing is sent before the user accepts. Otherwise the invitation is accepted on
 * the existing connection to process the request message, which needs both agents online or it times out.
 *
 * @param agent
 * @param invitation
 * @returns
 */
export const processInvitation = async (
  agent: MobileAgent,
  invitation: DidCommOutOfBandInvitation
): Promise<ProcessInvitationResult> => {
  try {
    const { outOfBandRecord, existingConnection } = await getOutOfBandRecord(agent.context, { invitation })
    if (outOfBandRecord.state !== DidCommOutOfBandState.Initial) {
      toast({ type: 'warning', message: t('invitation.alreadyScanned') })
    }

    const requests = invitation.getRequests()
    const requestMessage = requests && requests.length ? requests[0] : undefined

    // If it is simply a connection invitation, show it without further processing
    if (!requestMessage) {
      return {
        success: true,
        invitationType: DidcommInvitationType.ConnectionRequest,
        existingConnectionId: existingConnection?.id,
        recordId: outOfBandRecord.id,
      }
    }

    const parsedMessageType = parseMessageType(requestMessage['@type'])
    const isValidRequestMessage =
      supportsIncomingMessageType(parsedMessageType, DidCommOfferCredentialV2Message.type) ||
      supportsIncomingMessageType(parsedMessageType, DidCommRequestPresentationV2Message.type) ||
      supportsIncomingMessageType(parsedMessageType, DidCommProposePresentationV2Message.type)

    if (!isValidRequestMessage) {
      throw new Error('Message request is not from supported protocol.')
    }

    // The offer or the request screen comes right after the scan, with no connection screen in between:
    // that screen resolves the trust of the service and lets the user refuse. The wallet reuses the
    // connection that it holds with the service, or opens one.
    const { displayName } = await agent.modules.profile.getUserProfileData()
    return await acceptInvitationAndWaitForRequest(
      agent,
      invitation,
      outOfBandRecord,
      existingConnection,
      displayName ?? undefined
    )
  } catch (error) {
    return {
      success: false,
      error: (error as Error).message,
    }
  }
}
/**
 * Creates an invitation that routes through our mediator. Credo creates a v1 invitation whenever `routing` is
 * given, so the version is chosen here: v2 when this agent supports it and the invitation carries no message
 * (an attached message, such as a proof proposal, stays v1), otherwise v1. A v2 invitation has no label, so
 * the label goes in `goal`, which Credo and this app read as the name of the sender.
 */
export const createInvitation = async (
  agent: MobileAgent,
  config?: Partial<Omit<CreateOutOfBandInvitationConfig, 'routing'>>
) => {
  const supportsV2 = agent.context.dependencyManager.resolve(DidCommModuleConfig).isSupported('v2')
  const hasMessages = Boolean(config?.messages?.length || config?.appendedAttachments?.length)
  const didCommVersion = config?.didCommVersion ?? (supportsV2 && !hasMessages ? 'v2' : 'v1')
  const oobRecord = await agent.didcomm.oob.createInvitation({
    ...config,
    didCommVersion,
    goal: config?.goal ?? (didCommVersion === 'v2' ? config?.label : undefined),
    routing: await getMediationRouting(agent.context),
  })
  return oobRecord
}

export const getOutOfBandRecordById = async (agent: MobileAgent, outOfBandId: string) => {
  const oobRecord = await agent.didcomm.oob.getById(outOfBandId)
  return oobRecord
}

/**
 * Builds the invitation that refers a contact to the given connection.
 *
 * With a destination of a different DIDComm version, the invitation is a v1 OOB whose pthid is the DID of
 * the source. The receiver handles it as an implicit invitation and selects the version from the DID
 * document, so the versions of the source and of the destination do not have to match.
 */
export const createOobInvitation = (connection: DidCommConnectionRecord, destination?: DidCommConnectionRecord) => {
  const isV2Source = connection.didcommVersion === 'v2'
  if (isV2Source && !connection.invitationDid) {
    throw new Error('Cannot create OOB invitation: v2 connection has no invitationDid')
  }
  const isV2Destination = destination ? destination.didcommVersion === 'v2' : isV2Source
  if (isV2Source && isV2Destination && connection.invitationDid) {
    return new DidCommOutOfBandInvitationV2({
      from: connection.invitationDid,
      body: { accept: ['didcomm/v2'] },
    })
  }

  const jsonInvitation = {
    '@type': DidCommOutOfBandInvitation.type.messageTypeUri,
    '@id': utils.uuid(),
    // A v2 connection has no label and no handshake protocol
    label: isV2Source ? getConnectionDisplayName(connection) : connection.theirLabel,
    services: [connection.invitationDid],
    handshake_protocols: [(!isV2Source && connection.protocol) || 'https://didcomm.org/didexchange/1.0'],
    accept: ['didcomm/aip1', 'didcomm/aip2;env=rfc19'],
  }
  const outOfBandInvitation = DidCommOutOfBandInvitation.fromJson(jsonInvitation)
  outOfBandInvitation.setThread({ parentThreadId: connection.invitationDid })
  return outOfBandInvitation
}

export async function acceptInvitation(
  agentContext: AgentContext,
  options: { connectionId?: string; outOfBandId: string; label?: string; timeoutMs?: number }
) {
  const connectionsApi = agentContext.dependencyManager.resolve(DidCommConnectionsApi)
  const connection = options.connectionId ? await connectionsApi.findById(options.connectionId) : null

  const outOfBandApi = agentContext.dependencyManager.resolve(DidCommOutOfBandApi)
  const outOfBandRecord = await outOfBandApi.getById(options.outOfBandId)
  const parentConnectionId =
    (outOfBandRecord.getTag('parentConnectionId') as string | undefined) ?? options.connectionId

  const routing = await getMediationRouting(agentContext)
  const label = options.label ?? ''

  const { connectionRecord: acceptedConnection } = await outOfBandApi.acceptInvitation(options.outOfBandId, {
    label,
    routing,
    reuseConnection: true,
    timeoutMs: options.timeoutMs,
  })

  // Credo confirms a v1 reuse itself, with handshake-reuse-accepted. A v2 reuse has no such message: the
  // wallet confirms it with a trust ping that carries the invitation as pthid ([VSA-DC-OOB-3]). When the
  // invitation carries a request, the answer to that request carries the pthid instead, and no ping is needed.
  const hasRequests = Boolean(outOfBandRecord.outOfBandInvitation.getRequests()?.length)
  const isReusedV2Connection =
    acceptedConnection?.didcommVersion === 'v2' && acceptedConnection.outOfBandId !== outOfBandRecord.id
  let newConnection =
    acceptedConnection && isReusedV2Connection && !hasRequests
      ? await confirmReuse(agentContext, outOfBandRecord, acceptedConnection, { label, routing })
      : acceptedConnection

  // Credo fills theirLabel of a v2 connection with the invitation goal, so the label the invitation came with is lost
  const { label: invitationLabel, imageUrl: invitationImageUrl } = outOfBandRecord.outOfBandInvitation
  if (newConnection?.didcommVersion === 'v2' && newConnection.outOfBandId === outOfBandRecord.id && invitationLabel) {
    const connectionService = agentContext.dependencyManager.resolve(DidCommConnectionService)
    const current = await connectionService.getById(agentContext, newConnection.id)
    current.theirLabel = invitationLabel
    current.imageUrl = current.imageUrl ?? invitationImageUrl
    await connectionService.update(agentContext, current)
    newConnection = current
  }

  // Associate any service info related to the new connection that we have may cached
  if (newConnection?.invitationDid && isService(newConnection)) {
    const serviceInfo = await getInCacheServiceInfo(newConnection?.invitationDid, agentContext)
    newConnection.alias = serviceInfo?.name ?? newConnection.alias
    newConnection.imageUrl = serviceInfo?.logoUrl ?? newConnection.imageUrl
    await agentContext.dependencyManager.resolve(DidCommConnectionService).update(agentContext, newConnection)
  }

  // Tag connection with its parent unless it is a connection to a public id
  // Invitations to public DIDs will always create standalone connections
  if (!tryParseDid(outOfBandRecord.outOfBandInvitation.id) && parentConnectionId && newConnection) {
    newConnection.setTag('parentConnectionId', parentConnectionId)
    await agentContext.dependencyManager.resolve(DidCommConnectionRepository).update(agentContext, newConnection)
  }

  // V2 OOB has no handshake; queue a trust-ping so the inviter creates the connection on their side
  // Emit event: OOB Invitation accepted
  agentContext.dependencyManager.resolve(EventEmitter).emit<OutOfBandInvitationEvent>(agentContext, {
    type: OutOfBandInvitationEventTypes.OutOfBandInvitationEvent,
    payload: {
      action: 'Accepted',
      outOfBandRecord: outOfBandRecord.clone(),
      connection,
    },
  })

  return { connectionRecord: newConnection }
}

const REUSE_CONFIRMATION_TIMEOUT_MS = 15 * 1000

/**
 * Confirms the reuse of a DIDComm v2 connection for an invitation. Credo armed the invitation id as the pthid of
 * the next outbound message, so the trust ping carries it, and the ping-response is the acceptance of the
 * inviter. Without a response the wallet opens a new connection instead, as Credo does for a v1 handshake-reuse
 * that is not accepted. A ping that cannot be sent is an error of the caller: the pthid stays armed.
 */
const confirmReuse = async (
  agentContext: AgentContext,
  outOfBandRecord: DidCommOutOfBandRecord,
  connection: DidCommConnectionRecord,
  options: { label: string; routing?: DidCommRouting }
): Promise<DidCommConnectionRecord> => {
  const connectionsApi = agentContext.dependencyManager.resolve(DidCommConnectionsApi)
  const eventEmitter = agentContext.dependencyManager.resolve(EventEmitter)

  // Subscribe before the send, so that a fast response is not missed
  let pingThreadId: string | undefined
  const response = firstValueFrom(
    eventEmitter
      .observable<TrustPingResponseReceivedEvent>(DidCommTrustPingEventTypes.DidCommTrustPingResponseReceivedEvent)
      .pipe(
        filter((event) => pingThreadId !== undefined && event.payload.message.threadId === pingThreadId),
        first(),
        timeout(REUSE_CONFIRMATION_TIMEOUT_MS)
      )
  )
  response.catch(() => undefined)

  const ping = await connectionsApi.sendPing(connection.id, { responseRequested: true })
  pingThreadId = ping.threadId

  try {
    await response
    log(`Invitation ${outOfBandRecord.id} accepted on the existing connection ${connection.id}`)
    return connection
  } catch {
    logWarn(
      `No answer to the reuse of connection ${connection.id} for invitation ${outOfBandRecord.id}. Opening a new connection`
    )
    return connectionsApi.acceptOutOfBandInvitation(outOfBandRecord, {
      label: options.label,
      protocol: DidCommHandshakeProtocol.None,
      routing: options.routing,
    })
  }
}

const getMediationRouting = async (agentContext: AgentContext) => {
  const routing = await agentContext.dependencyManager.resolve(DidCommRoutingService).getRouting(agentContext)
  const mediationRecipient = agentContext.dependencyManager.resolve(DidCommMediationRecipientApi)
  const didcommDocumentService = agentContext.dependencyManager.resolve(DidCommDocumentService)

  const mediatorConnection = await mediationRecipient.findDefaultMediatorConnection()
  const mediationRecord = await mediationRecipient.findDefaultMediator()
  if (!mediatorConnection || !mediatorConnection.invitationDid || !mediationRecord) {
    return
  }

  const services = await didcommDocumentService.resolveServicesFromDid(agentContext, mediatorConnection.invitationDid)
  routing.endpoints = mediationRecord.endpoint
    ? [
        mediationRecord.endpoint,
        ...services.map((service) => service.serviceEndpoint).filter((item) => item !== mediationRecord.endpoint),
      ]
    : services.map((service) => service.serviceEndpoint)

  return routing
}
