import { Icon, Text } from '@src/components/common'
import { useChatActions } from '@src/hooks'
import { useTheme } from '@src/hooks/providers/ThemeProvider'
import { ChatEntryMessage } from '@src/pages/Chat/ChatMessage/Props'
import { getFormattedDateRangeWithTime } from '@src/utils/dateUtils'
import React, { memo } from 'react'
import { useTranslation } from 'react-i18next'
import { Alert, TouchableOpacity, View } from 'react-native'
import { uses24HourClock } from 'react-native-localize'
import { MediaInfo } from '../ChatProps'
import getStyles from './styles'

type LightboxHeaderProps = {
  fileMediaInfo: MediaInfo
  chatEntry: ChatEntryMessage
  onBack(): void
}

const Button = ({
  iconName,
  onPress,
  color,
  testID,
}: {
  iconName: string
  onPress(): void
  color: string
  testID?: string
}) => (
  <TouchableOpacity testID={testID} onPress={onPress}>
    <Icon as="Ionicons" name={iconName} size={30} color={color} />
  </TouchableOpacity>
)

const LightboxHeader = memo(({ fileMediaInfo, onBack, chatEntry }: LightboxHeaderProps) => {
  const { shareMediaToApp, saveFileToGallery, deleteMessagesForMe } = useChatActions()
  const { t } = useTranslation()
  const theme = useTheme()
  const styles = getStyles(theme)
  const using24HourFormat = uses24HourClock()
  const iconColor = theme.colors.tertiaryText

  const handleSaveFileToGallery = () => {
    saveFileToGallery(chatEntry)
      .then(() => Alert.alert(t('chat.saveSucceededFileMedia')))
      .catch(() => Alert.alert(t('chat.saveFailedFileMedia')))
  }

  const handleShareMediaToApp = () => {
    shareMediaToApp(chatEntry)
  }

  const handleMessageDelete = () => {
    deleteMessagesForMe([chatEntry])
    onBack()
  }

  return (
    <View style={styles.rootHeaderLightbox}>
      <View style={styles.containerHeaderLeft}>
        <Button
          testID="chat-image-lightbox-back"
          iconName="arrow-back-circle-outline"
          onPress={onBack}
          color={iconColor}
        />
        <View style={styles.containerUserInfo}>
          <Text fontFamily="EuclidCircularA-Medium" style={styles.text}>
            {fileMediaInfo.sender?.name}
          </Text>
          <Text style={styles.text}>
            {getFormattedDateRangeWithTime(new Date(fileMediaInfo.createdAt), using24HourFormat)}
          </Text>
        </View>
      </View>
      <View style={styles.containerHeaderRight}>
        <Button iconName="cloud-download-outline" onPress={handleSaveFileToGallery} color={iconColor} />
        <Button iconName="share-social-outline" onPress={handleShareMediaToApp} color={iconColor} />
        <Button iconName="trash-outline" onPress={handleMessageDelete} color={iconColor} />
      </View>
    </View>
  )
})

export default LightboxHeader
