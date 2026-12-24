import { AnonCredsSelectedCredentials } from '@credo-ts/anoncreds'
import { AnonCredsDidCommProofFormat, AnonCredsPresentationPreviewAttribute } from '@credo-ts/anoncreds/didcomm'
import { W3cCredentialRepository } from '@credo-ts/core'
import { DidCommMessage, DidCommProofExchangeRecord, DidCommProofFormatPayload } from '@credo-ts/didcomm'
import { ServiceStatus } from '@src/model'
import { logError } from '@src/utils'
import { getServiceInfo } from '../trustResolution'
import { CredentialMainInfo, sanitizeString } from './display'
import { MobileAgent } from './MobileAgent'
import { acceptProofRequestOrReportNoCompatible } from './proofPresentation'
import { DidCommPresentationDisplayMetadata, setDidCommPresentationMetadata } from './RecordMetadata'

type SelectedCredentials = {
  [referent: string]: string
}

interface PresentProofOptions {
  agent: MobileAgent
  proofRecordId: string
  selectedCredentials: SelectedCredentials
}

export async function presentProof(options: PresentProofOptions) {
  const { agent, proofRecordId, selectedCredentials } = options

  // get format data to know where to populate the selection
  const { proofFormats } = await agent.didcomm.proofs.getCredentialsForRequest({
    proofExchangeRecordId: proofRecordId,
    proofFormats: { anoncreds: { filterByNonRevocationRequirements: true } },
  })

  let anoncreds: AnonCredsSelectedCredentials | undefined

  const metadata: DidCommPresentationDisplayMetadata = { credentials: [] }

  // Search for referent among the attributes and the predicates, and build the selection object with
  // the match that corresponds to the selected credential id
  for (const referent in selectedCredentials) {
    const credentialId = selectedCredentials[referent]

    for (const attributeName in proofFormats.anoncreds?.attributes) {
      if (attributeName === referent) {
        if (!anoncreds) anoncreds = { attributes: {}, predicates: {}, selfAttestedAttributes: {} }
        // @ts-expect-error Ignoring TS errors as we have just defined the object
        anoncreds.attributes[attributeName] = proofFormats.anoncreds.attributes[attributeName].find(
          (item) => item.credentialId === credentialId
        )
        metadata.credentials.push({ type: 'anoncreds', credentialId })
        break
      }
    }

    for (const predicateName in proofFormats.anoncreds?.predicates) {
      if (predicateName === referent) {
        if (!anoncreds) anoncreds = { attributes: {}, predicates: {}, selfAttestedAttributes: {} }
        // @ts-expect-error Ignoring TS errors as we have just defined the object
        anoncreds.predicates[predicateName] = proofFormats.anoncreds.predicates[predicateName].find(
          (item) => item.credentialId === credentialId
        )
        metadata.credentials.push({ type: 'anoncreds', credentialId })
        break
      }
    }
  }

  const proofFormatPayload: DidCommProofFormatPayload<[AnonCredsDidCommProofFormat], 'acceptRequest'> = {}
  if (anoncreds) proofFormatPayload.anoncreds = anoncreds

  // Update record metadata
  const proofRecord = await agent.didcomm.proofs.getById(proofRecordId)
  setDidCommPresentationMetadata(proofRecord, metadata)

  await agent.didcomm.proofs.update(proofRecord)

  await acceptProofRequestOrReportNoCompatible({
    agent,
    proofRecordId,
    proofFormats: proofFormatPayload,
  })
}

/**
 * Initiate a new presentation exchange as prover by sending an out of band proof proposal message
 *
 * @param options multiple properties like protocol version, proof Formats to build the proof request
 * @returns the message itself and the proof record associated with the sent request message
 */
export async function createProofProposal(options: {
  agent: MobileAgent
  attributes: AnonCredsPresentationPreviewAttribute[]
}): Promise<{
  message: DidCommMessage
  proofRecord: DidCommProofExchangeRecord
}> {
  const { attributes, agent } = options

  return await agent.didcomm.proofs.createProofProposal({
    proofFormats: { anoncreds: { attributes } },
    protocolVersion: 'v2',
  })
}

