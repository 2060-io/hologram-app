import { ChatEntryType, SystemMessageMetadata } from '@src/model'
import { ChatEntryMessage, MessageProps } from '@src/pages/Chat/ChatMessage/Props'
import React, { memo } from 'react'
import { useTranslation } from 'react-i18next'
import { View } from 'react-native'
import BaseSystemMessageView from '../BaseSystemMessageView'
import DateByTimeRangeView from '../DateByTimeRangeView'
import { MessageCustomView } from '../MessageCustomView'
import SystemMessage from '../SystemMessage'
import { chatEntryEqual } from '../utils'

const ChatMessage = (props: MessageProps) => {
  const { t } = useTranslation()
  const chatEntry = props.currentMessage

  const renderSystemMessage = () => {
    if (!props.agent) return null
    const metadata = chatEntry.metadata as SystemMessageMetadata
    return <SystemMessage kind={metadata.kind} text={metadata.text} />
  }

  return (
    <View>
      <DateByTimeRangeView
        currentMessageCreatedAt={props.currentMessage.createdAt}
        previousMessageCreatedAt={props.previousMessage?.createdAt}
      />
      {chatEntry.type === ChatEntryType.System ? (
        renderSystemMessage()
      ) : chatEntry.type === ChatEntryType.ReportMessage ? (
        <BaseSystemMessageView
          text={t('connection.reportedMessage')}
          onPress={() => props.onTouchRepliedMessage(chatEntry.relatedEntryProps?.chatEntryId ?? '')}
        />
      ) : (
        <MessageCustomView {...props} />
      )}
    </View>
  )
}

// A neighbour changes how a message looks by its role, its state and its time
const neighbourEqual = (previous?: ChatEntryMessage, next?: ChatEntryMessage) =>
  previous?.id === next?.id &&
  previous?.role === next?.role &&
  previous?.state === next?.state &&
  previous?.createdAt === next?.createdAt

export default memo(ChatMessage, (prevProps, nextProps) => {
  return (
    chatEntryEqual(prevProps.currentMessage, nextProps.currentMessage) &&
    neighbourEqual(prevProps.previousMessage, nextProps.previousMessage) &&
    neighbourEqual(prevProps.nextMessage, nextProps.nextMessage) &&
    prevProps.agent === nextProps.agent &&
    prevProps.supportsMessageReceipts === nextProps.supportsMessageReceipts &&
    prevProps.using24HourFormat === nextProps.using24HourFormat &&
    prevProps.isSelectingMessagesMode === nextProps.isSelectingMessagesMode &&
    prevProps.selectedMessages === nextProps.selectedMessages &&
    prevProps.updateSelectedMessages === nextProps.updateSelectedMessages &&
    prevProps.onTouchRepliedMessage === nextProps.onTouchRepliedMessage &&
    // The chat screen makes a new renderCustomHeader for each render, and only a link message uses it
    (nextProps.currentMessage.type !== ChatEntryType.Link ||
      prevProps.renderCustomHeader === nextProps.renderCustomHeader)
  )
})
