import { DidCommProofState } from '@credo-ts/didcomm'
import { useNavigation } from '@react-navigation/native'
import { StackNavigationProp } from '@react-navigation/stack'
import { ModalConfirmAction } from '@src/components'
import { CredentialMainInformation, Text } from '@src/components/common'
import { NavigationStackParams } from '@src/components/Navigation/NavigationProps'
import { AgentActionType, useAgentActionQueue, useChat } from '@src/hooks/agent'
import {
  AcceptProofProposalParameters,
  ProofSendProblemReportDescription,
  ProofSendProblemReportParameters,
} from '@src/hooks/agent/actions/types'
import { updateChatEntryMetadata } from '@src/hooks/agent/chat/services'
import { useLocalRealm } from '@src/hooks/providers/RealmProvider'
import { useTheme } from '@src/hooks/providers/ThemeProvider'
import { ChatEntryRole, VPResponseMetadata, VPResponsePresentedCredential } from '@src/model'
import { MobileAgent } from '@src/services/agent'
import { CredentialMainInfo } from '@src/services/agent/display'
import { getPresentedClaims } from '@src/services/agent/proofs'
import { toast } from '@src/utils/toast'
import React, { memo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { View } from 'react-native'
import { BlueButton, Header, OutlinedBlueButton, State } from '../components'
import getStyles from './styles'

type Props = {
  metadata: VPResponseMetadata
  role: ChatEntryRole
  agent?: MobileAgent
  proofRecordId: string
  chatEntryId: string
  createdAt: number
}

const VPChatView = ({ metadata, role, agent, proofRecordId, chatEntryId, createdAt }: Props) => {
  const { t } = useTranslation()
  const theme = useTheme()
  const styles = getStyles(theme)
  const { chatThread } = useChat()
  const { realm } = useLocalRealm()
  const { addAgentActionToQueue } = useAgentActionQueue()
  const navigation: StackNavigationProp<NavigationStackParams> = useNavigation()
  const [showModalRefuseConfirmation, setShowModalRefuseConfirmation] = useState(false)
  const { presentedCredentials: pc, proofState } = metadata
  const otherSidesName = chatThread?.participants.find((p) => p.id === ChatEntryRole.Receiver)?.name
  const presentedCredentials: VPResponsePresentedCredential[] = pc ? JSON.parse(pc) : []
  const isSender = role === ChatEntryRole.Sender
  const mainMessage = isSender
    ? t('presentationRequest.youPresented', {
        verifier: otherSidesName,
        count: presentedCredentials.length,
      })
    : t('presentationRequest.isPresentingCredentialToYou', {
        requestor: otherSidesName,
        count: presentedCredentials.length,
      })

  const hideModalRefuseConfirmation = () => setShowModalRefuseConfirmation(false)
  const displayModalRefuseConfirmation = () => setShowModalRefuseConfirmation(true)

  const chooseWhereToGo = (credential: VPResponsePresentedCredential) => {
    if (isSender) {
      goToPresentedCredential(credential.mainInfo)
    } else {
      goToPresentation(credential)
    }
  }

  const goToPresentation = (credential: VPResponsePresentedCredential) => {
    navigation.navigate('CredentialPresentation', {
      chatEntryId,
      credentialMainInfo: credential.mainInfo,
      credentialAttributes: credential.attributes ?? {},
      proofState,
      proofRecordId,
    })
  }

  const goToPresentedCredential = async (mainInfo: CredentialMainInfo) => {
    if (!agent) return
    const attributes = await getPresentedClaims({ agent, proofRecordId, credentialRecordId: mainInfo.recordId })
    if (!Object.keys(attributes).length) {
      verifyCanGoToCredentialDetails(mainInfo.recordId)
      return
    }
    navigation.navigate('CredentialPresented', {
      verifier: { name: otherSidesName ?? '', logoUrl: chatThread?.data.picture },
      credentials: [{ mainInfo, attributes }],
      presentedAt: createdAt,
    })
  }

  const verifyCanGoToCredentialDetails = async (credentialRecordId: string) => {
    if (!agent) return
    try {
      await agent.w3cCredentials.getById(credentialRecordId)
      navigation.navigate('CredentialDetails', { credentialRecordId })
    } catch {
      toast({ type: 'error', message: t('chat.noCredentialFound') })
    }
  }

  const acceptCredentialPresentation = async () => {
    if (realm) {
      const newMetadata = { ...metadata, proofState: DidCommProofState.RequestSent }
      updateChatEntryMetadata(realm, chatEntryId, newMetadata)
    }
    const parameters: AcceptProofProposalParameters = { proofRecordId }
    addAgentActionToQueue({ type: AgentActionType.AcceptProofProposal, parameters })
  }

  const refuseCredentialPresentation = async () => {
    hideModalRefuseConfirmation()
    if (realm) {
      const newMetadata = { ...metadata, proofState: DidCommProofState.Abandoned }
      updateChatEntryMetadata(realm, chatEntryId, newMetadata)
    }
    const parameters: ProofSendProblemReportParameters = {
      proofRecordId,
      description: ProofSendProblemReportDescription.Refused,
    }
    addAgentActionToQueue({ type: AgentActionType.ProofSendProblemReport, parameters })
  }

  const status: Record<DidCommProofState, React.ReactElement | null> = {
    [DidCommProofState.ProposalSent]: <State text={t('presentationRequest.waitingForAcceptance')} type="warning" />,
    [DidCommProofState.ProposalReceived]: (
      <View style={styles.buttonsContainer}>
        <OutlinedBlueButton
          testID="chat-presentation-refuse"
          text={t('general.refuse')}
          onPress={displayModalRefuseConfirmation}
          style={styles.refuseButton}
        />
        <BlueButton
          testID="chat-presentation-accept"
          text={t('general.accept')}
          onPress={acceptCredentialPresentation}
          style={styles.acceptButton}
        />
      </View>
    ),
    [DidCommProofState.RequestSent]: <State text={t('presentationRequest.accepted')} />,
    [DidCommProofState.RequestReceived]: <State text={t('presentationRequest.accepted')} />,
    [DidCommProofState.PresentationReceived]: <State text={t('presentationRequest.accepted')} />,
    [DidCommProofState.Declined]: <State text={t('presentationRequest.refused')} type="error" />,
    [DidCommProofState.Abandoned]: <State text={t('presentationRequest.refused')} type="error" />,
    [DidCommProofState.Done]: <State text={t('presentationRequest.accepted')} />,
    [DidCommProofState.PresentationSent]: null,
  }

  return (
    <View testID="chat-presentation" style={styles.container}>
      <ModalConfirmAction
        visible={showModalRefuseConfirmation}
        title={t('chat.confirmRefuseVerifiablePresentation')}
        confirmText={t('general.confirm')}
        cancelText="No"
        onClose={hideModalRefuseConfirmation}
        onConfirm={refuseCredentialPresentation}
        onCancel={hideModalRefuseConfirmation}
      />
      <Header theme={theme} title={t('presentationRequest.verifiablePresentation')} leftIconName="id" role={role} />
      <View style={styles.subContainer}>
        <Text style={styles.title}>{mainMessage}</Text>
        {presentedCredentials.map((credential, index) => {
          const isLast = index === presentedCredentials.length - 1
          const { mainInfo } = credential
          return (
            <CredentialMainInformation
              key={mainInfo.id}
              testID="chat-presentation-credential"
              credentialMainInfo={mainInfo}
              containerStyle={isLast ? styles.lastCredential : styles.credential}
              onPress={() => {
                chooseWhereToGo({ mainInfo, attributes: credential.attributes })
              }}
              size="medium"
            />
          )
        })}
        <View style={styles.footerContainer}>{status[proofState]}</View>
      </View>
    </View>
  )
}

export default memo(VPChatView)
