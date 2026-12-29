import { StackScreenProps } from '@react-navigation/stack'
import { ChatStackParams } from '@src/components/Navigation/NavigationProps'
import { useChatEntries, useChatThreadWithParticipants } from '@src/hooks/agent'
import React, { ElementType } from 'react'

export type WrapperChatProps = StackScreenProps<ChatStackParams, 'Chat', 'stack_navigator_main'>

const ChatContainer = (ChatComponent: ElementType) => {
  const ChatThreadScreen = (props: WrapperChatProps) => {
    const { chatThreadId, redirectToHomeOnBack } = props.route.params
    const chatThread = useChatThreadWithParticipants(chatThreadId)
    const { chatEntries, loadChatEntries } = useChatEntries(chatThreadId)

    if (!chatThread.data.id || !props.route.params.chatThreadId) return <></>
    return (
      <ChatComponent
        {...props}
        chatEntries={chatEntries}
        loadMoreMessages={loadChatEntries}
        chatThread={chatThread}
        redirectToHomeOnBack={redirectToHomeOnBack}
      />
    )
  }
  const WrapperChat = (props: WrapperChatProps) => <ChatThreadScreen key={props.route.params.chatThreadId} {...props} />
  return WrapperChat
}

export default ChatContainer
