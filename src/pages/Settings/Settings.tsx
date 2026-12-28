import { CacheModuleConfig } from '@credo-ts/core'
import { StackActions } from '@react-navigation/native'
import { StackScreenProps } from '@react-navigation/stack'
import defaultAvatar from '@src/assets/images/defaultUser.png'
import { ModalConfirmAction } from '@src/components'
import { Avatar, FullScreenImage, OptionsList, SvgIcon, Text } from '@src/components/common'
import { Option } from '@src/components/common/OptionsList/OptionsListProps'
import { useMobileAgent, useUserProfile } from '@src/hooks/agent'
import { useConfig } from '@src/hooks/providers/ConfigProvider'
import { useLocalRealm } from '@src/hooks/providers/RealmProvider'
import { useTheme } from '@src/hooks/providers/ThemeProvider'
import { AgentActionQueueSingleton } from '@src/services/AgentActionQueueSingleton'
import { AgentSingleton } from '@src/services/AgentSingleton'
import { deleteAllKeys } from '@src/services/keys'
import { removeStorageData, USER_INVITATION_OUT_OF_BAND_RECORD_ID } from '@src/services/localStorage'
import { dataUrl, logError } from '@src/utils'
import { deleteDir, walletDirectoryPath } from '@src/utils/RNFS'
import { toast } from '@src/utils/toast'
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Alert, Image, ScrollView, TouchableOpacity, TouchableWithoutFeedback, View } from 'react-native'
import NotificationSetting from 'react-native-open-notification'
import { version } from '../../../package.json'
import { HomeMainTabParams } from '../HomeMain/HomeMainProps'
import getStyles from './styles'

type Props = StackScreenProps<HomeMainTabParams, 'Settings'>

const MAX_DELAY_BETWEEN_TOUCHES = 3000
const TIMES_TO_ENABLE_DEV_MODE = 7

