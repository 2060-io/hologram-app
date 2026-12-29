import { NavigatorScreenParams, StackActions } from '@react-navigation/native'
import { ActionProps, ConnectionMainActionsProps } from '@src/components/common/ConnectionMainActions/Props'
import { ChatStackParams } from '@src/components/Navigation/NavigationProps'
import { isBlocked, isService, supportsAudioCalls, supportsVideoCalls } from '@src/utils/connectionUtils'
import { useMemo } from 'react'
import { useChats } from './agent/ChatsProvider'
import { useConfig } from './providers/ConfigProvider'
import { useVideoCallContext } from './providers/useVideoCallContext'

type Props = Omit<ConnectionMainActionsProps, 'connectionId'>

export const useConnectionMainActions = ({ connection, navigation, includeDefaultActions }: Props) => {
  const { startCall } = useVideoCallContext()
  const { isDeveloperMode } = useConfig()
  const { findOrCreateThread } = useChats()
  const isConnectionService = isService(connection)
  const isConnectionBlocked = isBlocked(connection)

  const goToChat = () => {
    const chatThreadId = findOrCreateThread({ connection }).id
    navigation.dispatch((state) => {
      const openChatIndex = state.routes.findIndex(({ name, params }) => {
        const chatStackParams = params as NavigatorScreenParams<ChatStackParams> | undefined
        return (
          name === 'ChatStack' &&
          chatStackParams?.screen === 'Chat' &&
          chatStackParams.params?.chatThreadId === chatThreadId
        )
      })
      if (openChatIndex === -1) {
        return StackActions.push('ChatStack', { screen: 'Chat', params: { chatThreadId } })
      }
      return StackActions.pop(state.index - openChatIndex)
    })
  }
  const defaultActions: ActionProps[] = includeDefaultActions ? [{ value: 'text', onPress: goToChat }] : []

  const actions = useMemo(() => {
    if (!isDeveloperMode || isConnectionService || !connection.isReady || isConnectionBlocked) {
      return defaultActions
    }
    const actionsToReturn: ActionProps[] = [...defaultActions]
    if (supportsAudioCalls(connection)) {
      actionsToReturn.push({
        value: 'audio',
        onPress: () => startCall({ connection, callType: 'audio' }),
      })
    }
    if (supportsVideoCalls(connection)) {
      actionsToReturn.push({
        value: 'video',
        onPress: () => startCall({ connection, callType: 'video' }),
      })
    }
    return actionsToReturn
  }, [connection, isDeveloperMode, isConnectionBlocked])

  return {
    actions,
  }
}