export const proposalGetCredentialInfo = async (options: { agent: MobileAgent; proofRecordId: string }) => {
  let credentialMainInfo: CredentialMainInfo | null = null
  try {
    const { agent, proofRecordId } = options
    const formatData = await agent.didcomm.proofs.getFormatData(proofRecordId)
    const requestedAttributes = formatData.proposal?.anoncreds?.requested_attributes
    if (requestedAttributes && Object.keys(requestedAttributes).length) {
      const firstAttribute = Object.values(requestedAttributes)[0]

      if (firstAttribute.restrictions?.length) {
        const credentialDefinitionId = firstAttribute.restrictions[0].cred_def_id

        if (credentialDefinitionId) {
          const credentialDefinition = (await agent.modules.anoncreds.getCredentialDefinition(credentialDefinitionId))
            .credentialDefinition
          const serviceInfo = credentialDefinition?.issuerId
            ? await getServiceInfo({ did: credentialDefinition.issuerId, agent })
            : undefined
          const schemaId = credentialDefinition?.schemaId
          const schemaName = schemaId ? ((await agent.modules.anoncreds.getSchema(schemaId)).schema?.name ?? '') : ''
          credentialMainInfo = {
            id: '',
            recordId: '',
            schemaName: sanitizeString(schemaName),
            issuer: {
              id: credentialDefinition?.issuerId ?? '',
              name: serviceInfo?.name || credentialDefinitionId,
              logoUrl: serviceInfo?.logoUrl,
              status: serviceInfo?.status ?? ServiceStatus.Unverified,
            },
          }
        }
      }
    }
  } catch (error) {
    logError('Error getting credential info', error)
  } finally {
    return credentialMainInfo
  }
}

export const proposalGetCredentialAttributes = async (options: { agent: MobileAgent; proofRecordId: string }) => {
  const { agent, proofRecordId } = options
  const attributes: Record<string, string> = {}
  const formatData = await agent.didcomm.proofs.getFormatData(proofRecordId)
  const requestedAttributes = formatData.proposal?.anoncreds?.requested_attributes
  if (requestedAttributes && Object.keys(requestedAttributes).length) {
    for (const attributeId in requestedAttributes) {
      const key = requestedAttributes?.[attributeId]?.name ?? 'unknown'
      attributes[key] = ''
    }
  }
  return attributes
}

export const getCredentialRevealedAttributes = async (options: {
  agent: MobileAgent
  proofRecordId: string
  credentialRecordId?: string
}) => {
  const { agent, proofRecordId, credentialRecordId } = options
  const attributes: Record<string, string> = {}
  const formatData = await agent.didcomm.proofs.getFormatData(proofRecordId)
  const presentation = formatData.presentation?.anoncreds
  if (!presentation) return attributes

  const { revealed_attrs: revealedAttributes, revealed_attr_groups: revealedGroups } = presentation.requested_proof
  const requestedAttributes = {
    ...formatData.proposal?.anoncreds?.requested_attributes,
    ...formatData.request?.anoncreds?.requested_attributes,
  }

  let credentialDefinitionId: string | undefined
  if (credentialRecordId && presentation.identifiers.length > 1) {
    const credentialRecord = await agent.dependencyManager
      .resolve(W3cCredentialRepository)
      .findById(agent.context, credentialRecordId)
    credentialDefinitionId = credentialRecord?.getTag('anonCredsCredentialDefinitionId') as string | undefined
    if (!credentialDefinitionId) return attributes
  }
  const belongsToCredential = (subProofIndex: number) =>
    !credentialDefinitionId || presentation.identifiers[subProofIndex]?.cred_def_id === credentialDefinitionId

  for (const [attributeId, item] of Object.entries(revealedAttributes)) {
    if (!belongsToCredential(item.sub_proof_index)) continue
    attributes[requestedAttributes[attributeId]?.name ?? 'unknown'] = item.raw
  }
  for (const group of Object.values(revealedGroups ?? {})) {
    if (!belongsToCredential(group.sub_proof_index)) continue
    for (const [name, value] of Object.entries(group.values)) attributes[name] = value.raw
  }
  return attributes
}

export const getPresentedClaims = async (options: {
  agent: MobileAgent
  proofRecordId: string
  credentialRecordId: string
}) => {
  try {
    return options.proofRecordId ? await getCredentialRevealedAttributes(options) : {}
  } catch (error) {
    logError(`Error getting the claims presented in proof ${options.proofRecordId}`, error)
    return {}
  }
}