const Settings = ({ navigation }: Props) => {
  const developerModeCounter = useRef(0)
  const lastTouch = useRef<number | undefined>(undefined)
  const [showConfirmationDeleteModal, setShowConfirmationDeleteModal] = useState(false)
  const [options, setOptions] = useState<Array<Option>>([])
  const [showFullScreenImage, setShowFullScreenImage] = useState<boolean>(false)
  const { t } = useTranslation()
  const { agent, shutdownAgent, isConnectedToCloudAgent } = useMobileAgent()
  const { realm, closeRealm } = useLocalRealm()
  const { userProfileData } = useUserProfile()
  const { isDeveloperMode, changeDeveloperModeStatus } = useConfig()
  const theme = useTheme()
  const styles = getStyles(theme)
  const displayPicture = userProfileData?.displayPicture
  const avatarUri = displayPicture
    ? dataUrl(displayPicture.mimeType, displayPicture.base64)
    : Image.resolveAssetSource(defaultAvatar).uri

  const onAvatarImagePressed = () => setShowFullScreenImage(true)
  const closeFullScreenImage = () => setShowFullScreenImage(false)
  const hideConfirmationDeleteModal = () => setShowConfirmationDeleteModal(false)

  const confirmWalletDeletion = () => {
    const title = t('general.warning').toUpperCase()
    const message = t('settings.deleteWalletSecondMessage')
    Alert.alert(title, message, [
      { text: t('general.yesDelete'), style: 'default', onPress: deleteWallet },
      { text: t('general.cancel'), style: 'destructive', onPress: hideConfirmationDeleteModal },
    ])
  }

  const deleteWallet = async () => {
    if (!agent) return
    try {
      if (!isConnectedToCloudAgent) throw new Error('Not connected to Cloud Agent')
      // It will only proceed in case it is possible to send hang-up signal to mediator, in order to
      // let it delete all connection data (recipient keys, FCM token, etc.)
      const mediatorConnection = await agent.didcomm.mediationRecipient.findDefaultMediatorConnection()
      if (mediatorConnection) await agent.didcomm.connections.hangup({ connectionId: mediatorConnection.id })

      realm?.write(() => realm?.deleteAll())

      // FIXME: Workaround to make sure cache is unloaded from memory
      const cache = agent.dependencyManager.resolve(CacheModuleConfig).cache

      // @ts-expect-error we are sure property _cache exists
      // eslint-disable-next-line no-underscore-dangle
      cache._cache = undefined

      await shutdownAgent()

      // Delete store and wallet directory
      await agent.modules.askar.deleteStore()
      await deleteDir(walletDirectoryPath)
      await deleteAllKeys()
      await removeStorageData(USER_INVITATION_OUT_OF_BAND_RECORD_ID)
      closeRealm()
      AgentSingleton.instance.setAppIsSubscribedChatToEvents(false)
      AgentSingleton.instance.setIsAppSubscribedToConnectionEvents(false)
      AgentActionQueueSingleton.instance.reset()
    } catch (error) {
      logError(`Error deleting wallet: ${error}`)
      toast({ type: 'error', message: t('settings.deleteWalletError') })
    } finally {
      hideConfirmationDeleteModal()
    }
  }

  useEffect(() => {
    const developerModeOptions: Option[] = [
      {
        iconName: 'cloudDownload',
        testID: 'settings-backup',
        text: t('settings.backup'),
        onPress: () => navigateTo('WalletBackup'),
        rightContent: () => optionRightContent(),
      },
      {
        iconName: 'developer',
        testID: 'settings-developer',
        text: t('settings.developer'),
        onPress: () => navigateTo('Developer'),
        rightContent: () => optionRightContent(),
      },
    ]
    const updateOptions = () => {
      const newOptions = [...fixedOptions, ...(isDeveloperMode ? developerModeOptions : [])]
      setOptions(newOptions)
    }
    updateOptions()
  }, [isDeveloperMode, theme.colors])

  const optionRightContent = () => (
    <SvgIcon name="chevronForward" width={18} height={18} fill={theme.colors.tertiaryText} />
  )

  const fixedOptions: Option[] = [
    {
      iconName: 'notifications',
      testID: 'settings-notifications',
      text: t('settings.notifications'),
      onPress: () => navigateTo('Notifications'),
      rightContent: () => optionRightContent(),
    },
    {
      iconName: 'users',
      testID: 'settings-connections',
      text: t('settings.connections'),
      onPress: () => navigateTo('Connections'),
      rightContent: () => optionRightContent(),
    },
    {
      iconName: 'lock',
      testID: 'settings-privacy',
      text: t('settings.privacyAndDataUse'),
      onPress: () => navigateTo('Privacy'),
      rightContent: () => optionRightContent(),
    },
    {
      iconName: 'people',
      testID: 'settings-parental-control',
      text: t('navigation.ParentalControl'),
      onPress: () => navigateTo('ParentalControl'),
      rightContent: () => optionRightContent(),
    },
    {
      iconName: 'trash',
      testID: 'settings-delete-wallet',
      text: t('settings.deleteWallet'),
      onPress: () => setShowConfirmationDeleteModal(true),
    },
  ]

  const goToUserInvitation = () => navigation.dispatch(StackActions.push('UserInvitation'))
  const goToUserProfile = () => navigation.dispatch(StackActions.push('UserProfile'))

  const navigateTo = (screen: string) => {
    if (screen === 'Notifications') return NotificationSetting.open()
    navigation.dispatch(StackActions.push(screen))
  }

  const handleChangeHeaderOptions = () => {
    navigation.setOptions({
      headerLeft: () => (
        <TouchableOpacity
          testID="settings-my-invitation"
          style={styles.btnQr}
          onPress={goToUserInvitation}
          activeOpacity={0.6}
        >
          <SvgIcon name="qrcode" fill={theme.colors.primaryText} />
        </TouchableOpacity>
      ),
      headerRight: () => (
        <TouchableOpacity
          testID="settings-edit-profile"
          style={styles.btnEdit}
          activeOpacity={0.7}
          onPress={goToUserProfile}
        >
          <SvgIcon name="edit" fill={theme.colors.primaryText} />
        </TouchableOpacity>
      ),
    })
  }

  useLayoutEffect(handleChangeHeaderOptions, [theme.isDarkMode])

  const initializeDevModeVariables = () => {
    developerModeCounter.current = 0
    lastTouch.current = undefined
  }

  const handleDeveloperMode = () => {
    const now = new Date().getTime()
    const differenceBetweenNowAndLastTouch = lastTouch.current ? now - lastTouch.current : 0
    lastTouch.current = now
    const isValidTouch = differenceBetweenNowAndLastTouch <= MAX_DELAY_BETWEEN_TOUCHES
    if (isValidTouch) {
      developerModeCounter.current++
      if (developerModeCounter.current === TIMES_TO_ENABLE_DEV_MODE) {
        const title = isDeveloperMode ? t('settings.devModeDisabled') : t('settings.devModeEnabled')
        initializeDevModeVariables()
        changeDeveloperModeStatus()
        Alert.alert(title, t('settings.closeAppAfterChange'))
      }
    } else {
      developerModeCounter.current = 1
    }
  }

  return (
    <View style={styles.container}>
      <FullScreenImage
        showFullScreenImage={showFullScreenImage}
        closeFullScreenImage={closeFullScreenImage}
        imageUri={avatarUri}
      />
      <ModalConfirmAction
        visible={showConfirmationDeleteModal}
        title={t('settings.deleteWalletTitle')}
        subTitle={t('settings.deleteWalletMessage')}
        confirmText={t('general.ok')}
        cancelText={t('general.cancel')}
        onClose={hideConfirmationDeleteModal}
        onConfirm={confirmWalletDeletion}
        onCancel={hideConfirmationDeleteModal}
      />
      <ScrollView
        showsVerticalScrollIndicator={false}
        style={styles.subContainer}
        contentContainerStyle={styles.scrollViewContentContainerStyle}
      >
        <TouchableWithoutFeedback accessible={false} onPress={handleDeveloperMode} style={styles.subContainer}>
          <View style={styles.subContainer}>
            <View style={styles.containerProfile}>
              <Avatar
                uri={avatarUri}
                label={userProfileData?.displayName}
                size="46%"
                onImagePressed={onAvatarImagePressed}
              />
              {userProfileData?.displayName && (
                <Text testID="settings-display-name" fontFamily="EuclidCircularA-Medium" style={styles.displayName}>
                  {userProfileData?.displayName}
                </Text>
              )}
            </View>
            <OptionsList options={options} />
            <View style={styles.appVersionContainer}>
              <Text testID="settings-version" style={styles.appVersionText}>
                {version}
              </Text>
            </View>
          </View>
        </TouchableWithoutFeedback>
      </ScrollView>
    </View>
  )
}

export default Settings
