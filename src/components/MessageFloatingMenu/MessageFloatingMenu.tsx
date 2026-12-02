import Clipboard from '@react-native-clipboard/clipboard'
import { StackNavigationProp } from '@react-navigation/stack'
import { useChatActions } from '@src/hooks'
import { RepliedMessage } from '@src/hooks/agent'
import { useTheme } from '@src/hooks/providers/ThemeProvider'
import { ChatEntryState, TextMessageMetadata } from '@src/model'
import { ChatEntryMessage } from '@src/pages/Chat/ChatMessage/Props'
import { MessageAction } from '@src/pages/Chat/ChatProps'
import FloatingChatMessage from '@src/pages/Chat/MessageCustomView/FloatingChatMessage'
import { MobileAgent } from '@src/services/agent'
import React, { memo } from 'react'
import { useTranslation } from 'react-i18next'
import { TouchableOpacity, View } from 'react-native'
import { ChatStackParams } from '../Navigation/NavigationProps'
import ReactionMenu from '../ReactionMenu'
import MenuItem from './MenuItem'
import getStyles from './styles'

type Props = {
  navigation: StackNavigationProp<ChatStackParams>
  agent: MobileAgent | undefined
  messageActions: MessageAction[]
  selectedMessage?: ChatEntryMessage
  showMessageFloatingMenu: boolean
  closeMessageFloatingMenu(): void
  setRepliedMessage(message?: RepliedMessage): void
  showReportMessageConfirmation(): void
  showDeleteMessageConfirmation(): void
  supportsMessageReceipts: boolean
  supportsMessageReactions: boolean
  using24HourFormat: boolean
  startSelectingMessagesMode(): void
  updateSelectedMessages(selectedMessage: ChatEntryMessage): void
  goToForwardMessages(): void
}

const MessageFloatingMenu = ({
  navigation,
  agent,
  messageActions,
  selectedMessage,
  showMessageFloatingMenu,
  closeMessageFloatingMenu,
  setRepliedMessage,
  showReportMessageConfirmation,
  showDeleteMessageConfirmation,
  supportsMessageReceipts,
  supportsMessageReactions,
  using24HourFormat,
  startSelectingMessagesMode,
  updateSelectedMessages,
  goToForwardMessages,
}: Props) => {
  const theme = useTheme()
  const styles = getStyles(theme)
  const { t } = useTranslation()
  const { saveFileToGallery, shareMediaToApp, onRepliedMessage, reactToMessage } = useChatActions()
  const messageIsDeleted = selectedMessage?.state === ChatEntryState.Deleted

  const handleMessageReaction = (action: 'react' | 'unreact', emoji: string) => {
    if (!selectedMessage) return
    reactToMessage({
      message: selectedMessage,
      action,
      emoji,
    })
  }

  const handleSelectedAction = (actionId: string) => {
    if (!selectedMessage) return
    closeMessageFloatingMenu()
    const functionsCalledByAction: Record<string, () => unknown> = {
      'action-info': () => navigation.navigate('MessageDetails', { selectedMessage }),
      'action-forward': () => {
        updateSelectedMessages(selectedMessage)
        goToForwardMessages()
      },
      'action-select': () => {
        startSelectingMessagesMode()
        updateSelectedMessages(selectedMessage)
      },
      'action-save': async () => await saveFileToGallery(selectedMessage),
      'action-share': () => shareMediaToApp(selectedMessage),
      'action-reply': () => {
        const message = onRepliedMessage(selectedMessage)
        setRepliedMessage(message)
      },
      'action-delete': () => showDeleteMessageConfirmation(),
      'action-report': async () => showReportMessageConfirmation(),
      'action-copy': () => {
        Clipboard.setString((selectedMessage.metadata as TextMessageMetadata).content)
      },
    }
    functionsCalledByAction[actionId]()
  }

  return (
    <TouchableOpacity
      accessible={false}
      testID="message-menu"
      onPress={closeMessageFloatingMenu}
      style={[styles.container, showMessageFloatingMenu ? styles.display : styles.hide]}
      activeOpacity={1}
    >
      {showMessageFloatingMenu && selectedMessage && supportsMessageReactions && !messageIsDeleted && (
        <ReactionMenu
          message={selectedMessage}
          onClose={() => closeMessageFloatingMenu()}
          onReaction={handleMessageReaction}
        />
      )}
      {selectedMessage && (
        <FloatingChatMessage
          style={styles.messageContainer}
          currentMessage={selectedMessage}
          agent={agent}
          supportsMessageReceipts={supportsMessageReceipts}
          using24HourFormat={using24HourFormat}
          onTouchRepliedMessage={() => {}}
          renderCustomHeader={() => <></>}
        />
      )}
      <View style={styles.menuContainer}>
        {messageActions.map((option, index, elements) => (
          <MenuItem
            {...option}
            key={option.id}
            label={t(option.label!)}
            isNotLast={elements.length - 1 !== index}
            onActionSelected={handleSelectedAction}
          />
        ))}
      </View>
    </TouchableOpacity>
  )
}

export default memo(MessageFloatingMenu)
