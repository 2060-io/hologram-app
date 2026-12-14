import { DidCommProofState } from '@credo-ts/didcomm'
import { useFocusEffect } from '@react-navigation/native'
import { StackScreenProps } from '@react-navigation/stack'
import { NavigationStackParams } from '@src/components/Navigation/NavigationProps'
import { useFetchServiceInfo, useScrollSwipeDown } from '@src/hooks'
import { AgentActionType, useAgentActionQueue, useMobileAgent } from '@src/hooks/agent'
import {
  DeclineProofRequestParameters,
  ProofSendProblemReportDescription,
  ProofSendProblemReportParameters,
} from '@src/hooks/agent/actions/types'
import { findAllByAssociatedRecordId, updateChatEntryMetadata } from '@src/hooks/agent/chat/services'
import { useLocalRealm } from '@src/hooks/providers/RealmProvider'
import { useVerifierAccreditation } from '@src/hooks/useAccreditation'
import { ChatEntryType, ServiceInfo, ServiceStatus, VPResponsePresentedCredential } from '@src/model'
import { FormattedSubmission, formatDidcommPresentationSubmission } from '@src/services/agent/formatPresentation'
import { getPresentedClaims, presentProof } from '@src/services/agent/proofs'
import { logError } from '@src/utils'
import { toast } from '@src/utils/toast'
import React, { useCallback, useMemo, useRef, useState, useTransition } from 'react'
import BasePresentationRequest from './BasePresentationRequest'

type Props = StackScreenProps<NavigationStackParams, 'DidcommPresentationRequest'>

const DidcommPresentationRequest: React.FC<Props> = ({ navigation, route }: Props) => {
  const routes = navigation.getState()?.routes
  const prevRoute = routes[routes.length - 2]
  const comesFromChat = prevRoute?.name === 'ChatStack'
  const { realm } = useLocalRealm()
  const { agent } = useMobileAgent()
  const { addAgentActionToQueue } = useAgentActionQueue()
  const selectedCredentials = useRef({})
  const { proofRecordId, did } = route.params
  const initialServiceInfo = useMemo<ServiceInfo | undefined>(
    () => (did ? { did, id: did, name: '', minimumAgeRequired: 0, status: ServiceStatus.Resolving } : undefined),
    [did]
  )
  const { isFetchingInfo, serviceInfo, failedFetchInfo, getServiceInfo } = useFetchServiceInfo({
    did,
    alwaysFetch: true,
  })
  const { accreditation, retry: retryAccreditation } = useVerifierAccreditation(proofRecordId)
  const { handleScrollBeginDrag, handleScrollEndDrag } = useScrollSwipeDown({
    disabledSwipeDown: isFetchingInfo,
    onSwipeDown: getServiceInfo,
  })
  const [submission, setSubmission] = useState<FormattedSubmission | undefined>(undefined)
  const [isAccepting, startAcceptTransition] = useTransition()

  useFocusEffect(
    useCallback(() => {
      let isCurrent = true
      const getFormattedPresentation = async () => {
        const verifierInfo = serviceInfo ?? initialServiceInfo
        if (!agent || !verifierInfo) return
        const newFormattedPresentationRequest = await formatDidcommPresentationSubmission({
          agent,
          proofRecordId,
          verifierInfo,
        })
        if (isCurrent) setSubmission(newFormattedPresentationRequest)
      }
      getFormattedPresentation()
      return () => {
        isCurrent = false
      }
    }, [serviceInfo, initialServiceInfo])
  )

  const accept = async () => {
    if (!agent) return
    startAcceptTransition(async () => {
      try {
        await presentProof({
          agent,
          proofRecordId,
          selectedCredentials: selectedCredentials.current,
        })
        afterPresented()
      } catch (error) {
        toast({ message: `Error ${error}`, type: 'error' })
        logError(`Error presenting credential ${error}`)
      }
    })
  }

  const afterPresented = () => {
    if (comesFromChat) {
      navigation.goBack()
    } else {
      goToCredentialPresented()
    }
  }

  const updateChatEntryMetadataIfNecessary = () => {
    if (realm && comesFromChat) {
      const [vpRequestChatEntry] = findAllByAssociatedRecordId(realm, proofRecordId, ChatEntryType.VPRequest)
      if (vpRequestChatEntry) {
        const newMetadata = { ...vpRequestChatEntry.metadata, proofState: DidCommProofState.Declined }
        updateChatEntryMetadata(realm, vpRequestChatEntry.id, newMetadata)
      }
    }
  }

  const refuse = async () => {
    updateChatEntryMetadataIfNecessary()
    const parameters: DeclineProofRequestParameters = { proofRecordId }
    addAgentActionToQueue({
      type: AgentActionType.DeclineProofRequest,
      parameters,
    })
    if (navigation.canGoBack()) navigation.goBack()
    else navigation.replace('Home')
  }

  const notify = () => {
    const parameters: ProofSendProblemReportParameters = {
      proofRecordId,
      description: ProofSendProblemReportDescription.NoCompatibleCredentials,
    }
    addAgentActionToQueue({ type: AgentActionType.ProofSendProblemReport, parameters })
  }

  const goToCredentialPresented = async () => {
    if (!serviceInfo || !agent) return
    const presentedCredentials: VPResponsePresentedCredential[] = []
    for (const [entryId, credentialId] of Object.entries(selectedCredentials.current)) {
      const currentEntry = submission?.entries.find((entry) => entry.id === entryId)
      const credentialSelected = currentEntry?.credentials.find((credential) => credential.id === credentialId)
      if (!credentialSelected || presentedCredentials.some(({ mainInfo }) => mainInfo.id === credentialSelected.id))
        continue
      const attributes = await getPresentedClaims({
        agent,
        proofRecordId,
        credentialRecordId: credentialSelected.recordId,
      })
      presentedCredentials.push({ mainInfo: credentialSelected, attributes })
    }
    navigation.replace('CredentialPresented', {
      credentials: presentedCredentials,
      verifier: serviceInfo,
    })
  }

  const onSelectCredential = (entryId: string, credentialId: string) => {
    selectedCredentials.current = {
      ...selectedCredentials.current,
      [entryId]: credentialId,
    }
  }

  return submission ? (
    <BasePresentationRequest
      navigation={navigation}
      submission={submission}
      onSelectCredential={onSelectCredential}
      accept={accept}
      refuse={refuse}
      isFetchingInfo={isFetchingInfo}
      serviceInfo={serviceInfo ?? initialServiceInfo}
      failedFetchInfo={failedFetchInfo}
      isAccepting={isAccepting}
      notifyNoCompatibleCredentials={notify}
      onRetryServiceInfo={getServiceInfo}
      accreditation={accreditation}
      onRetryAccreditation={retryAccreditation}
      scrollViewProps={{ onScrollBeginDrag: handleScrollBeginDrag, onScrollEndDrag: handleScrollEndDrag }}
    />
  ) : null
}

export default DidcommPresentationRequest
