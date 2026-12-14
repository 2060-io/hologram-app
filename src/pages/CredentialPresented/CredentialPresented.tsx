import { StackActions } from '@react-navigation/native'
import { StackScreenProps } from '@react-navigation/stack'
import { CredentialPresented } from '@src/components'
import { Text } from '@src/components/common'
import { NavigationStackParams } from '@src/components/Navigation/NavigationProps'
import { useChats, useMobileAgent } from '@src/hooks/agent'
import { useTheme } from '@src/hooks/providers/ThemeProvider'
import React, { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { TouchableOpacity } from 'react-native'
import getStyles from './styles'

type Props = StackScreenProps<NavigationStackParams, 'CredentialPresented'>

const CredentialPresentedPage = ({ navigation, route }: Props) => {
  const { verifier, credentials, presentedAt } = route.params
  const { t } = useTranslation()
  const theme = useTheme()
  const styles = getStyles(theme)
  const { agent } = useMobileAgent()
  const { findOrCreateThread } = useChats()

  useEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <TouchableOpacity testID="credential-presented-done" style={styles.headerRight} onPress={done}>
          <Text fontFamily="EuclidCircularA-Medium" style={styles.headerRightText}>
            {t('general.done')}
          </Text>
        </TouchableOpacity>
      ),
    })
  }, [])

  const goToChatScreen = async () => {
    if (!agent || !verifier.did) return
    const connections = await agent.didcomm.connections.findByInvitationDid(verifier.did)
    if (connections.length) {
      const [connection] = connections
      const chatThreadId = findOrCreateThread({ connection }).id
      navigation.dispatch(
        StackActions.replace('ChatStack', {
          screen: 'Chat',
          params: { chatThreadId },
        })
      )
    }
  }

  const done = () => {
    if (verifier.did) goToChatScreen()
    else navigation.goBack()
  }

  return (
    <CredentialPresented
      credentials={credentials}
      verifierName={verifier.name}
      verifierPicture={verifier.logoUrl}
      viewInChatButton={verifier.did ? goToChatScreen : undefined}
      presentedAt={presentedAt}
      type="approved"
    />
  )
}

export default CredentialPresentedPage
